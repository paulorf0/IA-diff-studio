import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  resolveSettings, type McpServerStatus, type Options, type Query as SDKQuery, type SDKControlGetUsageResponse, type Settings,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { ContextReport, McpReport, McpServer, SkillInfo, SkillReport, UsageReport } from "../../protocol.ts";
import { withIdleClaude } from "./idle.ts";

/** Os servidores do claude.ai só entram na lista um pouco depois de o Claude Code abrir. */
const MCP_SETTLE_MS = 1000;
const MCP_TIMEOUT_MS = 8000;

/** O que o Claude Code informa e permite ligar ou desligar. Nada aqui envia mensagem nem consome uso. */
export type ClaudeInfo = {
  /** `options` precisa retomar a sessão; sem isso, conta só o que toda conversa nova carrega. */
  context(options: Options): Promise<ContextReport>;
  usage(options: Options): Promise<UsageReport>;
  skills(options: Options): Promise<SkillReport>;
  setSkill(options: Options, name: string, enabled: boolean): Promise<SkillReport>;
  setSkillGroup(options: Options, id: string, enabled: boolean): Promise<SkillReport>;
  mcp(options: Options): Promise<McpReport>;
  /** Vale para a pasta de `options`. */
  setMcp(options: Options, name: string, enabled: boolean): Promise<McpReport>;
};

/** Sem hooks, porque abrir para consultar não é começar uma sessão. */
const consult = <T>(options: Options, run: (session: SDKQuery) => Promise<T>, settings: Settings = {}): Promise<T> =>
  withIdleClaude({ ...options, persistSession: false, settings: { ...settings, disableAllHooks: true } }, run);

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

async function readContext(options: Options): Promise<ContextReport> {
  const usage = await consult(options, (session) => session.getContextUsage({ detail: "summary" }));
  const parts = usage.categories.map(({ id, name, tokens, kind }) => ({ name: (id && partNames[id]) ?? name, tokens, isDeferred: kind === "deferred" }));
  const pick = (deferred: boolean) => parts.filter(({ isDeferred }) => isDeferred === deferred).map(({ name, tokens }) => ({ name, tokens }));
  return {
    model: usage.model,
    used: usage.totalTokens,
    limit: usage.maxTokens,
    parts: pick(false),
    deferred: pick(true),
    files: usage.memoryFiles.map(({ path: name, tokens }) => ({ name, tokens })),
  };
}

function toWindows(limits: NonNullable<SDKControlGetUsageResponse["rate_limits"]>): UsageReport["windows"] {
  const known = [
    ["Sessão de 5 horas", limits.five_hour], ["Semana", limits.seven_day],
    ["Semana · só Opus", limits.seven_day_opus], ["Semana · só Sonnet", limits.seven_day_sonnet],
    ...(limits.model_scoped ?? []).map((limit) => [`Semana · só ${limit.display_name}`, limit] as const),
  ] as const;
  return known.flatMap(([name, limit]) => (typeof limit?.utilization === "number"
    ? [{ name, percent: limit.utilization, resetsAt: limit.resets_at ? Date.parse(limit.resets_at) : null }] : []));
}

const tips: Record<string, { title: string; detail: string }> = {
  long_context: { title: "Conversas longas", detail: "Use /clear ao mudar de assunto" },
  always_on_context: { title: "Skills e outros itens enviados em toda mensagem", detail: "Desligue o que não usa nas abas Skills e MCP" },
  subagent_heavy: { title: "Sessões que usaram subagentes", detail: "Conta a sessão inteira, não só o subagente" },
  large_tool_results: { title: "Comandos com respostas grandes", detail: "Peça saídas filtradas ou resumidas" },
};

async function readUsage(options: Options): Promise<UsageReport> {
  const usage = await consult(options, (session) => session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET());
  const { day } = usage.behaviors ?? {};
  const sessions = day?.session_count === 1 ? "1 sessão" : `${day?.session_count} sessões`;
  return {
    windows: usage.rate_limits ? toWindows(usage.rate_limits) : [],
    facts: [],
    tips: (day?.recommendations ?? []).map(({ key, title, detail, pct }) => ({ title, detail: detail ?? null, ...tips[key], percent: pct })),
    tipsNote: day ? `${day.request_count} pedidos em ${sessions} deste computador nas últimas 24 horas. As porcentagens se sobrepõem.` : null,
  };
}

const sourceSchema = z.object({ source: z.string() });

