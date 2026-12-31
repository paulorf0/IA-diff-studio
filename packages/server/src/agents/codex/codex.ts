import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { ApprovalMode, ModelOption } from "../../protocol.ts";
import { DEFAULT_MODEL, type Agent, type AgentEvent, type Conversation, type Prompt } from "../agent.ts";
import { openAppServer, spawnCodex, type AppServer, type Connect, type Notification } from "./app-server.ts";
import { readMcp, readSkills, readUsage, setMcp, setSkills, toContext, tokenUsageSchema, type TokenUsage } from "./info.ts";
import { COMPACTED, describeCommand, itemSchema, previewChanges, reasoningText, toActions, type CodexItem } from "./items.ts";
import { createCodexSessions, readTurns } from "./sessions.ts";

const LOGIN = { type: "login", product: "Codex", command: "codex login" } as const;

/** Quanto esperar o Codex confirmar uma interrupção. */
const INTERRUPT_MS = 5000;

const SANDBOX = "workspace-write";

/** Em `auto`, ele age dentro da pasta e só pergunta quando precisa sair dela. */
const policies: Record<ApprovalMode, object> = {
  ask: { approvalPolicy: "untrusted", approvalsReviewer: "user" },
  auto: { approvalPolicy: "on-request", approvalsReviewer: "user" },
};

const modelsSchema = z.object({ data: z.array(z.object({
  model: z.string(), displayName: z.string(), description: z.string().default(""), isDefault: z.boolean().default(false),
  defaultReasoningEffort: z.string().nullish(), supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string() })).default([]),
})), nextCursor: z.string().nullish() });
type Model = z.output<typeof modelsSchema>["data"][number];

const configSchema = z.object({ config: z.object({ model: z.string().nullish(), model_reasoning_effort: z.string().nullish() }) });
const openedSchema = z.object({ thread: z.object({ id: z.string() }), instructionSources: z.array(z.string()).default([]) });
const turnSchema = z.object({ turn: z.object({ id: z.string() }) });
const completedSchema = z.object({ turn: z.object({
  id: z.string(), status: z.string(), error: z.object({ message: z.string(), codexErrorInfo: z.unknown().optional() }).nullish(),
}) });
const accountSchema = z.object({ account: z.unknown().optional(), requiresOpenaiAuth: z.boolean() });
const deltaSchema = z.object({ itemId: z.string(), delta: z.string() });
const itemNotice = z.object({ item: itemSchema });
const approvalSchema = z.object({
  itemId: z.string().nullish(), command: z.string().nullish(), reason: z.string().nullish(), permissions: z.unknown().optional(),
  networkApprovalContext: z.object({ host: z.string() }).nullish(),
});
const elicitationSchema = z.object({
  serverName: z.string(), mode: z.string(), message: z.string(), requestedSchema: z.object({ properties: z.record(z.string(), z.unknown()) }),
});

export type CodexOptions = {
  apiKey?: string | undefined;
  /** Para testes: substitui o Codex real. */
  connect?: Connect;
};

/** Traduz o que acontece em um turno. */
function createTranslator(cwd: string): (notification: Notification) => AgentEvent[] {
  /** Ações já mostradas, ainda sem resultado. */
  const announced = new Set<string>();

  const announce = (item: CodexItem): AgentEvent[] => toActions(item, cwd).flatMap(({ item: tool, request }): AgentEvent[] => {
    if (announced.has(tool.id)) return [];
    announced.add(tool.id);
    return [{ type: "tool", item: tool, request }];
  });

  const complete = (item: CodexItem): AgentEvent[] => {
    const text = (of: "assistant" | "thinking", content: string): AgentEvent[] => [{ type: "text", of, id: item.id, text: content, partial: false }];
    if (item.type === "agentMessage" || item.type === "plan") return text("assistant", item.text);
    if (item.type === "reasoning") return text("thinking", reasoningText(item));
    if (item.type === "contextCompaction") return text("assistant", COMPACTED);
    const results = toActions(item, cwd).map(({ item: { id }, failed, output }): AgentEvent => ({ type: "result", id, failed, output }));
    return [...announce(item), ...results];
  };

  return ({ method, params }) => {
    if (method === "item/started" || method === "item/completed") {
      const { data } = itemNotice.safeParse(params);
      if (!data) return [];
      return method === "item/started" ? announce(data.item) : complete(data.item);
    }
    const of = method === "item/agentMessage/delta" || method === "item/plan/delta" ? "assistant"
      : method === "item/reasoning/summaryTextDelta" || method === "item/reasoning/textDelta" ? "thinking" : null;
    if (of) {
      const { itemId: id, delta: text } = deltaSchema.parse(params);
      return [{ type: "text", of, id, text, partial: true }];
    }
    if (method === "item/reasoning/summaryPartAdded") {
      return [{ type: "text", of: "thinking", id: z.object({ itemId: z.string() }).parse(params).itemId, text: "\n\n", partial: true }];
    }
    return [];
  };
}

