import { useState } from "react";
import { Icon } from "../Icon.tsx";

export function LinkActions({ link, label = "Copiar" }: { link: string; label?: string }) {
  const [copied, setCopied] = useState<string | null>(null);
  const isCopied = copied === link;
  return (
    <>
      <button className="button primary" title={link} onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(link), () => {})}>
        <Icon name={isCopied ? "check" : "copy"} />{isCopied ? "Copiado" : label}
      </button>
      <a className="button" href={link} title={link} target="_blank" rel="noreferrer">Abrir</a>
    </>
  );
}
