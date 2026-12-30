import type { ApprovalMode, ChatState, ClaudeAuth, Effort } from "@studio/server/protocol";

const effortLabels: Record<Effort, string> = {
  low: "Esforço baixo",
  medium: "Esforço médio",
  high: "Esforço alto",
  xhigh: "Esforço muito alto",
  max: "Esforço máximo",
};

const modes: { id: ApprovalMode; label: string; hint: string }[] = [
  { id: "ask", label: "Pedir aprovação", hint: "O Claude pede sua aprovação antes de rodar comandos e alterar arquivos" },
  { id: "auto", label: "Automático", hint: "O Claude age sozinho e só pergunta quando for necessário" },
];

type Change = { auth?: ClaudeAuth; model?: string; effort?: Effort | null; mode?: ApprovalMode };

type Props = { chat: ChatState; disabled: boolean; onChange: (change: Change) => void };

export function ClaudeOptions({ chat, disabled, onChange }: Props) {
  const { auth, hasApiKey, models, model, effort, mode } = chat;
  const chosen = models.find(({ id }) => id === model);
  const efforts = chosen?.efforts ?? [];
  const noAuto = chosen?.autoMode === false;
  return (
    <>
      <div className="segmented" role="group" aria-label="Modo de aprovação">
        {modes.map(({ id, label, hint }) => (
          <button
            key={id} aria-pressed={id === mode} disabled={disabled || (id === "auto" && noAuto)}
            title={id === "auto" && noAuto ? "O modelo escolhido não tem modo automático" : hint}
            onClick={() => onChange({ mode: id })}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="options">
        <select
          aria-label="Forma de acesso" title="Forma de acesso"
          value={auth} disabled={disabled}
          onChange={(event) => onChange({ auth: event.target.value as ClaudeAuth })}
        >
          <option value="subscription">Assinatura</option>
          <option value="api" disabled={!hasApiKey}>
            {hasApiKey ? "API (cobrada por uso)" : "API (defina ANTHROPIC_API_KEY)"}
          </option>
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
          onChange={(event) => onChange({ effort: (event.target.value || null) as Effort | null })}
        >
          <option value="">Esforço padrão</option>
          {efforts.map((level) => <option key={level} value={level}>{effortLabels[level]}</option>)}
        </select>
      </div>
    </>
  );
}
