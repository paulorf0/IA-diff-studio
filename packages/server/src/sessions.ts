import path from "node:path";
import type { SDKSessionInfo } from "@anthropic-ai/claude-agent-sdk";
import { ClaudeService, listSdkModels, type ListModels, type Query, type RewindFiles } from "./claude.ts";
import { mapLimited } from "./concurrency.ts";
import type {
  ChatItem, ClaudeAuth, ModelOption, Restored, RewindPreview, RewindScope, SearchHit, SessionInfo, SessionPreview, ToolDetail,
} from "./protocol.ts";
import { claudeSessionFiles, type SessionFiles } from "./session-files.ts";
import { findExcerpt, findTool, toItems } from "./transcript.ts";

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
  apiKey?: string | undefined;
  query?: Query;
  listModels?: ListModels;
  rewindFiles?: RewindFiles;
  files?: SessionFiles;
  /** A conversa aberta mudou. */
  onChat: () => void;
  /** Alguma sessão da lista mudou. */
  onList: () => void;
};

/** Todas as sessões do computador. As usadas aqui continuam trabalhando mesmo quando outra é aberta. */
export class Sessions {
  readonly #options: SessionsOptions;
  readonly #files: SessionFiles;
  readonly #live = new Set<ClaudeService>();
  /** A conversa aberta em cada repositório. */
  readonly #openByRoot = new Map<string, ClaudeService>();
  readonly #lastStatus = new WeakMap<ClaudeService, string>();
  readonly #models = new Map<ClaudeAuth, Promise<ModelOption[]>>();
  readonly #texts = new Map<string, { updatedAt: number; lines: string[] }>();
  #saved: SDKSessionInfo[] = [];
  #refreshes = 0;
  #root: string;

  constructor(options: SessionsOptions) {
    this.#options = options;
    this.#files = options.files ?? claudeSessionFiles;
    this.#root = options.root;
  }

