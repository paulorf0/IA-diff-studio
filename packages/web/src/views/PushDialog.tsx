import { useMemo, useState } from "react";
import type { Outgoing } from "@studio/server/protocol";
import type { Connection } from "../connection.ts";
import { countCommits, shortHash } from "../history.ts";
import { Icon } from "../Icon.tsx";
import { Dialog } from "../SessionDialogs.tsx";
import { useLoaded } from "../useLoaded.ts";

/** O commit e os anteriores a ele, que o git envia junto. */
function withParents(commits: Outgoing["commits"], hash: string): Set<string> {
  const byHash = new Map(commits.map((commit) => [commit.hash, commit]));
  const included = new Set<string>();
  const pending = [hash];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const commit = byHash.get(next);
    if (!commit || included.has(next)) continue;
    included.add(next);
    pending.push(...commit.parents);
  }
  return included;
}

type Props = {
  project: string | null;
  branch: string;
  /** `null` ao publicar a branch. */
  upstream: string | null;
  revision: number;
  connection: Connection;
  offline: boolean;
  onPush: (until: string, count: number) => void;
  onClose: () => void;
};

/** Escolhe até que commit enviar; começa com todos. */
export function PushDialog({ project, branch, upstream, revision, connection, offline, onPush, onClose }: Props) {
  const [chosen, setChosen] = useState<string | null>(null);
  const loaded = useLoaded("envio", revision, () => connection.request("remote.outgoing", { project }));
  const outgoing = loaded && "value" in loaded ? loaded.value : null;
  const commits = outgoing?.commits ?? [];
  // Um commit escolhido some da lista se for refeito, como em um amend.
  const until = commits.find(({ hash }) => hash === chosen)?.hash ?? outgoing?.head;
  const included = useMemo(() => withParents(commits, until ?? ""), [outgoing, until]);
  const total = outgoing?.total ?? 0;
  const hidden = total - commits.length;
  const isAll = until === outgoing?.head;
  const count = isAll ? total : included.size + hidden;

  return (
    <Dialog title={upstream === null ? "Publicar branch" : "Push"} onClose={onClose}>
      <small className="commit-branch"><Icon name="branch" size={14} />{branch} → {upstream ?? "nova branch no remoto"}</small>
      {!loaded && <p>Vendo os commits…</p>}
      {loaded && "error" in loaded && <p className="message error" role="alert">{loaded.error}</p>}
      {outgoing && total === 0 && <p>Nenhum commit novo para enviar{upstream === null && "; só a branch será criada"}.</p>}
      {total > 0 && (
        <>
          <p>{total === 1 ? "Este commit será enviado." : "Clique em um commit para enviar só até ele. Os anteriores vão junto, porque o git envia o histórico em sequência."}</p>
          <ul className="push-list">
            {commits.map(({ hash, title, author }) => (
              <li key={hash}>
                <button aria-pressed={hash === until} data-included={included.has(hash)} title={`${title}\n${author}`} onClick={() => setChosen(hash)}>
                  <Icon name={included.has(hash) ? "check" : "dot"} /><span>{title || "(sem mensagem)"}</span><code>{shortHash(hash)}</code>
                </button>
              </li>
            ))}
            {hidden > 0 && <li className="push-hidden">e {countCommits(hidden)} mais antigos, que também vão</li>}
          </ul>
        </>
      )}
      <div className="actions">
        {!isAll && <button className="link" onClick={() => setChosen(null)}>Selecionar todos</button>}
        <button className="button" onClick={onClose}>Cancelar</button>
        <button className="button primary" disabled={offline || !until || (total === 0 && upstream !== null)} onClick={() => until && onPush(until, count)}>
          {total === 0 ? "Publicar" : total === 1 ? "Enviar 1 commit" : isAll ? `Enviar todos (${total})` : `Enviar ${count} de ${total} commits`}
        </button>
      </div>
    </Dialog>
  );
}
