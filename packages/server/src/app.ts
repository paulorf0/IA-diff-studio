import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { PluginHost } from "@studio/core";
import type { Json } from "@studio/plugin-api";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { WebSocketServer, type WebSocket } from "ws";
import type { Agent, Inspector } from "./agents/agent.ts";
import { createAgents } from "./agents/all.ts";
import { listBranches } from "./branches.ts";
import type { ChatSession } from "./chat.ts";
import { createCodeNavigation } from "./code-navigation.ts";
import { listFolders } from "./folders.ts";
import { GitRepo, type Repo } from "./git.ts";
import { createHistory } from "./history.ts";
import { requestSchema, WS_PROTOCOL, type AppState, type Request, type Results, type ServerMessage } from "./protocol.ts";
import { createRemote } from "./remote.ts";
import { describeFolder, openFolder } from "./repo-group.ts";
import { isAuthorizedSocket, isLocalHost } from "./security.ts";
import { isInside, Sessions } from "./sessions.ts";
import { openInVsCode, type OpenEditor } from "./vscode.ts";
import { watchRepo, type Watcher } from "./watcher.ts";

export type AppOptions = {
  repoDir: string;
  pluginsDir: string;
  webDir: string;
  port: number;
  pollMs?: number;
  closeAfterDisconnectMs?: number | undefined;
  /** Para testes: substituem as IAs reais. */
  agents?: Agent[];
  /** Para testes: substitui o VS Code. */
  openEditor?: OpenEditor;
};

/** O repositório aberto e o que depende dele. */
type Workspace = { repo: Repo; host: PluginHost; watcher: Watcher; code: ReturnType<typeof createCodeNavigation>; notifyChanged: () => void };

export type App = { url: string; port: number; token: string; close(): Promise<void> };

