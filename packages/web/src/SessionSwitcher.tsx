import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SessionInfo } from "@studio/server/protocol";
import { Icon } from "./Icon.tsx";
import { describeTime, isStopped, isWorking, needsYou, normalize, statusLabels, useNow } from "./sessions.ts";

/** Sem busca, só as mais recentes de cada grupo; o resto fica na aba Sessões. */
const MAX_RECENT = 8;

type Props = {
  title: string;
  sessions: SessionInfo[];
  currentId: string | undefined;
  onChoose: (session: SessionInfo) => void;
  onClose: () => void;
  footer?: ReactNode;
};

/** Lista para escolher uma sessão. */
export function SessionSwitcher({ title, sessions, currentId, onChoose, onClose, footer }: Props) {
  const [query, setQuery] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const now = useNow();
  useEffect(() => dialog.current!.showModal(), []);

  const wanted = normalize(query.trim());
  const found = sessions.filter(({ title, agent, repo, branch }) => normalize(`${title} ${agent.name} ${repo} ${branch ?? ""}`).includes(wanted));
  const stopped = found.filter(isStopped);
  const limit = wanted === "" ? MAX_RECENT : stopped.length;
  const groups = [
    { title: "Precisam de você", sessions: found.filter(needsYou) },
    { title: "Trabalhando", sessions: found.filter(isWorking) },
    { title: "Neste repositório", sessions: stopped.filter(({ isHere }) => isHere).slice(0, limit) },
    { title: "Outras pastas", sessions: stopped.filter(({ isHere }) => !isHere).slice(0, limit) },
  ].filter((group) => group.sessions.length > 0);
  const first = groups[0]?.sessions[0];

  return (
    <dialog
      ref={dialog} className="switcher" aria-label={title} onClose={onClose}
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      <div className="switcher-body">
        <h2>{title}</h2>
        <input
          autoFocus aria-label="Buscar sessão" placeholder="Buscar sessão…" spellCheck={false} value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && wanted !== "" && first && onChoose(first)}
        />
        <div className="switcher-list">
          {groups.map((group) => (
            <section key={group.title} aria-label={group.title}>
              <h3 className="session-group">{group.title} <span>{group.sessions.length}</span></h3>
              {group.sessions.map((session) => {
                const { icon, label } = statusLabels[session.status];
                return (
                  <button key={session.id} className="switcher-row" data-needs={needsYou(session)} onClick={() => onChoose(session)}>
                    <Icon name={icon} />
                    <span className="session-text">
                      <b>{session.title}</b>
                      <small>{session.status !== "idle" && `${label}. `}{[session.agent.name, session.repo, session.branch].filter(Boolean).join(", ")}</small>
                    </span>
                    {session.id === currentId ? <small>Aberta aqui</small> : <small>{describeTime(session.updatedAt, now)}</small>}
                  </button>
                );
              })}
            </section>
          ))}
          {groups.length === 0 && <p className="empty">{wanted === "" ? "Nenhuma sessão ainda." : "Nenhuma sessão com esse nome."}</p>}
        </div>
        {footer && <footer>{footer}</footer>}
      </div>
    </dialog>
  );
}