  get current(): ClaudeService {
    return this.forRoot(this.#root);
  }

  forRoot(root: string): ClaudeService {
    const existing = this.#openByRoot.get(root);
    if (existing) return existing;
    const created = this.#start(root);
    this.#openByRoot.set(root, created);
    return created;
  }

  /** Mostra a sessão no repositório. Sem `session`, mostra a última aberta nele. */
  enter(root: string, session?: ClaudeService): void {
    const previous = this.#openByRoot.get(root);
    if (session && previous && previous !== session && previous.isEmpty) this.#live.delete(previous);
    // Antes de trocar a raiz, para a sessão nova herdar as opções da atual.
    const next = session ?? this.forRoot(root);
    this.#root = root;
    this.#openByRoot.set(root, next);
    next.markRead();
    this.#options.onChat();
    this.#options.onList();
    void next.loadModels();
  }

  create(): void {
    if (!this.current.isEmpty) this.enter(this.#root, this.#start(this.#root));
  }

  get list(): SessionInfo[] {
    const saved = new Map(this.#saved.map((info) => [info.sessionId, info]));
    const live = new Map([...this.#live].filter((session) => !session.isEmpty).map((session) => [session.id, session]));
    const ids = new Set([...live.keys(), ...saved.keys()]);
    return [...ids].map((id) => this.#describe(id, saved.get(id), live.get(id))).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** Relê o disco: sessões abertas no terminal também mudam. */
  async refresh(): Promise<void> {
    const refresh = ++this.#refreshes;
    const saved = await this.#files.list();
    if (refresh !== this.#refreshes) return;
    this.#saved = saved;
    this.#options.onList();
  }

  folderOf(id: string): string {
    const { root, title } = this.#find(id);
    if (!root) throw new Error(`não se sabe em que pasta "${title}" foi aberta`);
    return root;
  }

  /** Prepara a sessão para continuar; use `enter` para mostrá-la. */
  async load(id: string): Promise<ClaudeService> {
    const cwd = this.folderOf(id);
    const live = this.#findLive(id);
    if (live && (live.resumeAt !== null || (live.status !== "idle" && live.status !== "answered"))) return live;
    const items = toItems(await this.#files.messages(id));
    const shown = { items: items.slice(-MAX_LOADED_ITEMS), omitted: Math.max(0, items.length - MAX_LOADED_ITEMS) };
    // A sessão pode ter continuado no terminal desde que foi usada aqui.
    if (live && items.length > 0) live.replaceItems(shown);
    return live ?? this.#start(cwd, { id, ...shown });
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
    return { items: lastTurn(toItems(await this.#files.messages(id))), approvals: [] };
  }

  async tool(id: string, toolId: string): Promise<ToolDetail> {
    const detail = this.#findLive(id)?.toolDetail(toolId) ?? findTool(await this.#files.messages(this.#find(id).id), toolId);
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
    await this.#change([id], () => this.#files.rename(id, title));
  }

  async tag(ids: string[], tag: string | null): Promise<void> {
    await this.#change(ids, (id) => this.#files.tag(id, tag));
  }

  async setArchived(ids: string[], archived: boolean): Promise<void> {
    const busy = ids.map((id) => this.#find(id)).find(({ status }) => status === "working" || status === "approval");
    if (archived && busy) throw new Error(`"${busy.title}" ainda está trabalhando; pare a sessão antes de arquivar`);
    for (const id of ids) this.#findLive(id)?.markRead();
    await this.#change(ids, (id) => this.#files.setArchived(id, archived));
  }

  async duplicate(id: string): Promise<string> {
    const { title } = this.#find(id);
    const copy = await this.#files.duplicate(id, `${title} (cópia)`, this.#findLive(id)?.resumeAt ?? null);
    await this.refresh();
    return copy;
  }

  /** Copia a conversa aberta, inteira ou até antes da mensagem, e abre a cópia. */
  async fork(id: string, messageId: string | null): Promise<Restored> {
    const session = this.#currentIf(id);
    const root = this.#root;
    const cut = messageId === null ? { previous: session.resumeAt, text: null } : await this.#cutBefore(id, messageId);
    if (messageId !== null && cut.previous === null) {
      const empty = this.#start(session.cwd);
      this.enter(root, empty);
      return { session: empty.id, text: cut.text };
    }
    if (messageId === null && session.state.running) throw new Error("espere o Claude terminar para criar o fork");
    if (!session.isSaved) throw new Error("a conversa ainda não foi gravada; envie uma mensagem antes");
    const copy = await this.#files.duplicate(id, `${this.#find(id).title.replace(/ \(fork\)$/, "")} (fork)`, cut.previous);
    await this.refresh();
    const loaded = await this.load(copy);
    if (root !== this.#root) throw new Error("o fork foi criado, mas a pasta aberta mudou; abra-o pela lista de sessões");
    this.enter(root, loaded);
    return { session: copy, text: cut.text };
  }

  async previewRewind(id: string, messageId: string): Promise<RewindPreview> {
    return this.#currentIf(id).previewRewind(messageId);
  }

  async rewind(id: string, messageId: string, restore: RewindScope): Promise<Restored & { skipped: number }> {
    const session = this.#currentIf(id);
    const { previous, text } = await this.#cutBefore(id, messageId);
    const skipped = await session.rewind({ messageId, previous, restore });
    return { session: session.id, text: restore === "code" ? null : text, skipped };
  }

  /** O que vem antes da mensagem na conversa gravada, ou `null` se ela for a primeira, e o texto dela. */
  async #cutBefore(id: string, messageId: string): Promise<{ previous: string | null; text: string }> {
    const messages = await this.#files.messages(id);
    const index = messages.findIndex(({ uuid }) => uuid === messageId);
    const [item] = index < 0 ? [] : toItems([messages[index]!]);
    if (item?.type !== "user") throw new Error("essa mensagem não está mais na conversa gravada");
    return { previous: messages[index - 1]?.uuid ?? null, text: item.text };
  }

  #currentIf(id: string): ClaudeService {
    if (this.current.id !== id) throw new Error("a sessão aberta mudou; tente de novo");
    return this.current;
  }

  async remove(ids: string[]): Promise<void> {
    await this.#change(ids, async (id) => {
      const live = this.#findLive(id);
      // Espera o Claude sair, senão ele gravaria a conversa de novo.
      await live?.close();
      if (this.#saved.some(({ sessionId }) => sessionId === id)) await this.#files.remove(id);
      this.#texts.delete(id);
      if (live) this.#forget(live);
    });
  }

  answer(approvalId: string, allow: boolean): void {
    const owner = [...this.#live].find((session) => session.state.approvals.some(({ id }) => id === approvalId));
    if (!owner) throw new Error("esse pedido de aprovação não está mais aberto");
    owner.answer(approvalId, allow);
  }

  stopAll(): void {
    for (const session of this.#live) session.stop();
  }

  #start(cwd: string, saved?: { id: string; items: ChatItem[]; omitted: number }): ClaudeService {
    const { apiKey, query, rewindFiles } = this.#options;
    const inherited = this.#openByRoot.get(this.#root)?.state;
    const session: ClaudeService = new ClaudeService({
      cwd,
      apiKey,
      ...(query ? { query } : {}),
      ...(rewindFiles ? { rewindFiles } : {}),
      ...(saved ? { saved } : {}),
      listModels: this.#listModels,
      choice: inherited && { auth: inherited.auth, model: inherited.model, effort: inherited.effort, mode: inherited.mode },
      onChange: () => this.#changed(session),
    });
    this.#live.add(session);
    return session;
  }

  /** Abrir a lista inicia um processo, então ela é compartilhada entre as sessões. */
  readonly #listModels: ListModels = (options) => {
    const auth: ClaudeAuth = options.env?.ANTHROPIC_API_KEY ? "api" : "subscription";
    const known = this.#models.get(auth);
    if (known) return known;
    const loading = (this.#options.listModels ?? listSdkModels)(options);
    this.#models.set(auth, loading);
    loading.catch(() => this.#models.delete(auth));
    return loading;
  };

  #changed(session: ClaudeService): void {
    if (session === this.#openByRoot.get(this.#root)) {
      session.markRead();
      this.#options.onChat();
    }
    if (this.#lastStatus.get(session) !== session.status) {
      this.#lastStatus.set(session, session.status);
      void this.refresh().catch((error: Error) => console.error(`[erro] não foi possível listar as sessões: ${error.message}`));
    }
    this.#options.onList();
  }

  #forget(session: ClaudeService): void {
    this.#live.delete(session);
    for (const [root, open] of this.#openByRoot) {
      if (open !== session) continue;
      if (root === this.#root) this.enter(root, this.#start(root));
      else this.#openByRoot.delete(root);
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

  #findLive(id: string): ClaudeService | undefined {
    return [...this.#live].find((session) => session.id === id);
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
    const items = toItems(await this.#files.messages(id));
    const lines = items.flatMap((item) => (item.type === "user" || item.type === "assistant" ? item.text.split("\n") : []));
    this.#texts.set(id, { updatedAt, lines });
    return lines;
  }

  #describe(id: string, saved: SDKSessionInfo | undefined, live: ClaudeService | undefined): SessionInfo {
    const root = saved?.cwd ?? live?.cwd ?? null;
    const firstPrompt = shorten(saved?.firstPrompt ?? live?.firstPrompt ?? "");
    const title = shorten(saved?.customTitle ?? saved?.summary ?? firstPrompt) || "Sem nome";
    const status = live?.status ?? "idle";
    return {
      id,
      title,
      status,
      detail: status === "idle" ? (firstPrompt === title ? "" : firstPrompt) : shorten(live!.activity),
      root,
      repo: root === null ? "Pasta desconhecida" : path.basename(root) || root,
      isHere: root !== null && isInside(this.#root, root),
      // Sem git, o Claude Code grava "HEAD".
      branch: saved?.gitBranch && saved.gitBranch !== "HEAD" ? saved.gitBranch : null,
      tag: saved?.tag ?? null,
      archived: saved?.archived ?? false,
      updatedAt: status === "idle" ? saved?.lastModified ?? live!.updatedAt : live!.updatedAt,
    };
  }
}
