import { useEffect, useState, type ReactNode } from "react";
import type { ChatState, ContextReport, InfoTab, McpReport, SkillReport, UsageReport } from "@studio/server/protocol";
import type { Connection } from "./connection.ts";
import { Dialog } from "./SessionDialogs.tsx";

const infoTabs: { id: InfoTab; label: string }[] = [
  { id: "context", label: "Contexto" },
  { id: "usage", label: "Uso" },
  { id: "skills", label: "Skills" },
  { id: "mcp", label: "MCP" },
];

const compact = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });
const moment = new Intl.DateTimeFormat("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

type Request<T> = () => Promise<T>;

/** Carrega ao abrir a aba. `change` troca o valor pela resposta e, se falhar, lê de novo, porque parte pode ter mudado. */
function useInfo<T>(load: Request<T>) {
  const [value, setValue] = useState<{ report: T } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (request: Request<T>, retry: boolean) => {
    setBusy(true);
    setError(null);
    try {
      setValue({ report: await request() });
    } catch (reason) {
      setError((reason as Error).message);
      if (retry) await load().then((report) => setValue({ report }), () => {});
    }
    setBusy(false);
  };
  useEffect(() => void run(load, false), []);
  return { value, error, busy, change: (request: Request<T>) => void run(request, true) };
}

function Status({ error, loading }: { error: string | null; loading: string | null }) {
  if (error) return <p className="message error" role="alert">{error}</p>;
  return loading ? <p role="status">{loading}</p> : null;
}

function Bar({ label, percent }: { label: string; percent: number }) {
  const width = Math.max(0, Math.min(100, percent));
  return (
    <div className="info-bar" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(width)} data-high={percent >= 75}>
      <div style={{ width: `${width}%` }} />
    </div>
  );
}

function Rows({ rows }: { rows: { name: string; value: string | null }[] }) {
  return (
    <ul className="info-sizes">
      {rows.map(({ name, value }, index) => <li key={index}><span title={name}>{name}</span>{value !== null && <small>{value}</small>}</li>)}
    </ul>
  );
}

function Sizes({ rows, limit = null }: { rows: ContextReport["parts"]; limit?: number | null }) {
  const share = (tokens: number) => (limit ? ` · ${(tokens / limit).toLocaleString("pt-BR", { style: "percent", maximumFractionDigits: 1 })}` : "");
  return <Rows rows={rows.map(({ name, tokens }) => ({ name, value: tokens === null ? null : `${compact.format(tokens)}${share(tokens)}` }))} />;
}

function ContextTab({ value, agent }: { value: ContextReport | null; agent: string }) {
  if (!value) return <p>O contexto aparece depois da primeira resposta do {agent} nesta sessão.</p>;
  const { model, used, limit, parts, deferred, files } = value;
  const percent = limit ? Math.round((used / limit) * 100) : null;
  return (
    <>
      <p className="info-total">
        <b>{compact.format(used)}{limit !== null && ` de ${compact.format(limit)}`} tokens</b>{percent !== null && ` (${percent}%)`} · {model}
      </p>
      {percent !== null && <Bar label="Contexto usado" percent={percent} />}
      <Sizes rows={parts} limit={limit} />
      {deferred.length > 0 && <><h3>Fora do contexto até serem usadas</h3><Sizes rows={deferred} /></>}
      {files.length > 0 && <><h3>Arquivos de memória</h3><Sizes rows={files} /></>}
    </>
  );
}

function UsageTab({ value, costUsd }: { value: UsageReport; costUsd: number }) {
  const { windows, tips, tipsNote } = value;
  const facts = [...value.facts, ...(costUsd > 0 ? [{ name: "Gasto com a API nesta sessão", value: `≈ US$ ${costUsd.toFixed(2)}` }] : [])];
  return (
    <>
      {windows.length === 0 && <p>Sem limites de plano para mostrar: eles só existem no acesso por assinatura.</p>}
      {windows.map(({ name, percent, resetsAt }) => (
        <div key={name} className="info-window">
          <p><b>{name}</b><span>{Math.round(percent)}% usado</span></p>
          <Bar label={name} percent={percent} />
          {resetsAt !== null && <small>Renova {moment.format(resetsAt)}</small>}
        </div>
      ))}
      {facts.length > 0 && <Rows rows={facts} />}
      {tips.length > 0 && (
        <>
          <h3>O que mais gastou</h3>
          <ul className="info-tips">
            {tips.map(({ title, detail, percent }) => <li key={title}><b>{percent}%</b><span>{title}<small>{detail}</small></span></li>)}
          </ul>
          {tipsNote && <p>{tipsNote}</p>}
        </>
      )}
    </>
  );
}

type SwitchProps = { name: string; detail: string; note: string | null; on: boolean; disabled: boolean; title?: string; onChange: (on: boolean) => void };

function SwitchRow({ name, detail, note, on, disabled, title = on ? "Desligar" : "Ligar", onChange }: SwitchProps) {
  return (
    <li>
      <span title={detail}><b>{name}</b><small>{detail}</small></span>
      {note && <small>{note}</small>}
      <button className="switch" role="switch" aria-checked={on} aria-label={name} title={title} disabled={disabled} onClick={() => onChange(!on)} />
    </li>
  );
}

