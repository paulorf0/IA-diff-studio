import { lazy, Suspense, useEffect, useState } from "react";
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

export const approvalSubject = ({ tool, preview }: Approval) => preview?.path.split("/").at(-1) ?? tool;

function describe({ tool, preview }: Approval): { title: string; note: string } {
  if (preview) return { title: "O Claude quer alterar um arquivo", note: "O arquivo só muda se você permitir." };
  if (tool === "Bash") return { title: "O Claude quer rodar um comando", note: "Nada roda até você permitir." };
  return { title: `O Claude quer usar ${tool}`, note: "Nada acontece até você permitir." };
}

type Props = { approval: Approval; total: number; offline: boolean; onAnswer: (allow: boolean) => void };

/** Use com `key={approval.id}`: cada pedido precisa da própria espera de segurança. */
export function ApprovalCard({ approval, total, offline, onAnswer }: Props) {
  const [ready, setReady] = useState(false);
  const { detail, preview } = approval;
  const { title, note } = describe(approval);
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
      {preview ? (
        <>
          <PathName path={preview.path} />
          <Suspense fallback={<p className="empty">Carregando…</p>}>
            <DiffEditor path={preview.path} original={preview.original} modified={preview.modified} unified />
          </Suspense>
        </>
      ) : <pre>{detail}</pre>}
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
