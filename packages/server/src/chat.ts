import { randomUUID } from "node:crypto";
import { DEFAULT_MODEL, type Agent, type AgentEvent, type ApprovalRequest, type Choice, type Conversation, type Run } from "./agents/agent.ts";
import type {
  Approval, ApprovalMode, ChatItem, ChatState, ModelOption, RewindPreview, RewindScope, SessionStatus, ToolDetail, ToolKind,
} from "./protocol.ts";

type Decision = "allow" | "deny" | "cancelled";

const working: Record<Exclude<ToolKind, "other">, string> = {
  command: "Rodando", read: "Lendo", edit: "Alterando", write: "Alterando", search: "Buscando",
};

/** O que a sessão está fazendo, para a lista de sessões. */
function describeWork(last: ChatItem | undefined): string {
  if (last?.type === "assistant") return "Escrevendo a resposta";
  if (last?.type !== "tool") return "Pensando";
  return last.kind === "other" ? `Usando ${last.name}` : `${working[last.kind]} ${last.detail}`;
}

function describeEnd(last: ChatItem | undefined): string {
  if (last?.type === "login") return `Falta o login: ${last.command}`;
  if (last?.type === "error") return `Parou com erro: ${last.text}`;
  if (last?.type === "assistant") return `Terminou: ${last.text.trim().split("\n")[0]}`;
  return "Terminou";
}

function describeApproval({ kind, tool, detail, changes }: Approval): string {
  if (changes.length > 0) return `Quer alterar ${changes.map(({ path }) => path).join(", ")}`;
  return kind === "command" ? `Quer rodar ${detail}` : `Quer usar ${tool}`;
}

export type ChatOptions = {
  agent: Agent;
  cwd: string;
  onChange: () => void;
  listModels: (access: string) => Promise<ModelOption[]>;
  /** Opções iniciais; as que a conta não aceitar voltam ao padrão. */
  choice?: Choice | undefined;
  /** Continua uma sessão gravada em disco. */
  saved?: { id: string; items: ChatItem[]; omitted: number };
};

/** Uma sessão de qualquer IA. */
export class ChatSession {
  readonly key = randomUUID();
  readonly agent: Agent;
  readonly cwd: string;
  readonly #onChange: () => void;
  readonly #listModels: ChatOptions["listModels"];
  readonly #models = new Map<string, ModelOption[]>();
  readonly #loadingModels = new Set<string>();
  #modelsError: string | null = null;
  readonly #queue: string[] = [];
  readonly #approvals = new Map<string, { approval: Approval; answer: (decision: Decision) => void }>();
  #items: ChatItem[] = [];
  /** Os textos da resposta atual que ainda estão chegando. */
  readonly #partials = new Map<string, Extract<ChatItem, { type: "assistant" | "thinking" }>>();
  /** O pedido e o resultado de cada ação feita aqui; vai para a tela só quando ela é expandida. */
  readonly #tools = new Map<string, ToolDetail>();
  #abort: AbortController | null = null;
  #run: Run | null = null;
  #id: string = randomUUID();
  #saved = false;
  /** Até a próxima mensagem, o disco ainda tem a conversa inteira. */
  #resumeAt: string | null = null;
  #rewinding = false;
  #omitted = 0;
  #unread = false;
  #updatedAt = Date.now();
  #finished: Promise<void> = Promise.resolve();
  #costUsd = 0;
  #choice: Choice;

  constructor(options: ChatOptions) {
    this.agent = options.agent;
    this.cwd = options.cwd;
    this.#onChange = options.onChange;
    this.#listModels = options.listModels;
    this.#choice = options.choice ?? { access: options.agent.info.access[0]!.id, model: DEFAULT_MODEL, effort: null, mode: "ask" };
    if (options.saved) {
      this.#id = options.saved.id;
      this.#saved = true;
      this.replaceItems(options.saved);
    }
  }

  get id(): string {
    return this.#id;
  }

  get choice(): Choice {
    return this.#choice;
  }