type Origin = "own" | "builtin" | "claudeai";
type Skill = SkillInfo & { origin: Origin };
/** Sem `claudeAi`, as skills da conta do claude.ai não são baixadas nem listadas. */
type SkillList = { skills: Skill[]; claudeAi: boolean };

/** As desligadas não aparecem para o Claude Code, então a lista completa vem de uma consulta que ignora as escolhas do usuário. */
async function readSkills(options: Options): Promise<SkillList> {
  const { effective } = await resolveSettings({ cwd: options.cwd! });
  const off = Object.entries(effective.skillOverrides ?? {}).filter(([, state]) => state === "off");
  const [all, active] = await Promise.all([
    consult(options, async (session) => ({
      skills: (await session.reloadSkills()).skills,
      tokens: new Map((await session.getContextUsage({ detail: "summary" })).skills?.skillFrontmatter.map(({ name, tokens }) => [name, tokens])),
    }), { disableBundledSkills: false, skillOverrides: Object.fromEntries(off.map(([name]) => [name, "on" as const])) }),
    consult(options, async (session) => new Set((await session.reloadSkills()).skills.map(({ name }) => name))),
  ]);
  const skills = all.skills.map((skill): Skill => {
    const { name, description, builtin } = skill;
    const source = sourceSchema.safeParse(skill).data?.source;
    return {
      id: name,
      name,
      description,
      origin: builtin ? "builtin" : source === "synced" ? "claudeai" : "own",
      tokens: all.tokens.get(name) ?? null,
      enabled: active.has(name),
    };
  });
  return { skills, claudeAi: effective.syncClaudeAiSkills !== false };
}

function toReport({ skills, claudeAi }: SkillList): SkillReport {
  const group = (id: Origin, title: string, enabled?: boolean, note: string | null = null) => {
    const own = skills.filter(({ origin }) => origin === id)
      .map(({ name, description, tokens, enabled: on }): SkillInfo => ({ id: name, name, description, tokens, enabled: on }));
    return { id, title, note, enabled: enabled ?? own.some((skill) => skill.enabled), skills: own };
  };
  const account = group("claudeai", "Do claude.ai", claudeAi);
  if (account.skills.length === 0) {
    account.note = claudeAi ? "Nenhuma baixada ainda. As ativas no claude.ai chegam alguns minutos depois da próxima mensagem."
      : "Desligadas. Ao ligar, as ativas na sua conta são baixadas de novo.";
  }
  return {
    note: "Cada skill ligada ocupa espaço em toda mensagem. A mudança vale para todos os projetos e também no terminal, a partir da próxima mensagem.",
    groups: [group("own", "Suas, do projeto e de plugins"), group("builtin", "Do Claude Code"), account]
      .filter(({ id, skills: list }) => id === "claudeai" || list.length > 0),
  };
}

const settingsSchema = z.looseObject({ skillOverrides: z.record(z.string(), z.unknown()).optional() });
type UserSettings = z.output<typeof settingsSchema>;

/** Muda só o que `change` mudar; o resto do arquivo do usuário continua como está. */
async function changeUserSettings(change: (settings: UserSettings) => UserSettings): Promise<void> {
  const dir = process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), ".claude");
  const file = await realpath(path.join(dir, "settings.json")).catch(() => path.join(dir, "settings.json"));
  const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "{}";
    throw error;
  });
  let settings: UserSettings;
  try {
    settings = settingsSchema.parse(JSON.parse(text));
  } catch {
    throw new Error(`"${file}" tem um erro de formato; corrija o arquivo antes de mudar as skills`);
  }
  // Grava ao lado e troca, para uma falha no meio não estragar as configurações.
  const draft = `${file}.${randomUUID()}.tmp`;
  await mkdir(path.dirname(file), { recursive: true });
  // O arquivo pode ter chaves: mantém as permissões dele ou, se for novo, deixa só para o usuário.
  const mode = await stat(file).then((info) => info.mode & 0o777, () => 0o600);
  await writeFile(draft, `${JSON.stringify(change(settings), null, 2)}\n`, { mode });
  await rename(draft, file);
}

