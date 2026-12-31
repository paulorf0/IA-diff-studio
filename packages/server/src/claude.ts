import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  query as sdkQuery, type CanUseTool, type Options, type PermissionMode, type PermissionResult, type Query as SDKQuery,
  type RewindFilesResult, type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { ClaudeApi } from "@studio/plugin-api";
import type {
  Approval, ApprovalMode, ChatItem, ChatState, ClaudeAuth, Effort, ModelOption, RewindPreview, RewindScope, SessionStatus, ToolDetail,
} from "./protocol.ts";
import { commandOutput, toolDetail, toolItem, toolResults, type ToolUse } from "./transcript.ts";

const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;

const LOGIN_HELP = "O Claude Code não está logado. Rode `claude auth login` no terminal e envie de novo.";

/** Faz perguntas em um formato que esta interface não mostra. */
const HIDDEN_TOOLS = ["AskUserQuestion"];

const DEFAULT_MODEL = "default";

const permissionModes: Record<ApprovalMode, PermissionMode> = { ask: "default", auto: "auto" };

type Turn = AsyncIterable<SDKMessage> & { setPermissionMode?: (mode: PermissionMode) => Promise<unknown> };

export type Query = (input: { prompt: string; options: Options }) => Turn;

export type ListModels = (options: Options) => Promise<ModelOption[]>;

export type RewindFiles = (options: Options, messageId: string, dryRun: boolean) => Promise<RewindFilesResult>;

type Input = Record<string, unknown>;

export type Choice = { auth: ClaudeAuth; model: string; effort: Effort | null; mode: ApprovalMode };

/** Abre o Claude Code sem enviar mensagem nem consumir uso. */
export async function withIdleClaude<T>(options: Options, run: (session: SDKQuery) => Promise<T>): Promise<T> {
  const abort = new AbortController();
  const noPrompt = async function* (): AsyncGenerator<never> {
    await new Promise((resolve) => abort.signal.addEventListener("abort", resolve, { once: true }));
  };
  const session = sdkQuery({ prompt: noPrompt(), options: { ...options, abortController: abort } });
  try {
    return await run(session);
  } finally {
    session.close();
    abort.abort();
  }
}

export const listSdkModels: ListModels = (options) => withIdleClaude(options, async (session) => {
  const models = await session.supportedModels();
  return models.map(({ value, resolvedModel, displayName, description, supportedEffortLevels, supportsAutoMode }) => {
    const resolved = models.find((model) => model.value !== DEFAULT_MODEL && model.resolvedModel === resolvedModel);
    const name = value !== DEFAULT_MODEL ? displayName : resolved ? `Padrão (${resolved.displayName})` : "Padrão";
    return { id: value, name, description, efforts: supportedEffortLevels ?? [], autoMode: supportsAutoMode ?? false };
  });
});

const rewindSdkFiles: RewindFiles = (options, messageId, dryRun) =>
  withIdleClaude(options, (session) => session.rewindFiles(messageId, { dryRun }));

/** Relativo à pasta da sessão, se estiver dentro dela. */
function shownPath(cwd: string, file: string): string {
  const relative = path.relative(cwd, file);
  return (relative.startsWith("..") || path.isAbsolute(relative) ? file : relative).replaceAll("\\", "/");
}

/** Calcula o resultado de Edit e Write sem alterar o arquivo. */
async function previewChange(cwd: string, tool: string, input: Input): Promise<Approval["preview"]> {
  const { file_path: file, old_string: oldText, new_string: newText, content } = input;
  if ((tool !== "Edit" && tool !== "Write") || typeof file !== "string") return null;
  const full = path.resolve(cwd, file);
  const info = await stat(full).catch(() => null);
  if (info && (!info.isFile() || info.size > MAX_PREVIEW_BYTES)) return null;
  const original = info ? (await readFile(full, "utf8")).replaceAll("\r\n", "\n") : "";
  const shown = shownPath(cwd, full);

  if (tool === "Write") return typeof content === "string" ? { path: shown, original, modified: content } : null;
  if (typeof oldText !== "string" || typeof newText !== "string") return null;
  // Função no lugar do texto: "$&" e similares teriam significado especial.
  const modified = input.replace_all === true
    ? original.replaceAll(oldText, () => newText) : original.replace(oldText, () => newText);
  return { path: shown, original, modified };
}

