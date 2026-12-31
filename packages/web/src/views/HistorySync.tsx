import { useState } from "react";
import type { PullStrategy, RemoteStatus } from "@studio/server/protocol";
import type { Connection } from "../connection.ts";
import { countCommits } from "../history.ts";
import { Icon } from "../Icon.tsx";
import { useLoaded } from "../useLoaded.ts";
import { LinkActions } from "./LinkActions.tsx";
import { MergeDialog } from "./MergeDialog.tsx";
import { PushDialog } from "./PushDialog.tsx";

type Action = "fetch" | "pull" | "push";
type Notice = { type: "done" | "error"; text: string; link?: string } | { type: "diverged"; ahead: number; behind: number };

function describe({ branch, hasCommits, remotes, upstream, ahead, behind }: RemoteStatus): string {
  if (branch === null) return "Fora de uma branch: troque para uma para usar pull e push";
  if (remotes.length === 0) return "Sem remoto: adicione um com git remote add origin <endereço>";
  if (upstream === null) return hasCommits ? "Branch ainda não publicada" : "Nenhum commit para enviar";
  const parts = [ahead > 0 && `${countCommits(ahead)} para enviar`, behind > 0 && `${countCommits(behind)} para receber`].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : `Em dia com ${upstream}`;
}

type Props = { root: string; project: string | null; revision: number; connection: Connection; offline: boolean };

/** Situação da branch atual em relação ao remoto, com fetch, pull e push. */
export function HistorySync({ root, project, revision, connection, offline }: Props) {
  const [running, setRunning] = useState<Action | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [merging, setMerging] = useState(false);
  const [finished, setFinished] = useState(0);
  const loaded = useLoaded("remoto", revision + finished, () => connection.request("remote.status", { project }));
  if (!loaded) return <div className="history-sync" />;
  if ("error" in loaded) return <div className="history-sync"><p className="message error" role="alert">{loaded.error}</p></div>;

  const status = loaded.value;
  const { branch, hasCommits, remotes, upstream, ahead, behind } = status;
  const run = (action: Action, request: () => Promise<Notice>) => {
    setRunning(action);
    setNotice(null);
    request().catch((reason: Error): Notice => ({ type: "error", text: reason.message })).then((result) => {
      setNotice(result);
      setRunning(null);
      setFinished((count) => count + 1);
    });
  };
  const fetch = () => run("fetch", async () => {
    await connection.request("remote.fetch", { root, project });
    return { type: "done", text: "Fetch concluído." };
  });
  const pull = (strategy: PullStrategy | null) => run("pull", async () => {
    const result = await connection.request("remote.pull", { root, project, strategy });
    if (result.type === "diverged") return result;
    return { type: "done", text: result.commits === 0 ? "Nada novo no remoto." : `Pull concluído: ${countCommits(result.commits)} do remoto.` };
  });
  const push = (until: string, count: number) => run("push", async () => {
    const { merge } = await connection.request("remote.push", { root, project, until });
    const text = upstream === null ? `Branch ${branch} publicada.` : `Push concluído: ${countCommits(count)} para ${upstream}.`;
    if (!merge) return { type: "done", text };
    const about = merge.type === "existing" ? "Esta branch já tem um merge aberto." : 'O remoto enviou o link para criar o merge; para escolher o destino, use "Link de merge".';
    return { type: "done", text: `${text} ${about}`, link: merge.url };
  });

  const blocked = offline || running !== null;
  const isNew = upstream === null;
  const canPush = branch !== null && hasCommits && remotes.length > 0 && behind === 0 && (isNew || ahead > 0);
  const pushTitle = behind > 0 ? "Faça o pull antes: o remoto tem commits novos" : isNew ? "Criar esta branch no remoto" : `Escolher os commits e enviar para ${upstream}`;
  return (
    <>
      <div className="history-sync">
        <p title={upstream ? `${branch} → ${upstream}, conforme o último fetch` : undefined}>
          <Icon name="branch" size={14} /><b>{branch ?? "sem branch"}</b><span>{describe(status)}</span>
        </p>
        <div>
          <button className="button" disabled={blocked || remotes.length === 0} title="Ver o que há de novo no remoto, sem mudar seus arquivos" onClick={fetch}>
            <Icon name="refresh" />{running === "fetch" ? "Buscando…" : "Fetch"}
          </button>
          <button className={`button${behind > 0 ? " primary" : ""}`} disabled={blocked || isNew} title={isNew ? "A branch ainda não está no remoto" : `Trazer os commits de ${upstream}`} onClick={() => pull(null)}>
            <Icon name="pull" />{running === "pull" ? "Recebendo…" : "Pull"}{behind > 0 && ` (${behind})`}
          </button>
          <button className={`button${canPush ? " primary" : ""}`} disabled={blocked || !canPush} title={pushTitle} aria-haspopup="dialog" onClick={() => setChoosing(true)}>
            <Icon name="push" />{running === "push" ? "Enviando…" : isNew ? "Publicar branch" : "Push"}{ahead > 0 && ` (${ahead})`}
          </button>
          <button className="button" disabled={offline || remotes.length === 0} title="Link que abre a criação do merge no GitHub, GitLab etc." aria-haspopup="dialog" onClick={() => setMerging(true)}>
            <Icon name="link" />Link de merge
          </button>
        </div>
      </div>
      {merging && <MergeDialog project={project} status={status} revision={revision} connection={connection} onClose={() => setMerging(false)} />}
      {choosing && branch !== null && (
        <PushDialog
          project={project} branch={branch} upstream={upstream} revision={revision} connection={connection} offline={offline}
          onClose={() => setChoosing(false)}
          onPush={(until, count) => {
            setChoosing(false);
            push(until, count);
          }}
        />
      )}
      {notice && (
        <div className="sync-notice" data-type={notice.type} role={notice.type === "error" ? "alert" : "status"}>
          {notice.type === "diverged" ? (
            <>
              <p>Há {countCommits(notice.ahead)} só aqui e {countCommits(notice.behind)} só no remoto. Como juntar? Se houver conflito, o pull é desfeito.</p>
              <button className="button" disabled={blocked} title="Cria um commit que une os dois lados" onClick={() => pull("merge")}>Merge</button>
              <button className="button" disabled={blocked} title="Refaz os seus commits depois dos do remoto" onClick={() => pull("rebase")}>Rebase</button>
            </>
          ) : <><p>{notice.text}</p>{notice.link && <LinkActions link={notice.link} label="Copiar link" />}</>}
          <button className="icon-button" aria-label="Fechar aviso" onClick={() => setNotice(null)}><Icon name="close" /></button>
        </div>
      )}
    </>
  );
}
