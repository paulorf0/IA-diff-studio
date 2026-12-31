import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, copyFile, lstat, mkdir, readdir, readlink, rm, symlink } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { mapLimited } from "./concurrency.ts";
import { runGit } from "./git.ts";
import { readIndex, writeIndex, type IndexEntries } from "./git-index.ts";

const MAX_KEPT = 20;
const MAX_PARALLEL = 32;

type SavedFile = { type: "file"; copy: string; mode: number } | { type: "link"; to: string } | null;
/** `files` fica vazio quando só o stage muda. */
type Saved = { index: IndexEntries; files: Map<string, SavedFile> };
type Discard = { dir: string; before: Saved; after: Map<string, string> };

/** Guarda uma cópia do que cada recusa muda, dentro da pasta `.git`, para poder desfazer. */
export class Discards {
  readonly #root: string;
  readonly #kept = new Map<string, Discard>();

  constructor(root: string) {
    this.#root = root;
  }

  /** `action` só pode mudar `paths`. Se ela falhar, tudo volta ao que era. Devolve o id para `undo`. */
  async run(paths: string[], { worktree }: { worktree: boolean }, action: () => Promise<void>): Promise<string> {
    const unique = [...new Set(paths)];
    const parent = path.resolve(this.#root, (await runGit(this.#root, ["rev-parse", "--git-path", "studio-recusas"])).toString("utf8").trim());
    const id = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const dir = path.join(parent, id);
    await mkdir(dir, { recursive: true });
    const before = await this.#save(unique, worktree, dir);
    try {
      await action();
    } catch (error) {
      await this.#restore(before);
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
    this.#kept.set(id, { dir, before, after: await this.#fingerprints(unique, worktree) });
    const old = (await readdir(parent)).sort().slice(0, -MAX_KEPT);
    for (const name of old) {
      this.#kept.delete(name);
      await rm(path.join(parent, name), { recursive: true, force: true });
    }
    return id;
  }

  async undo(id: string): Promise<void> {
    const discard = this.#kept.get(id);
    if (!discard) throw new Error("esta recusa não pode mais ser desfeita");
    const { dir, before, after } = discard;
    const now = await this.#fingerprints([...after.keys()], before.files.size > 0);
    const changed = [...after].find(([filePath, fingerprint]) => now.get(filePath) !== fingerprint);
    if (changed) throw new Error(`"${changed[0]}" mudou depois da recusa; desfazer apagaria essa mudança`);
    await this.#restore(before);
    this.#kept.delete(id);
    await rm(dir, { recursive: true, force: true });
  }

  async #save(paths: string[], worktree: boolean, dir: string): Promise<Saved> {
    const index = await readIndex(this.#root, paths);
    if (!worktree) return { index, files: new Map() };
    const files = await mapLimited(paths, MAX_PARALLEL, async (filePath): Promise<[string, SavedFile]> => {
      const full = path.join(this.#root, filePath);
      const info = await lstat(full).catch(() => null);
      if (!info) return [filePath, null];
      if (info.isSymbolicLink()) return [filePath, { type: "link", to: await readlink(full) }];
      const copy = path.join(dir, String(paths.indexOf(filePath)));
      await copyFile(full, copy);
      return [filePath, { type: "file", copy, mode: info.mode }];
    });
    return { index, files: new Map(files) };
  }

  async #restore({ index, files }: Saved): Promise<void> {
    await mapLimited([...files], MAX_PARALLEL, async ([filePath, file]) => {
      const full = path.join(this.#root, filePath);
      await rm(full, { force: true });
      if (!file) return;
      await mkdir(path.dirname(full), { recursive: true });
      if (file.type === "link") return symlink(file.to, full);
      await copyFile(file.copy, full);
      await chmod(full, file.mode);
    });
    await writeIndex(this.#root, index);
  }

  /** Muda se o stage ou o conteúdo em disco mudar. */
  async #fingerprints(paths: string[], worktree: boolean): Promise<Map<string, string>> {
    const index = await readIndex(this.#root, paths);
    const contents = await mapLimited(paths, MAX_PARALLEL, async (filePath) => (worktree ? hashFile(path.join(this.#root, filePath)) : ""));
    return new Map(paths.map((filePath, i) => [filePath, `${index.get(filePath)!.join("\n")}\n${contents[i]}`]));
  }
}

/** Uma pasta ou um arquivo ausente também têm um valor próprio. */
export async function hashFile(full: string): Promise<string> {
  const info = await lstat(full).catch(() => null);
  if (!info) return "ausente";
  if (info.isSymbolicLink()) return `link ${await readlink(full)}`;
  if (!info.isFile()) return "pasta";
  const hash = createHash("sha1");
  await pipeline(createReadStream(full), hash);
  return hash.digest("hex");
}
