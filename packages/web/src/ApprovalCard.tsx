import { Fragment, lazy, Suspense, useEffect, useState } from "react";
import type { Approval } from "@studio/server/protocol";
import { Icon } from "./Icon.tsx";

const DiffEditor = lazy(() => import("./views/DiffEditor.tsx"));

const CARD_ID = "aprovacao";

/** Impede que um clique duplo responda também ao pedido seguinte, que aparece no mesmo lugar. */
const SAFETY_DELAY_MS = 500;

export function showApproval() {
  const card = document.getElementById(CARD_ID);
  card?.scrollIntoView({ block: "nearest" });
  card?.focus();
}

export const approvalSubject = ({ tool, changes }: Approval) => changes.map(({ path }) => path.split("/").at(-1)).join(", ") || tool;

function describe({ kind, tool, changes }: Approval, agent: string): { title: string; note: string } {
  if (changes.length > 1) return { title: `O ${agent} quer alterar ${changes.length} arquivos`, note: "Os arquivos só mudam se você permitir." };
  if (changes.length === 1) return { title: `O ${agent} quer alterar um arquivo`, note: "O arquivo só muda se você permitir." };
  if (kind === "command") return { title: `O ${agent} quer rodar um comando`, note: "Nada roda até você permitir." };
  return { title: `O ${agent} quer usar ${tool}`, note: "Nada acontece até você permitir." };
}

type Props = { approval: Approval; agent: string; total: number; offline: boolean; onAnswer: (allow: boolean) => void };

/** Use com `key={approval.id}`: cada pedido precisa da própria espera de segurança. */
export function ApprovalCard({ approval, agent, total, offline, onAnswer }: Props) {
  const [ready, setReady] = useState(false);
  const { detail, reason, changes } = approval;
  const { title, note } = describe(approval, agent);
  const disabled = !ready || offline;

  useEffect(() => {
    const timer = setTimeout(() => setReady(true), SAFETY_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  return (
    <section className="approval" id={CARD_ID} tabIndex={-1} aria-label="Pedido de aprovação">
      <header>
        <Icon name="shield" />
        <h2>{title}</h2>
        {total > 1 && <span>Pedido 1 de {total}</span>}
      </header>
      {reason && <p className="approval-reason">{reason}</p>}
      {changes.length === 0 && <pre>{detail}</pre>}
      {changes.map(({ path, original, modified }) => (
        <Fragment key={path}>
          <PathName path={path} />
          <Suspense fallback={<p className="empty">Carregando…</p>}>
            <DiffEditor path={path} original={original} modified={modified} unified />
          </Suspense>
        </Fragment>
      ))}
      <div className="actions">
        <small>{note}</small>
        <button className="button" disabled={disabled} onClick={() => onAnswer(false)}>Negar</button>
        <button className="button primary" disabled={disabled} onClick={() => onAnswer(true)}>Permitir</button>
      </div>
    </section>
  );
}

function PathName({ path }: { path: string }) {
  const slash = path.lastIndexOf("/") + 1;
  return <p className="path-name">{path.slice(0, slash)}<b>{path.slice(slash)}</b></p>;
}
