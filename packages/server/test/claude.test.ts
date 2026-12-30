import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { ClaudeService, type Query } from "../src/claude.ts";
import type { ModelOption } from "../src/protocol.ts";

const model = (id: string, efforts: ModelOption["efforts"] = []): ModelOption => ({ id, name: id, description: "", efforts });
const models = { subscription: [model("default", ["low", "high"]), model("grande", ["low", "high"]), model("simples")], api: [model("default")] };

type Script = (input: { prompt: string; options: Options }) => AsyncGenerator<object>;

const init = { type: "system", subtype: "init", session_id: "s1" };
const result = { type: "result", subtype: "success", is_error: false, result: "fim", total_cost_usd: 0.5 };
const assistant = (...content: object[]) => ({ type: "assistant", parent_tool_use_id: null, message: { content } });
const event = (data: object) => ({ type: "stream_event", parent_tool_use_id: null, event: data });

async function create(t: TestContext, script: Script) {
  const cwd = await mkdtemp(path.join(tmpdir(), "studio-claude-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const claude = new ClaudeService({
    cwd, apiKey: "chave", listModels: async ({ env }) => (env!.ANTHROPIC_API_KEY ? models.api : models.subscription), onChange: () => {}, query: script as unknown as Query & (() => AsyncIterable<SDKMessage>),
  });
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++) await sleep(10);
    assert.ok(check(), "condição não atingida");
  };
  return { claude, cwd, until };
}

test("junta o texto parcial, soma o custo e continua a mesma conversa", async (t) => {
  const seen: [string, string | undefined][] = [];
  const { claude, until } = await create(t, async function* ({ prompt, options }) {
    seen.push([prompt, options.resume]);
    yield init;
    yield event({ type: "content_block_start", content_block: { type: "text", text: "" } });
    yield event({ type: "content_block_delta", delta: { type: "text_delta", text: "Ol" } });
    yield event({ type: "content_block_delta", delta: { type: "text_delta", text: "á" } });
    yield assistant({ type: "text", text: "Olá" });
    yield assistant({ type: "tool_use", name: "Read", input: { file_path: "a.ts" } });
    yield result;
  });
  claude.configure({ auth: "api" });
  claude.send("um");
  claude.send("dois");
  assert.equal(claude.state.queue.length, 1);
  await until(() => !claude.state.running);
  assert.deepEqual(seen, [["um", undefined], ["dois", "s1"]]);
  assert.deepEqual(claude.state.items.slice(0, 3), [
    { type: "user", text: "um" }, { type: "assistant", text: "Olá" }, { type: "tool", name: "Read", detail: "a.ts" },
  ]);
  assert.equal(claude.state.costUsd, 1);
  claude.reset();
  claude.send("três");
  await until(() => !claude.state.running);
  assert.deepEqual(seen[2], ["três", undefined]);
});

test("mostra a mudança antes de aprovar e não altera o arquivo", async (t) => {
  const answers: unknown[] = [];
  const { claude, cwd, until } = await create(t, async function* ({ options }) {
    const file_path = path.join(cwd, "a.txt");
    const ask = (tool: string, input: Record<string, unknown>) =>
      options.canUseTool!(tool, input, { signal: options.abortController!.signal } as never);
    answers.push(await ask("Edit", { file_path, old_string: "b", new_string: "$&x" }));
    answers.push(await ask("Bash", { command: "ls" }));
    yield result;
  });
  await writeFile(path.join(cwd, "a.txt"), "a\r\nb\r\n");
  claude.send("mude");
  await until(() => claude.state.approvals.length === 1);
  const [edit] = claude.state.approvals;
  assert.deepEqual(edit!.preview, { path: "a.txt", original: "a\nb\n", modified: "a\n$&x\n" });
  assert.equal(await readFile(path.join(cwd, "a.txt"), "utf8"), "a\r\nb\r\n");
  claude.answer(edit!.id, true);
  assert.throws(() => claude.answer(edit!.id, true), /não está mais aberto/);

  await until(() => claude.state.approvals[0]?.tool === "Bash");
  assert.deepEqual([claude.state.approvals[0]!.detail, claude.state.approvals[0]!.preview], ["ls", null]);
  claude.answer(claude.state.approvals[0]!.id, false);
  await until(() => !claude.state.running);
  assert.deepEqual(answers.map((answer) => (answer as { behavior: string }).behavior), ["allow", "deny"]);
});