/** O que a sessão está fazendo, para a lista de sessões. */
function describeWork(last: ChatItem | undefined): string {
  if (last?.type === "assistant") return "Escrevendo a resposta";
  if (last?.type !== "tool") return "Pensando";
  if (last.name === "Bash" || last.name === "PowerShell") return `Rodando ${last.detail}`;
  if (last.name === "Read") return `Lendo ${last.detail}`;
  if (last.name === "Edit" || last.name === "Write") return `Alterando ${last.detail}`;
  return `Usando ${last.name}`;
}

function describeEnd(last: ChatItem | undefined): string {
  if (last?.type === "login") return "O Claude Code não está logado";
  if (last?.type === "error") return `Parou com erro: ${last.text}`;
  if (last?.type === "assistant") return `Terminou: ${last.text.trim().split("\n")[0]}`;
  return "Terminou";
}

function describeApproval({ tool, detail, preview }: Approval): string {
  if (preview) return `Quer alterar ${preview.path}`;
  return tool === "Bash" || tool === "PowerShell" ? `Quer rodar ${detail}` : `Quer usar ${tool}`;
}

/** Uma sessão do Claude. */
export class ClaudeService implements ClaudeApi {
  readonly #cwd: string;
  readonly #query: Query;
  readonly #listModels: ListModels;
  readonly #rewindFiles: RewindFiles;
  readonly #apiKey: string | undefined;
  readonly #models = new Map<ClaudeAuth, ModelOption[]>();
  readonly #loadingModels = new Set<ClaudeAuth>();
  readonly #onChange: () => void;
  readonly #queue: string[] = [];
  readonly #approvals = new Map<string, { approval: Approval; answer: (result: PermissionResult) => void }>();
  #items: ChatItem[] = [];
  /** O texto ou pensamento que está chegando. */
  #partial: Extract<ChatItem, { type: "assistant" | "thinking" }> | null = null;
  /** O que foi pedido e respondido em cada ação feita aqui; vai para a tela só quando ela é expandida. */
  readonly #tools = new Map<string, { use: ToolUse; output: string | null }>();
  #abort: AbortController | null = null;
  #turn: Turn | null = null;
  #id: string = randomUUID();
  /** O Claude Code já gravou a sessão, então a próxima mensagem a continua. */
  #saved = false;
  /** Depois de uma volta, a próxima mensagem continua daqui. Até lá, o disco ainda tem a conversa inteira. */
  #resumeAt: string | null = null;
  #rewinding = false;
  #omitted = 0;
  #unread = false;
  #updatedAt = Date.now();
  #finished: Promise<void> = Promise.resolve();
  #costUsd = 0;
  #loggedOut = false;
  #choice: Choice = { auth: "subscription", model: DEFAULT_MODEL, effort: null, mode: "ask" };

  constructor(options: {
    cwd: string;
    onChange: () => void;
    apiKey?: string | undefined;
    query?: Query;
    listModels?: ListModels;
    rewindFiles?: RewindFiles;
    /** Opções iniciais; as que a conta não aceitar voltam ao padrão. */
    choice?: Choice | undefined;
    /** Continua uma sessão gravada em disco. */
    saved?: { id: string; items: ChatItem[]; omitted: number };
  }) {
    this.#cwd = options.cwd;
    this.#onChange = options.onChange;
    this.#query = options.query ?? sdkQuery;
    this.#listModels = options.listModels ?? listSdkModels;
    this.#rewindFiles = options.rewindFiles ?? rewindSdkFiles;
    this.#apiKey = options.apiKey;
    if (options.choice) this.#choice = options.choice;
    if (options.saved) {
      this.#id = options.saved.id;
      this.#saved = true;
      this.replaceItems(options.saved);
    }
  }

  get id(): string {
    return this.#id;
  }

