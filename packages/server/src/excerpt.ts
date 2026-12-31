/** Ignora acentos e maiúsculas sem mudar o tamanho do texto, para as posições valerem no original. */
const fold = (text: string) => text.replace(/[^\x00-\x7f]/g, (char) => char.normalize("NFD")[0]!).toLowerCase();

export type Excerpt = { before: string; match: string; after: string };

const oneLine = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim();

/** Primeira linha que contém o texto buscado, com o que há em volta. */
export function findExcerpt(lines: string[], query: string, around = 60): Excerpt | null {
  const wanted = fold(oneLine(query));
  if (wanted === "") return null;
  for (const line of lines) {
    const text = oneLine(line);
    const start = fold(text).indexOf(wanted);
    if (start < 0) continue;
    const end = start + wanted.length;
    return {
      before: (start > around ? "…" : "") + text.slice(Math.max(0, start - around), start),
      match: text.slice(start, end),
      after: text.slice(end, end + 2 * around) + (text.length > end + 2 * around ? "…" : ""),
    };
  }
  return null;
}
