import { z } from "zod";
import type { ContextReport, McpReport, SkillReport, UsageReport } from "../../protocol.ts";
import type { AppServer } from "./app-server.ts";

const breakdown = z.object({
  totalTokens: z.number(), inputTokens: z.number(), cachedInputTokens: z.number(), outputTokens: z.number(), reasoningOutputTokens: z.number(),
});
export const tokenUsageSchema = z.object({
  threadId: z.string(), tokenUsage: z.object({ last: breakdown, modelContextWindow: z.number().nullish() }),
});
export type TokenUsage = z.output<typeof tokenUsageSchema>["tokenUsage"];

export function toContext({ last, modelContextWindow }: TokenUsage, model: string, sources: string[]): ContextReport {
  const limit = modelContextWindow ?? null;
  return {
    model,
    used: last.totalTokens,
    limit,
    parts: [
      { name: "Conversa e instruções, em cache", tokens: last.cachedInputTokens },
      { name: "Conversa e instruções, novas", tokens: last.inputTokens - last.cachedInputTokens },
      { name: "Raciocínio da última resposta", tokens: last.reasoningOutputTokens },
      { name: "Última resposta", tokens: last.outputTokens - last.reasoningOutputTokens },
      ...(limit === null ? [] : [{ name: "Livre", tokens: Math.max(0, limit - last.totalTokens) }]),
    ],
    deferred: [],
    files: sources.map((name) => ({ name, tokens: null })),
  };
}

const windowSchema = z.object({ usedPercent: z.number(), windowDurationMins: z.number().nullish(), resetsAt: z.number().nullish() });
const limitSchema = z.object({
  limitName: z.string().nullish(), limitId: z.string().nullish(), primary: windowSchema.nullish(), secondary: windowSchema.nullish(),
  credits: z.object({ hasCredits: z.boolean(), unlimited: z.boolean(), balance: z.string().nullish() }).nullish(),
});
const limitsSchema = z.object({ rateLimits: limitSchema, rateLimitsByLimitId: z.record(z.string(), limitSchema).nullish() });

function describePeriod(minutes: number | null | undefined): string {
  if (!minutes) return "Limite do plano";
  if (minutes === 10_080) return "Semana";
  if (minutes % 1440 === 0) return `${minutes / 1440} dias`;
  return minutes % 60 === 0 ? `Sessão de ${minutes / 60} horas` : `${minutes} minutos`;
}

export async function readUsage(server: AppServer): Promise<UsageReport> {
  const { rateLimits, rateLimitsByLimitId } = limitsSchema.parse(await server.request("account/rateLimits/read"));
  const byId = Object.values(rateLimitsByLimitId ?? {});
  const limits = byId.length > 0 ? byId : [rateLimits];
  const nameOf = (limit: (typeof limits)[number]) => (limits.length > 1 ? ` · ${limit.limitName ?? limit.limitId ?? "Codex"}` : "");
  return {
    windows: limits.flatMap((limit) => [limit.primary, limit.secondary].flatMap((window) => (window ? [{
      name: `${describePeriod(window.windowDurationMins)}${nameOf(limit)}`,
      percent: window.usedPercent,
      resetsAt: window.resetsAt ? window.resetsAt * 1000 : null,
    }] : []))),
    facts: limits.flatMap((limit) => (limit.credits?.hasCredits || limit.credits?.unlimited
      ? [{ name: `Créditos${nameOf(limit)}`, value: limit.credits.unlimited ? "Ilimitados" : limit.credits.balance ?? "Disponíveis" }] : [])),
    tips: [],
    tipsNote: null,
  };
}

const skillsSchema = z.object({ data: z.array(z.object({
  skills: z.array(z.object({ name: z.string(), path: z.string(), description: z.string(), enabled: z.boolean(), scope: z.string() })),
  errors: z.array(z.object({ message: z.string() })).default([]),
})) });

const skillGroups = [
  { id: "user", title: "Suas" }, { id: "repo", title: "Do projeto" }, { id: "system", title: "Do Codex" }, { id: "admin", title: "Da organização" },
];

export async function readSkills(server: AppServer, cwd: string): Promise<SkillReport> {
  const { data } = skillsSchema.parse(await server.request("skills/list", { cwds: [cwd], forceReload: true }));
  const skills = data.flatMap((entry) => entry.skills);
  const [error] = data.flatMap(({ errors }) => errors);
  if (skills.length === 0 && error) throw new Error(error.message);
  const known = new Set(skillGroups.map(({ id }) => id));
  const others = [...new Set(skills.map(({ scope }) => scope))].filter((scope) => !known.has(scope)).map((scope) => ({ id: scope, title: scope }));
  return {
    note: "A mudança vale para todos os projetos e também no terminal, a partir da próxima conversa.",
    groups: [...skillGroups, ...others].flatMap(({ id, title }) => {
      const own = skills.filter(({ scope }) => scope === id);
      if (own.length === 0) return [];
      return [{
        id, title, note: null, enabled: own.some(({ enabled }) => enabled),
        skills: own.map(({ name, path, description, enabled }) => ({ id: path, name, description, tokens: null, enabled })),
      }];
    }),
  };
}

