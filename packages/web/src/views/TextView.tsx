import DOMPurify from "dompurify";
import { marked } from "marked";
import { useMemo } from "react";

/** Com `breaks`, cada quebra de linha do texto aparece na tela. */
export function TextView({ markdown, breaks = false }: { markdown: string; breaks?: boolean }) {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(markdown, { async: false, breaks })), [markdown, breaks]);
  return <article className="text" dangerouslySetInnerHTML={{ __html: html }} />;
}
