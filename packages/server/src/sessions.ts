import path from "node:path";
import { DEFAULT_MODEL, type Agent, type SavedSession } from "./agents/agent.ts";
import { ChatSession } from "./chat.ts";
import { mapLimited } from "./concurrency.ts";
import { findExcerpt } from "./excerpt.ts";
import type {
  ChatItem, ModelOption, Restored, RewindPreview, RewindScope, SearchHit, SessionInfo, SessionPreview, ToolDetail,
} from "./protocol.ts";

/** O chat inteiro é reenviado a cada mudança, então conversas longas mostram só o fim. */
const MAX_LOADED_ITEMS = 200;
const MAX_PREVIEW_ITEMS = 30;
const MAX_PARALLEL = 8;

const shorten = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 200);

const comparable = (dir: string) => (process.platform === "win32" ? path.resolve(dir).toLowerCase() : path.resolve(dir));

export function isInside(root: string, dir: string): boolean {
  const relative = path.relative(comparable(root), comparable(dir));
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Do último pedido do usuário em diante. */
function lastTurn(items: ChatItem[]): ChatItem[] {
  const start = items.findLastIndex(({ type }) => type === "user");
  const turn = items.slice(Math.max(0, start));
  return turn.length <= MAX_PREVIEW_ITEMS ? turn : [turn[0]!, ...turn.slice(1 - MAX_PREVIEW_ITEMS)];
}

export type SessionsOptions = {
  root: string;
  /** A primeira é a que abre no começo. */
  agents: Agent[];
  /** A conversa aberta mudou. */
  onChat: () => void;
  /** Alguma sessão da lista mudou. */
  onList: () => void;
};

type Saved = { agent: Agent; info: SavedSession };

/** Todas as sessões do computador, de todas as IAs. As usadas aqui continuam trabalhando mesmo quando outra é aberta. */
export class Sessions {
  readonly #options: SessionsOptions;
  readonly #live = new Set<ChatSession>();
  /** A última conversa aberta de cada IA em cada repositório. */
  readonly #open = new Map<string, ChatSession>();
  readonly #lastStatus = new WeakMap<ChatSession, string>();
  readonly #models = new Map<string, Promise<ModelOption[]>>();
  readonly #texts = new Map<string, { updatedAt: number; lines: string[] }>();
  readonly #saved = new Map<Agent, SavedSession[]>();
  readonly #refreshes = new Map<Agent, number>();
  readonly #failures = new Map<Agent, string>();
  #root: string;
  #agent: Agent;

  constructor(options: SessionsOptions) {
    this.#options = options;
    this.#root = options.root;
    this.#agent = options.agents[0]!;
  }

  get current(): ChatSession {
    return this.forRoot(this.#root);
  }

  forRoot(root: string, agent = this.#agent): ChatSession {
    const key = this.#key(root, agent);
    const existing = this.#open.get(key);
    if (existing) return existing;
    const created = this.#start(root, agent);
    this.#open.set(key, created);
    return created;
  }

  agent(id: string): Agent {
    const agent = this.#options.agents.find(({ info }) => info.id === id);
    if (!agent) throw new Error(`não há uma IA com o id "${id}"`);
    return agent;
  }

  /** Troca a IA, mostrando a última conversa dela neste repositório. */
  selectAgent(id: string): void {
    this.enter(this.#root, this.forRoot(this.#root, this.agent(id)));
  }

  readonly #key = (root: string, { info }: Agent) => `${info.id}\0${root}`;

  /** Mostra a sessão no repositório. Sem `session`, mostra a última aberta nele. */
  enter(root: string, session?: ChatSession): void {
    const agent = session?.agent ?? this.#agent;
    const previous = this.#open.get(this.#key(root, agent));
    if (session && previous && previous !== session && previous.isEmpty) this.#live.delete(previous);
    // Antes de trocar a raiz, para a sessão nova herdar as opções da atual.
    const next = session ?? this.forRoot(root);
    this.#root = root;
    this.#agent = agent;
    this.#open.set(this.#key(root, agent), next);
    next.markRead();
    this.#options.onChat();
    this.#options.onList();
    void next.loadModels();
  }

  create(): void {
    if (!this.current.isEmpty) this.enter(this.#root, this.#start(this.#root, this.#agent));
  }

  get list(): SessionInfo[] {
    const saved = new Map([...this.#saved].flatMap(([agent, list]) => list.map((info): [string, Saved] => [info.id, { agent, info }])));
    const live = new Map([...this.#live].filter((session) => !session.isEmpty).map((session) => [session.id, session]));
    const ids = new Set([...live.keys(), ...saved.keys()]);
    return [...ids].map((id) => this.#describe(id, saved.get(id), live.get(id))).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** Relê o disco: sessões abertas no terminal também mudam. Se uma IA falhar, ficam as sessões que ela já tinha informado. */
  async refresh(): Promise<void> {
    await Promise.all(this.#options.agents.map(async (agent) => {
      const refresh = (this.#refreshes.get(agent) ?? 0) + 1;
      this.#refreshes.set(agent, refresh);
      try {
        const saved = await agent.sessions.list();
        if (refresh !== this.#refreshes.get(agent)) return;
        this.#saved.set(agent, saved);
        this.#failures.delete(agent);
        this.#options.onList();
      } catch (error) {
        // É relido sempre, então o mesmo erro só aparece uma vez.
        const { message } = error as Error;
        if (this.#failures.get(agent) !== message) console.error(`[erro] não foi possível listar as sessões do ${agent.info.name}: ${message}`);
        this.#failures.set(agent, message);
      }
    }));
  }

  folderOf(id: string): string {
    const { root, title } = this.#find(id);
    if (!root) throw new Error(`não se sabe em que pasta "${title}" foi aberta`);
    return root;
  }

  /** Prepara a sessão para continuar; use `enter` para mostrá-la. */
  async load(id: string): Promise<ChatSession> {
    const cwd = this.folderOf(id);
    const live = this.#findLive(id);
    if (live && (live.resumeAt !== null || (live.status !== "idle" && live.status !== "answered"))) return live;
    const agent = this.#agentOf(id);
    const items = await agent.sessions.items(id);
    const shown = { items: items.slice(-MAX_LOADED_ITEMS), omitted: Math.max(0, items.length - MAX_LOADED_ITEMS) };
    // A sessão pode ter continuado no terminal desde que foi usada aqui.
    if (live && items.length > 0) live.replaceItems(shown);
    return live ?? this.#start(cwd, agent, { id, ...shown });
  }

  /** Envia à sessão aberta. `/clear` começa outra e, se vier com um nome, renomeia a anterior, que fica na lista. */
  async send(text: string): Promise<void> {
    const clear = /^\/(?:clear|reset|new)(?:\s+(.+))?$/.exec(text.trim());
    if (!clear) {
      this.current.send(text);
      return;
    }
    const { id, isSaved } = this.current;
    this.create();
    if (clear[1] && isSaved) await this.rename(id, clear[1].slice(0, 200));
  }

  /** Envia sem trocar a sessão que está aberta. */
  async sendTo(id: string, text: string): Promise<void> {
    const session = id === this.current.id ? this.current : await this.load(id);
    session.send(text);
  }

  async preview(id: string): Promise<SessionPreview> {
    this.#find(id);
    const live = this.#findLive(id);
    if (live && (live.resumeAt !== null || live.status !== "idle")) return { items: lastTurn(live.state.items), approvals: live.state.approvals };
    return { items: lastTurn(await this.#agentOf(id).sessions.items(id)), approvals: [] };
  }

  async tool(id: string, toolId: string): Promise<ToolDetail> {
    const detail = this.#findLive(id)?.toolDetail(toolId) ?? await this.#agentOf(id).sessions.tool(id, toolId);
    if (!detail) throw new Error("os detalhes desta ação não estão mais na conversa gravada");
    return detail;
  }

  async search(query: string, archived: boolean): Promise<SearchHit[]> {
    const sessions = this.list.filter((session) => archived || !session.archived);
    const hits = await mapLimited(sessions, MAX_PARALLEL, async ({ id, title, branch, updatedAt }): Promise<SearchHit[]> => {
      const inTitle = findExcerpt([title], query, title.length);
      if (inTitle) return [{ id, field: "title", ...inTitle }];
      const inBranch = branch && findExcerpt([branch], query, branch.length);
      if (inBranch) return [{ id, field: "branch", ...inBranch }];
      const inText = findExcerpt(await this.#textOf(id, updatedAt), query);
      return inText ? [{ id, field: "text", ...inText }] : [];
    });
    return hits.flat();
  }

  async rename(id: string, title: string): Promise<void> {
    await this.#change([id], () => this.#agentOf(id).sessions.rename(id, title));
  }

  async tag(ids: string[], tag: string | null): Promise<void> {
    const without = ids.map((id) => this.#agentOf(id)).find(({ sessions }) => !sessions.tag);
    if (without) throw new Error(`o ${without.info.name} não guarda etiquetas`);
    await this.#change(ids, (id) => this.#agentOf(id).sessions.tag!(id, tag));
  }

  async setArchived(ids: string[], archived: boolean): Promise<void> {
    const busy = ids.map((id) => this.#find(id)).find(({ status }) => status === "working" || status === "approval");
    if (archived && busy) throw new Error(`"${busy.title}" ainda está trabalhando; pare a sessão antes de arquivar`);
    for (const id of ids) this.#findLive(id)?.markRead();
    await this.#change(ids, (id) => this.#agentOf(id).sessions.setArchived(id, archived));
  }

  async duplicate(id: string): Promise<string> {
    const { title } = this.#find(id);
    const copy = await this.#agentOf(id).sessions.duplicate(id, `${title} (cópia)`, this.#findLive(id)?.resumeAt ?? null);
    await this.refresh();
    return copy;
  }

  /** Copia a conversa aberta, inteira ou até antes da mensagem, e abre a cópia. */
  async fork(id: string, messageId: string | null): Promise<Restored> {
    const session = this.#currentIf(id);
    const root = this.#root;
    const cut = messageId === null ? { previous: session.resumeAt, text: null } : await this.#cutBefore(id, messageId);
    if (messageId !== null && cut.previous === null) {
      const empty = this.#start(session.cwd, session.agent);
      this.enter(root, empty);
      return { chat: empty.key, text: cut.text };
    }
    if (messageId === null && session.state.running) throw new Error(`espere o ${session.agent.info.name} terminar para criar o fork`);
    if (!session.isSaved) throw new Error("a conversa ainda não foi gravada; envie uma mensagem antes");
    const copy = await session.agent.sessions.duplicate(id, `${this.#find(id).title.replace(/ \(fork\)$/, "")} (fork)`, cut.previous);
    await this.refresh();
    const loaded = await this.load(copy);
    if (root !== this.#root) throw new Error("o fork foi criado, mas a pasta aberta mudou; abra-o pela lista de sessões");
    this.enter(root, loaded);
    return { chat: loaded.key, text: cut.text };
  }

  async previewRewind(id: string, messageId: string): Promise<RewindPreview> {
    return this.#currentIf(id).previewRewind(messageId);
  }

  async rewind(id: string, messageId: string, restore: RewindScope): Promise<Restored & { skipped: number }> {
    const session = this.#currentIf(id);
    const { previous, text } = await this.#cutBefore(id, messageId);
    const skipped = await session.rewind({ messageId, previous, restore });
    return { chat: session.key, text: restore === "code" ? null : text, skipped };
  }

  async #cutBefore(id: string, messageId: string) {
    const cut = await this.#agentOf(id).sessions.cutBefore(id, messageId);
    if (!cut) throw new Error("essa mensagem não está mais na conversa gravada");
    return cut;
  }

  #currentIf(id: string): ChatSession {
    if (this.current.id !== id) throw new Error("a sessão aberta mudou; tente de novo");
    return this.current;
  }

  async remove(ids: string[]): Promise<void> {
    const failed: string[] = [];
    let failure: unknown;
    const removeOne = async (id: string) => {
      const live = this.#findLive(id);
      const agent = this.#agentOf(id);
      // Espera a IA parar, senão ela gravaria a conversa de novo.
      await live?.close();
      if (this.#saved.get(agent)?.some((session) => session.id === id)) await agent.sessions.remove(id);
      this.#texts.delete(id);
      if (live) this.#forget(live);
    };
    await this.#change(ids, (id) => removeOne(id).catch((error: unknown) => {
      failed.push(id);
      failure = error;
    }));
    // Há IAs que só excluem uma conversa depois dos forks dela: enquanto alguma sair, vale tentar as outras.
    if (failed.length > 0 && failed.length < ids.length) return this.remove(failed);
    if (failed.length > 0) throw failure;
  }

  answer(approvalId: string, allow: boolean): void {
    const owner = [...this.#live].find((session) => session.state.approvals.some(({ id }) => id === approvalId));
    if (!owner) throw new Error("esse pedido de aprovação não está mais aberto");
    owner.answer(approvalId, allow);
  }

  get busy(): boolean {
    return [...this.#live].some(({ status }) => status === "working" || status === "approval");
  }

  stopAll(): void {
    for (const session of this.#live) session.stop();
  }

  #start(cwd: string, agent: Agent, saved?: { id: string; items: ChatItem[]; omitted: number }): ChatSession {
    const session: ChatSession = new ChatSession({
      agent,
      cwd,
      ...(saved ? { saved } : {}),
      listModels: (access) => this.#listModels(agent, cwd, access),
      choice: this.#open.get(this.#key(this.#root, agent))?.choice,
      onChange: () => this.#changed(session),
    });
    this.#live.add(session);
    return session;
  }

  /** Ler a lista pode iniciar um processo, então ela é compartilhada entre as sessões. */
  #listModels(agent: Agent, cwd: string, access: string): Promise<ModelOption[]> {
    const key = `${agent.info.id}\0${access}`;
    const known = this.#models.get(key);
    if (known) return known;
    const loading = agent.models(cwd, access).then((models) => {
      if (models[0]?.id !== DEFAULT_MODEL) throw new Error(`o ${agent.info.name} não informou o modelo padrão`);
      return models;
    });
    this.#models.set(key, loading);
    loading.catch(() => this.#models.delete(key));
    return loading;
  }

  #changed(session: ChatSession): void {
    if (session === this.#open.get(this.#key(this.#root, this.#agent))) {
      session.markRead();
      this.#options.onChat();
    }
    if (this.#lastStatus.get(session) !== session.status) {
      this.#lastStatus.set(session, session.status);
      void this.refresh();
    }
    this.#options.onList();
  }

  #forget(session: ChatSession): void {
    this.#live.delete(session);
    for (const [key, open] of this.#open) {
      if (open !== session) continue;
      if (key === this.#key(this.#root, this.#agent)) this.enter(this.#root, this.#start(this.#root, this.#agent));
      else this.#open.delete(key);
    }
  }

  /** Mesmo com falha no meio, a lista mostra o que já mudou. */
  async #change(ids: string[], run: (id: string) => Promise<void>): Promise<void> {
    for (const id of ids) this.#find(id);
    try {
      for (const id of ids) await run(id);
    } finally {
      await this.refresh();
    }
  }

  #findLive(id: string): ChatSession | undefined {
    return [...this.#live].find((session) => session.id === id);
  }

  #agentOf(id: string): Agent {
    return this.agent(this.#find(id).agent.id);
  }

  /** Só aceita ids da lista, porque eles viram nomes de arquivo. */
  #find(id: string): SessionInfo {
    const found = this.list.find((session) => session.id === id);
    if (!found) throw new Error("essa sessão não existe mais");
    return found;
  }

  async #textOf(id: string, updatedAt: number): Promise<string[]> {
    const cached = this.#texts.get(id);
    if (cached?.updatedAt === updatedAt) return cached.lines;
    const items = await this.#agentOf(id).sessions.items(id);
    const lines = items.flatMap((item) => (item.type === "user" || item.type === "assistant" ? item.text.split("\n") : []));
    this.#texts.set(id, { updatedAt, lines });
    return lines;
  }

  #describe(id: string, saved: Saved | undefined, live: ChatSession | undefined): SessionInfo {
    const agent = saved?.agent ?? live!.agent;
    const info = saved?.info;
    const root = info?.root ?? live?.cwd ?? null;
    const firstPrompt = shorten(info?.firstPrompt ?? live?.firstPrompt ?? "");
    const title = shorten(info?.title ?? firstPrompt) || "Sem nome";
    const status = live?.status ?? "idle";
    return {
      id,
      agent: { id: agent.info.id, name: agent.info.name },
      resumeCommand: agent.resumeCommand(id),
      canTag: agent.sessions.tag !== undefined,
      title,
      status,
      detail: status === "idle" ? (firstPrompt === title ? "" : firstPrompt) : shorten(live!.activity),
      root,
      repo: root === null ? "Pasta desconhecida" : path.basename(root) || root,
      isHere: root !== null && isInside(this.#root, root),
      branch: info?.branch ?? null,
      tag: info?.tag ?? null,
      archived: info?.archived ?? false,
      updatedAt: status === "idle" ? info?.updatedAt ?? live!.updatedAt : live!.updatedAt,
    };
  }
}