/** Mostra ao usuário o que o Codex pede para fazer e devolve a resposta no formato de cada pedido. */
async function answerRequest({ method, params }: Notification, cwd: string, items: Map<string, CodexItem>, { approve }: Prompt): Promise<object> {
  if (method === "mcpServer/elicitation/request") {
    const { data } = elicitationSchema.safeParse(params);
    // Esta interface não tem formulário: só dá para responder os pedidos de sim ou não.
    if (!data || Object.keys(data.requestedSchema.properties).length > 0) return { action: "decline", content: null, _meta: null };
    const decision = await approve({ kind: "other", tool: data.serverName, detail: data.message, reason: null, changes: [] });
    return { action: decision === "allow" ? "accept" : decision === "deny" ? "decline" : "cancel", content: decision === "allow" ? {} : null, _meta: null };
  }
  const { itemId, command, reason = null, permissions, networkApprovalContext: network } = approvalSchema.parse(params);
  if (method === "item/permissions/requestApproval") {
    const granted = z.object({ network: z.unknown().optional(), fileSystem: z.unknown().optional() }).parse(permissions);
    const decision = await approve({ kind: "other", tool: "mais permissões", detail: JSON.stringify(permissions, null, 2), reason, changes: [] });
    // `null` não é aceito: o que não foi pedido fica de fora.
    const allowed = decision === "allow" ? Object.fromEntries(Object.entries(granted).filter(([, value]) => value != null)) : {};
    return { permissions: allowed, scope: "turn" };
  }
  const item = items.get(itemId ?? "");
  let decision: Awaited<ReturnType<Prompt["approve"]>>;
  if (method === "item/fileChange/requestApproval") {
    if (item?.type !== "fileChange") throw new Error("o Codex não informou o que quer alterar");
    const changes = await previewChanges(item.changes, cwd).catch(() => []);
    const detail = item.changes.map(({ path, diff }) => `${path}\n${diff}`).join("\n\n");
    decision = await approve({ kind: "edit", tool: "alteração de arquivos", detail, reason, changes });
  } else if (method === "item/commandExecution/requestApproval") {
    const shown = command ?? (item?.type === "commandExecution" ? item.command : null);
    if (shown === null && !network) throw new Error("o Codex não informou o que quer rodar");
    const detail = [network && `Acesso à rede: ${network.host}`, shown && describeCommand(shown)].filter(Boolean).join("\n");
    decision = await approve({ kind: "command", tool: "Comando", detail, reason, changes: [] });
  } else {
    throw new Error(`pedido desconhecido: ${method}`);
  }
  return { decision: decision === "allow" ? "accept" : decision === "deny" ? "decline" : "cancel" };
}

