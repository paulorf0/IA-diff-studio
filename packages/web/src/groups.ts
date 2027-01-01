import type { DiffFile } from "@studio/plugin-api";
import type { AppState } from "@studio/server/protocol";

export type Group = {
  key: string;
  name: string;
  /** Início do caminho comum aos arquivos do grupo. */
  prefix: string;
  branch: string | null;
  /** Pasta sem git. */
  plain: boolean;
  error: string | null;
  files: DiffFile[];
};

export const isProjectFile = (path: string, project: string) => path.startsWith(`${project}/`);

/** Separa por projeto ou, em um repositório só, pela primeira pasta do caminho. */
export function groupFiles({ name, projects }: AppState["repo"], files: DiffFile[]): Group[] {
  if (projects.length > 0) {
    return projects.map(({ path, branch, error }) => ({
      key: path, name: path, prefix: `${path}/`, branch, error,
      plain: branch === null && error === null,
      files: files.filter((file) => isProjectFile(file.path, path)),
    }));
  }
  const folders = Map.groupBy(files, (file) => file.path.slice(0, file.path.indexOf("/") + 1));
  return [...folders].sort(([a], [b]) => Number(a === "") - Number(b === "") || a.localeCompare(b, "pt-BR", { numeric: true }))
    .map(([prefix, inside]) => ({
      key: prefix, name: prefix === "" ? `${name} (raiz)` : prefix.slice(0, -1), prefix, branch: null, error: null, plain: false, files: inside,
    }));
}
