import { useState } from "react";
import type { SessionInfo } from "@studio/server/protocol";
import { describeLines, type Comment } from "../comments.ts";
import { Icon } from "../Icon.tsx";
import { Resizer } from "../Resizer.tsx";
import { SessionSwitcher } from "../SessionSwitcher.tsx";

const countComments = (count: number) => (count === 1 ? "1 comentário" : `${count} comentários`);

type Props = {
  comments: Comment[];
  sessions: SessionInfo[];
  currentId: string | undefined;
  offline: boolean;
  open: boolean;
  onToggle: () => void;
  onEdit: (comment: Comment) => void;
  onRemove: (ids: string[]) => void;
  /** Sem `session`, vai para a sessão aberta. */
  onSend: (comments: Comment[], session?: SessionInfo) => Promise<void>;
};

export function CommentList({ comments, sessions, currentId, offline, open, onToggle, onEdit, onRemove, onSend }: Props) {
  const [checked, setChecked] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Comentários esperando a escolha da sessão. */
  const [choosing, setChoosing] = useState<Comment[] | null>(null);
  if (comments.length === 0) return null;

  const selected = comments.filter(({ id }) => checked.includes(id));
  const cannotSend = sending || offline;
  const toggle = (id: string) =>
    setChecked(checked.includes(id) ? checked.filter((item) => item !== id) : [...checked, id]);
  const send = (list: Comment[], session?: SessionInfo) => {
    setChoosing(null);
    setSending(true);
    setError(null);
    onSend(list, session)
      .then(() => onRemove(list.map(({ id }) => id)), (reason: Error) => setError(reason.message))
      .finally(() => setSending(false));
  };
  const openTitle = `Enviar para a sessão aberta: ${sessions.find(({ id }) => id === currentId)?.title ?? "Nova sessão"}`;
  const toggleLabel = open ? "Recolher comentários" : "Mostrar comentários";

  return (
    <section className="comments" data-open={open} aria-label="Comentários não enviados">
      {open && <Resizer name="comments" label="Altura dos comentários" edge="top" />}
      <div className="comments-bar">
        <button className="icon-button" aria-label={toggleLabel} title={toggleLabel} aria-expanded={open} onClick={onToggle}>
          <Icon name={open ? "down" : "up"} />
        </button>
        <h2>Comentários não enviados</h2>
        <span className="count">{comments.length}</span>
        {offline && <small>Envio volta com a conexão</small>}
        <span className="space" />
        <button
          className="button" title="Escolher a sessão que vai receber" aria-haspopup="dialog" disabled={cannotSend}
          onClick={() => setChoosing(open && selected.length > 0 ? selected : comments)}
        >
          {open && selected.length > 0 ? `Enviar ${selected.length === 1 ? "selecionado" : "selecionados"} para…` : "Enviar todos para…"}
        </button>
        {open && selected.length > 0 && (
          <button className="button" title={openTitle} disabled={cannotSend} onClick={() => send(selected)}>
            {selected.length === 1 ? "Enviar selecionado" : "Enviar selecionados"} ({selected.length})
          </button>
        )}
        <button className="button primary" title={openTitle} disabled={cannotSend} onClick={() => send(comments)}>Enviar todos ({comments.length})</button>
      </div>
      {error && <p className="message error" role="alert">{error}</p>}
      {open && (
        <ul>
          {comments.map((comment) => {
            const place = `${comment.path}, ${describeLines(comment.lines)}`;
            return (
              <li key={comment.id} className={checked.includes(comment.id) ? "checked" : undefined}>
                <input
                  type="checkbox"
                  aria-label={`Selecionar comentário de ${place}`}
                  checked={checked.includes(comment.id)}
                  disabled={cannotSend}
                  onChange={() => toggle(comment.id)}
                />
                <small title={place}>{comment.path.split("/").at(-1)}, {describeLines(comment.lines)}</small>
                <span title={comment.text}>{comment.text}</span>
                <button className="link" title={openTitle} disabled={cannotSend} onClick={() => send([comment])}>Enviar</button>
                <button className="link" title="Escolher a sessão que vai receber" aria-haspopup="dialog" disabled={cannotSend} onClick={() => setChoosing([comment])}>Enviar para…</button>
                <button className="icon-button" aria-label={`Editar comentário de ${place}`} title="Editar" disabled={sending} onClick={() => onEdit(comment)}>
                  <Icon name="pencil" />
                </button>
                <button className="icon-button" aria-label={`Remover comentário de ${place}`} title="Remover" disabled={sending} onClick={() => onRemove([comment.id])}>
                  <Icon name="trash" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {choosing && (
        <SessionSwitcher
          title={`Enviar ${countComments(choosing.length)} para`} sessions={sessions} currentId={currentId}
          onChoose={(session) => send(choosing, session)} onClose={() => setChoosing(null)}
        />
      )}
    </section>
  );
}
