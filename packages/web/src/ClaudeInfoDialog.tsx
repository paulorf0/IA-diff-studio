import { useEffect, useState, type ReactNode } from "react";
import type { ContextReport, McpServer, SkillInfo, SkillList, UsageReport, UsageWindow } from "@studio/server/protocol";
import type { Connection } from "./connection.ts";
import { Dialog } from "./SessionDialogs.tsx";

export const infoTabs = [
  { id: "context", label: "Contexto" },
  { id: "usage", label: "Uso" },
  { id: "skills", label: "Skills" },
  { id: "mcp", label: "MCP" },
] as const;

export type InfoTab = (typeof infoTabs)[number]["id"];

const compact = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });
const moment = new Intl.DateTimeFormat("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

type Request<T> = () => Promise<T>;

/** Carrega ao abrir a aba. `change` troca o valor pela resposta e, se falhar, lê de novo, porque parte pode ter mudado. */
function useInfo<T>(load: Request<T>) {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (request: Request<T>, retry: boolean) => {
    setBusy(true);
    setError(null);
    try {
      setValue(await request());
    } catch (reason) {
      setError((reason as Error).message);
      if (retry) await load().then(setValue, () => {});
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
  return (
    <div className="info-bar" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)} data-high={percent >= 75}>
      <div style={{ width: `${Math.min(100, percent)}%` }} />
    </div>
  );
}

const partNames: Record<string, string> = {
  system_prompt: "Instruções do Claude Code",
  system_tools: "Ferramentas",
  system_tools_deferred: "Ferramentas",
  mcp_tools: "Ferramentas de MCP",
  mcp_tools_deferred: "Ferramentas de MCP",
  mcp_instructions: "Instruções de MCP",
  custom_agents: "Subagentes",
  memory_files: "Arquivos de memória",
  skills: "Skills",
  messages: "Mensagens",
  autocompact_buffer: "Reserva para compactar",
  compact_buffer: "Reserva para compactar",
  free_space: "Livre",
};

function Sizes({ rows, limit }: { rows: { name: string; tokens: number }[]; limit?: number }) {
  return (
    <ul className="info-sizes">
      {rows.map(({ name, tokens }, index) => (
        <li key={index}>
          <span title={name}>{name}</span>
          <small>{compact.format(tokens)}{limit && ` · ${(tokens / limit).toLocaleString("pt-BR", { style: "percent", maximumFractionDigits: 1 })}`}</small>
        </li>
      ))}
    </ul>
  );
}

function ContextTab({ connection }: { connection: Connection }) {
  const { value, error } = useInfo<ContextReport>(() => connection.request("claude.context", {}));
  if (!value) return <Status error={error} loading="Lendo o contexto desta sessão…" />;
  const parts = value.parts.map(({ id, name, ...part }) => ({ ...part, name: (id && partNames[id]) ?? name }));
  const later = parts.filter(({ kind }) => kind === "deferred");
  return (
    <>
      <p className="info-total"><b>{compact.format(value.used)} de {compact.format(value.limit)} tokens</b> ({value.percent}%) · {value.model}</p>
      <Bar label="Contexto usado" percent={value.percent} />
      <Sizes rows={parts.filter(({ kind }) => kind !== "deferred")} limit={value.limit} />
      {later.length > 0 && <><h3>Fora do contexto até serem usadas</h3><Sizes rows={later} /></>}
      {value.files.length > 0 && <><h3>Arquivos de memória</h3><Sizes rows={value.files} /></>}
    </>
  );
}

const describeWindow = ({ period, model }: UsageWindow) => `${period === "session" ? "Sessão de 5 horas" : "Semana"}${model ? ` · só ${model}` : ""}`;

const tips: Record<string, { title: string; detail: string }> = {
  long_context: { title: "Conversas longas", detail: "Use /clear ao mudar de assunto" },
  always_on_context: { title: "Skills e outros itens enviados em toda mensagem", detail: "Desligue o que não usa nas abas Skills e MCP" },
  subagent_heavy: { title: "Sessões que usaram subagentes", detail: "Conta a sessão inteira, não só o subagente" },
  large_tool_results: { title: "Comandos com respostas grandes", detail: "Peça saídas filtradas ou resumidas" },
};

function UsageTab({ connection, costUsd }: { connection: Connection; costUsd: number }) {
  const { value, error } = useInfo<UsageReport>(() => connection.request("claude.usage", {}));
  if (!value) return <Status error={error} loading="Lendo o uso…" />;
  const { windows, lastDay } = value;
  return (
    <>
      {!windows && <p>Sem limites de plano para mostrar: eles só existem no acesso por assinatura.</p>}
      {windows?.map((limit, index) => (
        <div key={index} className="info-window">
          <p><b>{describeWindow(limit)}</b><span>{Math.round(limit.percent)}% usado</span></p>
          <Bar label={describeWindow(limit)} percent={limit.percent} />
          {limit.resetsAt && <small>Renova {moment.format(new Date(limit.resetsAt))}</small>}
        </div>
      ))}
      {costUsd > 0 && <p>Gasto com a API nesta sessão: ≈ US$ {costUsd.toFixed(2)}</p>}
      {lastDay && lastDay.tips.length > 0 && (
        <>
          <h3>O que mais gastou nas últimas 24 horas</h3>
          <ul className="info-tips">
            {lastDay.tips.map(({ key, title, detail, percent }) => (
              <li key={key}><b>{percent}%</b><span>{tips[key]?.title ?? title}<small>{tips[key]?.detail ?? detail}</small></span></li>
            ))}
          </ul>
          <p>{lastDay.requests} pedidos em {lastDay.sessions} {lastDay.sessions === 1 ? "sessão" : "sessões"} deste computador. As porcentagens se sobrepõem.</p>
        </>
      )}
    </>
  );
}

type SwitchProps = { name: string; detail: string; note: string | null; on: boolean; disabled: boolean; onChange: (on: boolean) => void };

function SwitchRow({ name, detail, note, on, disabled, onChange }: SwitchProps) {
  return (
    <li>
      <span title={detail}><b>{name}</b><small>{detail}</small></span>
      {note && <small>{note}</small>}
      <button className="switch" role="switch" aria-checked={on} aria-label={name} title={on ? "Desligar" : "Ligar"} disabled={disabled} onClick={() => onChange(!on)} />
    </li>
  );
}

const origins: { id: SkillInfo["origin"]; title: string }[] = [
  { id: "own", title: "Suas, do projeto e de plugins" },
  { id: "builtin", title: "Do Claude Code" },
  { id: "claudeai", title: "Do claude.ai" },
];

type EditProps = { connection: Connection; offline: boolean };

function SkillsTab({ connection, offline }: EditProps) {
  const { value, error, busy, change } = useInfo<SkillList>(() => connection.request("claude.skills", {}));
  if (!value) return <Status error={error} loading="Lendo as skills…" />;
  const disabled = busy || offline;
  const setAll = (skills: SkillInfo[], enabled: boolean) =>
    change(() => connection.request("claude.setSkills", { names: skills.map(({ name }) => name), enabled }));

  const group = ({ id, title }: (typeof origins)[number]): ReactNode => {
    const skills = value.skills.filter(({ origin }) => origin === id);
    const isAccount = id === "claudeai";
    if (skills.length === 0 && !isAccount) return null;
    const anyOn = isAccount ? value.claudeAi : skills.some(({ enabled }) => enabled);
    return (
      <section key={id}>
        <h3>
          {title}
          <button
            className="button" disabled={disabled}
            onClick={() => (isAccount ? change(() => connection.request("claude.setClaudeAiSkills", { enabled: !anyOn })) : setAll(skills, !anyOn))}
          >
            {anyOn ? "Desligar todas" : "Ligar todas"}
          </button>
        </h3>
        {isAccount && skills.length === 0 && (
          <p>{value.claudeAi ? "Nenhuma baixada ainda. As ativas no claude.ai chegam alguns minutos depois da próxima mensagem." : "Desligadas. Ao ligar, as ativas na sua conta são baixadas de novo."}</p>
        )}
        <ul className="info-switches">
          {skills.map((skill) => (
            <SwitchRow
              key={skill.name} name={skill.name} detail={skill.description} on={skill.enabled} disabled={disabled}
              note={skill.tokens === null ? null : `${compact.format(skill.tokens)} tokens`}
              onChange={(enabled) => setAll([skill], enabled)}
            />
          ))}
        </ul>
      </section>
    );
  };

  return (
    <>
      <p>Cada skill ligada ocupa espaço em toda mensagem. A mudança vale para todos os projetos e também no terminal, a partir da próxima mensagem.</p>
      <Status error={error} loading={busy ? "Salvando…" : null} />
      {origins.map(group)}
    </>
  );
}

const mcpStatus: Record<McpServer["status"], string> = {
  connected: "Conectado",
  failed: "Falhou",
  "needs-auth": "Precisa de login: rode /mcp no terminal",
  pending: "Conectando",
  disabled: "Desligado",
};

const scopes: Record<string, string> = { claudeai: "claude.ai", project: "do projeto", user: "de todos os projetos", local: "só seu, neste projeto", managed: "da organização" };

function describeServer({ status, scope, error }: McpServer): string {
  return [mcpStatus[status], scope && (scopes[scope] ?? scope), error].filter(Boolean).join(" · ");
}

function McpTab({ connection, offline }: EditProps) {
  const { value, error, busy, change } = useInfo<McpServer[]>(() => connection.request("claude.mcp", {}));
  if (!value) return <Status error={error} loading="Conectando aos servidores MCP…" />;
  return (
    <>
      <p>A mudança vale para a pasta desta sessão, também no terminal, a partir da próxima mensagem.</p>
      <Status error={error} loading={busy ? "Salvando…" : null} />
      {value.length === 0 && <p>Nenhum servidor MCP configurado.</p>}
      <ul className="info-switches">
        {value.map((server) => (
          <SwitchRow
            key={server.name} name={server.name} detail={describeServer(server)} on={server.status !== "disabled"} disabled={busy || offline}
            note={server.tools === null ? null : server.tools === 1 ? "1 ferramenta" : `${server.tools} ferramentas`}
            onChange={(enabled) => change(() => connection.request("claude.setMcp", { name: server.name, enabled }))}
          />
        ))}
      </ul>
    </>
  );
}

type Props = EditProps & { tab: InfoTab; costUsd: number; onTab: (tab: InfoTab) => void; onClose: () => void };

/** O que o `/context`, `/usage`, `/skills` e `/mcp` mostram no terminal. */
export function ClaudeInfoDialog({ connection, offline, tab, costUsd, onTab, onClose }: Props) {
  return (
    <Dialog title="Claude nesta sessão" onClose={onClose}>
      <div className="info">
        <div className="segmented" role="group" aria-label="O que mostrar">
          {infoTabs.map(({ id, label }) => <button key={id} aria-pressed={id === tab} onClick={() => onTab(id)}>{label}</button>)}
        </div>
        <div className="info-body">
          {tab === "context" && <ContextTab connection={connection} />}
          {tab === "usage" && <UsageTab connection={connection} costUsd={costUsd} />}
          {tab === "skills" && <SkillsTab connection={connection} offline={offline} />}
          {tab === "mcp" && <McpTab connection={connection} offline={offline} />}
        </div>
        <div className="actions"><button className="button" onClick={onClose}>Fechar</button></div>
      </div>
    </Dialog>
  );
}