/** Sessões usadas em outro programa só aparecem relendo o disco. */
const SESSIONS_POLL_MS = 10_000;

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
  const firstRepo = await openFolder(options.repoDir);
  if (!firstRepo) throw new Error(`"${options.repoDir}" não é um repositório git nem tem um dentro`);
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

  const readState = async ({ repo, host }: Workspace): Promise<AppState> => ({
    agents: agents.map(({ info }) => info),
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
      const workspace = current;
      if (sockets.clients.size === 0 || switching) return;
      await readState(workspace).then((state) => {
        if (workspace === current && !switching) broadcast({ type: "state", state });
      }, reportError);
    }, 20);
  };

  let scheduledChat: NodeJS.Timeout | undefined;
  const scheduleChat = () => {
    scheduledChat ??= setTimeout(() => {
      scheduledChat = undefined;
      broadcast({ type: "chat", chat: sessions.current.state });
    }, 50);
  };

  let scheduledSessions: NodeJS.Timeout | undefined;
  let lastSessions = "";
  const scheduleSessions = () => {
    scheduledSessions ??= setTimeout(() => {
      scheduledSessions = undefined;
      if (switching) return;
      const { list } = sessions;
      const text = JSON.stringify(list);
      if (text === lastSessions) return;
      lastSessions = text;
      broadcast({ type: "sessions", sessions: list });
    }, 100);
  };

  const agents = options.agents ?? createAgents();
  const sessions = new Sessions({ root: firstRepo.root, agents, onChat: scheduleChat, onList: scheduleSessions });
  /** Consulta a IA da sessão aberta. */
  const inspect = <K extends keyof Inspector>(name: K): NonNullable<Partial<Inspector>[K]> => {
    const { agent } = sessions.current;
    const consult = agent.inspect[name];
    if (!consult) throw new Error(`o ${agent.info.name} não oferece isso`);
    return consult;
  };
  const conversation = () => sessions.current.conversation;
  const history = createHistory();
  const remote = createRemote();
  const sessionsTimer = setInterval(() => sockets.clients.size > 0 && void sessions.refresh(), SESSIONS_POLL_MS);

  const createWorkspace = (repo: Repo): Workspace => {
    const claude = { ask: (question: { prompt: string }) => sessions.forRoot(repo.root, sessions.agent("claude")).ask(question) };
    const host = new PluginHost({ services: { git: repo, claude } });
    const code = createCodeNavigation(repo);
    const notifyChanged = () => {
      code.invalidate();
      host.emit("repo:changed", { root: repo.root });
      if (current.host === host) scheduleState();
    };
    host.onChange(() => {
      if (current.host === host) scheduleState();
    });
    const watcher = watchRepo({
      fingerprint: () => repo.fingerprint(),
      onChange: notifyChanged,
      onError: reportError,
      isActive: () => sockets.clients.size > 0,
      ...(options.pollMs === undefined ? {} : { intervalMs: options.pollMs }),
    });
    return { repo, host, watcher, code, notifyChanged };
  };

  const closeWorkspace = async ({ watcher, host }: Workspace) => {
    watcher.stop();
    await host.stop();
  };

  // Durante a troca, a tela continua mostrando o último estado do repositório anterior.
  let switching = false;
  let current = createWorkspace(firstRepo);

  /** As sessões do repositório anterior continuam trabalhando. */
  async function openRepo(dir: string, create: boolean, session?: ChatSession): Promise<Results["repo.open"]> {
    if (!path.isAbsolute(dir)) throw new Error("use o caminho completo da pasta");
    if (switching) throw new Error("já há uma troca de repositório em andamento");
    switching = true;
    try {
      const repo = await (create ? GitRepo.create(dir) : openFolder(dir));
      if (!repo) return { needsGit: true };
      if (repo.root === current.repo.root) {
        if (session) sessions.enter(repo.root, session);
        return { needsGit: false };
      }
      // Os plugins são os mesmos módulos, então os antigos precisam terminar antes de os novos começarem.
      await closeWorkspace(current);
      const next = createWorkspace(repo);
      await next.host.loadAll(options.pluginsDir).catch(reportError);
      current = next;
      sessions.enter(repo.root, session);
      broadcast({ type: "chat", chat: sessions.current.state });
      broadcast({ type: "state", state: await readState(current) });
      return { needsGit: false };
    } finally {
      switching = false;
      scheduleSessions();
    }
  }

  async function openSession(id: string): Promise<null> {
    if (switching) throw new Error("espere a troca de repositório terminar");
    const dir = sessions.folderOf(id);
    const session = await sessions.load(id);
    if (isInside(current.repo.root, dir)) {
      sessions.enter(current.repo.root, session);
      return null;
    }
    const { needsGit } = await openRepo(dir, false, session);
    if (needsGit) throw new Error(`a pasta "${dir}" não tem git; abra-a pelo seletor de pastas para criar um`);
    return null;
  }

  /** Pelo `root`, recusa um pedido feito antes de uma troca de repositório. */
  async function changeRepo<T>(root: string, action: (repo: Repo) => Promise<T>): Promise<T> {
    const { repo, notifyChanged } = current;
    if (root !== repo.root) throw new Error("o repositório aberto mudou; tente de novo");
    // Mesmo com erro, algo pode ter mudado, como os commits que um fetch trouxe.
    return action(repo).finally(notifyChanged);
  }
  const syncRemote = <T>(root: string, project: string | null, action: (projectRoot: string) => Promise<T>) =>
    changeRepo(root, async (repo) => action(await repo.projectRoot(project)));

  const codeFor = (root: string) => {
    if (root !== current.repo.root) throw new Error("o repositório aberto mudou; tente de novo");
    return current.code;
  };

  const handlers: { [M in Request["method"]]: (params: Extract<Request, { method: M }>["params"]) => Promise<Results[M]> } = {
    command: ({ id, args }) => current.host.execute(id, args as Json),
    "git.file": (params) => current.repo.file(params),
    "files.list": () => current.repo.files(),
    "files.read": ({ path: filePath }) => current.repo.read(filePath),
    "code.read": ({ root, ...params }) => codeFor(root).read(params),
    "code.query": ({ root, ...params }) => codeFor(root).query(params),
    "files.open": async ({ root, path: filePath, line }) => {
      const { repo } = current;
      if (root !== repo.root) throw new Error("o repositório aberto mudou; tente de novo");
      // Recusa caminhos de fora do projeto e arquivos apagados.
      await repo.read(filePath);
      await (options.openEditor ?? openInVsCode)(path.join(repo.root, filePath), line);
      return null;
    },
    "git.discard": ({ root, ...params }) => changeRepo(root, async (repo) => ({ id: await repo.discard(params) })),
    "git.discardChange": ({ root, ...params }) => changeRepo(root, async (repo) => ({ id: await repo.discardChange(params) })),
    "git.undoDiscard": ({ root, id }) => changeRepo(root, async (repo) => (await repo.undoDiscard(id), null)),
    "git.signatures": (params) => current.repo.signatures(params),
    "git.branches": async ({ project }) => listBranches(await current.repo.projectRoot(project)),
    "git.switch": async ({ root, project, to }) => (await syncRemote(root, project, (dir) => remote.switchBranch(dir, to)), null),
    "git.diff": (params) => current.repo.diff(params),
    "git.commit": ({ root, ...params }) => changeRepo(root, async (repo) => (await repo.commit(params), null)),
    "history.list": async ({ project, ...params }) => history.list(await current.repo.projectRoot(project), params),
    "history.commit": async ({ project, hash }) => history.commit(await current.repo.projectRoot(project), hash),
    "history.file": async ({ project, ...params }) => history.file(await current.repo.projectRoot(project), params),
    "remote.status": async ({ project }) => remote.status(await current.repo.projectRoot(project)),
    "remote.outgoing": async ({ project }) => remote.outgoing(await current.repo.projectRoot(project)),
    "remote.mergeInfo": async ({ project }) => remote.mergeInfo(await current.repo.projectRoot(project)),
    "remote.fetch": async ({ root, project }) => (await syncRemote(root, project, remote.fetch), null),
    "remote.pull": ({ root, project, strategy }) => syncRemote(root, project, (dir) => remote.pull(dir, strategy)),
    "remote.push": ({ root, project, until }) => syncRemote(root, project, (dir) => remote.push(dir, until)),
    "folders.list": ({ path: dir }) => listFolders(dir === undefined ? path.dirname(current.repo.root) : dir),
    "repo.open": ({ path: dir, create = false }) => openRepo(dir, create),
    "project.create": async ({ root, path: project }) => {
      const { repo, notifyChanged } = current;
      if (root !== repo.root) throw new Error("a pasta aberta mudou; tente de novo");
      const { projects } = await repo.info();
      if (!projects.some((item) => item.path === project && item.branch === null && item.error === null)) {
        throw new Error(`"${project}" não é uma pasta sem git`);
      }
      await GitRepo.create(path.join(repo.root, project));
      notifyChanged();
      return null;
    },
    "chat.agent": async ({ agent }) => {
      if (switching) throw new Error("espere a troca de repositório terminar");
      sessions.selectAgent(agent);
      return null;
    },
    "chat.send": async ({ text, session }) => {
      if (session !== undefined) {
        await sessions.sendTo(session, text);
        return null;
      }
      if (switching) throw new Error("espere a troca de repositório terminar");
      await sessions.send(text);
      return null;
    },
    "chat.answer": async ({ approvalId, allow }) => (sessions.answer(approvalId, allow), null),
    "chat.configure": async (change) => (sessions.current.configure(change), null),
    "chat.stop": async () => (sessions.current.stop(), null),
    "chat.context": async () => inspect("context")(conversation()),
    "chat.usage": async () => inspect("usage")(conversation()),
    "chat.skills": async () => inspect("skills")(conversation()),
    "chat.setSkill": async ({ id, enabled }) => inspect("setSkill")(conversation(), id, enabled),
    "chat.setSkillGroup": async ({ id, enabled }) => inspect("setSkillGroup")(conversation(), id, enabled),
    "chat.mcp": async () => inspect("mcp")(conversation()),
    "chat.setMcp": async ({ name, enabled }) => inspect("setMcp")(conversation(), name, enabled),
    "sessions.create": async () => {
      if (switching) throw new Error("espere a troca de repositório terminar");
      sessions.create();
      return null;
    },
    "sessions.open": ({ session }) => openSession(session),
    "sessions.preview": ({ session }) => sessions.preview(session),
    "sessions.tool": ({ session, tool }) => sessions.tool(session, tool),
    "sessions.folder": ({ session }) => describeFolder(sessions.folderOf(session)),
    "sessions.search": ({ query, archived }) => sessions.search(query, archived),
    "sessions.rename": async ({ session, title }) => (await sessions.rename(session, title), null),
    "sessions.tag": async ({ sessions: ids, tag }) => (await sessions.tag(ids, tag), null),
    "sessions.archive": async ({ sessions: ids, archived }) => (await sessions.setArchived(ids, archived), null),
    "sessions.duplicate": async ({ session }) => ({ session: await sessions.duplicate(session) }),
    "sessions.fork": async ({ session, message }) => {
      if (switching) throw new Error("espere a troca de repositório terminar");
      return sessions.fork(session, message);
    },
    "sessions.rewindPreview": ({ session, message }) => sessions.previewRewind(session, message),
    "sessions.rewind": ({ session, message, restore }) => sessions.rewind(session, message, restore),
    "sessions.remove": async ({ sessions: ids }) => (await sessions.remove(ids), null),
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

  let disconnectTimer: NodeJS.Timeout | undefined;
  let pendingRequests = 0;
  const scheduleClose = () => {
    if (options.closeAfterDisconnectMs === undefined || sockets.clients.size > 0) return;
    disconnectTimer = setTimeout(() => {
      if (pendingRequests || sessions.busy) {
        scheduleClose();
        return;
      }
      void close().catch(reportError);
    }, options.closeAfterDisconnectMs);
  };

  sockets.on("connection", (client) => {
    clearTimeout(disconnectTimer);
    client.once("close", scheduleClose);
    client.on("error", reportError);
    client.on("message", (data) => {
      pendingRequests++;
      void handleMessage(client, String(data)).finally(() => { pendingRequests--; });
    });
    send(client, { type: "chat", chat: sessions.current.state });
    send(client, { type: "sessions", sessions: sessions.list });
    void sessions.current.loadModels();
    void sessions.refresh();
    readState(current).then((state) => send(client, { type: "state", state }), reportError);
  });

  try {
    port = await listen(server, options.port);
  } catch (error) {
    clearInterval(sessionsTimer);
    await closeWorkspace(current);
    throw error;
  }
  void current.host.loadAll(options.pluginsDir).catch(reportError);

  let closing: Promise<void> | undefined;
  function close() {
    if (closing) return closing;
    clearTimeout(disconnectTimer);
    clearInterval(sessionsTimer);
    sessions.stopAll();
    clearTimeout(scheduledSessions);
    clearTimeout(scheduledChat);
    clearTimeout(scheduled);
    for (const client of sockets.clients) client.terminate();
    closing = Promise.all([closeWorkspace(current), server.close(), ...agents.map((agent) => agent.close?.())])
      .then(() => undefined);
    return closing;
  }

  return { url: `http://127.0.0.1:${port}/#token=${token}`, port, token, close };
}

function reportError(error: unknown) {
  console.error(`[erro] ${error instanceof Error ? error.message : String(error)}`);
}
