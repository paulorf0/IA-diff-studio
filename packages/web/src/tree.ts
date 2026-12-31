export type Folder = { path: string; name: string; folders: Folder[]; files: string[] };

const { compare } = new Intl.Collator("pt-BR", { numeric: true });

export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Pastas que contêm o caminho, da raiz para dentro. */
export const parentsOf = (path: string): string[] =>
  path.split("/").slice(0, -1).map((_, index, names) => names.slice(0, index + 1).join("/"));

/** Monta as pastas a partir dos caminhos dos arquivos. */
export function buildTree(paths: string[]): Folder {
  const root: Folder = { path: "", name: "", folders: [], files: [] };
  const byPath = new Map([["", root]]);
  const folderAt = (path: string): Folder => {
    const known = byPath.get(path);
    if (known) return known;
    const folder: Folder = { path, name: nameOf(path), folders: [], files: [] };
    byPath.set(path, folder);
    folderAt(path.slice(0, Math.max(0, path.lastIndexOf("/")))).folders.push(folder);
    return folder;
  };
  for (const path of paths) folderAt(path.slice(0, Math.max(0, path.lastIndexOf("/")))).files.push(path);
  for (const { folders, files } of byPath.values()) {
    folders.sort((a, b) => compare(a.name, b.name));
    files.sort((a, b) => compare(nameOf(a), nameOf(b)));
  }
  return root;
}

/** Caminhos de todas as pastas dentro de `folder`. */
export const foldersIn = (folder: Folder): string[] => folder.folders.flatMap((inner) => [inner.path, ...foldersIn(inner)]);

/** Arquivos com o texto no caminho; os que o têm no nome vêm primeiro. */
export function searchFiles(paths: string[], query: string): string[] {
  const text = query.toLowerCase();
  const found = paths.filter((path) => path.toLowerCase().includes(text));
  const inName = (path: string) => nameOf(path).toLowerCase().includes(text);
  return [...found.filter(inName), ...found.filter((path) => !inName(path))];
}
