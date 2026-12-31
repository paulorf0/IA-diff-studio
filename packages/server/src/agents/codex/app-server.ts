import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";

/** Uma mensagem por linha, em JSON. */
export type Transport = { messages: AsyncIterable<unknown>; send(message: object): void; close(): void };

export type Connect = (args: string[]) => Transport;

export type Notification = { method: string; params: unknown };

export type ThreadListener = {
  notify(notification: Notification): void;
  /** Um pedido do Codex, como uma aprovação. O valor devolvido é a resposta. */
  request(notification: Notification): Promise<object>;
  /** O processo terminou. */
  closed(error: Error): void;
};

export type AppServer = {
  request(method: string, params?: object): Promise<unknown>;
  /** Recebe o que acontece na conversa e, dos subagentes dela, os pedidos. */
  listen(threadId: string, listener: ThreadListener): () => void;
  /** Recebe as notificações de todas as conversas. */
  onNotification(listener: (notification: Notification) => void): void;
  /** Resolve quando o processo termina. */
  readonly closed: Promise<void>;
  close(): Promise<void>;
};

const messageSchema = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ message: z.string() }).optional(),
});
const threadSchema = z.object({ threadId: z.string() });
const startedSchema = z.object({ thread: z.object({ id: z.string(), parentThreadId: z.string().nullish() }) });

function executable(): string {
  const configured = process.env.CODEX_BIN;
  if (configured && path.isAbsolute(configured)) return configured;
  const windows = process.platform === "win32";
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter((dir) => path.isAbsolute(dir));
  if (windows && process.env.LOCALAPPDATA) dirs.push(path.join(process.env.LOCALAPPDATA, "Programs/OpenAI/Codex/bin"));
  const found = dirs.map((dir) => path.join(dir, windows ? "codex.exe" : "codex")).find((file) => existsSync(file));
  if (!found) throw new Error("o Codex CLI não foi encontrado; instale-o ou defina CODEX_BIN com o caminho completo do executável");
  return found;
}

export const spawnCodex: Connect = (args) => {
  // As chaves só são usadas no acesso por API, que as informa no login.
  const env = { ...process.env };
  delete env.OPENAI_API_KEY;
  delete env.CODEX_API_KEY;
  const child = spawn(executable(), args, { env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  let failure = "";
  child.on("error", (error) => { failure = error.message; });
  child.stdin.on("error", () => {});
  child.stderr.setEncoding("utf8").on("data", (text: string) => { failure = `${failure}${text}`.slice(-1000); });
  const messages = async function* () {
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) yield JSON.parse(line) as unknown;
    throw new Error(`o Codex encerrou${failure.trim() && `: ${failure.trim()}`}`);
  };
  return {
    messages: messages(),
    send: (message) => void child.stdin.write(`${JSON.stringify(message)}\n`),
    close: () => void child.kill(),
  };
};

/** Um `codex app-server` atende todas as conversas da mesma conta. */
export async function openAppServer(connect: Connect, args: string[]): Promise<AppServer> {
  const transport = connect(args);
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const threads = new Map<string, ThreadListener>();
  const parents = new Map<string, string>();
  const observers: ((notification: Notification) => void)[] = [];
  let nextId = 1;
  let closed: Error | null = null;

  const findListener = (threadId: string | undefined): ThreadListener | undefined => {
    let id = threadId;
    while (id !== undefined && !threads.has(id)) id = parents.get(id);
    return id === undefined ? undefined : threads.get(id);
  };

  const answer = async (id: number | string, notification: Notification) => {
    const listener = findListener(threadSchema.safeParse(notification.params).data?.threadId);
    try {
      if (!listener) throw new Error("nenhuma conversa aberta para responder");
      transport.send({ id, result: await listener.request(notification) });
    } catch (error) {
      transport.send({ id, error: { code: -32601, message: (error as Error).message } });
    }
  };

  const receive = (raw: unknown) => {
    const { id, method, params, result, error } = messageSchema.parse(raw);
    if (method === undefined) {
      const waiting = pending.get(id as number);
      pending.delete(id as number);
      if (error) waiting?.reject(new Error(error.message));
      else waiting?.resolve(result);
      return;
    }
    const notification = { method, params };
    if (id !== undefined) return void answer(id, notification);
    if (method === "thread/started") {
      const { data } = startedSchema.safeParse(params);
      if (data?.thread.parentThreadId) parents.set(data.thread.id, data.thread.parentThreadId);
    }
    for (const observe of observers) observe(notification);
    threads.get(threadSchema.safeParse(params).data?.threadId ?? "")?.notify(notification);
  };

  const finished = (async () => {
    try {
      for await (const message of transport.messages) receive(message);
      closed = new Error("o Codex encerrou");
    } catch (error) {
      closed = error as Error;
      transport.close();
    }
    for (const { reject } of pending.values()) reject(closed);
    pending.clear();
    for (const listener of [...threads.values()]) listener.closed(closed);
  })();

  const request = (method: string, params: object = {}) => new Promise<unknown>((resolve, reject) => {
    if (closed) return reject(closed);
    const id = nextId++;
    pending.set(id, { resolve, reject });
    transport.send({ id, method, params });
  });

  const server: AppServer = {
    request,
    listen(threadId, listener) {
      threads.set(threadId, listener);
      return () => void threads.delete(threadId);
    },
    onNotification: (listener) => void observers.push(listener),
    closed: finished,
    async close() {
      transport.close();
      await finished;
    },
  };
  await request("initialize", {
    clientInfo: { name: "claude-diff-studio", title: null, version: "1" },
    capabilities: { experimentalApi: true, requestAttestation: false },
  }).catch(async (error: Error) => {
    await server.close();
    throw error;
  });
  transport.send({ method: "initialized" });
  return server;
}
