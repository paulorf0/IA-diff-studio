import { runGit, splitNul } from "./git.ts";

/** Entradas do stage de um caminho, como em `git ls-files --stage`. Há mais de uma durante um conflito. */
export type IndexEntries = Map<string, string[]>;

export async function readIndex(root: string, paths: string[]): Promise<IndexEntries> {
  const entries: IndexEntries = new Map(paths.map((filePath) => [filePath, []]));
  for (const entry of splitNul(await runGit(root, ["ls-files", "--stage", "-z"]))) {
    entries.get(entry.slice(entry.indexOf("\t") + 1))?.push(entry);
  }
  return entries;
}

/** Deixa os caminhos de `entries` no stage exatamente como estão nelas. */
export async function writeIndex(root: string, entries: IndexEntries, env: NodeJS.ProcessEnv = {}): Promise<void> {
  const lines = (items: string[]) => items.map((item) => `${item}\0`).join("");
  await runGit(root, ["update-index", "--force-remove", "-z", "--stdin"], { env, input: lines([...entries.keys()]) });
  await runGit(root, ["update-index", "-z", "--index-info"], { env, input: lines([...entries.values()].flat()) });
}