function SkillsTab({ value, disabled, onSkill, onGroup }: {
  value: SkillReport; disabled: boolean; onSkill: (id: string, enabled: boolean) => void; onGroup: (id: string, enabled: boolean) => void;
}) {
  return (
    <>
      <p>{value.note}</p>
      {value.groups.length === 0 && <p>Nenhuma skill encontrada.</p>}
      {value.groups.map(({ id, title, note, enabled, skills }) => (
        <section key={id}>
          <h3>
            {title}
            <button className="button" disabled={disabled} onClick={() => onGroup(id, !enabled)}>{enabled ? "Desligar todas" : "Ligar todas"}</button>
          </h3>
          {note && <p>{note}</p>}
          <ul className="info-switches">
            {skills.map((skill) => (
              <SwitchRow
                key={skill.id} name={skill.name} detail={skill.description} on={skill.enabled} disabled={disabled}
                note={skill.tokens === null ? null : `${compact.format(skill.tokens)} tokens`}
                onChange={(on) => onSkill(skill.id, on)}
              />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function McpTab({ value, disabled, onServer }: { value: McpReport; disabled: boolean; onServer: (name: string, enabled: boolean) => void }) {
  return (
    <>
      <p>{value.note}</p>
      {value.servers.length === 0 && <p>Nenhum servidor MCP configurado.</p>}
      <ul className="info-switches">
        {value.servers.map(({ name, detail, tools, enabled, locked }) => (
          <SwitchRow
            key={name} name={name} detail={detail} on={enabled} disabled={disabled || locked}
            {...(locked ? { title: "Não dá para mudar por aqui" } : {})}
            note={tools === null ? null : tools === 1 ? "1 ferramenta" : `${tools} ferramentas`}
            onChange={(on) => onServer(name, on)}
          />
        ))}
      </ul>
    </>
  );
}

type DataProps = { connection: Connection; offline: boolean };

function ContextData({ connection, agent }: { connection: Connection; agent: string }) {
  const { value, error } = useInfo(() => connection.request("chat.context", {}));
  return value ? <ContextTab value={value.report} agent={agent} /> : <Status error={error} loading="Lendo o contexto desta sessão…" />;
}

function UsageData({ connection, costUsd }: { connection: Connection; costUsd: number }) {
  const { value, error } = useInfo(() => connection.request("chat.usage", {}));
  return value ? <UsageTab value={value.report} costUsd={costUsd} /> : <Status error={error} loading="Lendo o uso…" />;
}

function SkillsData({ connection, offline }: DataProps) {
  const { value, error, busy, change } = useInfo(() => connection.request("chat.skills", {}));
  if (!value) return <Status error={error} loading="Lendo as skills…" />;
  return (
    <>
      <Status error={error} loading={busy ? "Salvando…" : null} />
      <SkillsTab
        value={value.report} disabled={busy || offline}
        onSkill={(id, enabled) => change(() => connection.request("chat.setSkill", { id, enabled }))}
        onGroup={(id, enabled) => change(() => connection.request("chat.setSkillGroup", { id, enabled }))}
      />
    </>
  );
}

function McpData({ connection, offline }: DataProps) {
  const { value, error, busy, change } = useInfo(() => connection.request("chat.mcp", {}));
  if (!value) return <Status error={error} loading="Conectando aos servidores MCP…" />;
  return (
    <>
      <Status error={error} loading={busy ? "Salvando…" : null} />
      <McpTab
        value={value.report} disabled={busy || offline}
        onServer={(name, enabled) => change(() => connection.request("chat.setMcp", { name, enabled }))}
      />
    </>
  );
}

export function InfoButtons({ agent, offline, onTab }: { agent: string; offline: boolean; onTab: (tab: InfoTab) => void }) {
  return (
    <div className="chat-tools" role="group" aria-label={`Informações do ${agent}`}>
      {infoTabs.map(({ id, label }) => (
        <button key={id} aria-haspopup="dialog" disabled={offline} onClick={() => onTab(id)}>{label}</button>
      ))}
    </div>
  );
}

type Props = DataProps & { chat: ChatState; tab: InfoTab; onTab: (tab: InfoTab) => void; onClose: () => void };

/** O que a IA da sessão aberta informa. Os textos vêm do servidor, prontos para mostrar. */
export function AgentInfoDialog({ connection, offline, chat, tab, onTab, onClose }: Props) {
  const agent = chat.agent.name;
  const contents: Record<InfoTab, () => ReactNode> = {
    context: () => <ContextData connection={connection} agent={agent} />,
    usage: () => <UsageData connection={connection} costUsd={chat.costUsd} />,
    skills: () => <SkillsData connection={connection} offline={offline} />,
    mcp: () => <McpData connection={connection} offline={offline} />,
  };
  return (
    <Dialog title={`${agent} nesta sessão`} onClose={onClose}>
      <div className="info">
        <div className="segmented" role="group" aria-label="O que mostrar">
          {infoTabs.map(({ id, label }) => <button key={id} aria-pressed={id === tab} onClick={() => onTab(id)}>{label}</button>)}
        </div>
        <div className="info-body">{contents[tab]()}</div>
        <div className="actions"><button className="button" onClick={onClose}>Fechar</button></div>
      </div>
    </Dialog>
  );
}