  get updatedAt(): number {
    return this.#updatedAt;
  }

  get isEmpty(): boolean {
    return this.#items.length === 0 && this.#queue.length === 0;
  }

  get isSaved(): boolean {
    return this.#saved;
  }

  get resumeAt(): string | null {
    return this.#resumeAt;
  }

  get firstPrompt(): string | undefined {
    return this.#items.find((item) => item.type === "user")?.text;
  }

  get status(): SessionStatus {
    if (this.#approvals.size > 0) return "approval";
    if (this.#abort) return "working";
    return this.#unread ? "answered" : "idle";
  }

  get activity(): string {
    const [pending] = this.#approvals.values();
    if (pending) return describeApproval(pending.approval);
    return this.#abort ? describeWork(this.#items.at(-1)) : describeEnd(this.#items.at(-1));
  }

  get conversation(): Conversation {
    return { id: this.#id, cwd: this.cwd, saved: this.#saved, resumeAt: this.#resumeAt, choice: this.#choice };
  }

  get state(): ChatState {
    return {
      ...this.#choice,
      key: this.key,
      sessionId: this.#id,
      agent: this.agent.info,
      omitted: this.#omitted,
      models: this.#models.get(this.#choice.access) ?? [],
      modelsError: this.#modelsError,
      running: this.#abort !== null,
      queue: [...this.#queue],
      items: this.#items,
      approvals: [...this.#approvals.values()].map(({ approval }) => approval),
      costUsd: this.#costUsd,
    };
  }

  send(text: string): void {
    const option = /^\/(model|effort)(?:\s+(.*))?$/.exec(text.trim());
    if (option) {
      this.#runOption(option[1]!, (option[2] ?? "").toLowerCase());
      return;
    }
    if (this.#rewinding) throw new Error("espere a volta terminar para enviar");
    this.#queue.push(text);
    if (!this.#abort) this.#finished = this.#runQueue();
    this.#onChange();
  }

  /** Cada mensagem leva as opções daqui, então `/model` e `/effort` precisam mudá-las. */
  #runOption(name: string, value: string): void {
    const models = this.#models.get(this.#choice.access);
    if (!models) throw new Error("a lista de modelos ainda não foi carregada; tente de novo em instantes");
    if (name === "model") {
      const model = models.find((item) => item.id.toLowerCase() === value || item.name.toLowerCase() === value);
      if (!model) throw new Error(`escolha um modelo: ${models.map(({ id }) => `/model ${id}`).join(", ")}`);
      this.configure({ model: model.id });
      return;
    }
    const efforts = models.find(({ id }) => id === this.#choice.model)?.efforts ?? [];
    if (efforts.length === 0) throw new Error("o modelo escolhido não permite mudar o esforço");
    if (value !== "auto" && !efforts.includes(value)) {
      throw new Error(`escolha um esforço: ${["auto", ...efforts].map((level) => `/effort ${level}`).join(", ")}`);
    }
    this.configure({ effort: value === "auto" ? null : value });
  }

  /** Vale a partir da próxima mensagem, menos o modo de aprovação, que muda na hora se a IA permitir. */
  configure(change: { access?: string | undefined; model?: string | undefined; effort?: string | null | undefined; mode?: ApprovalMode | undefined }): void {
    const previous = this.#choice;
    const { access = previous.access, model = previous.model, effort = previous.effort, mode = previous.mode } = change;
    const option = this.agent.info.access.find(({ id }) => id === access);
    if (!option?.available) throw new Error(`essa forma de acesso não está disponível: ${option?.name ?? access}`);
    const chosen = this.#models.get(access)?.find(({ id }) => id === model);
    if (change.model !== undefined && !chosen) throw new Error(`o modelo "${model}" não está disponível`);
    if (change.effort && !chosen?.efforts.includes(change.effort)) throw new Error(`o modelo escolhido não aceita o esforço "${change.effort}"`);
    this.#choice = { access, model, effort, mode };
    this.#modelsError = null;
    this.#dropUnsupported();
    if (this.#choice.mode !== previous.mode) void this.#applyMode();
    this.#onChange();
    void this.loadModels();
  }

  async #applyMode(): Promise<void> {
    const run = this.#run;
    try {
      await run?.setMode?.(this.#choice.mode);
    } catch (error) {
      // Se a resposta terminou nesse meio-tempo, não há mais o que mudar.
      if (this.#run !== run) return;
      this.#items.push({ type: "error", text: `O modo de aprovação só muda na próxima mensagem: ${(error as Error).message}` });
      this.#onChange();
    }
  }

  /** A lista depende da conta, então cada forma de acesso tem a sua. */
  async loadModels(): Promise<void> {
    const { access } = this.#choice;
    if (this.#models.has(access) || this.#loadingModels.has(access)) return;
    this.#loadingModels.add(access);
    try {
      this.#models.set(access, await this.#listModels(access));
      this.#modelsError = null;
      this.#dropUnsupported();
    } catch (error) {
      if (this.#choice.access === access) this.#modelsError = (error as Error).message;
    } finally {
      this.#loadingModels.delete(access);
    }
    this.#onChange();
  }

  /** Volta ao padrão o que a conta ou o modelo escolhido não aceita. */
  #dropUnsupported(): void {
    const models = this.#models.get(this.#choice.access);
    if (!models) return;
    if (!models.some(({ id }) => id === this.#choice.model)) this.#choice = { ...this.#choice, model: DEFAULT_MODEL };
    const { effort, model, mode } = this.#choice;
    const chosen = models.find(({ id }) => id === model);
    if (effort && !chosen?.efforts.includes(effort)) this.#choice = { ...this.#choice, effort: null };
    if (mode === "auto" && !chosen?.autoMode) this.#choice = { ...this.#choice, mode: "ask" };
  }

  answer(approvalId: string, allow: boolean): void {
    const pending = this.#approvals.get(approvalId);
    if (!pending) throw new Error("esse pedido de aprovação não está mais aberto");
    pending.answer(allow ? "allow" : "deny");
  }

  /** Interrompe a resposta atual e descarta as mensagens na fila. */
  stop(): void {
    this.#queue.length = 0;
    this.#abort?.abort();
    this.#onChange();
  }

  /** Interrompe e espera a IA parar. */
  async close(): Promise<void> {
    this.stop();
    await this.#finished;
  }

  markRead(): void {
    this.#unread = false;
  }

  replaceItems({ items, omitted }: { items: ChatItem[]; omitted: number }): void {
    this.#items = items;
    this.#omitted = omitted;
  }

  /** `null` se a ação não foi feita por aqui. */
  toolDetail(id: string): ToolDetail | null {
    return this.#tools.get(id) ?? null;
  }

  async previewRewind(messageId: string): Promise<RewindPreview> {
    const { files, info } = this.agent;
    if (!files) return { type: "unavailable", reason: `O ${info.name} não guarda como os arquivos estavam em cada mensagem.` };
    return files.preview(this.conversation, messageId);
  }

  /**
   * Volta para antes da mensagem. `previous` é o ponto anterior a ela na conversa gravada, ou `null` se ela for a primeira.
   * Devolve quantos arquivos não puderam ser restaurados.
   */
  async rewind({ messageId, previous, restore }: { messageId: string; previous: string | null; restore: RewindScope }): Promise<number> {
    if (this.#abort || this.#rewinding) throw new Error(`espere o ${this.agent.info.name} terminar ou pare a resposta antes de voltar`);
    let skipped = 0;
    if (restore !== "conversation") {
      if (!this.agent.files) throw new Error(`o ${this.agent.info.name} não consegue voltar o código`);
      this.#rewinding = true;
      try {
        skipped = await this.agent.files.restore(this.conversation, messageId);
      } finally {
        this.#rewinding = false;
      }
    }
    if (restore !== "code") this.#cut(messageId, previous);
    this.#onChange();
    return skipped;
  }

  #cut(messageId: string, previous: string | null): void {
    if (previous === null) {
      // Não sobra nada para continuar: começa outra sessão, e a antiga fica na lista.
      this.#id = randomUUID();
      this.#saved = false;
      this.#resumeAt = null;
      this.replaceItems({ items: [], omitted: 0 });
      return;
    }
    this.#resumeAt = previous;
    const index = this.#items.findIndex((item) => item.type === "user" && item.id === messageId);
    if (index >= 0) this.#items = this.#items.slice(0, index);
  }

  async ask({ prompt }: { prompt: string }): Promise<string> {
    if (!this.agent.ask) throw new Error(`o ${this.agent.info.name} não responde perguntas de plugins`);
    const { text, costUsd } = await this.agent.ask(this.conversation, prompt);
    this.#costUsd += costUsd;
    this.#onChange();
    return text;
  }

  async #runQueue(): Promise<void> {
    let stopped = false;
    for (let text = this.#queue.shift(); text !== undefined; text = this.#queue.shift()) {
      const abort = new AbortController();
      const { signal } = abort;
      this.#abort = abort;
      this.#updatedAt = Date.now();
      this.#items.push({ type: "user", text });
      this.#onChange();
      try {
        this.#run = this.agent.run(this.conversation, {
          text, signal, approve: (request, cancel) => this.#approve(request, cancel ? AbortSignal.any([signal, cancel]) : signal),
        });
        for await (const event of this.#run) {
          if (signal.aborted) break;
          this.#receive(event);
          this.#onChange();
        }
      } catch (error) {
        if (!signal.aborted) this.#items.push({ type: "error", text: (error as Error).message });
      }
      this.#run = null;
      this.#partials.clear();
      for (const item of this.#items) if (item.type === "tool" && item.status === "running") item.status = "stopped";
      stopped = signal.aborted;
    }
    this.#abort = null;
    this.#unread = !stopped;
    this.#updatedAt = Date.now();
    this.#onChange();
  }

  #approve(request: ApprovalRequest, signal: AbortSignal): Promise<Decision> {
    if (signal.aborted) return Promise.resolve("cancelled");
    const id = randomUUID();
    return new Promise((resolve) => {
      const answer = (decision: Decision) => {
        signal.removeEventListener("abort", cancel);
        this.#approvals.delete(id);
        this.#onChange();
        resolve(decision);
      };
      const cancel = () => answer("cancelled");
      signal.addEventListener("abort", cancel);
      this.#approvals.set(id, { approval: { id, ...request }, answer });
      this.#onChange();
    });
  }

  #receive(event: AgentEvent): void {
    switch (event.type) {
      case "session":
        this.#id = event.id;
        this.#saved = true;
        return;
      case "sent": {
        this.#resumeAt = null;
        const sent = this.#items.findLast((item) => item.type === "user");
        if (!sent) return;
        if (event.id === null) delete sent.id;
        else sent.id ??= event.id;
        return;
      }
      case "text": {
        const { id, of, text, partial } = event;
        const known = this.#partials.get(id);
        if (known) {
          known.text = partial ? known.text + text : text;
        } else if (text.trim() !== "") {
          const item = { type: of, text };
          this.#items.push(item);
          if (partial) this.#partials.set(id, item);
        }
        if (!partial) this.#partials.delete(id);
        return;
      }
      case "tool":
        this.#tools.set(event.item.id, { request: event.request, output: null });
        this.#items.push(event.item);
        return;
      case "result": {
        const tool = this.#tools.get(event.id);
        if (tool) tool.output = event.output;
        const item = this.#items.findLast((other) => other.type === "tool" && other.id === event.id);
        if (item?.type === "tool") item.status = event.failed ? "error" : "done";
        return;
      }
      case "cost":
        this.#costUsd += event.usd;
        return;
      case "error":
      case "login":
        this.#items.push(event);
    }
  }
}
