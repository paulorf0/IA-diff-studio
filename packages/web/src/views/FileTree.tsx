import { useEffect, useMemo, useState } from "react";
import type { DiffFile } from "@studio/plugin-api";
import type { AppState } from "@studio/server/protocol";
import type { Connection } from "../connection.ts";
import { isProjectFile } from "../groups.ts";
import { Icon } from "../Icon.tsx";
import { buildTree, foldersIn, nameOf, parentsOf, searchFiles, type Folder } from "../tree.ts";
import { useLoaded } from "../useLoaded.ts";
import { PlainFolder, StatusBadge } from "./FileList.tsx";
import { FolderButtons } from "./FolderButtons.tsx";

const MAX_RESULTS = 200;
const NO_FILES: string[] = [];

type Props = {
  /** Está à mostra. */
  active: boolean;
  repo: AppState["repo"];
  project: string | null;
  revision: number;
  connection: Connection;
  offline: boolean;
  changes: DiffFile[];
  selected: string | undefined;
  onSelect: (path: string) => void;
  onCreateGit: (path: string) => Promise<unknown>;
};

/** Todos os arquivos do projeto, com ou sem mudanças. */
export function FileTree({ active, repo, project, revision, connection, offline, changes, selected, onSelect, onCreateGit }: Props) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const loaded = useLoaded("files", revision, () => connection.request("files.list", {}));
  const allPaths = loaded && "value" in loaded ? loaded.value : NO_FILES;
  const prefix = project === null ? "" : `${project}/`;
  const paths = useMemo(
    () => project === null ? allPaths : allPaths.filter((path) => isProjectFile(path, project)).map((path) => path.slice(prefix.length)),
    [allPaths, project, prefix],
  );
  const tree = useMemo(() => buildTree(paths), [paths]);
  const folders = useMemo(() => foldersIn(tree), [tree]);
  const statuses = useMemo(() => new Map(changes.map(({ path, status }) => [path, status])), [changes]);
  const search = query.trim();
  const found = useMemo(() => (search === "" ? [] : searchFiles(paths, search)), [paths, search]);

  useEffect(() => {
    if (active && selected !== undefined) setOpen((all) => new Set([...all, ...parentsOf(selected.slice(prefix.length))]));
  }, [active, selected, prefix]);

  const toggle = (path: string) => setOpen(open.has(path) ? new Set([...open].filter((item) => item !== path)) : new Set([...open, path]));

  const renderFile = (path: string, depth: number, folder?: string) => {
    const fullPath = prefix + path;
    const status = statuses.get(fullPath);
    return (
      <li key={`file:${path}`}>
        <button className="tree-row" style={{ paddingLeft: 8 + depth * 16 }} aria-current={fullPath === selected} title={fullPath} onClick={() => onSelect(fullPath)}>
          <span className="twist" />
          <span className="tree-name">{nameOf(path)}{folder && <small>{folder}</small>}</span>
          {status && <StatusBadge status={status} />}
        </button>
      </li>
    );
  };
  const renderFolder = ({ folders, files }: Folder, depth: number) => (
    <ul>
      {folders.map((folder) => {
        const isOpen = open.has(folder.path);
        return (
          <li key={folder.path}>
            <button className="tree-row" style={{ paddingLeft: 8 + depth * 16 }} aria-expanded={isOpen} title={folder.path} onClick={() => toggle(folder.path)}>
              <span className="twist"><Icon name={isOpen ? "down" : "right"} size={14} /></span>
              <span className="tree-name">{folder.name}</span>
            </button>
            {isOpen && renderFolder(folder, depth + 1)}
          </li>
        );
      })}
      {files.map((path) => renderFile(path, depth))}
    </ul>
  );

  const renderContent = () => {
    if (!loaded) return <p className="total">Carregando…</p>;
    if ("error" in loaded) return <p className="message error" role="alert">{loaded.error}</p>;
    if (search !== "") {
      return (
        <>
          {found.length === 0 && <p className="total">Nenhum arquivo encontrado.</p>}
          <ul>{found.slice(0, MAX_RESULTS).map((path) => renderFile(path, 0, path.slice(0, path.lastIndexOf("/") + 1)))}</ul>
          {found.length > MAX_RESULTS && <p className="total">Mostrando {MAX_RESULTS} de {found.length}. Escreva mais para filtrar.</p>}
        </>
      );
    }
    return (
      <>
        {paths.length === 0 && <p className="total">Nenhum arquivo.</p>}
        {renderFolder(tree, 0)}
        {repo.projects.map(({ path, branch, error }) => {
          if (error !== null) return <p key={path} className="message error">{path}: {error}</p>;
          return branch === null && <PlainFolder key={path} name={path} offline={offline} onCreateGit={() => onCreateGit(path)} />;
        })}
      </>
    );
  };

  return (
    <>
      <div className="side-tools">
        <input
          type="search" className="tree-filter" aria-label="Filtrar arquivos" placeholder="Filtrar arquivos"
          value={query} onChange={(event) => setQuery(event.target.value)}
        />
        {/* O resultado do filtro é uma lista sem pastas. */}
        <FolderButtons
          canExpand={search === "" && folders.some((path) => !open.has(path))} canCollapse={search === "" && folders.some((path) => open.has(path))}
          onExpand={() => setOpen(new Set(folders))} onCollapse={() => setOpen(new Set())}
        />
      </div>
      <div className="files tree">{renderContent()}</div>
    </>
  );
}
