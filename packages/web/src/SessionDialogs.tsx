import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Icon } from "./Icon.tsx";
import { countSessions } from "./sessions.ts";

/** Só o começo do clique conta: selecionar um texto e soltar o mouse fora não fecha. */
function isBackdrop({ target, currentTarget, clientX, clientY }: MouseEvent): boolean {
  const { left, right, top, bottom } = currentTarget.getBoundingClientRect();
  return target === currentTarget && (clientX < left || clientX > right || clientY < top || clientY > bottom);
}

type DialogProps = { title: string; className?: string; heading?: ReactNode; onClose: () => void; children: ReactNode };

export function Dialog({ title, className = "", heading = <h2>{title}</h2>, onClose, children }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current!.showModal(), []);
  return (
    <dialog
      ref={dialog} className={`session-dialog ${className}`} aria-label={title} onClose={onClose}
      onMouseDown={(event) => isBackdrop(event) && onClose()}
    >
      {heading}
      {children}
    </dialog>
  );
}

type RemoveProps = { count: number; canArchive: boolean; onArchive: () => void; onRemove: () => void; onClose: () => void };

export function RemoveDialog({ count, canArchive, onArchive, onRemove, onClose }: RemoveProps) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current!.focus(), []);
  return (
    <Dialog title={`Remover ${countSessions(count)}?`} onClose={onClose}>
      <p>
        {count === 1 ? "A conversa sai" : "As conversas saem"} do computador, e não dá mais para continuar no terminal. Não dá para desfazer.
        O código dos repositórios não muda.
      </p>
      <div className="actions">
        {canArchive && <button className="link" onClick={onArchive}>Arquivar em vez disso</button>}
        <button ref={cancel} className="button" onClick={onClose}>Cancelar</button>
        <button className="button danger" onClick={onRemove}><Icon name="trash" />Remover {countSessions(count)}</button>
      </div>
    </Dialog>
  );
}

type TagProps = { count: number; current: string | null; known: string[]; onSave: (tag: string | null) => void; onClose: () => void };

export function TagDialog({ count, current, known, onSave, onClose }: TagProps) {
  const [tag, setTag] = useState(current ?? "");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current!.select(), []);
  return (
    <Dialog title={count === 1 ? "Etiqueta da sessão" : `Etiquetar ${countSessions(count)}`} onClose={onClose}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (tag.trim() !== "") onSave(tag.trim());
      }}
      >
        <input ref={input} aria-label="Etiqueta" placeholder="Nome da etiqueta" maxLength={40} value={tag} onChange={(event) => setTag(event.target.value)} />
        {known.length > 0 && (
          <div className="known-tags">
            {known.map((name) => (
              <button key={name} type="button" className="button" onClick={() => onSave(name)}><Icon name="tag" size={12} />{name}</button>
            ))}
          </div>
        )}
        <div className="actions">
          <button type="button" className="link" onClick={() => onSave(null)}>Tirar etiqueta</button>
          <button type="button" className="button" onClick={onClose}>Cancelar</button>
          <button className="button primary" disabled={tag.trim() === ""}>Salvar</button>
        </div>
      </form>
    </Dialog>
  );
}
