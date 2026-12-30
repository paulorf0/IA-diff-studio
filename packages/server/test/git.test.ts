import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { GitRepo } from "../src/git.ts";
import { watchRepo } from "../src/watcher.ts";

async function createRepo(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "studio-git-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const git = (...args: string[]) => execFileSync("git", [
    "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args,
  ], { cwd: dir, encoding: "utf8", stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  const write = async (name: string, content: string | Buffer) => {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), content);
  };
  return { dir, git, write, repo: await GitRepo.open(dir) };
}

const lines = (n: number) => Array.from({ length: n }, (_, i) => `linha ${i}\n`).join("");

test("separa working, staged e unstaged", async (t) => {
  const { git, write, repo } = await createRepo(t);
  await write("a.txt", "1\n");
  git("add", "."); git("commit", "-qm", "x");
  await write("a.txt", "1\n2\n"); git("add", ".");
  await write("a.txt", "1\n2\n3\n");
  await write("novo.txt", "x\ny");

  const summary = async (target: "working" | "staged" | "unstaged") =>
    (await repo.diff({ target })).files.map((f) => [f.path, f.status, f.additions, f.deletions]);
  assert.deepEqual(await summary("working"), [["a.txt", "modified", 2, 0], ["novo.txt", "added", 2, 0]]);
  assert.deepEqual(await summary("staged"), [["a.txt", "modified", 1, 0]]);
  assert.deepEqual(await summary("unstaged"), [["a.txt", "modified", 1, 0], ["novo.txt", "added", 2, 0]]);

  const file = (target: "working" | "staged" | "unstaged") => repo.file({ target, path: "a.txt" });
  assert.deepEqual(await file("working"), { original: "1\n", modified: "1\n2\n3\n", omitted: null });
  assert.deepEqual(await file("staged"), { original: "1\n", modified: "1\n2\n", omitted: null });
  assert.deepEqual(await file("unstaged"), { original: "1\n2\n", modified: "1\n2\n3\n", omitted: null });
});

test("renomeados, apagados, binários, grandes e nomes incomuns", async (t) => {
  const { dir, git, write, repo } = await createRepo(t);
  await write("velho.txt", lines(20));
  await write("apagado.txt", "tchau\n");
  await write("img.bin", Buffer.from([0, 1, 2]));
  await write("grande.txt", "a\n");
  await write(".gitignore", "ignorado/\n");
  git("add", "."); git("commit", "-qm", "x");
  await rename(path.join(dir, "velho.txt"), path.join(dir, "novo nome ção.txt"));
  await rm(path.join(dir, "apagado.txt"));
  await write("img.bin", Buffer.from([0, 9]));
  await write("grande.txt", "b".repeat(3 * 1024 * 1024));
  await write("ignorado/x.txt", "x");
  git("add", "-A");

  const { files } = await repo.diff({ target: "working" });
  const byPath = Object.fromEntries(files.map((f) => [f.path, f]));
  assert.deepEqual(Object.keys(byPath), ["apagado.txt", "grande.txt", "img.bin", "novo nome ção.txt"]);
  assert.deepEqual(byPath["novo nome ção.txt"],
    { path: "novo nome ção.txt", oldPath: "velho.txt", status: "renamed", additions: 0, deletions: 0 });
  assert.equal(byPath["img.bin"]!.additions, null);

  const file = (name: string) => repo.file({ target: "working", path: name });
  assert.equal((await file("novo nome ção.txt")).original, lines(20));
  assert.deepEqual(await file("apagado.txt"), { original: "tchau\n", modified: null, omitted: null });
  assert.equal((await file("img.bin")).omitted, "binary");
  assert.equal((await file("grande.txt")).omitted, "too-large");
});

test("repositório sem commits e quebras de linha do Windows", async (t) => {
  const { git, write, repo } = await createRepo(t);
  await write("a.txt", "1\r\n2\r\n");
  git("add", ".");
  assert.deepEqual((await repo.diff({ target: "working" })).files.map((f) => [f.path, f.status]), [["a.txt", "added"]]);
  assert.equal((await repo.file({ target: "staged", path: "a.txt" })).modified, "1\n2\n");
  assert.equal((await repo.info()).branch, "main");
});

test("não lê arquivos fora do diff", async (t) => {
  const { write, repo } = await createRepo(t);
  await write("a.txt", "1\n");
  for (const name of ["../fora.txt", ".git/config", "C:/Windows/win.ini"]) {
    await assert.rejects(repo.file({ target: "working", path: name }), /não está no diff/);
  }
});

test("pasta sem git gera erro claro", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "studio-nogit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await assert.rejects(GitRepo.open(dir), /não é um repositório git/);
});

test("percebe edições, stage e commits, e fica quieto sem mudanças", async (t) => {
  const { git, write, repo } = await createRepo(t);
  await write("a.txt", "1\n");
  git("add", "."); git("commit", "-qm", "x");
  let changes = 0;
  const watcher = watchRepo({ fingerprint: () => repo.fingerprint(), onChange: () => changes++, intervalMs: 20 });
  t.after(() => watcher.stop());
  const changed = async (action: () => unknown) => {
    const before = changes;
    await action();
    for (let i = 0; i < 100 && changes === before; i++) await sleep(50);
    return changes > before;
  };
  await sleep(800);
  assert.equal(changes, 0);
  assert.ok(await changed(() => write("a.txt", "2\n")), "edição");
  assert.ok(await changed(() => write("a.txt", "3\n")), "nova edição no mesmo arquivo");
  assert.ok(await changed(() => git("add", ".")), "stage");
  assert.ok(await changed(() => git("commit", "-qm", "y")), "commit");
});
