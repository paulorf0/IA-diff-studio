import type { ApprovalMode, ChatState } from "@studio/server/protocol";

const effortLabels: Record<string, string> = {
  minimal: "Esforço mínimo",
  low: "Esforço baixo",
  medium: "Esforço médio",
  high: "Esforço alto",
  xhigh: "Esforço muito alto",
  max: "Esforço máximo",
};

const modes: { id: ApprovalMode; label: string; hint: string }[] = [
  { id: "ask", label: "Pedir aprovação", hint: "Pede sua aprovação antes de rodar comandos e alterar arquivos" },
  { id: "auto", label: "Automático", hint: "Age sozinho e só pergunta quando for necessário" },
];

type Change = { access?: string; model?: string; effort?: string | null; mode?: ApprovalMode };

type Props = { chat: ChatState; disabled: boolean; onChange: (change: Change) => void };

/** As mesmas opções para qualquer IA; o que uma não oferecer fica desligado. */
export function AgentOptions({ chat, disabled, onChange }: Props) {
  const { agent, access, models, modelsError, model, effort, mode, running } = chat;
  const chosen = models.find(({ id }) => id === model);
  const efforts = chosen?.efforts ?? [];
  const noAuto = chosen?.autoMode === false;
  const when = running && !agent.liveMode ? ". Vale a partir da próxima mensagem" : "";
  return (
    <>
      <div className="segmented" role="group" aria-label="Modo de aprovação">
        {modes.map(({ id, label, hint }) => (
          <button
            key={id} aria-pressed={id === mode} disabled={disabled || (id === "auto" && noAuto)}
            title={id === "auto" && noAuto ? "O modelo escolhido não tem modo automático" : `${hint}${when}`}
            onClick={() => onChange({ mode: id })}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="options">
        <select
          aria-label="Forma de acesso" title="Forma de acesso"
          value={access} disabled={disabled}
          onChange={(event) => onChange({ access: event.target.value })}
        >
          {agent.access.map(({ id, name, available }) => <option key={id} value={id} disabled={!available}>{name}</option>)}
        </select>
        <select
          aria-label="Modelo" title="Modelo"
          value={model} disabled={disabled || models.length === 0}
          onChange={(event) => onChange({ model: event.target.value })}
        >
          {models.length === 0 && <option value={model}>Modelo padrão</option>}
          {models.map((item) => <option key={item.id} value={item.id} title={item.description}>{item.name}</option>)}
        </select>
        <select
          aria-label="Esforço" title="Esforço"
          value={effort ?? ""} disabled={disabled || efforts.length === 0}
          onChange={(event) => onChange({ effort: event.target.value || null })}
        >
          <option value="">Esforço padrão</option>
          {efforts.map((level) => <option key={level} value={level}>{effortLabels[level] ?? `Esforço ${level}`}</option>)}
        </select>
      </div>
      {modelsError && (
        <p className="message error" role="alert">
          Não foi possível carregar os modelos: {modelsError}{" "}
          <button className="link" disabled={disabled} onClick={() => onChange({})}>Tentar de novo</button>
        </p>
      )}
    </>
  );
}
