import { useEffect, useState } from "react";
import type { Diff, DiffFile, FileVersions } from "@studio/plugin-api";
import type { Connection } from "../connection.ts";
import { DiffEditor } from "./DiffEditor.tsx";

const statusLabels = {
  added: ["A", "adicionado"],
  modified: ["M", "modificado"],
  deleted: ["D", "apagado"],
  renamed: ["R", "renomeado"],
} as const;

const targetLabels = {
  working: "Tudo que não foi commitado",
  staged: "Só o que está em stage",
  unstaged: "Só o que está fora do stage",
} as const;

const omittedLabels = {
  binary: "Arquivo binário: sem visualização.",
  "too-large": "Arquivo com mais de 2 MB: sem visualização.",
  submodule: "Submódulo git: sem visualização.",
} as const;

type Loaded = { key: string; path: string; versions: FileVersions } | { key: string; path: string; error: string };

function useFile(connection: Connection, target: Diff["target"], path: string | undefined, revision: number) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const key = `${target}:${path}`;
  useEffect(() => {
    if (path === undefined) return;
    let current = true;
    connection.request("git.file", { target, path }).then(
      (versions) => current && setLoaded({ key, path, versions }),
      (error: Error) => current && setLoaded({ key, path, error: error.message }),
    );
    return () => void (current = false);
  }, [connection, target, path, key, revision]);
  return loaded?.key === key ? loaded : null;
}

function FileItem({ file, selected, onSelect }: { file: DiffFile; selected: boolean; onSelect: () => void }) {
  const [letter, label] = statusLabels[file.status];
  const slash = file.path.lastIndexOf("/") + 1;
  return (
    <li>
      <button aria-current={selected} onClick={onSelect} title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
        <span className={`status ${file.status}`} title={label}>{letter}</span>
        <span className="path">
          <span>{file.path.slice(slash)}</span>
          <small>{file.path.slice(0, slash)}</small>
        </span>
        <span className="counts">
          {file.additions === null ? "bin" : <><ins>+{file.additions}</ins> <del>−{file.deletions}</del></>}
        </span>
      </button>
    </li>
  );
}

type Props = { diff: Diff; revision: number; connection: Connection };

export default function DiffView({ diff, revision, connection }: Props) {
  const [selected, setSelected] = useState<string | null>(null);
  const file = diff.files.find((item) => item.path === selected) ?? diff.files[0];
  const loaded = useFile(connection, diff.target, file?.path, revision);

  if (!file) return <p className="empty">{targetLabels[diff.target]}: nenhuma mudança.</p>;

  return (
    <div className="diff">
      <ul className="files" aria-label="Arquivos alterados">
        <li className="target">{targetLabels[diff.target]}</li>
        {diff.files.map((item) => (
          <FileItem key={item.path} file={item} selected={item === file} onSelect={() => setSelected(item.path)} />
        ))}
      </ul>
      <section className="file">
        <h2>{file.oldPath && `${file.oldPath} → `}{file.path}</h2>
        {!loaded ? <p className="empty">Carregando…</p>
          : "error" in loaded ? <p className="empty">{loaded.error}</p>
          : loaded.versions.omitted ? <p className="empty">{omittedLabels[loaded.versions.omitted]}</p>
          : <DiffEditor path={loaded.path} original={loaded.versions.original ?? ""} modified={loaded.versions.modified ?? ""} />}
      </section>
    </div>
  );
}
