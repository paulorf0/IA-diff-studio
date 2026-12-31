import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  resolveSettings, type McpServerStatus, type Options, type Query as SDKQuery, type SDKControlGetUsageResponse, type Settings,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { withIdleClaude } from "./claude.ts";
import type { ContextReport, McpServer, SkillInfo, SkillList, UsageReport, UsageWindow } from "./protocol.ts";

/** Os servidores do claude.ai só entram na lista um pouco depois de o Claude Code abrir. */
const MCP_SETTLE_MS = 1000;
const MCP_TIMEOUT_MS = 8000;

/** O que o Claude Code informa e permite ligar ou desligar. Nada aqui envia mensagem nem consome uso. */
export type ClaudeInfo = {
  /** `options` precisa retomar a sessão; sem isso, conta só o que toda conversa nova carrega. */
  context(options: Options): Promise<ContextReport>;
  usage(options: Options): Promise<UsageReport>;
  skills(options: Options): Promise<SkillList>;
  setSkills(options: Options, names: string[], enabled: boolean): Promise<SkillList>;
  /** Liga ou desliga o conjunto de skills que vem da conta do claude.ai. */
  setClaudeAiSkills(options: Options, enabled: boolean): Promise<SkillList>;
  mcp(options: Options): Promise<McpServer[]>;
  /** Vale para a pasta de `options`. */
  setMcp(options: Options, name: string, enabled: boolean): Promise<McpServer[]>;
};

/** Sem hooks, porque abrir para consultar não é começar uma sessão. */
const consult = <T>(options: Options, run: (session: SDKQuery) => Promise<T>, settings: Settings = {}): Promise<T> =>
  withIdleClaude({ ...options, persistSession: false, settings: { ...settings, disableAllHooks: true } }, run);

async function readContext(options: Options): Promise<ContextReport> {
  const usage = await consult(options, (session) => session.getContextUsage({ detail: "summary" }));
  return {
    model: usage.model,
    used: usage.totalTokens,
    limit: usage.maxTokens,
    percent: usage.percentage,
    parts: usage.categories.map(({ id, name, tokens, kind }) => ({ id: id ?? null, name, tokens, kind })),
    files: usage.memoryFiles.map(({ path: name, tokens }) => ({ name, tokens })),
  };
}

function toWindows(limits: NonNullable<SDKControlGetUsageResponse["rate_limits"]>): UsageWindow[] {
  const known = [
    ["session", null, limits.five_hour], ["week", null, limits.seven_day],
    ["week", "Opus", limits.seven_day_opus], ["week", "Sonnet", limits.seven_day_sonnet],
    ...(limits.model_scoped ?? []).map((limit) => ["week", limit.display_name, limit] as const),
  ] as const;
  return known.flatMap(([period, model, limit]) =>
    typeof limit?.utilization === "number" ? [{ period, model, percent: limit.utilization, resetsAt: limit.resets_at }] : []);
}

async function readUsage(options: Options): Promise<UsageReport> {
  const usage = await consult(options, (session) => session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET());
  const { day } = usage.behaviors ?? {};
  return {
    windows: usage.rate_limits ? toWindows(usage.rate_limits) : null,
    lastDay: day ? {
      requests: day.request_count,
      sessions: day.session_count,
      tips: (day.recommendations ?? []).map(({ key, title, detail, pct }) => ({ key, title, detail: detail ?? null, percent: pct })),
    } : null,
  };
}

const sourceSchema = z.object({ source: z.string() });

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
  const skills = all.skills.map((skill): SkillInfo => {
    const { name, description, builtin } = skill;
    const source = sourceSchema.safeParse(skill).data?.source;
    return {
      name,
      description,
      origin: builtin ? "builtin" : source === "synced" ? "claudeai" : "own",
      tokens: all.tokens.get(name) ?? null,
      enabled: active.has(name),
    };
  });
  return { skills, claudeAi: effective.syncClaudeAiSkills !== false };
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

async function setSkills(options: Options, names: string[], enabled: boolean): Promise<SkillList> {
  const { skills } = await readSkills(options);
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
  return list;
}

async function setClaudeAiSkills(options: Options, enabled: boolean): Promise<SkillList> {
  await changeUserSettings((settings) => {
    const next = { ...settings, syncClaudeAiSkills: false };
    // Só o valor `false` tem efeito; ligar é não ter a opção.
    if (enabled) Reflect.deleteProperty(next, "syncClaudeAiSkills");
    return next;
  });
  const list = await readSkills(options);
  if (list.claudeAi !== enabled) throw new Error("não mudou, porque as configurações do projeto ou da organização mandam nisso");
  return list;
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

async function settledMcp(session: SDKQuery): Promise<McpServer[]> {
  const servers = await waitForMcp(session, (list, elapsed) => elapsed >= MCP_SETTLE_MS && list.every(({ status }) => status !== "pending"));
  return servers.map(({ name, status, scope, error, tools }) =>
    ({ name, status, scope: scope ?? null, error: error ?? null, tools: tools?.length ?? null }));
}

export const claudeInfo: ClaudeInfo = {
  context: readContext,
  usage: readUsage,
  skills: readSkills,
  setSkills,
  setClaudeAiSkills,
  mcp: (options) => consult(options, settledMcp),
  setMcp: (options, name, enabled) => consult(options, async (session) => {
    // Se ainda estiver conectando, o fim da conexão desfaria a mudança.
    const servers = await waitForMcp(session, (list) => list.some((server) => server.name === name && server.status !== "pending"));
    if (!servers.some((server) => server.name === name)) throw new Error(`o servidor "${name}" não está mais configurado`);
    await session.toggleMcpServer(name, enabled);
    const changed = await settledMcp(session);
    if (changed.some((server) => server.name === name && (server.status !== "disabled") !== enabled)) {
      throw new Error(`"${name}" não mudou; tente de novo`);
    }
    return changed;
  }),
};
