import { useEffect, useState, type MouseEvent } from "react";
import type { Results, SessionInfo } from "@studio/server/protocol";
import { ApprovalCard } from "../ApprovalCard.tsx";
import { ChatMessage } from "../Chat.tsx";
import type { Connection } from "../connection.ts";
import { Icon } from "../Icon.tsx";
import { Resizer } from "../Resizer.tsx";
import { statusLabels } from "../sessions.ts";

type Props = {
  session: SessionInfo;
  connection: Connection;
  offline: boolean;
  opening: boolean;
  report: (request: Promise<unknown>) => void;
  onOpen: () => void;
  onRename: () => void;
  onDuplicate: () => void;
  onArchive: () => void;
  onRemove: () => void;
  onMenu: (event: MouseEvent) => void;
};

/** Use com `key={session.id}`. */
export function SessionDetail({ session, connection, offline, opening, report, onOpen, onRename, onDuplicate, onArchive, onRemove, onMenu }: Props) {
  const { id, agent, resumeCommand, title, status, detail, updatedAt, repo, root, branch, tag, archived, isHere } = session;
  const [preview, setPreview] = useState<Results["sessions.preview"] | null>(null);
  const [folder, setFolder] = useState<Results["sessions.folder"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    connection.request("sessions.preview", { session: id }).then(
      (value) => active && (setPreview(value), setError(null)),
      (reason: Error) => active && setError(reason.message),
    );
    return () => void (active = false);
  }, [connection, id, status, detail, updatedAt]);

  useEffect(() => {
    let active = true;
    connection.request("sessions.folder", { session: id }).then(
      (value) => active && setFolder(value),
      (reason: Error) => active && setFolder({ type: "blocked", reason: reason.message }),
    );
    return () => void (active = false);
  }, [connection, id]);

  const { icon, label } = archived ? { icon: "archive" as const, label: "Arquivada" } : statusLabels[status];
  const approval = preview?.approvals[0];
  const branchMoved = folder?.type === "ready" && branch !== null && folder.branch !== null && folder.branch !== branch;
  const copy = () => void navigator.clipboard.writeText(resumeCommand).then(() => setCopied(true), () => {});

  return (
    <aside className="session-detail" aria-label="Sessão escolhida">
      <Resizer name="detail" label="Largura dos detalhes" edge="left" />
      <header>
        <div className="session-title">
          <h2>{title}</h2>
          <button className="icon-button" aria-label="Renomear" title="Renomear" disabled={offline} onClick={onRename}><Icon name="pencil" /></button>
          <button className="icon-button" aria-label="Mais ações" title="Mais ações" disabled={offline} onClick={onMenu}><Icon name="dots" /></button>
        </div>
        <dl>
          <dt>Situação</dt><dd data-needs={status === "approval" || status === "answered"}><Icon name={icon} />{label}</dd>
          <dt>Assistente</dt><dd>{agent.name}</dd>
          <dt>Repositório</dt><dd title={root ?? undefined}>{repo}</dd>
          <dt>Branch</dt><dd>{branch ?? <span>Nenhuma</span>}</dd>
          <dt>Etiqueta</dt><dd>{tag ?? <span>Nenhuma</span>}</dd>
        </dl>
      </header>
      <div className="session-last">
        <h3>Onde parou</h3>
        {error && <p className="message error" role="alert">{error}</p>}
        {preview?.items.map((item, index) => (
          <ChatMessage
            key={item.type === "tool" ? item.id : index} item={item}
            loadTool={(tool) => connection.request("sessions.tool", { session: id, tool })}
          />
        ))}
        {preview?.items.length === 0 && <p className="empty">Nenhuma mensagem nesta sessão.</p>}
        {preview && approval && (
          <ApprovalCard
            key={approval.id} approval={approval} agent={agent.name} total={preview.approvals.length} offline={offline}
            onAnswer={(allow) => report(connection.request("chat.answer", { approvalId: approval.id, allow }))}
          />
        )}
      </div>
      <footer>
        {folder?.type === "blocked" && (
          <p><Icon name="warning" /><span>Não dá para abrir aqui: {folder.reason}. Use o comando abaixo no terminal.</span></p>
        )}
        {folder?.type === "ready" && (!isHere || branchMoved) && (
          <p>
            <Icon name="branch" />
            <span>
              {!isHere && <>{status === "idle" ? "Continuar" : "A sessão"} abre <b>{folder.name}</b>. </>}
              {branchMoved && <>A sessão parou em <b>{branch}</b>, mas a pasta está em <b>{folder.branch}</b>. A branch não muda sozinha.</>}
            </span>
          </p>
        )}
        <button className={`button large ${approval ? "" : "primary"}`} disabled={offline || opening || folder?.type === "blocked"} onClick={onOpen}>
          {opening ? "Abrindo…" : status === "idle" ? "Continuar sessão" : "Abrir sessão"}
        </button>
        <div>
          <button className="button" disabled={offline} onClick={onDuplicate}><Icon name="copy" />Duplicar</button>
          <button className="button" disabled={offline} onClick={onArchive}><Icon name="archive" />{archived ? "Desarquivar" : "Arquivar"}</button>
          <button className="button" disabled={offline} onClick={onRemove}><Icon name="trash" />Remover</button>
        </div>
        <div className="resume" title={root ? `Rode na pasta ${root}` : undefined}>
          <code>{resumeCommand}</code>
          <button className="icon-button" aria-label="Copiar comando" title={copied ? "Copiado" : "Copiar comando"} onClick={copy}><Icon name={copied ? "check" : "copy"} /></button>
        </div>
      </footer>
    </aside>
  );
}
