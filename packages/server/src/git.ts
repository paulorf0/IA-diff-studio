import { execFile } from "node:child_process";
import { lstat, readFile, readlink } from "node:fs/promises";
import path from "node:path";
import type { Diff, DiffFile, DiffTarget, FileStatus, FileVersions, GitApi } from "@studio/plugin-api";

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

type Content = { text: string } | { omitted: NonNullable<FileVersions["omitted"]> } | null;

export type RepoInfo = { root: string; name: string; branch: string };

function runGit(cwd: string, args: string[], maxBuffer = MAX_OUTPUT_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile("git", args, {
      cwd,
      encoding: "buffer",
      maxBuffer,
      windowsHide: true,
      // Sem isto, ler o status disputaria o lock do índice com outros comandos git.
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
    }, (error, stdout, stderr) => {
      if (!error) resolve(stdout);
      else if (error.code === "ENOENT") reject(new Error("git não encontrado; instale-o e tente de novo"));
      else reject(Object.assign(new Error(stderr.toString().trim() || error.message), { code: error.code }));
    });
    child.stdin?.end();
  });
}

const splitNul = (output: Buffer) => output.toString("utf8").split("\0").slice(0, -1);

const isBinary = (content: Buffer) => content.subarray(0, 8000).includes(0);

function toContent(buffer: Buffer): Content {
  if (isBinary(buffer)) return { omitted: "binary" };
  return { text: buffer.toString("utf8").replaceAll("\r\n", "\n") };
}

function countLines(text: string): number {
  if (text === "") return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

async function mapLimited<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]!);
    }
  }));
  return results;
}

const statuses: Record<string, FileStatus> = { A: "added", C: "added", D: "deleted", R: "renamed" };

/** Lê a saída de `git diff --raw --numstat -z`: primeiro os status, depois as contagens. */
export function parseDiff(tokens: string[]): DiffFile[] {
  const files = new Map<string, DiffFile>();
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.startsWith(":")) {
      const letter = token.split(" ")[4]![0]!;
      const hasTwoPaths = letter === "R" || letter === "C";
      const oldPath = hasTwoPaths ? tokens[++i]! : null;
      const filePath = tokens[++i]!;
      files.set(filePath, {
        path: filePath,
        oldPath: letter === "R" ? oldPath : null,
        status: statuses[letter] ?? "modified",
        additions: 0,
        deletions: 0,
      });
    } else {
      const [added, deleted, ...rest] = token.split("\t");
      let filePath = rest.join("\t");
      if (filePath === "") {
        i += 2;
        filePath = tokens[i]!;
      }
      const file = files.get(filePath);
      if (!file) continue;
      file.additions = added === "-" ? null : Number(added);
      file.deletions = deleted === "-" ? null : Number(deleted);
    }
  }
  return [...files.values()];
}

/** Caminhos citados por `git status --porcelain=v2 -z`. */
function statusPaths(tokens: string[]): string[] {
  const paths: string[] = [];
  const fieldsBeforePath: Record<string, number> = { "1": 8, "2": 9, u: 10, "?": 1 };
  for (let i = 0; i < tokens.length; i++) {
    const fields = tokens[i]!.split(" ");
    const skip = fieldsBeforePath[fields[0]!];
    if (skip === undefined) continue;
    paths.push(fields.slice(skip).join(" "));
    if (fields[0] === "2") i++;
  }
  return paths;
}

export class GitRepo implements GitApi {
  readonly root: string;

  private constructor(root: string) {
    this.root = root;
  }

  static async open(dir: string): Promise<GitRepo> {
    let output: Buffer;
    try {
      output = await runGit(dir, ["rev-parse", "--show-toplevel"]);
    } catch (error) {
      if (!(error as Error).message.includes("not a git repository")) throw error;
      throw new Error(`"${dir}" não é um repositório git`, { cause: error });
    }
    return new GitRepo(path.resolve(output.toString("utf8").replace(/\r?\n$/, "")));
  }