async function setSkills(options: Options, { skills }: SkillList, names: string[], enabled: boolean): Promise<SkillReport> {
  const chosen = skills.filter(({ name }) => names.includes(name));
  if (chosen.length !== new Set(names).size) throw new Error("uma dessas skills não existe mais; abra a lista de novo");
  const wakesBuiltins = enabled && chosen.some(({ origin }) => origin === "builtin");
  await changeUserSettings((settings) => {
    const overrides = { ...settings.skillOverrides };
    for (const name of names) {
      if (enabled) delete overrides[name];
      else overrides[name] = "off";
    }
    if (!wakesBuiltins) return { ...settings, skillOverrides: overrides };
    // `disableBundledSkills` desliga todas de uma vez: para ligar uma, as outras passam a ser desligadas pelo nome.
    for (const { name, origin, enabled: active } of skills) {
      if (origin === "builtin" && !active && !names.includes(name)) overrides[name] = "off";
    }
    return { ...settings, disableBundledSkills: false, skillOverrides: overrides };
  });
  const list = await readSkills(options);
  const stuck = list.skills.find((skill) => names.includes(skill.name) && skill.enabled !== enabled);
  if (stuck) throw new Error(`"${stuck.name}" não mudou, porque as configurações do projeto ou da organização mandam nela`);
  return toReport(list);
}

async function setClaudeAiSkills(options: Options, enabled: boolean): Promise<SkillReport> {
  await changeUserSettings((settings) => {
    const next = { ...settings, syncClaudeAiSkills: false };
    // Só o valor `false` tem efeito; ligar é não ter a opção.
    if (enabled) Reflect.deleteProperty(next, "syncClaudeAiSkills");
    return next;
  });
  const list = await readSkills(options);
  if (list.claudeAi !== enabled) throw new Error("não mudou, porque as configurações do projeto ou da organização mandam nisso");
  return toReport(list);
}

async function setSkillGroup(options: Options, id: string, enabled: boolean): Promise<SkillReport> {
  if (id === "claudeai") return setClaudeAiSkills(options, enabled);
  const list = await readSkills(options);
  return setSkills(options, list, list.skills.filter(({ origin }) => origin === id).map(({ name }) => name), enabled);
}

async function waitForMcp(session: SDKQuery, isReady: (servers: McpServerStatus[], elapsed: number) => boolean): Promise<McpServerStatus[]> {
  const start = Date.now();
  for (;;) {
    const servers = await session.mcpServerStatus();
    const elapsed = Date.now() - start;
    if (elapsed > MCP_TIMEOUT_MS || isReady(servers, elapsed)) return servers;
    await sleep(200);
  }
}

const mcpStatus: Record<McpServerStatus["status"], string> = {
  connected: "Conectado",
  failed: "Falhou",
  "needs-auth": "Precisa de login: rode /mcp no terminal",
  pending: "Conectando",
  disabled: "Desligado",
};

const scopes: Record<string, string> = {
  claudeai: "claude.ai", project: "do projeto", user: "de todos os projetos", local: "só seu, neste projeto", managed: "da organização",
};

async function settledMcp(session: SDKQuery): Promise<McpReport> {
  const servers = await waitForMcp(session, (list, elapsed) => elapsed >= MCP_SETTLE_MS && list.every(({ status }) => status !== "pending"));
  return {
    note: "A mudança vale para a pasta desta sessão, também no terminal, a partir da próxima mensagem.",
    servers: servers.map(({ name, status, scope, error, tools }): McpServer => ({
      name,
      detail: [mcpStatus[status], scope && (scopes[scope] ?? scope), error].filter(Boolean).join(" · "),
      tools: tools?.length ?? null,
      enabled: status !== "disabled",
      locked: false,
    })),
  };
}

export const claudeInfo: ClaudeInfo = {
  context: readContext,
  usage: readUsage,
  skills: async (options) => toReport(await readSkills(options)),
  setSkill: async (options, name, enabled) => setSkills(options, await readSkills(options), [name], enabled),
  setSkillGroup,
  mcp: (options) => consult(options, settledMcp),
  setMcp: (options, name, enabled) => consult(options, async (session) => {
    // Se ainda estiver conectando, o fim da conexão desfaria a mudança.
    const servers = await waitForMcp(session, (list) => list.some((server) => server.name === name && server.status !== "pending"));
    if (!servers.some((server) => server.name === name)) throw new Error(`o servidor "${name}" não está mais configurado`);
    await session.toggleMcpServer(name, enabled);
    const changed = await settledMcp(session);
    if (changed.servers.some((server) => server.name === name && server.enabled !== enabled)) {
      throw new Error(`"${name}" não mudou; tente de novo`);
    }
    return changed;
  }),
};
