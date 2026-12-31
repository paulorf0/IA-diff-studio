import { useEffect, useState } from "react";
import type { ToolDetail, ToolItem, ToolKind } from "@studio/server/protocol";
import { Icon, type IconName } from "./Icon.tsx";

export type LoadTool = (id: string) => Promise<ToolDetail>;

const statuses: Record<ToolItem["status"], { icon: IconName; label: string }> = {
  running: { icon: "clock", label: "Em andamento" },
  done: { icon: "check", label: "Concluído" },
  error: { icon: "warning", label: "Deu erro" },
  stopped: { icon: "pause", label: "Sem resultado" },
};

const fileVerbs: Partial<Record<ToolKind, string>> = { read: "Ler", edit: "Alterar", write: "Escrever" };

function describe({ kind, name, description, detail }: ToolItem): { title: string; subtitle: string | null } {
  const verb = fileVerbs[kind];
  if (verb) return { title: `${verb} ${detail.split(/[\\/]/).at(-1)}`, subtitle: null };
  if (kind === "search") return { title: `Buscar ${detail}`, subtitle: null };
  const title = description ?? name;
  return { title, subtitle: detail === title || detail === "{}" ? null : detail };
}

const Lines = ({ text, kind }: { text: string; kind: "add" | "del" }) => (
  text === "" ? null : <pre className={kind}>{text.replace(/\n$/, "").split("\n").map((line) => `${kind === "add" ? "+" : "-"} ${line}`).join("\n")}</pre>
);

function Detail({ detail: { request, output } }: { detail: ToolDetail }) {
  return (
    <>
      {request.type === "edit" ? (
        <>
          <h4>{request.path}</h4>
          <div className="tool-change"><Lines kind="del" text={request.before} /><Lines kind="add" text={request.after} /></div>
        </>
      ) : <><h4>Pedido</h4><pre>{request.text}</pre></>}
      <h4>Resultado</h4>
      {output ? <pre>{output}</pre> : <p>{output === null ? "Ainda não há resultado." : "Não devolveu nada."}</p>}
    </>
  );
}

/** Uma ação da IA, que mostra o pedido e o resultado completos ao ser expandida. */
export function ToolCard({ item, load }: { item: ToolItem; load: LoadTool }) {
  const [detail, setDetail] = useState<ToolDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const { title, subtitle } = describe(item);
  const { icon, label } = statuses[item.status] ?? statuses.done;

  useEffect(() => {
    if (!open) return;
    let active = true;
    load(item.id).then(
      (value) => active && (setDetail(value), setError(null)),
      (reason: Error) => active && setError(reason.message),
    );
    return () => void (active = false);
    // `load` muda a cada desenho; só abrir ou terminar a ação pede os dados de novo.
  }, [open, item.id, item.status]);

  return (
    <details className="tool" data-status={item.status} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <Icon name="right" size={12} />
        <span className="tool-title">{title}{subtitle && <code>{subtitle}</code>}</span>
        <span className="tool-status" role="img" aria-label={label} title={label}><Icon name={icon} size={14} /></span>
      </summary>
      {open && (
        <div className="tool-detail">
          {error ? <p role="alert">{error}</p> : detail ? <Detail detail={detail} /> : <p>Carregando…</p>}
        </div>
      )}
    </details>
  );
}
