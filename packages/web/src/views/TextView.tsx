import DOMPurify from "dompurify";
import { marked } from "marked";
import { useMemo } from "react";

export function TextView({ markdown }: { markdown: string }) {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(markdown, { async: false })), [markdown]);
  return <article className="text" dangerouslySetInnerHTML={{ __html: html }} />;
}
