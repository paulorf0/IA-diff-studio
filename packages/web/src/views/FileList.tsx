import { useState, type KeyboardEvent, type MouseEvent } from "react";
import type { Diff, DiffFile } from "@studio/plugin-api";
import type { AppState } from "@studio/server/protocol";
import type { Comment } from "../comments.ts";
import type { CommitRequest } from "../CommitDialog.tsx";
import { CreateGit } from "../CreateGit.tsx";
import { groupFiles, type Group } from "../groups.ts";
import { Icon } from "../Icon.tsx";
import type { Reviews, ReviewStatus } from "../reviews.ts";
import { normalize } from "../sessions.ts";
import { DiscardDialog } from "./DiscardDialog.tsx";
import { FolderButtons } from "./FolderButtons.tsx";
import { Menu, type MenuItem } from "./Menu.tsx";
import { usePicks } from "./usePicks.ts";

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

export const totalOf = (files: DiffFile[], key: "additions" | "deletions") => files.reduce((sum, file) => sum + (file[key] ?? 0), 0);

type FileItemProps = {
  file: DiffFile;
  /** Parte do caminho já mostrada no título da pasta. */
  prefix: string;
  comments: number;
  /** É o arquivo aberto. */
  current: boolean;
  picked: boolean;
  review: ReviewStatus;
  discardLabel: string;
  onClick: (event: MouseEvent) => void;
  onMenu: (event: MouseEvent) => void;
  onDiscard: () => void;
};

