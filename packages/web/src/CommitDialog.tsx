import { useState, type FormEvent, type KeyboardEvent } from "react";
import type { DiffFile } from "@studio/plugin-api";
import type { AppState } from "@studio/server/protocol";
import type { Connection } from "./connection.ts";
import { Icon } from "./Icon.tsx";
import { Dialog } from "./SessionDialogs.tsx";
import { useLoaded } from "./useLoaded.ts";
import { Counts, StatusBadge, totalOf } from "./views/FileList.tsx";

/** `project` é a pasta do projeto, ou `null` quando a pasta aberta é o repositório. */
export type CommitRequest = {
  project: string | null;
  target: "working" | "staged";
  /** Só estes arquivos; `null` inclui todos. */
  paths: string[] | null;
};

const countFiles = (files: DiffFile[]) => (files.length === 1 ? "1 arquivo" : `${files.length} arquivos`);

export function fullPath(root: string, project: string | null): string {
  if (project === null) return root;
  const separator = root.includes("\\") ? "\\" : "/";
  return `${root.replace(/[\\/]$/, "")}${separator}${project.replaceAll("/", separator)}`;
}

type Props = {
  request: CommitRequest;
  repo: AppState["repo"];
  revision: number;
  connection: Connection;
  offline: boolean;
  /** Sessão que recebe o pedido. */
  sessionTitle: string;
  /** Nome da IA dessa sessão. */
  agent: string;
  onSend: (text: string) => Promise<unknown>;
  onSent: () => void;
  onCommitted: (repository: string, title: string) => void;
  onClose: () => void;
};

export function CommitDialog({ request, repo, revision, connection, offline, sessionTitle, agent, onSend, onSent, onCommitted, onClose }: Props) {
  const { project, paths } = request;
  const [author, setAuthor] = useState<"agent" | "user">("agent");
  const [target, setTarget] = useState(request.target);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { root } = repo;
  const name = project ?? repo.name;
  const branch = project === null ? repo.branch : repo.projects.find(({ path }) => path === project)?.branch;
  const innerPath = (path: string) => (project === null ? path : path.slice(project.length + 1));
  const prompt = paths === null ? `Faça o commit das mudanças do repositório ${fullPath(root, project)}`
    : `Faça o commit só destes arquivos do repositório ${fullPath(root, project)}:\n${paths.map((path) => `- ${innerPath(path)}`).join("\n")}`;

  const loaded = useLoaded("commit", revision, async () => {
    const [working, staged] = await Promise.all((["working", "staged"] as const).map(async (option) => {
      const { files } = await connection.request("git.diff", { target: option });
      // Outros repositórios git dentro deste, com barra no fim, não entram no commit.
      return files.filter(({ path }) => !path.endsWith("/") && (project === null || path.startsWith(`${project}/`)) && (paths === null || paths.includes(path)));
    }));
    return { working: working!, staged: staged! };
  });
  const changes = loaded && "value" in loaded ? loaded.value : null;
  const files = changes?.[target] ?? [];
  const canCommit = !busy && !offline && files.length > 0 && title.trim() !== "";
  const problem = error ?? (loaded && "error" in loaded ? loaded.error : null);

  const run = (action: Promise<unknown>, onDone: () => void) => {
    setBusy(true);
    setError(null);
    action.then(onDone, (reason: Error) => {
      setError(reason.message);
      setBusy(false);
    });
  };
  const send = () => run(onSend(prompt), onSent);
  const commit = (event?: FormEvent) => {
    event?.preventDefault();
    if (canCommit) run(connection.request("git.commit", { root, project, target, paths: paths && files.map(({ path }) => path), title, message }), () => onCommitted(name, title.trim()));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) commit();
  };

  return (
    <Dialog title={`Comitar ${name}`} onClose={onClose}>
      <div className="commit">
        {branch && <small className="commit-branch"><Icon name="branch" size={14} />{branch}</small>}
        <div className="segmented" role="group" aria-label="Quem escreve o commit">
          <button type="button" aria-pressed={author === "agent"} disabled={busy} onClick={() => setAuthor("agent")}>Pedir ao {agent}</button>
          <button type="button" aria-pressed={author === "user"} disabled={busy} onClick={() => setAuthor("user")}>Escrever eu mesmo</button>
        </div>
        {author === "agent" ? (
          <>
            <blockquote className="rewind-message">{prompt}</blockquote>
            <p>Vai para a sessão aberta, <b>{sessionTitle}</b>.</p>
            {problem && <p className="message error" role="alert">{problem}</p>}
            <div className="actions">
              <button className="button" onClick={onClose}>Cancelar</button>
              <button className="button primary" disabled={busy || offline} onClick={send}>Enviar ao {agent}</button>
            </div>
          </>
        ) : (
          <form onSubmit={commit}>
            <label>
              Título
              <input autoFocus disabled={busy} value={title} onChange={(event) => setTitle(event.target.value)} onKeyDown={onKeyDown} />
            </label>
            <label>
              Mensagem <small>(opcional)</small>
              <textarea rows={4} disabled={busy} value={message} onChange={(event) => setMessage(event.target.value)} onKeyDown={onKeyDown} />
            </label>
            {changes && (changes.staged.length > 0 || target === "staged") && (
              <div className="segmented" role="group" aria-label="O que entra no commit">
                <button type="button" aria-pressed={target === "working"} disabled={busy} onClick={() => setTarget("working")}>Tudo ({changes.working.length})</button>
                <button type="button" aria-pressed={target === "staged"} disabled={busy} onClick={() => setTarget("staged")}>Só o stage ({changes.staged.length})</button>
              </div>
            )}
            <div className="commit-files">
              <p>
                {!changes ? "Vendo o que mudou…" : files.length === 0 ? "Nada para comitar." : `${countFiles(files)} no commit`}
                {files.length > 0 && <Counts additions={totalOf(files, "additions")} deletions={totalOf(files, "deletions")} />}
              </p>
              <ul>
                {files.map(({ path, status }) => {
                  const inner = innerPath(path);
                  return <li key={path} title={inner}><StatusBadge status={status} /><span>{inner}</span></li>;
                })}
              </ul>
            </div>
            {problem && <p className="message error" role="alert">{problem}</p>}
            <div className="actions">
              <button type="button" className="button" onClick={onClose}>Cancelar</button>
              <button className="button primary" disabled={!canCommit}>{busy ? "Comitando…" : <>Comitar <kbd>Ctrl Enter</kbd></>}</button>
            </div>
          </form>
        )}
      </div>
    </Dialog>
  );
}
