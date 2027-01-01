import { useEffect, useRef, useState } from "react";
import type { AppState, SwitchTarget } from "@studio/server/protocol";
import type { Connection } from "./connection.ts";
import { Icon } from "./Icon.tsx";
import { describeTime, normalize, useNow } from "./sessions.ts";
import { useLoaded } from "./useLoaded.ts";

type Props = {
  repo: AppState["repo"];
  targetProject: string | null;
  revision: number;
  connection: Connection;
  offline: boolean;
  /** Há uma sessão trabalhando. */
  working: boolean;
  onSwitched: (repository: string, branch: string) => void;
  onClose: () => void;
};

/** Troca de branch ou, com um nome que ainda não existe, cria uma. */
export function BranchDialog({ repo, targetProject, revision, connection, offline, working, onSwitched, onClose }: Props) {
  const { root, name, projects } = repo;
  const withGit = projects.filter(({ branch }) => branch !== null).map(({ path }) => path);
  const [project, setProject] = useState(targetProject ?? withGit[0] ?? null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const now = useNow();
  useEffect(() => dialog.current!.showModal(), []);
  const loaded = useLoaded(`branches:${project}`, revision, () => connection.request("git.branches", { project }));
  const branches = loaded && "value" in loaded ? loaded.value : null;
  const currentBranch = branches?.current ?? (project === null ? repo.branch : projects.find(({ path }) => path === project)?.branch);
  const problem = error ?? (loaded && "error" in loaded ? loaded.error : null);

  const wanted = normalize(query.trim());
  const newName = query.trim().replace(/\s+/g, "-");
  const groups = (["local", "remote"] as const).map((type) => ({
    type,
    title: type === "local" ? "Neste computador" : "Só no remoto",
    items: branches?.[type].filter((branch) => normalize(branch.name).includes(wanted)) ?? [],
  })).filter(({ items }) => items.length > 0);
  const canCreate = branches !== null && newName !== "" && !branches.local.some((branch) => branch.name === newName);
  const blocked = busy || offline;

  const run = (to: SwitchTarget) => {
    if (blocked) return;
    setBusy(true);
    setError(null);
    connection.request("git.switch", { root, project, to }).then(
      // A cópia local de "origin/nova" se chama "nova".
      () => onSwitched(project ?? name, to.type === "remote" ? to.name.slice(to.name.indexOf("/") + 1) : to.name),
      (reason: Error) => {
        setError(reason.message);
        setBusy(false);
      },
    );
  };
  const choose = (type: "local" | "remote", branch: string) => (branch === branches?.current ? onClose() : run({ type, name: branch }));
  const chooseFirst = () => {
    if (blocked || wanted === "") return;
    const first = groups[0];
    if (first) choose(first.type, first.items[0]!.name);
    else if (canCreate) run({ type: "new", name: newName });
  };

  return (
    <dialog
      ref={dialog} className="switcher" aria-label="Trocar de branch" onClose={onClose}
      onCancel={(event) => { if (busy) event.preventDefault(); }}
      onClick={(event) => !busy && event.target === event.currentTarget && onClose()}
    >
      <div className="switcher-body">
        <div className="branch-dialog-heading">
          <h2>Trocar de branch</h2>
          <button className="icon-button" aria-label="Fechar" disabled={busy} onClick={onClose}><Icon name="close" /></button>
        </div>
        {targetProject === null && withGit.length > 0 ? (
          <select
            aria-label="Projeto" value={project ?? ""} disabled={busy}
            onChange={(event) => {
              setProject(event.target.value);
              setError(null);
            }}
          >
            {withGit.map((path) => <option key={path}>{path}</option>)}
          </select>
        ) : (
          <p className="branch-context">
            <b>{project ?? name}</b>{currentBranch && <small>Branch atual: {currentBranch}</small>}
          </p>
        )}
        <input
          autoFocus aria-label="Nome da branch" placeholder="Buscar ou digitar o nome de uma nova…" spellCheck={false} value={query}
          onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => event.key === "Enter" && chooseFirst()}
        />
        {problem && <p className="message error" role="alert">{problem}</p>}
        <div className="switcher-list">
          {!loaded && <p className="empty">Carregando…</p>}
          {canCreate && (
            <button className="switcher-row" disabled={blocked} onClick={() => run({ type: "new", name: newName })}>
              <Icon name="plus" /><span className="session-text"><b>Criar {newName}</b><small>A partir de {branches.current ?? "onde você está"}</small></span>
            </button>
          )}
          {groups.map(({ type, title, items }) => (
            <section key={type} aria-label={title}>
              <h3 className="session-group">{title} <span>{items.length}</span></h3>
              {items.map((branch) => (
                <button key={branch.name} className="switcher-row" disabled={blocked} onClick={() => choose(type, branch.name)}>
                  <Icon name={branch.name === branches?.current ? "check" : "branch"} />
                  <span className="session-text"><b>{branch.name}</b></span>
                  <small>{branch.name === branches?.current ? "Atual" : describeTime(branch.updatedAt, now)}</small>
                </button>
              ))}
            </section>
          ))}
        </div>
        <footer>
          <small>{working ? "Há uma sessão trabalhando: a troca muda os arquivos que ela está usando." : "As mudanças sem commit vão junto."}</small>
        </footer>
      </div>
    </dialog>
  );
}
