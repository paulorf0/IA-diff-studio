import { useEffect, useRef, useState } from "react";
import type { Diff, DiffFile } from "@studio/plugin-api";
import { Icon } from "../Icon.tsx";
import { Dialog } from "../SessionDialogs.tsx";
import { StatusBadge } from "./FileList.tsx";

function describe(target: Diff["target"], files: DiffFile[]): string {
  const isOne = files.length === 1;
  if (target === "staged") return isOne ? "Ele sai do stage. O arquivo em disco não muda." : "Eles saem do stage. Os arquivos em disco não mudam.";
  const version = target === "working" ? "do último commit" : "do stage";
  const added = files.filter(({ status }) => status === "added").length;
  if (added === 0) return `${isOne ? "Ele volta" : "Eles voltam"} à versão ${version}. Não dá para desfazer.`;
  if (added === files.length) return `${isOne ? "É um arquivo novo e será apagado" : "São arquivos novos e serão apagados"}. Não dá para desfazer.`;
  return `${added === 1 ? "1 arquivo novo será apagado" : `${added} arquivos novos serão apagados`}; o resto volta à versão ${version}. Não dá para desfazer.`;
}

type Props = {
  files: DiffFile[];
  target: Diff["target"];
  offline: boolean;
  onDiscard: (paths: string[]) => Promise<unknown>;
  onClose: () => void;
};

export function DiscardDialog({ files: chosen, target, offline, onDiscard, onClose }: Props) {
  /** Os arquivos saem do diff antes de a resposta chegar; até lá, o diálogo continua mostrando os que foram enviados. */
  const [sent, setSent] = useState<DiffFile[] | null>(null);
  const files = sent ?? chosen;
  const [error, setError] = useState<string | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current!.focus(), []);
  const discard = () => {
    setSent(files);
    setError(null);
    onDiscard(files.map(({ path }) => path)).then(onClose, (reason: Error) => {
      setError(reason.message);
      setSent(null);
    });
  };
  const count = files.length === 1 ? "1 arquivo" : `${files.length} arquivos`;
  return (
    <Dialog title={`Recusar mudanças de ${count}?`} onClose={onClose}>
      <p>{describe(target, files)}</p>
      <ul className="discard-list">
        {files.map(({ path, status }) => <li key={path}><StatusBadge status={status} />{path}</li>)}
      </ul>
      {error && <p className="message error" role="alert">{error}</p>}
      <div className="actions">
        <button ref={cancel} className="button" onClick={onClose}>Cancelar</button>
        <button className="button danger" disabled={sent !== null || offline || files.length === 0} onClick={discard}>
          <Icon name="undo" />Recusar {count}
        </button>
      </div>
    </Dialog>
  );
}
