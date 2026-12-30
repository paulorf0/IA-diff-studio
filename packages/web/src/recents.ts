export type RecentRepo = { name: string; path: string };

const KEY = "studio-recentes";
const LIMIT = 8;

export function readRecents(): RecentRepo[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]") as RecentRepo[];
  } catch {
    return [];
  }
}

export function forgetRecent(path: string): RecentRepo[] {
  const rest = readRecents().filter((repo) => repo.path !== path);
  localStorage.setItem(KEY, JSON.stringify(rest));
  return rest;
}

/** Põe o repositório no começo da lista. */
export function rememberRecent({ name, path }: RecentRepo): void {
  localStorage.setItem(KEY, JSON.stringify([{ name, path }, ...forgetRecent(path)].slice(0, LIMIT)));
}
