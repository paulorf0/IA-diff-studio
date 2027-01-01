import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createCodeNavigation, type CodeMatch } from "../src/code-navigation.ts";
import { GitRepo } from "../src/git.ts";

test("mostra o código da definição, das referências e das chamadas, também entre pacotes", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "studio-codigo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  };
  write(".gitignore", "node_modules\n");
  write("lib/package.json", `{ "name": "lib", "type": "module", "exports": "./soma.ts" }`);
  write("lib/soma.ts", "const dobro = (n: number) => n * 2;\nexport function soma(a: number, b: number) {\n  return dobro(a) + b;\n}\n");
  write("app/uso.ts", `import { soma } from "lib";\nexport function total() {\n  return soma(1, 2);\n}\nexport const lista = [soma];\n`);
  mkdirSync(path.join(dir, "node_modules"));
  symlinkSync(path.join(dir, "lib"), path.join(dir, "node_modules/lib"), "junction");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "base");
  write("app/uso.ts", `import { soma } from "lib";\nexport const lista = [soma];\n`);

  const navigation = createCodeNavigation(await GitRepo.open(dir));
  const places = (matches: CodeMatch[]) => matches.map(({ path: file, line }) => `${file}:${line}`);
  const at = { path: "lib/soma.ts", line: 2, column: 17 };

  const before = await navigation.query({ ...at, version: "head" });
  assert.deepEqual(places(before.definition), ["lib/soma.ts:2"]);
  assert.deepEqual(places(before.references), ["app/uso.ts:1", "app/uso.ts:3", "app/uso.ts:5", "lib/soma.ts:2"]);
  assert.deepEqual(before.callers, [{
    path: "app/uso.ts", line: 3, column: 10,
    text: { before: "return ", name: "soma", after: "(1, 2);" },
    within: { name: "total", line: 2, column: 17 },
  }]);
  assert.deepEqual(places(before.calls), ["lib/soma.ts:1"]);

  const now = await navigation.query({ ...at, version: "worktree" });
  assert.deepEqual(places(now.callers), []);
  assert.deepEqual(places(now.references), ["app/uso.ts:1", "app/uso.ts:2", "lib/soma.ts:2"]);
});
