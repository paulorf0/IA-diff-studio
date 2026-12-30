import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { mapLimited } from "./concurrency.ts";

export type Folder = { name: string; path: string; isRepo: boolean };

export type FolderList = {
  /** Da raiz até a pasta listada. No Windows, `path: null` é a lista de unidades. */
  trail: { name: string; path: string | null }[];
  /** O repositório da pasta listada, que pode ser uma pasta acima dela. */
  repoRoot: string | null;
  home: string;
  /** Repositórios primeiro. Não inclui pastas ocultas. */
  folders: Folder[];
};

const DRIVES = { name: "Este computador", path: null };

export const isRepo = (dir: string) => stat(path.join(dir, ".git")).then(() => true, () => false);

/** A pasta pessoal e as que ficam acima dela, até a raiz do disco. */
export function isTooBroad(dir: string): boolean {
  const toHome = path.relative(dir, homedir());
  return dir === path.parse(dir).root || !(toHome.startsWith("..") || path.isAbsolute(toHome));
}

/** Subpastas, sem as ocultas. */
export async function folderNames(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
    .catch((error: NodeJS.ErrnoException) => { throw new Error(describeError(dir, error), { cause: error }); });
  return entries.filter((entry) => entry.isDirectory() && !/^[.$]/.test(entry.name)).map(({ name }) => name);
}

/** Uma unidade de rede desconectada pode demorar muito para responder. */
async function listDrives(): Promise<Folder[]> {
  const letters = Array.from("CDEFGHIJKLMNOPQRSTUVWXYZ", (letter) => `${letter}:\\`);
  const found = await Promise.all(letters.map((drive) =>
    Promise.race([stat(drive).then(() => true, () => false), sleep(1000, false, { ref: false })])));
  return letters.filter((_, index) => found[index]).map((drive) => ({ name: drive, path: drive, isRepo: false }));
}

function trailOf(dir: string): FolderList["trail"] {
  const { root } = path.parse(dir);
  const names = dir.slice(root.length).split(path.sep).filter(Boolean);
  return [
    ...(process.platform === "win32" ? [DRIVES] : []),
    { name: root, path: root },
    ...names.map((name, index) => ({ name, path: path.join(root, ...names.slice(0, index + 1)) })),
  ];
}

function describeError(dir: string, { code, message }: NodeJS.ErrnoException): string {
  if (code === "ENOENT") return `a pasta "${dir}" não existe`;
  if (code === "ENOTDIR") return `"${dir}" não é uma pasta`;
  if (code === "EACCES" || code === "EPERM") return `sem permissão para abrir "${dir}"`;
  return message;
}

/** `null` lista as unidades no Windows e a raiz nos outros sistemas. */
export async function listFolders(dir: string | null): Promise<FolderList> {
  const home = homedir();
  if (dir === null && process.platform === "win32") {
    return { trail: [DRIVES], repoRoot: null, home, folders: await listDrives() };
  }
  if (dir !== null && !path.isAbsolute(dir)) throw new Error("use o caminho completo da pasta");
  const full = path.resolve(dir ?? "/");
  const folders = await mapLimited(await folderNames(full), 32, async (name) => {
    const folder = path.join(full, name);
    return { name, path: folder, isRepo: await isRepo(folder) };
  });
  folders.sort((a, b) => Number(b.isRepo) - Number(a.isRepo) || a.name.localeCompare(b.name, "pt-BR", { numeric: true }));
  const trail = trailOf(full);
  const roots = await Promise.all(trail.map(async (step) => (step.path !== null && await isRepo(step.path) ? step.path : null)));
  return { trail, repoRoot: roots.findLast((root) => root !== null) ?? null, home, folders };
}