  async info(): Promise<RepoInfo> {
    const branch = await this.#git(["symbolic-ref", "--short", "-q", "HEAD"])
      .catch(() => this.#git(["rev-parse", "--short", "HEAD"]));
    return { root: this.root, name: path.basename(this.root), branch: branch.toString("utf8").trim() };
  }

  async diff({ target }: { target: DiffTarget }): Promise<Diff> {
    const range = target === "unstaged" ? [] : target === "staged" ? ["--cached", await this.#base()] : [await this.#base()];
    const [tracked, untracked] = await Promise.all([
      this.#git(["diff", "--raw", "--numstat", "-z", "-M", "--no-ext-diff", "--no-textconv", ...range, "--"]),
      target === "staged" ? [] : this.#untracked(),
    ]);
    const files = new Map(parseDiff(splitNul(tracked)).map((file) => [file.path, file]));
    for (const file of untracked) if (!files.has(file.path)) files.set(file.path, file);
    return { target, files: [...files.values()].sort((a, b) => (a.path < b.path ? -1 : 1)) };
  }

  async file({ target, path: filePath }: { target: DiffTarget; path: string }): Promise<FileVersions> {
    const { files } = await this.diff({ target });
    const file = files.find((item) => item.path === filePath);
    if (!file) throw new Error(`"${filePath}" não está no diff`);

    const oldPath = file.oldPath ?? file.path;
    const [original, modified] = await Promise.all([
      file.status === "added" ? null
        : this.#blob(target === "unstaged" ? `:${oldPath}` : `${await this.#base()}:${oldPath}`),
      file.status === "deleted" ? null
        : target === "staged" ? this.#blob(`:${file.path}`) : this.#worktreeFile(file.path),
    ]);
    for (const content of [original, modified]) {
      if (content && "omitted" in content) return { original: null, modified: null, omitted: content.omitted };
    }
    const text = (content: Content) => (content && "text" in content ? content.text : null);
    return { original: text(original), modified: text(modified), omitted: null };
  }

  /** Muda sempre que o diff puder ter mudado: commit, stage ou conteúdo dos arquivos alterados. */
  async fingerprint(): Promise<string> {
    const output = await this.#git(["status", "--porcelain=v2", "--branch", "--untracked-files=all", "-z"]);
    const stats = await mapLimited(statusPaths(splitNul(output)), 32, async (file) => {
      const info = await lstat(path.join(this.root, file), { bigint: true }).catch(() => null);
      return info ? `${info.mtimeNs}:${info.size}` : "-";
    });
    return `${output.toString("utf8")}\n${stats.join(",")}`;
  }

  #git(args: string[], maxBuffer?: number): Promise<Buffer> {
    return runGit(this.root, args, maxBuffer);
  }

  /** HEAD, ou a árvore vazia quando ainda não há commits. */
  async #base(): Promise<string> {
    const head = await this.#git(["rev-parse", "-q", "--verify", "HEAD"]).catch(() => null)
      ?? await this.#git(["hash-object", "-t", "tree", "--stdin"]);
    return head.toString("utf8").trim();
  }

  async #untracked(): Promise<DiffFile[]> {
    const paths = splitNul(await this.#git(["ls-files", "--others", "--exclude-standard", "-z"]));
    return mapLimited(paths, 32, async (filePath) => {
      const content = await this.#worktreeFile(filePath);
      const additions = content && "text" in content ? countLines(content.text) : null;
      return { path: filePath, oldPath: null, status: "added", additions, deletions: additions === null ? null : 0 };
    });
  }

  async #blob(spec: string): Promise<Content> {
    try {
      return toContent(await this.#git(["cat-file", "blob", spec], MAX_FILE_BYTES));
    } catch (error) {
      if ((error as { code?: unknown }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return { omitted: "too-large" };
      // Submódulos apontam para um commit de outro repositório, não para um blob.
      if (/bad file|Not a valid object/i.test((error as Error).message)) return { omitted: "submodule" };
      throw error;
    }
  }

  async #worktreeFile(filePath: string): Promise<Content> {
    const full = path.join(this.root, filePath);
    const info = await lstat(full).catch(() => null);
    if (!info) return null;
    if (info.isSymbolicLink()) return { text: await readlink(full) };
    if (info.isDirectory()) return { omitted: "submodule" };
    if (info.size > MAX_FILE_BYTES) return { omitted: "too-large" };
    return toContent(await readFile(full));
  }
}
