import { useState } from "react";
import type { Results } from "@studio/server/protocol";
import { shortHash } from "../history.ts";
import { Icon } from "../Icon.tsx";
import { Resizer } from "../Resizer.tsx";
import type { Loaded } from "../useLoaded.ts";
import { Avatar, RefBadges } from "./CommitList.tsx";
import { Counts, StatusBadge, totalOf } from "./FileList.tsx";

const MAX_FILES = 500;
/** Rebase e amend mudam a data do commit, mas não a de quando ele foi escrito. */
const SAME_TIME_MS = 60_000;

const fullDate = (time: number) => new Date(time).toLocaleString("pt-BR", { dateStyle: "long", timeStyle: "short" });

type Props = {
  loaded: Loaded<Results["history.commit"]> | null;
  branch: string | null;
  /** Arquivo aberto. */
  openPath: string | null;
  onOpenFile: (path: string) => void;
  onSelect: (hash: string) => void;
};

/** Use com `key={hash}`. */
export function CommitDetail({ loaded, branch, openPath, onOpenFile, onSelect }: Props) {
  const [copied, setCopied] = useState(false);

  const renderCommit = ({ hash, title, body, author, email, committer, time, authoredAt, parents, refs, files }: Results["history.commit"]) => (
    <>
      <header>
        <h2>{title || "(sem mensagem)"}</h2>
        <p className="commit-author">
          <Avatar name={author} email={email} />
          <span><b>{author}</b><small>{email}</small></span>
        </p>
        <dl>
          <dt>Data</dt><dd>{fullDate(time)}</dd>
          {Math.abs(time - authoredAt) > SAME_TIME_MS && <><dt>Escrito em</dt><dd>{fullDate(authoredAt)}</dd></>}
          {committer !== author && <><dt>Comitado por</dt><dd>{committer}</dd></>}
          <dt>Hash</dt>
          <dd>
            <code title={hash}>{shortHash(hash)}</code>
            <button
              className="icon-button" aria-label="Copiar hash" title={copied ? "Copiado" : "Copiar hash completo"}
              onClick={() => void navigator.clipboard.writeText(hash).then(() => setCopied(true), () => {})}
            >
              <Icon name={copied ? "check" : "copy"} />
            </button>
          </dd>
          {parents.length > 0 && (
            <>
              <dt>{parents.length === 1 ? "Anterior" : "Merge de"}</dt>
              <dd>{parents.map((parent) => <button key={parent} className="link" title="Ver este commit" onClick={() => onSelect(parent)}><code>{shortHash(parent)}</code></button>)}</dd>
            </>
          )}
          {refs.length > 0 && <><dt>Branches e tags</dt><dd className="commit-refs"><RefBadges refs={refs} branch={branch} /></dd></>}
        </dl>
      </header>
      <div className="commit-body">
        {body !== "" && <pre>{body}</pre>}
        <h3>
          {files.length === 1 ? "1 arquivo" : `${files.length} arquivos`}
          {files.length > 0 && <Counts additions={totalOf(files, "additions")} deletions={totalOf(files, "deletions")} />}
        </h3>
        {parents.length > 1 && <p>O que o merge trouxe para a branch.</p>}
        <ul>
          {files.slice(0, MAX_FILES).map((file) => {
            const { path, oldPath, status, additions, deletions } = file;
            const split = path.lastIndexOf("/") + 1;
            return (
              <li key={path} className="row" data-selected={path === openPath}>
                <button className="select" title={oldPath === null ? path : `${oldPath} → ${path}`} aria-current={path === openPath} onClick={() => onOpenFile(path)}>
                  <StatusBadge status={status} />
                  <span className="path"><span className={status === "deleted" ? "gone" : undefined}>{path.slice(split)}</span><small>{path.slice(0, split)}</small></span>
                  <Counts additions={additions} deletions={deletions} />
                </button>
              </li>
            );
          })}
        </ul>
        {files.length > MAX_FILES && <p>E mais {files.length - MAX_FILES} arquivos.</p>}
      </div>
    </>
  );

  return (
    <aside className="session-detail commit-detail" aria-label="Commit escolhido">
      <Resizer name="detail" label="Largura dos detalhes" edge="left" />
      {!loaded ? <p className="empty">Carregando…</p>
        : "error" in loaded ? <p className="empty" role="alert">{loaded.error}</p>
        : renderCommit(loaded.value)}
    </aside>
  );
}
