import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, lstat, mkdir, readFile, readlink, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Diff, DiffFile, DiffTarget, FileStatus, FileVersions, GitApi } from "@studio/plugin-api";
import { mapLimited } from "./concurrency.ts";
import { Discards, hashFile } from "./discards.ts";
import { isTooBroad } from "./folders.ts";
import { readIndex, writeIndex } from "./git-index.ts";
import { revertChange, type Change } from "./revert-change.ts";

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
const MAX_NEW_REPO_FILES = 20_000;
const MAX_NEW_REPO_BYTES = 1024 * 1024 * 1024;
const NEW_REPO_EXCLUDES = ["node_modules/", ".venv/", ".env", ".env.*", "!.env.example"];

type Content = { text: string } | { omitted: NonNullable<FileVersions["omitted"]> } | null;

export type Project = {
  /** Relativo à pasta aberta, com "/". */
  path: string;
  /** `null` quando a pasta não tem git ou houve erro. */
  branch: string | null;
  error: string | null;
};

export type RepoInfo = {
  root: string;
  name: string;
  /** `null` quando a pasta aberta reúne vários projetos. */
  branch: string | null;
  /** Vazio quando a pasta aberta é um repositório. */
  projects: Project[];
};

export type FileContent =
  | { type: "text"; text: string }
  | { type: "omitted"; reason: NonNullable<FileVersions["omitted"]> };

export type CommitOptions = {
  /** Um dos `projects`, ou `null` quando a pasta aberta é o repositório. */
  project: string | null;
  /** "staged" comita só o stage; "working", tudo que mudou. */
  target: "working" | "staged";
  /** Só estes arquivos do diff do `target`; `null` inclui todos. */
  paths: string[] | null;
  title: string;
  message: string;
};

export interface Repo extends GitApi {
  readonly root: string;
  locateFile(path: string): Promise<{ repo: GitRepo; path: string }>;
  info(): Promise<RepoInfo>;
  /** Pasta de um dos `projects`, ou da raiz com `null` quando a pasta aberta é um repositório. */
  projectRoot(project: string | null): Promise<string>;
  /** Caminhos dos arquivos em disco, com ou sem mudanças, menos os ignorados pelo git. */
  files(): Promise<string[]>;
  /** Conteúdo atual de um arquivo de `files`. */
  read(path: string): Promise<FileContent>;
  /** Devolve o id da recusa, para `undoDiscard`. */
  discard(options: { target: DiffTarget; paths: string[] }): Promise<string>;
  discardChange(options: { target: DiffTarget; path: string; change: Change }): Promise<string>;
  /** Recusa-se a desfazer se um dos arquivos mudou depois. */
  undoDiscard(id: string): Promise<void>;
  /** Um texto por arquivo, que muda quando o diff dele muda. */
  signatures(options: { target: DiffTarget; paths: string[] }): Promise<Record<string, string>>;
  commit(options: CommitOptions): Promise<void>;
  fingerprint(): Promise<string>;
}

type GitOptions = { maxBuffer?: number; timeout?: number; env?: NodeJS.ProcessEnv; input?: string | Buffer };

export const runGit = (cwd: string, args: string[], options?: GitOptions): Promise<Buffer> =>
  runGitWithMessages(cwd, args, options).then(({ stdout }) => stdout);

/** Em `stderr` vêm os avisos do git e, em um push, a resposta do remoto. */
export function runGitWithMessages(
  cwd: string, args: string[], { maxBuffer = MAX_OUTPUT_BYTES, timeout = 0, env = {}, input }: GitOptions = {},
): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile("git", args, {
      cwd,
      encoding: "buffer",
      maxBuffer,
      timeout,
      windowsHide: true,
      // Sem isto, ler o status disputaria o lock do índice com outros comandos git.
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C", ...env },
    }, (error, stdout, stderr) => {
      if (!error) resolve({ stdout, stderr: stderr.toString() });
      else if (error.code === "ENOENT") reject(new Error("git não encontrado; instale-o e tente de novo"));
      else if (error.killed && !error.code) reject(new Error("o git demorou demais para responder"));
      else reject(Object.assign(new Error(stderr.toString().trim() || error.message), { code: error.code }));
    });
    // O git pode sair antes de ler tudo; o erro dele já chega pelo código de saída.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

export const splitNul = (output: Buffer) => output.toString("utf8").split("\0").slice(0, -1);

/** Merge, rebase, cherry-pick ou revert esperando para ser concluído. */
export async function inProgress(root: string): Promise<boolean> {
  const states = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"];
  const files = await runGit(root, ["rev-parse", ...states.flatMap((state) => ["--git-path", state])]);
  return files.toString("utf8").split("\n").some((file) => file.trim() !== "" && existsSync(path.resolve(root, file.trim())));
}

