import type { AppState, ChatState, Request, Results, ServerMessage, SessionInfo } from "@studio/server/protocol";

const WS_PROTOCOL = "claude-diff-studio";
const TOKEN_KEY = "studio-token";

export type Snapshot = { status: "connecting" | "open" | "closed"; app: AppState | null; chat: ChatState | null; sessions: SessionInfo[] | null };

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };
type ParamsOf<M extends Request["method"]> = Extract<Request, { method: M }>["params"];

/** O token chega no endereço e é guardado só nesta aba, para sobreviver a um F5. */
function readToken(): string {
  const fromUrl = new URLSearchParams(location.hash.slice(1)).get("token");
  if (fromUrl) {
    sessionStorage.setItem(TOKEN_KEY, fromUrl);
    history.replaceState(null, "", location.pathname);
  }
  return sessionStorage.getItem(TOKEN_KEY) ?? "";
}

export class Connection {
  #socket: WebSocket | null = null;
  #snapshot: Snapshot = { status: "connecting", app: null, chat: null, sessions: null };
  #nextId = 1;
  readonly #token = readToken();
  readonly #pending = new Map<number, Pending>();
  readonly #listeners = new Set<() => void>();

  constructor() {
    this.#connect();
  }

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  getSnapshot = () => this.#snapshot;

  request<M extends Request["method"]>(method: M, params: ParamsOf<M>): Promise<Results[M]> {
    return new Promise((resolve, reject) => {
      if (this.#socket?.readyState !== WebSocket.OPEN) {
        reject(new Error("sem conexão com o servidor"));
        return;
      }
      const id = this.#nextId++;
      this.#pending.set(id, { resolve: resolve as Pending["resolve"], reject });
      this.#socket.send(JSON.stringify({ id, method, params }));
    });
  }

  #connect() {
    const socket = new WebSocket(`ws://${location.host}`, [WS_PROTOCOL, this.#token || "ausente"]);
    this.#socket = socket;
    socket.onopen = () => this.#update({ status: "open" });
    socket.onmessage = (event) => this.#receive(JSON.parse(event.data as string) as ServerMessage);
    socket.onclose = () => {
      for (const { reject } of this.#pending.values()) reject(new Error("a conexão caiu"));
      this.#pending.clear();
      this.#update({ status: "closed" });
      setTimeout(() => this.#connect(), 2000);
    };
  }

  #receive(message: ServerMessage) {
    if (message.type === "state") {
      this.#update({ app: message.state });
      return;
    }
    if (message.type === "chat") {
      this.#update({ chat: message.chat });
      return;
    }
    if (message.type === "sessions") {
      this.#update({ sessions: message.sessions });
      return;
    }
    const pending = this.#pending.get(message.id);
    this.#pending.delete(message.id);
    if (message.ok) pending?.resolve(message.value);
    else pending?.reject(new Error(message.error));
  }

  #update(change: Partial<Snapshot>) {
    this.#snapshot = { ...this.#snapshot, ...change };
    for (const listener of this.#listeners) listener();
  }
}
