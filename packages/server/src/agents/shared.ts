import path from "node:path";

const MAX_DETAIL_LENGTH = 100_000;

export const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;

export const clip = (text: string) => (text.length > MAX_DETAIL_LENGTH ? `${text.slice(0, MAX_DETAIL_LENGTH)}\n… (cortado)` : text);

/** Relativo à pasta da sessão, se estiver dentro dela. */
export function shownPath(cwd: string, file: string): string {
  const relative = path.relative(cwd, file);
  return (relative.startsWith("..") || path.isAbsolute(relative) ? file : relative).replaceAll("\\", "/");
}

/** Em uma linha, o que mais identifica o pedido feito a uma ferramenta. */
export function describeInput(input: Record<string, unknown>): string {
  for (const key of ["command", "file_path", "notebook_path", "pattern", "url", "query", "description"]) {
    if (typeof input[key] === "string") return input[key];
  }
  return JSON.stringify(input);
}

export const listInput = (input: Record<string, unknown>) => Object.entries(input)
  .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`).join("\n");