const isBinary = (content: Buffer) => content.subarray(0, 8000).includes(0);

function toContent(buffer: Buffer): Content {
  if (isBinary(buffer)) return { omitted: "binary" };
  return { text: buffer.toString("utf8").replaceAll("\r\n", "\n") };
}

/** O lado ausente, `null`, é o de um arquivo que não existia ou foi apagado. */
export function toVersions(original: Content, modified: Content): FileVersions {
  for (const content of [original, modified]) {
    if (content && "omitted" in content) return { original: null, modified: null, omitted: content.omitted };
  }
  const text = (content: Content) => (content && "text" in content ? content.text : null);
  return { original: text(original), modified: text(modified), omitted: null };
}

/** Lê um arquivo guardado no git, como `HEAD:src/a.ts`. */
export async function readBlob(root: string, spec: string): Promise<Content> {
  try {
    return toContent(await runGit(root, ["cat-file", "blob", spec], { maxBuffer: MAX_FILE_BYTES }));
  } catch (error) {
    if ((error as { code?: unknown }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return { omitted: "too-large" };
    // Submódulos apontam para um commit de outro repositório, não para um blob.
    if (/bad file|Not a valid object/i.test((error as Error).message)) return { omitted: "submodule" };
    throw error;
  }
}

function countLines(text: string): number {
  if (text === "") return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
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

/** `null` quando a pasta não está em um repositório. */
async function findRoot(dir: string): Promise<string | null> {
  const info = await lstat(dir).catch(() => null);
  if (!info) throw new Error(`a pasta "${dir}" não existe`);
  try {
    const output = await runGit(dir, ["rev-parse", "--show-toplevel"]);
    return path.resolve(output.toString("utf8").replace(/\r?\n$/, ""));
  } catch (error) {
    if ((error as Error).message.includes("not a git repository")) return null;
    throw error;
  }
}

/** Deixa os arquivos atuais em um primeiro commit, para o diff mostrar só o que mudar depois. */
async function commitCurrentFiles(dir: string): Promise<void> {
  const exclude = (lines: string[]) => appendFile(path.join(dir, ".git", "info", "exclude"), `\n${lines.join("\n")}\n`);
  await mkdir(path.join(dir, ".git", "info"), { recursive: true });
  await exclude(NEW_REPO_EXCLUDES);

  const found = splitNul(await runGit(dir, ["ls-files", "--others", "--exclude-standard", "-z"]));
  // Repositórios dentro da pasta aparecem com barra no fim e continuam separados.
  const nested = found.filter((name) => name.endsWith("/"));
  if (nested.length > 0) await exclude(nested.map((name) => `/${name.replace(/[\\*?[\]]/g, "\\$&")}`));
  const files = found.filter((name) => !name.endsWith("/"));
  const tooBig = new Error("a pasta tem arquivos demais; escolha uma pasta de projeto dentro dela");
  if (files.length > MAX_NEW_REPO_FILES) throw tooBig;
  const sizes = await mapLimited(files, 32, async (name) => (await lstat(path.join(dir, name))).size);
  if (sizes.reduce((total, size) => total + size, 0) > MAX_NEW_REPO_BYTES) throw tooBig;

  await runGit(dir, ["add", "-A"]);
  const identity = await Promise.all([["user.name", "Claude Diff Studio"], ["user.email", "studio@localhost"]].map(([key, value]) =>
    runGit(dir, ["config", "--get", key!]).then(() => [], () => ["-c", `${key}=${value}`])));
  await runGit(dir, [...identity.flat(), "commit", "-q", "--allow-empty", "-m", "chore: estado inicial"]);
}

export class GitRepo implements Repo {
  readonly root: string;
  readonly #discards: Discards;

  private constructor(root: string) {
    this.root = root;
    this.#discards = new Discards(root);
  }

  static async find(dir: string): Promise<GitRepo | null> {
    const root = await findRoot(dir);
    return root === null ? null : new GitRepo(root);
  }

  static async open(dir: string): Promise<GitRepo> {
    const repo = await GitRepo.find(dir);
    if (!repo) throw new Error(`"${dir}" não é um repositório git`);
    return repo;
  }

  /** Cria o repositório se a pasta ainda não estiver em um. */
  static async create(dir: string): Promise<GitRepo> {
    const existing = await GitRepo.find(dir);
    if (existing) return existing;
    if (isTooBroad(path.resolve(dir))) throw new Error("escolha uma pasta de projeto, não o disco ou a pasta pessoal inteira");
    const gitDir = path.join(dir, ".git");
    if (await lstat(gitDir).catch(() => null)) throw new Error(`"${gitDir}" já existe, mas não é um repositório válido`);
    try {
      await runGit(dir, ["init", "-q"]);
      await commitCurrentFiles(dir);
    } catch (error) {
      await rm(gitDir, { recursive: true, force: true, maxRetries: 5 });
      throw error;
    }
    return GitRepo.open(dir);
  }

  async info(): Promise<RepoInfo> {
    const branch = await this.#git(["symbolic-ref", "--short", "-q", "HEAD"])
      .catch(() => this.#git(["rev-parse", "--short", "HEAD"]));
    return { root: this.root, name: path.basename(this.root), branch: branch.toString("utf8").trim(), projects: [] };
  }

  async projectRoot(project: string | null): Promise<string> {
    if (project !== null) throw new Error("a pasta aberta mudou; tente de novo");
    return this.root;
  }

  async locateFile(filePath: string) {
    return { repo: this, path: filePath };
  }

  async sourceBlobs(version: "head" | "index"): Promise<Map<string, string>> {
    const rows = version === "head"
      ? await this.#git(["ls-tree", "-r", "-z", await this.#base()])
      : await this.#git(["ls-files", "--stage", "-z"]);
    const blobs = new Map<string, string>();
    for (const row of splitNul(rows)) {
      const tab = row.indexOf("\t");
      const header = row.slice(0, tab);
      const match = version === "head"
        ? /^100[67][0-7]{2} blob ([0-9a-f]+)$/.exec(header)
        : /^100[67][0-7]{2} ([0-9a-f]+) 0$/.exec(header);
      if (match) blobs.set(row.slice(tab + 1), match[1]!);
    }
    return blobs;
  }

  async diff({ target }: { target: DiffTarget }): Promise<Diff> {
    const range = await this.#range(target);
    const [tracked, untracked] = await Promise.all([
      this.#git(["diff", "--raw", "--numstat", "-z", "-M", "--no-ext-diff", "--no-textconv", ...range, "--"]),
      target === "staged" ? [] : this.#untracked(),
    ]);
    const files = new Map(parseDiff(splitNul(tracked)).map((file) => [file.path, file]));
    for (const file of untracked) if (!files.has(file.path)) files.set(file.path, file);
    return { target, files: [...files.values()].sort((a, b) => (a.path < b.path ? -1 : 1)) };
  }

  async file({ target, path: filePath }: { target: DiffTarget; path: string }): Promise<FileVersions> {
    const file = await this.#changedFile(target, filePath);
    const oldPath = file.oldPath ?? file.path;
    const [original, modified] = await Promise.all([
      file.status === "added" ? null
        : this.#blob(target === "unstaged" ? `:${oldPath}` : `${await this.#base()}:${oldPath}`),
      file.status === "deleted" ? null
        : target === "staged" ? this.#blob(`:${file.path}`) : this.#worktreeFile(file.path),
    ]);
    return toVersions(original, modified);
  }

  async files(): Promise<string[]> {
    const [listed, deleted] = await Promise.all([
      this.#git(["ls-files", "--cached", "--others", "--exclude-standard", "-z"]),
      this.#git(["ls-files", "--deleted", "-z"]),
    ]);
    const paths = new Set(splitNul(listed));
    for (const filePath of splitNul(deleted)) paths.delete(filePath);
    // Repositórios dentro da pasta aparecem com barra no fim.
    return [...paths].filter((filePath) => !filePath.endsWith("/"));
  }

  async read(filePath: string): Promise<FileContent> {
    // O git recusa caminhos fora do repositório; comparar a resposta barra pastas e outras grafias.
    const listed = await this.#git(["--literal-pathspecs", "ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", filePath])
      .then(splitNul, (): string[] => []);
    if (!listed.includes(filePath)) throw new Error(`"${filePath}" não está entre os arquivos do projeto`);
    const content = await this.#worktreeFile(filePath);
    if (!content) throw new Error(`"${filePath}" não existe mais`);
    return "text" in content ? { type: "text", text: content.text } : { type: "omitted", reason: content.omitted };
  }

  /**
   * Desfaz as mudanças mostradas no diff do mesmo `target`. Em "staged", só tira do stage;
   * nos outros, altera os arquivos em disco. Se um dos arquivos não puder ser recusado, nada muda.
   */
  async discard({ target, paths }: { target: DiffTarget; paths: string[] }): Promise<string> {
    const files = (await this.#changedFiles(target, paths)).map((file) => {
      const isNewPath = file.status === "added" || file.status === "renamed";
      return { ...file, isNewPath, previousPath: file.status === "added" ? null : file.oldPath ?? file.path };
    });

    if (target !== "staged") {
      const isFolder = await mapLimited(files, 32, async (file) => (await this.#stat(file.path))?.isDirectory() ?? false);
      const folder = files.find((_, index) => isFolder[index]);
      if (folder) throw new Error(`"${folder.path}" é uma pasta ou outro repositório git; recuse pelo terminal`);
    }

    const affected = files.flatMap((file) => [file.path, file.previousPath ?? file.path]);
    return this.#discards.run(affected, { worktree: target !== "staged" }, async () => {
      const indexPaths = target !== "unstaged" ? affected
        : files.filter(({ isNewPath }) => isNewPath).map((file) => file.path);
      await this.#gitOnPaths(["reset", "-q"], indexPaths);
      if (target === "staged") return;

      // Apaga todos antes de restaurar: o caminho antigo de um arquivo pode ser o novo de outro.
      await mapLimited(files.filter(({ isNewPath }) => isNewPath), 32, (file) => rm(path.join(this.root, file.path), { force: true }));
      const restored = await mapLimited(files, 32, async ({ status, previousPath }) => {
        if (previousPath === null) return [];
        // Um arquivo não rastreado pode ocupar o caminho antigo sem aparecer no diff; não o sobrescreve.
        return status !== "modified" && await this.#stat(previousPath) ? [] : [previousPath];
      });
      await this.#gitOnPaths(["restore", "--worktree"], restored.flat());
    });
  }

  /** Desfaz só um trecho do diff. Em "working", muda também o stage se ele estiver igual ao arquivo em disco. */
  async discardChange({ target, path: filePath, change }: { target: DiffTarget; path: string; change: Change }): Promise<string> {
    const [file] = await this.#changedFiles(target, [filePath]);
    const full = path.join(this.root, filePath);
    if (file!.status === "added" || file!.status === "deleted") throw new Error("recuse o arquivo inteiro: ele foi criado ou apagado");
    if (target !== "staged" && !(await this.#stat(filePath))?.isFile()) throw new Error(`"${filePath}" não é um arquivo comum`);
    const blob = (spec: string) => this.#git(["cat-file", "blob", spec]);
    const oldPath = file!.oldPath ?? filePath;
    const [original, modified] = await Promise.all([
      blob(target === "unstaged" ? `:${oldPath}` : `${await this.#base()}:${oldPath}`),
      target === "staged" ? blob(`:${filePath}`) : readFile(full),
    ]);
    const reverted = revertChange(original, modified, change);

    return this.#discards.run([filePath], { worktree: target !== "staged" }, async () => {
      if (target === "staged") {
        const hash = (await runGit(this.root, ["hash-object", "-w", "--stdin"], { input: reverted })).toString("utf8").trim();
        const [mode] = (await readIndex(this.root, [filePath])).get(filePath)![0]!.split(" ");
        await this.#git(["update-index", "--cacheinfo", `${mode},${hash},${filePath}`]);
        return;
      }
      const isStaged = target === "working" && await this.#git(["--literal-pathspecs", "diff", "--quiet", "--", filePath]).then(() => true, () => false);
      await writeFile(full, reverted);
      if (isStaged) await this.#gitOnPaths(["add", "-f"], [filePath]);
    });
  }

  undoDiscard(id: string): Promise<void> {
    return this.#discards.undo(id);
  }

  async signatures({ target, paths }: { target: DiffTarget; paths: string[] }): Promise<Record<string, string>> {
    const listed = splitNul(await this.#git(["diff", "--raw", "--no-abbrev", "-z", "-M", ...await this.#range(target), "--"]));
    const versions = new Map<string, string>();
    for (let i = 0; i < listed.length; i++) {
      const [, mode, original, modified, status] = listed[i]!.split(" ") as [string, string, string, string, string];
      if (/^[RC]/.test(status)) i++;
      versions.set(listed[++i]!, `${mode} ${original} ${target === "staged" ? modified : ""}`);
    }
    const signatures = await mapLimited(paths, 32, async (filePath) => [
      filePath, `${versions.get(filePath) ?? ""} ${target === "staged" ? "" : await hashFile(path.join(this.root, filePath))}`,
    ]);
    return Object.fromEntries(signatures) as Record<string, string>;
  }

  async commit({ project, target, paths, title, message }: CommitOptions): Promise<void> {
    if (project !== null) throw new Error("a pasta aberta mudou; tente de novo");
    if ((await this.#git(["ls-files", "--unmerged", "-z"])).length > 0) throw new Error("há conflitos de merge; resolva-os antes de comitar");
    const args = ["commit", "-q", "-m", title, ...(message.trim() === "" ? [] : ["-m", message])];
    try {
      await (paths === null ? this.#commitAll(target, args) : this.#commitPaths(target, paths, args));
    } catch (error) {
      if (/tell me who you are/i.test((error as Error).message)) {
        throw new Error('o git não sabe quem você é; rode git config --global user.name "Seu nome" e git config --global user.email "seu@email"');
      }
      throw error;
    }
  }

  async #commitAll(target: CommitOptions["target"], args: string[]): Promise<void> {
    const previousIndex = (await this.#git(["write-tree"])).toString("utf8").trim();
    try {
      if (target === "working") {
        // Repositórios dentro deste entrariam como uma referência quebrada.
        const nested = splitNul(await this.#git(["ls-files", "--others", "--exclude-standard", "-z"])).filter((name) => name.endsWith("/"));
        await this.#git(["add", "-A", "--", ".", ...nested.map((name) => `:(exclude,literal)${name.slice(0, -1)}`)]);
      }
      if (await this.#git(["diff", "--cached", "--quiet"]).then(() => true, () => false)) throw new Error("não há nada para comitar");
      await this.#git(args);
    } catch (error) {
      // Se um hook recusar o commit, o stage volta a ser o que era.
      if (target === "working") await this.#git(["read-tree", previousIndex]);
      throw error;
    }
  }

  /** Monta o commit em um stage à parte, para o resto do que está no stage continuar lá. */
  async #commitPaths(target: CommitOptions["target"], paths: string[], args: string[]): Promise<void> {
    if (await inProgress(this.root)) throw new Error("há um merge ou rebase pela metade; comite tudo de uma vez");
    const files = await this.#changedFiles(target, paths);
    const nested = files.find((file) => file.path.endsWith("/"));
    if (nested) throw new Error(`"${nested.path}" é outro repositório git; tire-o da seleção`);
    const all = files.flatMap((file) => [file.path, file.oldPath ?? file.path]);
    const indexFile = path.resolve(this.root, (await this.#git(["rev-parse", "--git-path", `studio-index-${randomUUID()}`])).toString("utf8").trim());
    const env = { GIT_INDEX_FILE: indexFile };
    try {
      await runGit(this.root, ["read-tree", await this.#base()], { env });
      if (target === "staged") await writeIndex(this.root, await readIndex(this.root, all), env);
      else await this.#gitOnPaths(["add", "-A", "-f"], all, env);
      await runGit(this.root, args, { env });
    } finally {
      await rm(indexFile, { force: true });
    }
    await this.#gitOnPaths(["reset", "-q"], all);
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

  #git(args: string[]): Promise<Buffer> {
    return runGit(this.root, args);
  }

  /** Os caminhos vão pela entrada padrão porque o Windows limita o tamanho do comando. */
  async #gitOnPaths(args: string[], paths: string[], env: NodeJS.ProcessEnv = {}): Promise<void> {
    if (paths.length === 0) return;
    await runGit(this.root, ["--literal-pathspecs", ...args, "--pathspec-from-file=-", "--pathspec-file-nul"], { env, input: [...new Set(paths)].join("\0") });
  }

  async #changedFile(target: DiffTarget, filePath: string): Promise<DiffFile> {
    return (await this.#changedFiles(target, [filePath]))[0]!;
  }

  async #changedFiles(target: DiffTarget, paths: string[]): Promise<DiffFile[]> {
    const changes = new Map((await this.diff({ target })).files.map((file) => [file.path, file]));
    return [...new Set(paths)].map((filePath) => {
      const file = changes.get(filePath);
      if (!file) throw new Error(`"${filePath}" não está no diff`);
      return file;
    });
  }

  /** O que comparar em um `git diff` do `target`. */
  async #range(target: DiffTarget): Promise<string[]> {
    if (target === "unstaged") return [];
    return target === "staged" ? ["--cached", await this.#base()] : [await this.#base()];
  }

  #stat(filePath: string) {
    return lstat(path.join(this.root, filePath)).catch(() => null);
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

  #blob(spec: string): Promise<Content> {
    return readBlob(this.root, spec);
  }

  async #worktreeFile(filePath: string): Promise<Content> {
    const full = path.join(this.root, filePath);
    const info = await this.#stat(filePath);
    if (!info) return null;
    if (info.isSymbolicLink()) return { text: await readlink(full) };
    if (info.isDirectory()) return { omitted: "submodule" };
    if (info.size > MAX_FILE_BYTES) return { omitted: "too-large" };
    return toContent(await readFile(full));
  }
}
