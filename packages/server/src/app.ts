import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { PluginHost } from "@studio/core";
import type { Json } from "@studio/plugin-api";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { WebSocketServer, type WebSocket } from "ws";
import { GitRepo } from "./git.ts";
import { requestSchema, WS_PROTOCOL, type AppState, type Request, type Results, type ServerMessage } from "./protocol.ts";
import { isAuthorizedSocket, isLocalHost } from "./security.ts";
import { watchRepo } from "./watcher.ts";

export type AppOptions = {
  repoDir: string;
  pluginsDir: string;
  webDir: string;
  port: number;
  pollMs?: number;
};

export type App = { url: string; port: number; token: string; close(): Promise<void> };

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data:",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
].join("; ");

async function listen(server: ReturnType<typeof Fastify>, firstPort: number): Promise<number> {
  for (let port = firstPort; ; port++) {
    try {
      await server.listen({ host: "127.0.0.1", port });
      return (server.server.address() as AddressInfo).port;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || port >= firstPort + 20) throw error;
    }
  }
}

export async function startApp(options: AppOptions): Promise<App> {
  const repo = await GitRepo.open(options.repoDir);
  const host = new PluginHost({ services: { git: repo } });
  const token = randomBytes(24).toString("hex");
  let port = options.port;

  const server = Fastify();
  server.addHook("onRequest", async (request, reply) => {
    if (!isLocalHost(request.headers.host, port)) return reply.code(403).send("Acesso negado");
    reply.header("Content-Security-Policy", CONTENT_SECURITY_POLICY);
    reply.header("X-Content-Type-Options", "nosniff");
  });
  await server.register(fastifyStatic, { root: options.webDir });

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024, handleProtocols: () => WS_PROTOCOL });
  server.server.on("upgrade", (request, socket, head) => {
    if (!isAuthorizedSocket(request, port, token)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(request, socket, head, (client) => sockets.emit("connection", client, request));
  });

  const send = (client: WebSocket, message: ServerMessage) => client.send(JSON.stringify(message));
  const broadcast = (message: ServerMessage) => {
    const text = JSON.stringify(message);
    for (const client of sockets.clients) client.send(text);
  };

  const readState = async (): Promise<AppState> => ({
    repo: await repo.info(),
    plugins: host.plugins,
    commands: host.commands,
    panels: host.panels,
  });

  // Várias mudanças seguidas viram um envio só.
  let scheduled: NodeJS.Timeout | undefined;
  const scheduleState = () => {
    scheduled ??= setTimeout(async () => {
      scheduled = undefined;
      if (sockets.clients.size === 0) return;
      await readState().then((state) => broadcast({ type: "state", state }), reportError);
    }, 20);
  };
  host.onChange(scheduleState);

  const handlers: { [M in Request["method"]]: (params: Extract<Request, { method: M }>["params"]) => Promise<Results[M]> } = {
    command: ({ id, args }) => host.execute(id, args as Json),
    "git.file": (params) => repo.file(params),
  };

  async function handleMessage(client: WebSocket, text: string) {
    let request: Request;
    try {
      request = requestSchema.parse(JSON.parse(text));
    } catch {
      client.close(1008, "mensagem inválida");
      return;
    }
    const handler = handlers[request.method] as (params: unknown) => Promise<unknown>;
    try {
      send(client, { type: "response", id: request.id, ok: true, value: await handler(request.params) });
    } catch (error) {
      send(client, { type: "response", id: request.id, ok: false, error: (error as Error).message });
    }
  }

  sockets.on("connection", (client) => {
    client.on("error", reportError);
    client.on("message", (data) => void handleMessage(client, String(data)));
    readState().then((state) => send(client, { type: "state", state }), reportError);
  });

  port = await listen(server, options.port);
  const watcher = watchRepo({
    fingerprint: () => repo.fingerprint(),
    onChange: () => {
      host.emit("repo:changed", { root: repo.root });
      scheduleState();
    },
    onError: reportError,
    isActive: () => sockets.clients.size > 0,
    ...(options.pollMs === undefined ? {} : { intervalMs: options.pollMs }),
  });
  void host.loadAll(options.pluginsDir).catch(reportError);

  return {
    url: `http://127.0.0.1:${port}/#token=${token}`,
    port,
    token,
    async close() {
      watcher.stop();
      clearTimeout(scheduled);
      for (const client of sockets.clients) client.terminate();
      await Promise.all([host.stop(), server.close()]);
    },
  };
}

function reportError(error: unknown) {
  console.error(`[erro] ${error instanceof Error ? error.message : String(error)}`);
}