export async function setSkills(server: AppServer, cwd: string, paths: string[], enabled: boolean): Promise<SkillReport> {
  for (const path of paths) await server.request("skills/config/write", { path, enabled });
  const report = await readSkills(server, cwd);
  const stuck = report.groups.flatMap(({ skills }) => skills).find((skill) => paths.includes(skill.id) && skill.enabled !== enabled);
  if (stuck) throw new Error(`"${stuck.name}" não mudou, porque outra configuração do Codex manda nela`);
  return report;
}

const mcpSchema = z.object({
  data: z.array(z.object({
    name: z.string(), runtimeStatus: z.string().nullish(), authStatus: z.string(), toolsError: z.string().nullish(), tools: z.record(z.string(), z.unknown()),
  })),
  nextCursor: z.string().nullish(),
});
const serversSchema = z.object({ mcp_servers: z.record(z.string(), z.looseObject({ enabled: z.boolean().nullish() })).nullish() });
const configSchema = z.object({
  config: serversSchema,
  layers: z.array(z.object({ name: z.looseObject({ type: z.string() }), config: z.unknown() })).nullish(),
});

const runtimeStatus: Record<string, string> = {
  starting: "Conectando", connected: "Conectado", authenticationRequired: "Precisa de login", failed: "Falhou", cancelled: "Falhou", disabled: "Desligado",
};
const authStatus: Record<string, string> = { notLoggedIn: "precisa de login: rode codex mcp login no terminal", oAuth: "OAuth", bearerToken: "com token" };

/** Nomes com outros caracteres precisariam de aspas no caminho da configuração. */
const SIMPLE_NAME = /^[\w-]+$/;

export async function readMcp(server: AppServer, cwd: string): Promise<McpReport> {
  const { config, layers } = configSchema.parse(await server.request("config/read", { cwd, includeLayers: true }));
  const configured = config.mcp_servers ?? {};
  // Só os do usuário mudam por aqui: gravar um do projeto deixaria a configuração do usuário pela metade.
  const own = new Set((layers ?? []).filter(({ name }) => name.type === "user")
    .flatMap((layer) => Object.keys(serversSchema.safeParse(layer.config).data?.mcp_servers ?? {})));
  const found: McpReport["servers"] = [];
  let cursor: string | null | undefined;
  do {
    const page = mcpSchema.parse(await server.request("mcpServerStatus/list", { detail: "toolsAndAuthOnly", ...(cursor ? { cursor } : {}) }));
    for (const { name, runtimeStatus: runtime, authStatus: auth, toolsError, tools } of page.data) {
      const isOn = runtime !== "disabled" && configured[name]?.enabled !== false;
      const state = isOn ? runtime ? runtimeStatus[runtime] : toolsError ? "Falhou" : "Ligado" : "Desligado";
      const origin = name in configured ? null : "do próprio Codex";
      found.push({
        name, enabled: isOn, tools: Object.keys(tools).length, locked: !own.has(name) || !SIMPLE_NAME.test(name),
        detail: [state, origin, authStatus[auth], toolsError].filter(Boolean).join(" · "),
      });
    }
    cursor = page.nextCursor;
  } while (cursor);
  // O Codex não lista os desligados.
  for (const [name, { enabled }] of Object.entries(configured)) {
    if (enabled !== false || found.some((item) => item.name === name)) continue;
    found.push({ name, detail: "Desligado", tools: null, enabled: false, locked: !own.has(name) || !SIMPLE_NAME.test(name) });
  }
  return { note: "A mudança vale para todos os projetos e também no terminal, a partir da próxima conversa.", servers: found };
}

export async function setMcp(server: AppServer, cwd: string, name: string, enabled: boolean): Promise<McpReport> {
  const { servers } = await readMcp(server, cwd);
  const chosen = servers.find((item) => item.name === name);
  if (!chosen) throw new Error(`o servidor "${name}" não está mais configurado`);
  if (chosen.locked) throw new Error(`"${name}" não é da sua configuração do Codex; mude-o onde ele foi definido`);
  await server.request("config/value/write", { keyPath: `mcp_servers.${name}.enabled`, value: enabled, mergeStrategy: "upsert" });
  await server.request("config/mcpServer/reload");
  return readMcp(server, cwd);
}