function FileItem({ file, prefix, comments, current, picked, review, discardLabel, onClick, onMenu, onDiscard }: FileItemProps) {
  const slash = file.path.lastIndexOf("/") + 1;
  return (
    <li>
      <div className="row" data-selected={current} data-picked={picked} data-review={review} onContextMenu={onMenu}>
        <button
          className="select" data-path={file.path} aria-current={current} aria-pressed={picked}
          title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path} onClick={onClick}
        >
          <StatusBadge status={file.status} />
          <span className="path">
            <span className={file.status === "deleted" ? "gone" : undefined}>{file.path.slice(slash)}</span>
            <small>{file.path.slice(prefix.length, slash)}</small>
          </span>
          {review === "reviewed" && <span className="reviewed" role="img" aria-label="Revisado" title="Revisado"><Icon name="check" size={14} /></span>}
          {review === "changed" && <span className="reviewed" role="img" aria-label="Mudou depois da revisão" title="Mudou depois da sua revisão"><Icon name="dot" size={14} /></span>}
          {comments > 0 && <span className="comment-count" title="Comentários não enviados"><Icon name="comment" size={14} />{comments}</span>}
          <Counts additions={file.additions} deletions={file.deletions} />
        </button>
        <button className="icon-button discard" aria-label={`${discardLabel}: ${file.path}`} title={discardLabel} onClick={onDiscard}>
          <Icon name="undo" />
        </button>
      </div>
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

type GroupTitleProps = {
  group: Group;
  open: boolean;
  /** Todos os arquivos dela estão selecionados. */
  picked: boolean;
  offline: boolean;
  onClick: (event: MouseEvent) => void;
  onMenu: (event: MouseEvent) => void;
  onCommit: () => void;
};

function GroupTitle({ group, open, picked, offline, onClick, onMenu, onCommit }: GroupTitleProps) {
  const { name, branch, files } = group;
  // Só os projetos têm branch; as pastas de um repositório são comitadas juntas.
  if (branch !== null && files.length > 0) {
    return (
      <div className="project-title" data-picked={picked} onContextMenu={onMenu}>
        <button className="group-title" aria-expanded={open} title={`${name} (${branch})`} onClick={onClick}>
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
    <button className="group-title" data-picked={picked} aria-expanded={open} title={branch ? `${name} (${branch})` : name} onClick={onClick} onContextMenu={onMenu}>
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
  project: string | null;
  selected: DiffFile | undefined;
  comments: Comment[];
  /** Comandos que trocam o `target` do diff. */
  filters: { command: Command; target: string }[];
  offline: boolean;
  onFilter: (commandId: string) => void;
  onSelect: (path: string) => void;
  onDiscard: (paths: string[]) => Promise<unknown>;
  onUndoDiscard: (() => void) | null;
  reviews: Reviews;
  onReview: (paths: string[], isReviewed: boolean) => void;
  onCreateGit: (path: string) => Promise<unknown>;
  onCommit: (request: CommitRequest) => void;
};

export function FileList({ diff, repo, project, selected, comments, filters, offline, onFilter, onSelect, onDiscard, onUndoDiscard, reviews, onReview, onCreateGit, onCommit }: Props) {
  const { target } = diff;
  const [query, setQuery] = useState("");
  const [closed, setClosed] = useState<string[]>([]);
  const allGroups = groupFiles(repo, diff.files);
  const wanted = normalize(query.trim());
  const groups = allGroups.filter(({ name }) => normalize(name).includes(wanted));
  // O que a pesquisa esconde fica fora da seleção, para não ser comitado nem recusado sem aparecer.
  const files = wanted === "" ? diff.files : groups.flatMap((group) => group.files);
  const searchLabel = repo.projects.length > 0 ? "Pesquisar projetos" : "Pesquisar pastas";
  const keys = groups.filter(({ plain }) => !plain).map(({ key }) => key);
  const toggle = (key: string) => setClosed(closed.includes(key) ? closed.filter((item) => item !== key) : [...closed, key]);
  const shown = groups.filter(({ key }) => !closed.includes(key)).flatMap((group) => group.files.map((file) => file.path));
  const picks = usePicks(files.map((file) => file.path), shown, target);
  const [menu, setMenu] = useState<{ x: number; y: number; paths: string[]; open: string | null } | null>(null);
  const [discarding, setDiscarding] = useState<string[] | null>(null);
  const isAllPicked = picks.paths.length === files.length;
  const hasMany = picks.paths.length > 1;

  /** Como no VS Code, a ação em um arquivo selecionado vale para todos os selecionados. */
  const affectedBy = (path: string) => (picks.has(path) ? picks.paths : [path]);
  const discardLabel = (paths: string[]) => (paths.length === 1 ? "Recusar mudanças" : `Recusar mudanças de ${paths.length} arquivos`);
  const clickFile = (event: MouseEvent, path: string) => {
    if (event.shiftKey) return picks.extendTo(path, picks.paths.length === 0 ? selected?.path : undefined);
    if (event.ctrlKey || event.metaKey) return picks.toggle([path]);
    picks.only(path);
    onSelect(path);
  };
  const openMenu = (event: MouseEvent, paths: string[], open: string | null) => {
    if (paths.length === 0) return;
    event.preventDefault();
    setMenu({ x: event.clientX, y: event.clientY, paths, open });
  };
  const reviewItem = (paths: string[]): MenuItem => {
    const isReviewed = paths.every((path) => reviews.statusOf(path) === "reviewed");
    return { icon: "check", label: isReviewed ? "Tirar a marca de revisado" : "Marcar como revisado", onSelect: () => onReview(paths, isReviewed) };
  };
  const menuItems = ({ paths, open }: NonNullable<typeof menu>): MenuItem[] => [
    ...(open === null ? [] : [{ icon: "file", label: "Abrir mudanças", onSelect: () => onSelect(open) } as const]),
    reviewItem(paths),
    ...(projectOf(paths) === undefined ? [] : [{
      icon: "check", label: paths.length === 1 ? "Comitar este arquivo" : `Comitar ${paths.length} arquivos`, onSelect: () => commit(projectOf(paths)!, paths),
    } as const]),
    { icon: "undo", label: discardLabel(paths), onSelect: () => setDiscarding(paths) },
    "separator",
    { icon: "plus", label: "Selecionar tudo", onSelect: picks.all },
  ];
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      picks.all();
    } else if (event.key === "Escape") picks.clear();
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const from = (event.target as HTMLElement).dataset.path;
      const next = from === undefined ? undefined : shown[shown.indexOf(from) + (event.key === "ArrowDown" ? 1 : -1)];
      if (from === undefined || next === undefined) return;
      event.preventDefault();
      event.currentTarget.querySelector<HTMLElement>(`[data-path="${CSS.escape(next)}"]`)?.focus();
      if (event.shiftKey) picks.extendTo(next, picks.has(from) ? undefined : from);
    }
  };
  const commit = (project: string | null, paths: string[] | null = null) => onCommit({ project, target: target === "staged" ? "staged" : "working", paths });
  const reviewed = files.filter(({ path }) => reviews.statusOf(path) === "reviewed").length;
  /** `undefined` quando a seleção junta arquivos de projetos diferentes. */
  const projectOf = (paths: string[]): string | null | undefined =>
    (repo.projects.length === 0 ? null : repo.projects.find((project) => paths.every((path) => path.startsWith(`${project.path}/`)))?.path);
  const pickedProject = projectOf(picks.paths);
  const canCommitAll = files.length > 0 && (project !== null || (!hasMany && wanted === "" && repo.projects.length === 0));
  const renderFiles = (group: Group) => group.files.map((file) => (
    <FileItem
      key={`${target}:${file.path}`}
      file={file}
      prefix={group.prefix}
      comments={comments.filter(({ path }) => path === file.path).length}
      current={file === selected}
      picked={picks.has(file.path)}
      review={reviews.statusOf(file.path)}
      discardLabel={discardLabel(affectedBy(file.path))}
      onClick={(event) => clickFile(event, file.path)}
      onMenu={(event) => openMenu(event, affectedBy(file.path), file.path)}
      onDiscard={() => setDiscarding(affectedBy(file.path))}
    />
  ));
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
        {project === null && (
          <FolderButtons
            canExpand={keys.some((key) => closed.includes(key))} canCollapse={keys.some((key) => !closed.includes(key))}
            onExpand={() => setClosed([])} onCollapse={() => setClosed(keys)}
          />
        )}
      </div>
      {(allGroups.length > 1 || query !== "") && (
        <div className="side-tools">
          <input
            type="search" className="tree-filter" aria-label={searchLabel} placeholder={searchLabel}
            value={query} onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      )}
      <p className="total">
        {groups.length === 0 && wanted !== "" ? "Nada encontrado." : files.length === 0 ? "Nenhum arquivo alterado." : (
          <>
            {reviewed > 0 ? `${reviewed} de ${files.length} revisados` : files.length === 1 ? "1 arquivo" : `${files.length} arquivos`}
            <Counts additions={totalOf(files, "additions")} deletions={totalOf(files, "deletions")} />
          </>
        )}
        <span className="space" />
        {onUndoDiscard && (
          <button className="icon-button" aria-label="Desfazer a última recusa" title="Desfazer a última recusa" disabled={offline} onClick={onUndoDiscard}><Icon name="redo" /></button>
        )}
        {canCommitAll && (
          <button className="button" aria-label={project === null ? undefined : `Comitar ${project}`} disabled={offline} onClick={() => commit(project)}>
            Comitar
          </button>
        )}
      </p>
      {files.length > 1 && (
        <div className="picks" onKeyDown={onKeyDown}>
          <label title={hasMany ? "Limpar seleção (Esc)" : "Ctrl+clique seleciona vários; Shift+clique, um intervalo; Ctrl+A, tudo"}>
            <input
              type="checkbox" checked={isAllPicked}
              ref={(input) => {
                if (input) input.indeterminate = hasMany && !isAllPicked;
              }}
              onChange={hasMany ? picks.clear : picks.all}
            />
            {hasMany ? `${picks.paths.length} selecionados` : "Selecionar tudo"}
          </label>
          {hasMany && (
            <>
              <button
                className="button" disabled={offline || pickedProject === undefined}
                title={pickedProject === undefined ? "Selecione arquivos de um projeto só" : undefined}
                onClick={() => pickedProject !== undefined && commit(pickedProject, picks.paths)}
              >
                Comitar
              </button>
              <button className="button danger" disabled={offline} onClick={() => setDiscarding(picks.paths)}>Recusar</button>
            </>
          )}
        </div>
      )}
      <div className="files" onKeyDown={onKeyDown}>
        {groups.map((group) => {
          const { key, name, plain, error } = group;
          if (plain) return <PlainFolder key={key} name={name} offline={offline} onCreateGit={() => onCreateGit(key)} />;
          if (project !== null) {
            if (error) return <p key={key} className="message error">{error}</p>;
            return <ul key={key}>{renderFiles(group)}</ul>;
          }
          const open = !closed.includes(key);
          const inside = group.files.map((file) => file.path);
          return (
            <section key={key} className="group" aria-label={name}>
              <GroupTitle
                group={group} open={open} picked={inside.length > 0 && inside.every(picks.has)} offline={offline}
                onClick={(event) => (event.ctrlKey || event.metaKey ? picks.toggle(inside) : toggle(key))}
                onMenu={(event) => openMenu(event, inside, null)} onCommit={() => commit(key)}
              />
              {open && error && <p className="message error">{error}</p>}
              {open && !error && group.files.length === 0 && <p className="nothing">Nada mudou.</p>}
              {open && <ul>{renderFiles(group)}</ul>}
            </section>
          );
        })}
      </div>
      {menu && <Menu label="Ações das mudanças" x={menu.x} y={menu.y} items={menuItems(menu)} onClose={() => setMenu(null)} />}
      {discarding && (
        <DiscardDialog
          files={files.filter(({ path }) => discarding.includes(path))} target={target} offline={offline}
          onDiscard={onDiscard} onClose={() => setDiscarding(null)}
        />
      )}
    </>
  );
}
