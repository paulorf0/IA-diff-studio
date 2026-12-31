import { useState } from "react";
import type { Diff, DiffFile } from "@studio/plugin-api";
import type { AppState } from "@studio/server/protocol";
import type { Comment } from "../comments.ts";
import type { CommitRequest } from "../CommitDialog.tsx";
import { CreateGit } from "../CreateGit.tsx";
import { groupFiles, type Group } from "../groups.ts";
import { Icon } from "../Icon.tsx";
import { FolderButtons } from "./FolderButtons.tsx";

type Command = AppState["commands"][number];

const statusLabels = {
  added: ["A", "Adicionado"],
  modified: ["M", "Modificado"],
  deleted: ["D", "Apagado"],
  renamed: ["R", "Renomeado"],
} as const;

export function StatusBadge({ status }: Pick<DiffFile, "status">) {
  const [letter, label] = statusLabels[status];
  return <span className="status" role="img" aria-label={label} title={label}>{letter}</span>;
}

export function Counts({ additions, deletions }: Pick<DiffFile, "additions" | "deletions">) {
  return (
    <span className="counts">
      {additions === null ? "binário" : <><ins>+{additions}</ins> <del>−{deletions}</del></>}
    </span>
  );
}

function discardWarning(target: Diff["target"], status: DiffFile["status"]): string {
  if (target === "staged") return "Tirar do stage? O arquivo em disco não muda.";
  if (status === "added") return "Apagar este arquivo novo? Não dá para desfazer.";
  const version = target === "working" ? "do último commit" : "do stage";
  return `Voltar à versão ${version}? Não dá para desfazer.`;
}

export const totalOf = (files: DiffFile[], key: "additions" | "deletions") => files.reduce((sum, file) => sum + (file[key] ?? 0), 0);

type FileItemProps = {
  file: DiffFile;
  /** Parte do caminho já mostrada no título da pasta. */
  prefix: string;
  target: Diff["target"];
  comments: number;
  selected: boolean;
  offline: boolean;
  onSelect: () => void;
  onDiscard: () => Promise<unknown>;
};

function FileItem({ file, prefix, target, comments, selected, offline, onSelect, onDiscard }: FileItemProps) {
  const [confirming, setConfirming] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const slash = file.path.lastIndexOf("/") + 1;
  const toggle = () => {
    setError(null);
    setConfirming(!confirming);
  };
  const discard = () => {
    setDiscarding(true);
    setError(null);
    onDiscard()
      .then(() => setConfirming(false), (reason: Error) => setError(reason.message))
      .finally(() => setDiscarding(false));
  };
  return (
    <li>
      <div className="row" data-selected={selected}>
        <button className="select" aria-current={selected} onClick={onSelect} title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
          <StatusBadge status={file.status} />
          <span className="path">
            <span className={file.status === "deleted" ? "gone" : undefined}>{file.path.slice(slash)}</span>
            <small>{file.path.slice(prefix.length, slash)}</small>
          </span>
          {comments > 0 && <span className="comment-count" title="Comentários não enviados"><Icon name="comment" size={14} />{comments}</span>}
          <Counts additions={file.additions} deletions={file.deletions} />
        </button>
        <button
          className="icon-button discard"
          aria-label={`Recusar mudanças de ${file.path}`}
          aria-expanded={confirming}
          title="Recusar mudanças"
          disabled={discarding}
          onClick={toggle}
        >
          <Icon name="undo" />
        </button>
      </div>
      {confirming && (
        <div className="confirm">
          <p>{discardWarning(target, file.status)}</p>
          {error && <p className="message error" role="alert">{error}</p>}
          <div className="actions">
            <button className="button" disabled={discarding} onClick={toggle}>Cancelar</button>
            <button className="button danger" disabled={discarding || offline} onClick={discard}>Recusar</button>
          </div>
        </div>
      )}
    </li>
  );
}

/** Pasta sem git dentro de uma pasta com vários projetos. */
export function PlainFolder({ name, offline, onCreateGit }: { name: string; offline: boolean; onCreateGit: () => Promise<unknown> }) {
  const [confirming, setConfirming] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = () => {
    setCreating(true);
    setError(null);
    onCreateGit().catch((reason: Error) => setError(reason.message)).finally(() => setCreating(false));
  };
  return (
    <section className="group" aria-label={name}>
      <div className="group-title plain">
        <Icon name="folder" /><b title={name}>{name}</b><small>sem git</small>
        {!confirming && <button className="button" aria-label={`Criar git em ${name}`} disabled={offline} onClick={() => setConfirming(true)}>Criar git</button>}
      </div>
      {confirming && (
        <div className="confirm">
          {error && <p className="message error" role="alert">{error}</p>}
          <CreateGit name={name} confirmLabel="Criar git" busy={creating || offline} onConfirm={create} onCancel={() => setConfirming(false)} />
        </div>
      )}
    </section>
  );
}

