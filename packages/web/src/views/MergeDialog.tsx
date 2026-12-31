import { useState } from "react";
import type { HostingService, MergeInfo, RemoteStatus } from "@studio/server/protocol";
import type { Connection } from "../connection.ts";
import { countCommits } from "../history.ts";
import { mergeLink, serviceLabels } from "../mergeLink.ts";
import { Dialog } from "../SessionDialogs.tsx";
import { useLoaded } from "../useLoaded.ts";
import { LinkActions } from "./LinkActions.tsx";

type Props = { project: string | null; status: RemoteStatus; revision: number; connection: Connection; onClose: () => void };

/** Monta o link que abre a criação do merge no site do repositório. */
export function MergeDialog({ project, status, revision, connection, onClose }: Props) {
  const loaded = useLoaded("merge", revision, () => connection.request("remote.mergeInfo", { project }));
  return (
    <Dialog title="Link para criar o merge" onClose={onClose}>
      {!loaded && <p>Vendo as branches…</p>}
      {loaded && "error" in loaded && <p className="message error" role="alert">{loaded.error}</p>}
      {loaded && "value" in loaded && <MergeForm info={loaded.value} status={status} />}
      <div className="actions"><button className="button" onClick={onClose}>Fechar</button></div>
    </Dialog>
  );
}

function MergeForm({ info, status: { branch, upstream, ahead } }: { info: MergeInfo; status: RemoteStatus }) {
  const { url, host, branches } = info;
  const targetKey = `studio-merge:${url}`;
  const serviceKey = `studio-servico:${host}`;
  const [source, setSource] = useState(info.source ?? "");
  const [target, setTarget] = useState(() =>
    [localStorage.getItem(targetKey), info.target].find((name) => name && name !== info.source && branches.includes(name)) ?? "");
  const [chosenService, setChosenService] = useState(() => localStorage.getItem(serviceKey) ?? "");
  const service = info.service ?? (chosenService in serviceLabels ? (chosenService as HostingService) : null);
  const link = service && source && target && source !== target ? mergeLink(service, url, source, target) : null;

  const branchSelect = (label: string, value: string, onChange: (name: string) => void) => (
    <label>
      {label}
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="" disabled>Escolha uma branch</option>
        {branches.map((name) => <option key={name}>{name}</option>)}
      </select>
    </label>
  );
  const hint = !service ? "Escolha o serviço usado neste endereço." : !source || !target ? "Escolha as duas branches." : "Escolha branches diferentes.";

  return (
    <div className="merge-form">
      {info.service === null && (
        <label>
          Serviço em {host}
          <select
            value={chosenService}
            onChange={(event) => {
              localStorage.setItem(serviceKey, event.target.value);
              setChosenService(event.target.value);
            }}
          >
            <option value="" disabled>Escolha o serviço</option>
            {Object.entries(serviceLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
      )}
      <div className="merge-branches">
        {branchSelect("Levar", source, setSource)}
        {branchSelect("Para", target, (name) => {
          localStorage.setItem(targetKey, name);
          setTarget(name);
        })}
      </div>
      {branch !== null && upstream === null && <p>A branch atual, <b>{branch}</b>, ainda não está no remoto. Publique-a para poder escolhê-la.</p>}
      {ahead > 0 && source === info.source && <p>{countCommits(ahead)} desta branch só {ahead === 1 ? "entra" : "entram"} no merge depois do push.</p>}
      {link ? (
        <div className="merge-link">
          <input readOnly aria-label="Link" value={link} onFocus={(event) => event.target.select()} />
          <LinkActions link={link} />
        </div>
      ) : <p>{hint}</p>}
      <small>As branches são as do último fetch.</small>
    </div>
  );
}