export function createCodexAgent({ apiKey, connect = spawnCodex }: CodexOptions = {}): Agent {
  const servers = new Map<string, Promise<AppServer>>();
  const usages = new Map<string, TokenUsage>();
  const sources = new Map<string, string[]>();
  const models = new Map<string, Promise<{ list: Model[]; standard: string | undefined; effort: string | null }>>();

  const start = async (access: string): Promise<AppServer> => {
    const isApi = access === "api";
    // Com `ephemeral`, a chave fica só na memória e o login do ChatGPT gravado continua como está.
    const server = await openAppServer(connect, isApi
      ? ["-c", 'cli_auth_credentials_store="ephemeral"', "app-server", "--forced-login-method", "api"]
      : ["app-server", "--forced-login-method", "chatgpt"]);
    server.onNotification(({ method, params }) => {
      if (method !== "thread/tokenUsage/updated") return;
      const { data } = tokenUsageSchema.safeParse(params);
      if (data) usages.set(data.threadId, data.tokenUsage);
    });
    if (isApi) {
      await server.request("account/login/start", { type: "apiKey", apiKey }).catch(async (error: Error) => {
        await server.close();
        throw error;
      });
    }
    return server;
  };

  /** Cada forma de acesso tem o seu processo. Se ele cair, o próximo pedido abre outro. */
  const serverFor = (access: string): Promise<AppServer> => {
    const known = servers.get(access);
    if (known) return known;
    const starting = start(access);
    servers.set(access, starting);
    starting.then(({ closed }) => closed).catch(() => {}).finally(() => servers.delete(access));
    return starting;
  };
  const local = () => serverFor("subscription");

  const loadModels = (cwd: string, access: string) => {
    const known = models.get(access);
    if (known) return known;
    const loading = (async () => {
      const server = await serverFor(access);
      const [{ data: list }, { config }] = await Promise.all([
        server.request("model/list", { limit: 100 }).then((result) => modelsSchema.parse(result)),
        server.request("config/read", { cwd }).then((result) => configSchema.parse(result)),
      ]);
      return { list, standard: config.model ?? list.find(({ isDefault }) => isDefault)?.model, effort: config.model_reasoning_effort ?? null };
    })();
    models.set(access, loading);
    loading.catch(() => models.delete(access));
    return loading;
  };

  /** O Codex mantém na conversa a última escolha, então o padrão também precisa ser enviado. */
  const resolveChoice = async ({ cwd, choice }: Conversation) => {
    const { list, standard, effort: configured } = await loadModels(cwd, choice.access);
    const isStandard = choice.model === DEFAULT_MODEL;
    const model = isStandard ? standard : choice.model;
    const effort = choice.effort ?? (isStandard ? configured : null) ?? list.find((item) => item.model === model)?.defaultReasoningEffort;
    return { ...(model && { model }), ...(effort && { effort }) };
  };

  /** Deixa a conversa carregada no processo, já cortada se houve uma volta, e devolve o id dela. */
  const openThread = async (server: AppServer, conversation: Conversation): Promise<string> => {
    const { id, cwd, saved, resumeAt, choice } = conversation;
    const params = { ...policies[choice.mode], sandbox: SANDBOX };
    const { thread, instructionSources } = openedSchema.parse(saved
      ? await server.request("thread/resume", { threadId: id, excludeTurns: true, ...params })
      : await server.request("thread/start", { cwd, ...params }));
    sources.set(thread.id, instructionSources);
    if (resumeAt) {
      const turns = await readTurns(server, thread.id, "notLoaded");
      const next = turns[turns.findIndex((turn) => turn.id === resumeAt) + 1];
      if (next) await server.request("thread/revert", { threadId: thread.id, beforeTurnId: next.id });
    }
    return thread.id;
  };

  const describeFailure = async (server: AppServer, error: { message: string; codexErrorInfo?: unknown } | null | undefined): Promise<AgentEvent> => {
    const account = await server.request("account/read").then((result) => accountSchema.parse(result), () => null);
    const loggedOut = account !== null && account.requiresOpenaiAuth && account.account == null;
    return loggedOut || error?.codexErrorInfo === "unauthorized" ? LOGIN : { type: "error", text: error?.message ?? "o Codex parou sem dizer o motivo" };
  };

  async function* run(conversation: Conversation, prompt: Prompt): AsyncGenerator<AgentEvent> {
    const { cwd, choice } = conversation;
    const { text, signal } = prompt;
    const server = await serverFor(choice.access);
    const threadId = await openThread(server, conversation);
    yield { type: "session", id: threadId };

    let queue!: ReadableStreamDefaultController<Notification>;
    const inbox = new ReadableStream<Notification>({ start: (controller) => void (queue = controller) });
    let isOpen = true;
    const endInbox = (error?: Error) => {
      if (!isOpen) return;
      isOpen = false;
      if (error) queue.error(error);
      else queue.close();
    };
    const items = new Map<string, CodexItem>();
    const ended = Promise.withResolvers<void>();
    const stopListening = server.listen(threadId, {
      notify(notification) {
        const { data } = itemNotice.safeParse(notification.params);
        if (data) items.set(data.item.id, data.item);
        if (notification.method === "turn/completed") ended.resolve();
        if (isOpen) queue.enqueue(notification);
      },
      request: (notification) => answerRequest(notification, cwd, items, prompt),
      closed(error) {
        ended.resolve();
        endInbox(error);
      },
    });
    const onAbort = () => endInbox();
    let turnId: string | null = null;
    let finished = false;
    try {
      if (signal.aborted) return;
      signal.addEventListener("abort", onAbort);
      const isCompact = text.trim() === "/compact";
      if (isCompact) {
        await server.request("thread/compact/start", { threadId });
        yield { type: "sent", id: null };
      } else {
        const choices = await resolveChoice(conversation);
        const started = await server.request("turn/start", {
          threadId, input: [{ type: "text", text, text_elements: [] }], ...choices, ...policies[choice.mode], summary: "auto",
        });
        turnId = turnSchema.parse(started).turn.id;
        yield { type: "sent", id: turnId };
      }
      const translate = createTranslator(cwd);
      for await (const notification of inbox) {
        if (notification.method === "turn/started") turnId ??= turnSchema.parse(notification.params).turn.id;
        if (notification.method !== "turn/completed") {
          yield* translate(notification);
          continue;
        }
        const { turn } = completedSchema.parse(notification.params);
        // Pode ser o fim de um turno interrompido antes deste.
        if (turnId !== null && turn.id !== turnId) continue;
        finished = true;
        if (turn.status === "failed") yield await describeFailure(server, turn.error);
        return;
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
      if (!finished && turnId !== null) {
        await server.request("turn/interrupt", { threadId, turnId }).catch(() => {});
        await Promise.race([ended.promise, sleep(INTERRUPT_MS, undefined, { ref: false })]);
      }
      stopListening();
    }
  }

  return {
    info: {
      id: "codex",
      name: "Codex",
      access: [
        { id: "subscription", name: "Assinatura", available: true },
        apiKey ? { id: "api", name: "API (cobrada por uso)", available: true } : { id: "api", name: "API (defina OPENAI_API_KEY)", available: false },
      ],
      screens: ["context", "usage", "skills", "mcp"],
      liveMode: false,
    },
    resumeCommand: (id) => `codex resume ${id}`,
    async models(cwd, access): Promise<ModelOption[]> {
      const { list, standard } = await loadModels(cwd, access);
      const preferred = list.find(({ model }) => model === standard);
      const toOption = (model: Model) => ({
        id: model.model, name: model.displayName, description: model.description,
        efforts: model.supportedReasoningEfforts.map(({ reasoningEffort }) => reasoningEffort), autoMode: true,
      });
      return [{
        ...(preferred ? toOption(preferred) : { description: "", efforts: [], autoMode: true }),
        id: DEFAULT_MODEL, name: standard ? `Padrão (${preferred?.displayName ?? standard})` : "Padrão",
      }, ...list.map(toOption)];
    },
    run,
    sessions: createCodexSessions(local),
    inspect: {
      async context(conversation) {
        const usage = usages.get(conversation.id);
        if (!usage || !conversation.saved) return null;
        const { model } = await resolveChoice(conversation);
        return toContext(usage, model ?? "Codex", sources.get(conversation.id) ?? []);
      },
      async usage({ choice }) {
        if (choice.access !== "subscription") return { windows: [], facts: [], tips: [], tipsNote: null };
        return readUsage(await local());
      },
      skills: async ({ cwd }) => readSkills(await local(), cwd),
      setSkill: async ({ cwd }, id, enabled) => setSkills(await local(), cwd, [id], enabled),
      async setSkillGroup({ cwd }, id, enabled) {
        const server = await local();
        const group = (await readSkills(server, cwd)).groups.find((item) => item.id === id);
        if (!group) throw new Error("esse grupo de skills não existe mais; abra a lista de novo");
        return setSkills(server, cwd, group.skills.map((skill) => skill.id), enabled);
      },
      mcp: async ({ cwd }) => readMcp(await local(), cwd),
      setMcp: async ({ cwd }, name, enabled) => setMcp(await local(), cwd, name, enabled),
    },
    async close() {
      await Promise.all([...servers.values()].map((server) => server.then((opened) => opened.close(), () => {})));
    },
  };
}
