import { useState, type KeyboardEvent } from "react";
import { describeLines, type Comment } from "../comments.ts";

type Props = { draft: Comment; onSave: (comment: Comment) => void; onClose: () => void };

export function CommentBox({ draft, onSave, onClose }: Props) {
  const [text, setText] = useState(draft.text);

  const save = () => {
    if (text.trim() !== "") onSave({ ...draft, text: text.trim() });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") onClose();
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) save();
  };

  return (
    <div className="comment">
      <label>
        Comentar {describeLines(draft.lines)} {draft.lines.side === "original" && "(versão anterior)"}
        <textarea
          autoFocus
          onFocus={({ currentTarget: el }) => el.setSelectionRange(el.value.length, el.value.length)}
          rows={2}
          placeholder="Peça uma mudança, uma sugestão ou tire uma dúvida"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
      </label>
      <div className="actions">
        <small>Fica guardado até você enviar ao Claude.</small>
        <button className="button" onClick={onClose}>Cancelar <kbd>Esc</kbd></button>
        <button className="button primary" disabled={text.trim() === ""} onClick={save}>Salvar comentário <kbd>Ctrl Enter</kbd></button>
      </div>
    </div>
  );
}
