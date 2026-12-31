import { useState, type ReactNode } from "react";
import type { DiffTarget } from "@studio/plugin-api";
import type { Comment } from "../comments.ts";
import type { LineSelection } from "../editor.ts";
import { CommentBox } from "./CommentBox.tsx";

/** O comentário sendo escrito e o formulário dele. */
export type Draft = { comment: Comment; box: ReactNode };

export function useDraft(onSave: (comment: Comment) => void) {
  const [comment, setComment] = useState<Comment | null>(null);
  const close = () => setComment(null);
  const save = (saved: Comment) => {
    onSave(saved);
    close();
  };
  const draft: Draft | null = comment && {
    comment,
    box: <CommentBox key={comment.id} draft={comment} onSave={save} onClose={close} />,
  };
  return {
    draft,
    start: (target: DiffTarget, path: string, lines: LineSelection) =>
      setComment({ id: crypto.randomUUID(), target, path, lines, text: "" }),
    edit: setComment,
    close,
  };
}
