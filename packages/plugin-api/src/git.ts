/**
 * - `working`: tudo que ainda não foi commitado, incluindo arquivos novos
 * - `staged`: só o que está no stage
 * - `unstaged`: só o que está fora do stage, incluindo arquivos novos
 */
export type DiffTarget = "working" | "staged" | "unstaged";

export type FileStatus = "added" | "modified" | "deleted" | "renamed";

export type DiffFile = {
  /** Caminho relativo à raiz do repositório, sempre com "/". */
  path: string;
  /** Caminho anterior, só quando `status` é "renamed". */
  oldPath: string | null;
  status: FileStatus;
  /** `null` em arquivos binários. */
  additions: number | null;
  /** `null` em arquivos binários. */
  deletions: number | null;
};

export type Diff = {
  target: DiffTarget;
  files: DiffFile[];
};

export type FileVersions = {
  /** Conteúdo antes da mudança; `null` se o arquivo não existia ou não é exibível. */
  original: string | null;
  /** Conteúdo depois da mudança; `null` se foi apagado ou não é exibível. */
  modified: string | null;
  /** Motivo de o conteúdo não ser exibível, ou `null` se for. */
  omitted: "binary" | "too-large" | "submodule" | null;
};

/** Exige a permissão "git:read". */
export interface GitApi {
  diff(options: { target: DiffTarget }): Promise<Diff>;
  /** Só aceita arquivos presentes no diff do mesmo `target`. */
  file(options: { target: DiffTarget; path: string }): Promise<FileVersions>;
}
