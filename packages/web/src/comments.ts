import { useEffect, useState } from "react";
import type { DiffTarget } from "@studio/plugin-api";
import type { LineSelection } from "./editor.ts";

export type Comment = { id: string; target: DiffTarget; path: string; lines: LineSelection; text: string };

/** O comentário fala do arquivo como está em disco, e não do stage nem de uma versão anterior. */
export const isAboutCurrentFile = ({ target, lines }: Comment) => target !== "staged" && lines.side === "modified";

/** Só o que não dá para ler direto do arquivo precisa dizer de qual versão é. */
const versionLabels: Record<DiffTarget, Record<LineSelection["side"], string>> = {
  working: { original: " (último commit)", modified: "" },
  staged: { original: " (último commit)", modified: " (stage)" },
  unstaged: { original: " (stage)", modified: "" },
};

export const describeLines = ({ startLine, endLine }: LineSelection) =>
  startLine === endLine ? `linha ${startLine}` : `linhas ${startLine}–${endLine}`;

/** A IA procura o arquivo a partir da pasta da sessão, que pode não ser a pasta aberta. */
function pathFrom(sessionRoot: string, repoRoot: string, path: string): string {
  const clean = (dir: string) => dir.replaceAll("\\", "/").replace(/\/$/, "");
  const full = `${clean(repoRoot)}/${path}`;
  const base = `${clean(sessionRoot)}/`;
  const isWindows = /^[a-z]:/i.test(full);
  const isInside = isWindows ? full.toLowerCase().startsWith(base.toLowerCase()) : full.startsWith(base);
  return isInside ? full.slice(base.length) : full;
}

export function buildPrompt(comments: Comment[], repoRoot: string, sessionRoot: string): string {
  return comments.map(({ target, path, lines: { side, startLine, endLine, code }, text }) => {
    const range = startLine === endLine ? startLine : `${startLine}-${endLine}`;
    const message = `${pathFrom(sessionRoot, repoRoot, path)}:${range}${versionLabels[target][side]}\n${text}`;
    if (typeof code !== "string") return message;

    const fenceLength = (code.match(/`{3,}/g) ?? []).reduce((length, ticks) => Math.max(length, ticks.length + 1), 3);
    const fence = "`".repeat(fenceLength);
    return `${message}\n\n${fence}\n${code}\n${fence}`;
  }).join("\n\n");
}

function readComments(key: string): Comment[] {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? "[]") as Comment[];
  } catch {
    return [];
  }
}

/** Guarda na aba os comentários ainda não enviados, para sobreviverem à troca de painel e a um F5. */
export function useComments(repoRoot: string) {
  const key = `studio-comments:${repoRoot}`;
  const [comments, setComments] = useState(() => readComments(key));
  useEffect(() => sessionStorage.setItem(key, JSON.stringify(comments)), [key, comments]);

  return {
    comments,
    save: (comment: Comment) => setComments((all) =>
      all.some(({ id }) => id === comment.id) ? all.map((item) => (item.id === comment.id ? comment : item)) : [...all, comment]),
    remove: (ids: string[]) => setComments((all) => all.filter(({ id }) => !ids.includes(id))),
  };
}
