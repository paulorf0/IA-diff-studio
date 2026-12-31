import { useEffect, useState } from "react";
import type { Restored, RewindPreview, RewindScope } from "@studio/server/protocol";
import type { Connection } from "./connection.ts";
import { Dialog } from "./SessionDialogs.tsx";
import { Counts } from "./views/FileList.tsx";

const optionsFor = (agent: string): { restore: RewindScope; label: string; detail: string }[] => [
  { restore: "both", label: "Código e conversa", detail: "Os arquivos e a conversa voltam para antes desta mensagem." },
  { restore: "conversation", label: "Só a conversa", detail: `O ${agent} esquece daqui em diante. Os arquivos ficam como estão.` },
  { restore: "code", label: "Só o código", detail: "Os arquivos voltam. A conversa continua inteira." },
];

const MAX_FILES = 6;

function CodeChanges({ preview, agent }: { preview: RewindPreview | null; agent: string }) {
  if (!preview) return <p>Vendo o que mudaria nos arquivos…</p>;
  if (preview.type === "unavailable") return <p>Não dá para voltar o código. {preview.reason}</p>;
  const { files, additions, deletions } = preview;
  if (files.length === 0) return <p>O {agent} não alterou arquivos com as ferramentas de edição depois desta mensagem.</p>;
  return (
    <>
      <p>
        Voltar o código muda {files.length === 1 ? "1 arquivo" : `${files.length} arquivos`} <Counts additions={additions} deletions={deletions} />
      </p>
      <ul className="rewind-files">
        {files.slice(0, MAX_FILES).map((file) => <li key={file}><code>{file}</code></li>)}
        {files.length > MAX_FILES && <li>e mais {files.length - MAX_FILES}</li>}
      </ul>
      <p>
        Esses arquivos perdem também o que você editou neles depois, e não dá para desfazer.
        O que foi mudado por comandos do terminal não volta.
      </p>
    </>
  );
}

type Props = {
  connection: Connection;
  /** Nome da IA. */
  agent: string;
  session: string;
  message: { id: string; text: string };
  offline: boolean;
  onDone: (result: Restored & { skipped: number }) => void;
  onClose: () => void;
};

/** Escolha do que volta para antes da mensagem, como no `/rewind` do Claude Code. */
export function RewindDialog({ connection, agent, session, message, offline, onDone, onClose }: Props) {
  const [preview, setPreview] = useState<RewindPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    connection.request("sessions.rewindPreview", { session, message: message.id }).then(
      (value) => current && setPreview(value),
      (reason: Error) => current && setPreview({ type: "unavailable", reason: reason.message }),
    );
    return () => void (current = false);
  }, [connection, session, message.id]);

  const canRestoreCode = preview?.type === "available" && preview.files.length > 0;
  const rewind = (restore: RewindScope) => {
    setBusy(true);
    setError(null);
    connection.request("sessions.rewind", { session, message: message.id, restore }).then(onDone, (reason: Error) => {
      setError(reason.message);
      setBusy(false);
    });
  };

  return (
    <Dialog title="Voltar para antes desta mensagem" onClose={onClose}>
      <blockquote className="rewind-message">{message.text}</blockquote>
      <CodeChanges preview={preview} agent={agent} />
      {error && <p className="message error" role="alert">{error}</p>}
      <div className="rewind-options">
        {optionsFor(agent).map(({ restore, label, detail }) => (
          <button key={restore} disabled={busy || offline || (restore !== "conversation" && !canRestoreCode)} onClick={() => rewind(restore)}>
            <b>{label}</b><small>{detail}</small>
          </button>
        ))}
      </div>
      <div className="actions">
        <small>{busy ? "Voltando…" : "Ao voltar a conversa, a mensagem vai para o campo de texto."}</small>
        <button className="button" onClick={onClose}>Cancelar</button>
      </div>
    </Dialog>
  );
}