type GroupTitleProps = { group: Group; open: boolean; offline: boolean; onToggle: () => void; onCommit: () => void };

function GroupTitle({ group, open, offline, onToggle, onCommit }: GroupTitleProps) {
  const { name, branch, files } = group;
  // Só os projetos têm branch; as pastas de um repositório são comitadas juntas.
  if (branch !== null && files.length > 0) {
    return (
      <div className="project-title">
        <button className="group-title" aria-expanded={open} title={`${name} (${branch})`} onClick={onToggle}>
          <Icon name={open ? "down" : "right"} size={12} />
          <span>
            <b>{name}</b>
            <span><small>{branch}</small><span className="count">{files.length}</span><Counts additions={totalOf(files, "additions")} deletions={totalOf(files, "deletions")} /></span>
          </span>
        </button>
        <button className="button" aria-label={`Comitar ${name}`} disabled={offline} onClick={onCommit}>Comitar</button>
      </div>
    );
  }
  return (
    <button className="group-title" aria-expanded={open} title={branch ? `${name} (${branch})` : name} onClick={onToggle}>
      <Icon name={open ? "down" : "right"} size={12} />
      <b>{name}</b>
      <small>{branch}</small>
      {files.length > 0 && <span className="count">{files.length}</span>}
      {files.length > 0 && <Counts additions={totalOf(files, "additions")} deletions={totalOf(files, "deletions")} />}
    </button>
  );
}

type Props = {
  diff: Diff;
  repo: AppState["repo"];
  selected: DiffFile | undefined;
  comments: Comment[];
  /** Comandos que trocam o `target` do diff. */
  filters: { command: Command; target: string }[];
  offline: boolean;
  onFilter: (commandId: string) => void;
  onSelect: (path: string) => void;
  onDiscard: (path: string) => Promise<unknown>;
  onCreateGit: (path: string) => Promise<unknown>;
  onCommit: (request: CommitRequest) => void;
};

export function FileList({ diff, repo, selected, comments, filters, offline, onFilter, onSelect, onDiscard, onCreateGit, onCommit }: Props) {
  const { files, target } = diff;
  const [closed, setClosed] = useState<string[]>([]);
  const groups = groupFiles(repo, files);
  const keys = groups.filter(({ plain }) => !plain).map(({ key }) => key);
  const toggle = (key: string) => setClosed(closed.includes(key) ? closed.filter((item) => item !== key) : [...closed, key]);
  const commit = (project: string | null) => onCommit({ project, target: target === "staged" ? "staged" : "working" });
  return (
    <>
      <div className="side-tools">
        {filters.length > 0 && (
          <div className="segmented" role="group" aria-label="Filtrar mudanças">
            {filters.map(({ command, target: option }) => (
              <button key={command.id} aria-pressed={option === target} disabled={offline} onClick={() => onFilter(command.id)}>{command.title}</button>
            ))}
          </div>
        )}
        <FolderButtons
          canExpand={keys.some((key) => closed.includes(key))} canCollapse={keys.some((key) => !closed.includes(key))}
          onExpand={() => setClosed([])} onCollapse={() => setClosed(keys)}
        />
      </div>
      {files.length === 0 ? <p className="total">Nenhum arquivo alterado.</p> : (
        <p className="total">
          {files.length === 1 ? "1 arquivo" : `${files.length} arquivos`}
          <Counts additions={totalOf(files, "additions")} deletions={totalOf(files, "deletions")} />
          {repo.projects.length === 0 && <button className="button" disabled={offline} onClick={() => commit(null)}>Comitar</button>}
        </p>
      )}
      <div className="files">
        {groups.map((group) => {
          const { key, name, prefix, plain, error } = group;
          if (plain) return <PlainFolder key={key} name={name} offline={offline} onCreateGit={() => onCreateGit(key)} />;
          const open = !closed.includes(key);
          return (
            <section key={key} className="group" aria-label={name}>
              <GroupTitle group={group} open={open} offline={offline} onToggle={() => toggle(key)} onCommit={() => commit(key)} />
              {open && error && <p className="message error">{error}</p>}
              {open && !error && group.files.length === 0 && <p className="nothing">Nada mudou.</p>}
              {open && (
                <ul>
                  {group.files.map((file) => (
                    <FileItem
                      key={`${target}:${file.path}`}
                      file={file}
                      prefix={prefix}
                      target={target}
                      comments={comments.filter(({ path }) => path === file.path).length}
                      selected={file === selected}
                      offline={offline}
                      onSelect={() => onSelect(file.path)}
                      onDiscard={() => onDiscard(file.path)}
                    />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
}
