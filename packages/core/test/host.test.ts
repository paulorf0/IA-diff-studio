import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { PluginHost } from "@studio/core";
import type { DiffFile, GitApi } from "@studio/plugin-api";

const file = (name: string, additions: number): DiffFile =>
  ({ path: name, oldPath: null, status: "modified", additions, deletions: 0 });

function fakeGit(files: DiffFile[] = []): GitApi {
  return {
    diff: async ({ target }) => ({ target, files }),
    file: async () => ({ original: "a", modified: "b", omitted: null }),
  };
}

const claude = { ask: async ({ prompt }: { prompt: string }) => `eco: ${prompt}` };

type Fixture = { manifest?: object | string; code?: string };

async function start(t: TestContext, plugins: Record<string, Fixture>, timeoutMs = 2000) {
  const dir = await mkdtemp(path.join(tmpdir(), "studio-"));
  for (const [id, { manifest = {}, code = "export default { activate() {} }" }] of Object.entries(plugins)) {
    await mkdir(path.join(dir, id));
    const json = typeof manifest === "string" ? manifest : JSON.stringify({
      id, name: id, version: "1.0.0", apiVersion: 1, runtime: "node", main: "main.mjs", permissions: [], ...manifest,
    });
    await writeFile(path.join(dir, id, "plugin.json"), json);
    await writeFile(path.join(dir, id, "main.mjs"), code);
  }
  const host = new PluginHost({ services: { git: fakeGit(), claude }, timeoutMs });
  t.after(async () => {
    await host.stop();
    await rm(dir, { recursive: true, force: true });
  });
  await host.loadAll(dir);
  return { host, info: (id: string) => host.plugins.find((plugin) => plugin.id === id)! };
}

test("o plugin diff mostra o diff e se atualiza", async (t) => {
  const files = [file("a.ts", 1)];
  const host = new PluginHost({ services: { git: fakeGit(files), claude } });
  t.after(() => host.stop());
  await host.loadAll(fileURLToPath(new URL("../../../plugins", import.meta.url)));

  assert.deepEqual(host.plugins.find((plugin) => plugin.id === "diff"),
    { id: "diff", name: "Diff", status: "active", error: null });
  const diff = () => {
    const view = host.panels.find((panel) => panel.id === "diff.mudancas")?.view;
    return view?.type === "diff" ? view.diff : null;
  };
  assert.deepEqual(diff(), { target: "working", files: [file("a.ts", 1)] });

  files.push(file("b.ts", 2));
  await host.execute("diff.staged");
  assert.equal(diff()?.target, "staged");
  assert.equal(diff()?.files.length, 2);

  files.push(file("c.ts", 3));
  host.emit("repo:changed", { root: "/repo" });
  await sleep(50);
  assert.equal(diff()?.files.length, 3);
});

test("manifestos inválidos dizem o que corrigir e não afetam os outros", async (t) => {
  const { info } = await start(t, {
    bom: {},
    quebrado: { manifest: "{ nada" },
    python: { manifest: { runtime: "python" } },
    antigo: { manifest: { apiVersion: 99 } },
    trocado: { manifest: { id: "outro" } },
    fuga: { manifest: { main: "../bom/main.mjs" } },
    permissao: { manifest: { permissions: ["tudo"] } },
  });
  assert.equal(info("bom").status, "active");
  const expected = {
    quebrado: /não é um JSON válido/, python: /"runtime"/, antigo: /versão 1 da API/,
    trocado: /a pasta é "trocado"/, fuga: /fora da pasta/, permissao: /"permissions\.0"/,
  };
  for (const [id, pattern] of Object.entries(expected)) {
    assert.equal(info(id).status, "error", id);
    assert.match(info(id).error!, pattern);
  }
});

test("erro no activate remove o que foi registrado e chama deactivate", async (t) => {
  const { host, info } = await start(t, {
    falha: {
      code: `export default {
        async activate(ctx) {
          await ctx.commands.register({ id: "x", title: "X" }, () => {});
          await ctx.panels.register({ id: "p", title: "P" });
          throw new Error("quebrou");
        },
        deactivate() { globalThis.falhaDesativada = true; },
      }`,
    },
    vazio: { code: "export default {}" },
  });
  assert.deepEqual(info("falha"), { id: "falha", name: "falha", status: "error", error: "quebrou" });
  assert.deepEqual([host.commands, host.panels], [[], []]);
  assert.equal((globalThis as Record<string, unknown>).falhaDesativada, true);
  assert.match(info("vazio").error!, /export default definePlugin/);
});

