import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { startApp } from "../src/app.ts";
import { WS_PROTOCOL, type AppState, type ServerMessage } from "../src/protocol.ts";

async function start(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "studio-app-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  await writeFile(path.join(dir, "index.html"), "<p>oi</p>");
  const app = await startApp({
    repoDir: dir,
    pluginsDir: fileURLToPath(new URL("../../../plugins", import.meta.url)),
    webDir: dir,
    port: 0,
    pollMs: 50,
    claude: { listModels: async () => [] },
  });
  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return { app, dir };
}

function connect(port: number, { token = "", origin = `http://127.0.0.1:${port}`, host = `127.0.0.1:${port}` }) {
  return new WebSocket(`ws://127.0.0.1:${port}`, [WS_PROTOCOL, token], { headers: { origin, host } });
}

const opens = (socket: WebSocket) => new Promise<boolean>((resolve) => {
  socket.on("open", () => { socket.close(); resolve(true); });
  socket.on("error", () => resolve(false));
});

function waitFor<T>(socket: WebSocket, pick: (message: ServerMessage) => T | undefined): Promise<T> {
  return new Promise((resolve) => {
    const listener = (data: unknown) => {
      const found = pick(JSON.parse(String(data)) as ServerMessage);
      if (found === undefined) return;
      socket.off("message", listener);
      resolve(found);
    };
    socket.on("message", listener);
  });
}

const diffFiles = (state: AppState) => {
  const view = state.panels.find((panel) => panel.id === "diff.mudancas")?.view;
  return view?.type === "diff" ? view.diff.files.map((file) => file.path) : [];
};

test("só aceita conexões da própria página, com o token", async (t) => {
  const { app: { port, token } } = await start(t);
  assert.equal(await opens(connect(port, { token })), true);
  assert.equal(await opens(connect(port, { token: "x".repeat(token.length) })), false);
  assert.equal(await opens(connect(port, { token: "curto" })), false);
  assert.equal(await opens(connect(port, { token, origin: "https://site.example" })), false);
  assert.equal(await opens(connect(port, { token, host: `site.example:${port}` })), false);

  const status = (host: string) => new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port, headers: { host } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on("error", reject).end();
  });
  assert.equal(await status(`localhost:${port}`), 200);
  assert.equal(await status(`site.example:${port}`), 403);
});

test("envia o diff, atualiza ao vivo e responde pedidos", async (t) => {
  const { app: { port, token }, dir } = await start(t);
  const socket = connect(port, { token });
  t.after(() => socket.terminate());
  const has = (name: string) => waitFor(socket, (message) =>
    message.type === "state" && diffFiles(message.state).includes(name) ? message.state : undefined);

  const state = await has("index.html");
  assert.deepEqual(state.plugins.map((plugin) => plugin.status), state.plugins.map(() => "active"));

  const updated = has("novo.txt");
  await new Promise((resolve) => setTimeout(resolve, 400));
  await writeFile(path.join(dir, "novo.txt"), "1\n");
  await updated;

  const ask = (id: number, method: string, params: object) => {
    const response = waitFor(socket, (message) => (message.type === "response" && message.id === id ? message : undefined));
    socket.send(JSON.stringify({ id, method, params }));
    return response;
  };
  assert.deepEqual(await ask(1, "git.file", { target: "working", path: "novo.txt" }),
    { type: "response", id: 1, ok: true, value: { original: null, modified: "1\n", omitted: null } });
  assert.equal((await ask(2, "command", { id: "diff.staged", args: null })).ok, true);
  assert.equal((await ask(3, "git.file", { target: "working", path: "../x" })).ok, false);

  const closed = new Promise((resolve) => socket.on("close", resolve));
  socket.send("lixo");
  assert.equal(await closed, 1008);
});