test("parar cancela a aprovação pendente e a fila", async (t) => {
  let answer: { behavior: string } | null = null;
  const { claude, until } = await create(t, async function* ({ options }) {
    answer = await options.canUseTool!("Bash", { command: "x" }, { signal: options.abortController!.signal } as never);
    yield result;
  });
  claude.send("um");
  claude.send("dois");
  await until(() => claude.state.approvals.length === 1);
  claude.stop();
  await until(() => !claude.state.running);
  assert.equal((answer as { behavior: string } | null)?.behavior, "deny");
  assert.deepEqual([claude.state.approvals.length, claude.state.queue.length, claude.state.items.length], [0, 0, 1]);
});

test("falhas aparecem na conversa e a pergunta de plugin roda sem ferramentas", async (t) => {
  let options: Options | undefined;
  const { claude, until } = await create(t, async function* (input) {
    if (input.prompt === "falhe") throw new Error("sem rede");
    options = input.options;
    yield { ...result, is_error: input.prompt === "erro", result: "resposta" };
  });
  claude.send("falhe");
  await until(() => !claude.state.running);
  assert.deepEqual(claude.state.items.at(-1), { type: "error", text: "sem rede" });
  assert.equal(await claude.ask({ prompt: "oi" }), "resposta");
  assert.deepEqual([options!.tools, options!.settingSources, options!.persistSession], [[], [], false]);
  await assert.rejects(claude.ask({ prompt: "erro" }), /resposta/);
});

test("sem login, explica o que fazer", async (t) => {
  const { claude, until } = await create(t, async function* () {
    yield init;
    yield { ...assistant({ type: "text", text: "Not logged in" }), error: "authentication_failed" };
    yield { ...result, is_error: true, result: "Not logged in" };
  });
  claude.send("oi");
  await until(() => !claude.state.running);
  assert.deepEqual(claude.state.items.at(-1), { type: "login" });
  assert.equal(claude.state.items.length, 2);
  await assert.rejects(claude.ask({ prompt: "oi" }), /claude auth login/);
});

test("só usa e só soma a chave de API quando ela é escolhida", async (t) => {
  const keys: (string | undefined)[] = [];
  const { claude } = await create(t, async function* ({ options }) {
    keys.push(options.env!.ANTHROPIC_API_KEY);
    yield result;
  });
  const before = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "do-ambiente";
  t.after(() => {
    if (before === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = before;
  });
  await claude.ask({ prompt: "um" });
  assert.equal(claude.state.costUsd, 0);
  claude.configure({ auth: "api" });
  await claude.ask({ prompt: "dois" });
  assert.equal(claude.state.costUsd, 0.5);
  assert.deepEqual(keys, [undefined, "chave"]);

  const semChave = new ClaudeService({ cwd: ".", onChange: () => {} });
  assert.throws(() => semChave.configure({ auth: "api" }), /ANTHROPIC_API_KEY/);
});

test("escolhe modelo e esforço, e volta ao padrão quando não são aceitos", async (t) => {
  const used: unknown[] = [];
  const { claude, until } = await create(t, async function* ({ options }) {
    used.push([options.model, options.effort]);
    yield result;
  });
  const chosen = () => [claude.state.model, claude.state.effort];
  await claude.loadModels();
  await claude.ask({ prompt: "x" });
  claude.configure({ model: "grande" });
  claude.configure({ effort: "high" });
  claude.send("x");
  await until(() => !claude.state.running);
  assert.deepEqual(used, [["default", undefined], ["grande", "high"]]);

  assert.throws(() => claude.configure({ model: "nada" }), /não está disponível/);
  claude.configure({ model: "simples" });
  assert.deepEqual(chosen(), ["simples", null]);

  claude.configure({ auth: "api" });
  await until(() => claude.state.models.length === 1);
  assert.deepEqual(chosen(), ["default", null]);
});