test("activate que não termina vira erro e perde o acesso ao app", async (t) => {
  const { host, info } = await start(t, {
    lento: {
      code: `export default { async activate(ctx) {
        await new Promise((r) => setTimeout(r, 300));
        await ctx.commands.register({ id: "tarde", title: "Tarde" }, () => {});
      } }`,
    },
  }, 100);
  assert.match(info("lento").error!, /não terminou em 0\.1s/);
  await sleep(350);
  assert.deepEqual(host.commands, []);
});

test("permissões e dados são conferidos", async (t) => {
  const activate = (body: string) => `export default { async activate(ctx) { ${body} } }`;
  const { info } = await start(t, {
    sem: { code: activate('await ctx.git.diff({ target: "working" })') },
    com: { manifest: { permissions: ["git:read"] }, code: activate('await ctx.git.diff({ target: "working" })') },
    alvo: { manifest: { permissions: ["git:read"] }, code: activate('await ctx.git.diff({ target: "tudo" })') },
    painel: {
      code: activate('await ctx.panels.register({ id: "p", title: "P" }); await ctx.panels.update("p", { type: "grafico" })'),
    },
    pergunta: { code: activate('await ctx.claude.ask({ prompt: "oi" })') },
    responde: {
      manifest: { permissions: ["claude:ask"] },
      code: activate('if (await ctx.claude.ask({ prompt: "oi" }) !== "eco: oi") throw new Error("resposta errada")'),
    },
    evento: { code: activate('await ctx.events.on("nada", () => {})') },
  });
  assert.match(info("sem").error!, /exige a permissão "git:read"/);
  assert.match(info("pergunta").error!, /exige a permissão "claude:ask"/);
  for (const id of ["com", "responde"]) assert.equal(info(id).status, "active", id);
  for (const id of ["alvo", "painel", "evento"]) assert.match(info(id).error!, /dados inválidos/, id);
});

test("erro em comando ou evento é registrado e o plugin continua ativo", async (t) => {
  const { host, info } = await start(t, {
    um: {
      code: `export default { async activate(ctx) {
        await ctx.commands.register({ id: "falha", title: "F" }, () => { throw new Error("ops"); });
        await ctx.commands.register({ id: "soma", title: "S" }, ({ a, b }) => a + b);
        await ctx.events.on("repo:changed", () => { throw new Error("evento ruim"); });
      } }`,
    },
    dois: {
      code: `export default { async activate(ctx) {
        await ctx.commands.register({ id: "delega", title: "D" }, () => ctx.commands.execute("um.soma", { a: 2, b: 3 }));
      } }`,
    },
  });
  await assert.rejects(host.execute("um.falha"), /ops/);
  assert.deepEqual([info("um").status, info("um").error], ["active", "ops"]);
  assert.equal(await host.execute("dois.delega"), 5);
  await assert.rejects(host.execute("um.nada"), /não existe/);
  host.emit("repo:changed", { root: "/" });
  await sleep(20);
  assert.deepEqual([info("um").status, info("um").error], ["active", "evento ruim"]);
});

test("eventos em rajada não se sobrepõem e terminam no dado mais novo", async (t) => {
  const { host } = await start(t, {
    rajada: {
      code: `const vistos = []; let ativos = 0, max = 0;
      export default { async activate(ctx) {
        await ctx.events.on("repo:changed", async ({ root }) => {
          max = Math.max(max, ++ativos);
          await new Promise((r) => setTimeout(r, 20));
          vistos.push(root); ativos--;
        });
        await ctx.commands.register({ id: "ver", title: "V" }, () => ({ vistos, max }));
      } }`,
    },
  });
  for (const root of ["1", "2", "3", "4"]) host.emit("repo:changed", { root });
  await sleep(120);
  assert.deepEqual(await host.execute("rajada.ver"), { vistos: ["1", "4"], max: 1 });
});