  get cwd(): string {
    return this.#cwd;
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

  get state(): ChatState {
    return {
      ...this.#choice,
      sessionId: this.#id,
      omitted: this.#omitted,
      models: this.#models.get(this.#choice.auth) ?? [],
      hasApiKey: Boolean(this.#apiKey),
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

  /** O Claude Code aplicaria `/model` e `/effort` só à própria mensagem, porque cada uma leva as opções daqui. */
  #runOption(name: string, value: string): void {
    const models = this.#models.get(this.#choice.auth);
    if (!models) throw new Error("a lista de modelos ainda não foi carregada; tente de novo em instantes");
    if (name === "model") {
      const model = models.find((item) => item.id.toLowerCase() === value || item.name.toLowerCase() === value);
      if (!model) throw new Error(`escolha um modelo: ${models.map(({ id }) => `/model ${id}`).join(", ")}`);
      this.configure({ model: model.id });
      return;
    }
    const efforts = models.find(({ id }) => id === this.#choice.model)?.efforts ?? [];
    if (efforts.length === 0) throw new Error("o modelo escolhido não permite mudar o esforço");
    const effort = efforts.find((level) => level === value);
    if (!effort && value !== "auto") throw new Error(`escolha um esforço: ${["auto", ...efforts].map((level) => `/effort ${level}`).join(", ")}`);
    this.configure({ effort: effort ?? null });
  }

  /** Vale a partir da próxima mensagem, menos o modo de aprovação, que muda na hora. */
  configure(change: {
    auth?: ClaudeAuth | undefined; model?: string | undefined; effort?: Effort | null | undefined; mode?: ApprovalMode | undefined;
  }): void {
    const previous = this.#choice;
    const { auth = previous.auth, model = previous.model, effort = previous.effort, mode = previous.mode } = change;
    if (auth === "api" && !this.#apiKey) {
      throw new Error("defina a variável de ambiente ANTHROPIC_API_KEY e reinicie o programa para usar a API");
    }
    const models = this.#models.get(auth);
    if (change.model !== undefined && !models?.some(({ id }) => id === model)) {
      throw new Error(`o modelo "${model}" não está disponível`);
    }
    this.#choice = { auth, model, effort, mode };
    this.#dropUnsupported();
    if (this.#choice.mode !== previous.mode) void this.#applyMode();
    this.#onChange();
    void this.loadModels();
  }

  async #applyMode(): Promise<void> {
    const turn = this.#turn;
    try {
      await turn?.setPermissionMode?.(permissionModes[this.#choice.mode]);
    } catch (error) {
      // Se a resposta terminou nesse meio-tempo, não há mais o que mudar.
      if (this.#turn !== turn) return;
      this.#items.push({ type: "error", text: `O modo de aprovação só muda na próxima mensagem: ${(error as Error).message}` });
      this.#onChange();
    }
  }

  /** A lista depende da conta, então cada forma de acesso tem a sua. */
  async loadModels(): Promise<void> {
    const { auth } = this.#choice;
    if (this.#models.has(auth) || this.#loadingModels.has(auth)) return;
    this.#loadingModels.add(auth);
    try {
      this.#models.set(auth, await this.#listModels({ ...this.#isolated(), env: this.#env(auth) }));
      this.#dropUnsupported();
      this.#onChange();
    } catch (error) {
      console.error(`[erro] não foi possível listar os modelos: ${(error as Error).message}`);
    } finally {
      this.#loadingModels.delete(auth);
    }
  }

  /** Volta ao padrão o que a conta ou o modelo escolhido não aceita. */
  #dropUnsupported(): void {
    const models = this.#models.get(this.#choice.auth);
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
    pending.answer(allow ? { behavior: "allow" } : { behavior: "deny", message: "O usuário negou esta ação." });
  }

  /** Interrompe a resposta atual e descarta as mensagens na fila. */
  stop(): void {
    this.#queue.length = 0;
    this.#abort?.abort();
    this.#onChange();
  }

  /** Interrompe e espera o Claude sair. */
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
    const tool = this.#tools.get(id);
    return tool ? toolDetail(tool.use, tool.output) : null;
  }

  async previewRewind(messageId: string): Promise<RewindPreview> {
    const { canRewind, filesChanged = [], insertions = 0, deletions = 0 } = await this.#rewindFiles(this.#rewindOptions(), messageId, true);
    if (!canRewind) return { type: "unavailable", reason: "O Claude Code não guardou como os arquivos estavam nessa mensagem." };
    return { type: "available", files: filesChanged.map((file) => shownPath(this.#cwd, file)), additions: insertions, deletions };
  }

  /**
   * Volta para antes da mensagem. `previous` é a anterior a ela na conversa gravada, ou `null` se ela for a primeira.
   * Devolve quantos arquivos não puderam ser restaurados.
   */
  async rewind({ messageId, previous, restore }: { messageId: string; previous: string | null; restore: RewindScope }): Promise<number> {
    if (this.#abort || this.#rewinding) throw new Error("espere o Claude terminar ou pare a resposta antes de voltar");
    this.#rewinding = true;
    let skipped = 0;
    try {
      if (restore !== "conversation") {
        const result = await this.#rewindFiles(this.#rewindOptions(), messageId, false);
        if (!result.canRewind) throw new Error(`não foi possível restaurar o código: ${result.error ?? "sem detalhes"}`);
        skipped = result.skippedLinks ?? 0;
      }
    } finally {
      this.#rewinding = false;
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
    let loggedOut = false;
    const choice = this.#choice;
    const messages = this.#query({
      prompt,
      options: {
        ...this.#isolated(),
        ...this.#choiceOptions(choice),
        permissionPrompts: "none",
        maxTurns: 1,
      },
    });
    for await (const message of messages) {
      if (message.type === "assistant" && message.error === "authentication_failed") loggedOut = true;
      if (message.type !== "result") continue;
      if (choice.auth === "api") this.#costUsd += message.total_cost_usd;
      this.#onChange();
      if (message.subtype !== "success") throw new Error(message.errors.join("; ") || message.subtype);
      if (message.is_error) throw new Error(loggedOut ? LOGIN_HELP : message.result);
      return message.result;
    }
    throw new Error("o Claude terminou sem responder");
  }

  async #runQueue(): Promise<void> {
    let stopped = false;
    for (let text = this.#queue.shift(); text !== undefined; text = this.#queue.shift()) {
      const abort = new AbortController();
      const choice = this.#choice;
      this.#abort = abort;
      this.#updatedAt = Date.now();
      this.#items.push({ type: "user", text });
      this.#onChange();
      try {
        this.#turn = this.#query({ prompt: text, options: this.#chatOptions(abort, choice) });
        for await (const message of this.#turn) {
          if (abort.signal.aborted) break;
          if (message.type === "result" && choice.auth === "api") this.#costUsd += message.total_cost_usd;
          this.#receive(message);
          this.#onChange();
        }
      } catch (error) {
        if (!abort.signal.aborted) this.#items.push({ type: "error", text: (error as Error).message });
      }
      this.#turn = null;
      this.#partial = null;
      for (const item of this.#items) if (item.type === "tool" && item.status === "running") item.status = "stopped";
      stopped = abort.signal.aborted;
    }
    this.#abort = null;
    this.#unread = !stopped;
    this.#updatedAt = Date.now();
    this.#onChange();
  }

  /** O SDK usaria a chave sempre que ela existisse; por isso ela só é passada no modo `api`. */
  #env(auth: ClaudeAuth): NodeJS.ProcessEnv {
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    return auth === "api" ? { ...env, ANTHROPIC_API_KEY: this.#apiKey } : env;
  }

  #choiceOptions({ auth, model, effort }: Choice): Options {
    return { env: this.#env(auth), model, ...(effort ? { effort } : {}) };
  }

  /** Sem ferramentas, configurações nem histórico. */
  #isolated(): Options {
    return { cwd: this.#cwd, tools: [], settingSources: [], strictMcpConfig: true, persistSession: false };
  }

  /** Para consultar o Claude Code como esta sessão o usa. Com `resume`, já com a conversa carregada. */
  consultOptions({ resume }: { resume: boolean }): Options {
    return {
      cwd: this.#cwd,
      ...this.#choiceOptions(this.#choice),
      systemPrompt: { type: "preset", preset: "claude_code" },
      disallowedTools: HIDDEN_TOOLS,
      ...(resume && this.#saved ? { resume: this.#id, ...this.#resumePoint() } : {}),
    };
  }

  #resumePoint(): Options {
    return this.#resumeAt ? { resumeSessionAt: this.#resumeAt } : {};
  }

  /** Sem as configurações, para não rodar os hooks de início de sessão. */
  #rewindOptions(): Options {
    return {
      cwd: this.#cwd, env: this.#env(this.#choice.auth), tools: [], settingSources: [], strictMcpConfig: true,
      enableFileCheckpointing: true, resume: this.#id,
    };
  }

  #chatOptions(abort: AbortController, choice: Choice): Options {
    return {
      cwd: this.#cwd,
      ...this.#choiceOptions(choice),
      abortController: abort,
      systemPrompt: { type: "preset", preset: "claude_code" },
      permissionMode: permissionModes[choice.mode],
      askWhenAutoModeCannotCheck: true,
      disallowedTools: HIDDEN_TOOLS,
      includePartialMessages: true,
      // Sem isto, os pensamentos chegam vazios.
      settings: { showThinkingSummaries: true },
      canUseTool: this.#requestApproval,
      enableFileCheckpointing: true,
      // Devolve cada mensagem enviada com o id dela, usado para voltar ou criar um fork.
      extraArgs: { "replay-user-messages": null },
      ...(this.#saved ? { resume: this.#id } : { sessionId: this.#id }),
      ...this.#resumePoint(),
    };
  }

  readonly #requestApproval: CanUseTool = async (tool, input, { signal }) => {
    const preview = await previewChange(this.#cwd, tool, input).catch(() => null);
    const cancelled: PermissionResult = { behavior: "deny", message: "Pedido cancelado." };
    if (signal.aborted) return cancelled;
    const id = randomUUID();
    const detail = typeof input.command === "string" ? input.command : JSON.stringify(input, null, 2);
    return new Promise((resolve) => {
      const answer = (result: PermissionResult) => {
        signal.removeEventListener("abort", cancel);
        this.#approvals.delete(id);
        this.#onChange();
        resolve(result);
      };
      const cancel = () => answer(cancelled);
      signal.addEventListener("abort", cancel);
      this.#approvals.set(id, { approval: { id, tool, detail, preview }, answer });
      this.#onChange();
    });
  };

  #receivePartial(type: "assistant" | "thinking", text: string): void {
    if (this.#partial?.type === type) {
      this.#partial.text += text;
    } else if (text.trim() !== "") {
      const partial = { type, text };
      this.#partial = partial;
      this.#items.push(partial);
    }
  }

  /** Troca o que chegou aos poucos pelo texto final. */
  #receiveText(type: "assistant" | "thinking", text: string): void {
    if (this.#partial?.type === type) this.#partial.text = text;
    else if (text.trim() !== "") this.#items.push({ type, text });
    this.#partial = null;
  }

  #receiveResults(content: unknown): void {
    for (const { id, failed, output } of toolResults(content)) {
      const tool = this.#tools.get(id);
      if (tool) tool.output = output;
      const item = this.#items.findLast((other) => other.type === "tool" && other.id === id);
      if (item?.type === "tool") item.status = failed ? "error" : "done";
    }
  }

  #receive(message: SDKMessage): void {
    if (message.type === "user" && message.parent_tool_use_id === null) this.#receiveResults(message.message.content);
    if (message.type === "assistant" && message.error === "authentication_failed") {
      this.#loggedOut = true;
    } else if (message.type === "system" && message.subtype === "init") {
      this.#loggedOut = false;
      this.#id = message.session_id;
      this.#saved = true;
    } else if (message.type === "user" && "isReplay" in message && message.uuid) {
      this.#resumeAt = null;
      const output = commandOutput(message.message.content);
      const sent = this.#items.findLast((item) => item.type === "user");
      if (output === null) {
        if (sent) sent.id ??= message.uuid;
        return;
      }
      // O id era do resumo que o `/compact` grava, não do comando.
      delete sent?.id;
      if (output) this.#items.push({ type: "assistant", text: output });
    } else if (message.type === "stream_event" && message.parent_tool_use_id === null) {
      const { event } = message;
      if (event.type === "content_block_start" && (event.content_block.type === "text" || event.content_block.type === "thinking")) this.#partial = null;
      else if (event.type === "content_block_delta" && event.delta.type === "text_delta") this.#receivePartial("assistant", event.delta.text);
      else if (event.type === "content_block_delta" && event.delta.type === "thinking_delta") this.#receivePartial("thinking", event.delta.thinking);
    } else if (message.type === "assistant" && message.parent_tool_use_id === null && !message.error) {
      for (const block of message.message.content) {
        if (block.type === "text") {
          this.#receiveText("assistant", block.text);
        } else if (block.type === "thinking") {
          this.#receiveText("thinking", block.thinking.trim());
        } else if (block.type === "tool_use") {
          const use = { id: block.id, name: block.name, input: block.input as Input };
          this.#tools.set(use.id, { use, output: null });
          this.#items.push(toolItem(use));
        }
      }
    } else if (message.type === "result") {
      if (message.subtype !== "success") {
        this.#items.push({ type: "error", text: message.errors.join("; ") || message.subtype });
      } else if (message.is_error) {
        this.#items.push(this.#loggedOut ? { type: "login" } : { type: "error", text: message.result });
      }
    }
  }
}
