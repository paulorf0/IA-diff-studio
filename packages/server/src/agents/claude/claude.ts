import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  query as sdkQuery, type CanUseTool, type Options, type PermissionMode, type RewindFilesResult, type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { Approval, ApprovalMode, ModelOption } from "../../protocol.ts";
import { DEFAULT_MODEL, type Agent, type AgentEvent, type Choice, type Conversation, type Prompt } from "../agent.ts";
import { MAX_PREVIEW_BYTES, shownPath } from "../shared.ts";
import { withIdleClaude } from "./idle.ts";
import { claudeInfo, type ClaudeInfo } from "./info.ts";
import { createClaudeSessions, type SessionFiles } from "./sessions.ts";
import { commandOutput, toolItem, toolKind, toolName, toolRequest, toolResults } from "./transcript.ts";

const LOGIN = { type: "login", product: "Claude Code", command: "claude auth login" } as const;

/** Faz perguntas em um formato que esta interface não mostra. */
const HIDDEN_TOOLS = ["AskUserQuestion"];

const permissionModes: Record<ApprovalMode, PermissionMode> = { ask: "default", auto: "auto" };

type Turn = AsyncIterable<SDKMessage> & { setPermissionMode?: (mode: PermissionMode) => Promise<unknown> };

export type Query = (input: { prompt: string; options: Options }) => Turn;

export type ClaudeOptions = {
  apiKey?: string | undefined;
  /** Para testes: substituem o Claude real. */
  query?: Query;
  listModels?: (options: Options) => Promise<ModelOption[]>;
  rewindFiles?: (options: Options, messageId: string, dryRun: boolean) => Promise<RewindFilesResult>;
  files?: SessionFiles;
  info?: ClaudeInfo;
};

const listSdkModels = (options: Options) => withIdleClaude(options, async (session): Promise<ModelOption[]> => {
  const models = await session.supportedModels();
  return models.map(({ value, resolvedModel, displayName, description, supportedEffortLevels, supportsAutoMode }) => {
    const resolved = models.find((model) => model.value !== DEFAULT_MODEL && model.resolvedModel === resolvedModel);
    const name = value !== DEFAULT_MODEL ? displayName : resolved ? `Padrão (${resolved.displayName})` : "Padrão";
    return { id: value, name, description, efforts: supportedEffortLevels ?? [], autoMode: supportsAutoMode ?? false };
  });
});

const rewindSdkFiles = (options: Options, messageId: string, dryRun: boolean) =>
  withIdleClaude(options, (session) => session.rewindFiles(messageId, { dryRun }));

/** Calcula o resultado de Edit e Write sem alterar o arquivo. */
async function previewChange(cwd: string, tool: string, input: Record<string, unknown>): Promise<Approval["changes"]> {
  const { file_path: file, old_string: oldText, new_string: newText, content } = input;
  if ((tool !== "Edit" && tool !== "Write") || typeof file !== "string") return [];
  const full = path.resolve(cwd, file);
  const info = await stat(full).catch(() => null);
  if (info && (!info.isFile() || info.size > MAX_PREVIEW_BYTES)) return [];
  const original = info ? (await readFile(full, "utf8")).replaceAll("\r\n", "\n") : "";
  const shown = shownPath(cwd, full);

  if (tool === "Write") return typeof content === "string" ? [{ path: shown, original, modified: content }] : [];
  if (typeof oldText !== "string" || typeof newText !== "string") return [];
  // Função no lugar do texto: "$&" e similares teriam significado especial.
  const modified = input.replace_all === true
    ? original.replaceAll(oldText, () => newText) : original.replace(oldText, () => newText);
  return [{ path: shown, original, modified }];
}

const requestApproval = (cwd: string, { approve }: Prompt): CanUseTool => async (tool, input, { signal }) => {
  const changes = await previewChange(cwd, tool, input).catch(() => []);
  const detail = typeof input.command === "string" ? input.command : JSON.stringify(input, null, 2);
  const decision = await approve({ kind: toolKind(tool), tool: toolName(tool), detail, reason: null, changes }, signal);
  if (decision === "allow") return { behavior: "allow" };
  return { behavior: "deny", message: decision === "deny" ? "O usuário negou esta ação." : "Pedido cancelado." };
};

/** Traduz as mensagens de uma resposta do SDK. */
function createTranslator(isApi: boolean): (message: SDKMessage) => AgentEvent[] {
  type Of = "assistant" | "thinking";
  /** O texto ou pensamento que está chegando. */
  let open: { of: Of; id: string } | null = null;
  let loggedOut = false;

  const partial = (of: Of, text: string): AgentEvent => {
    if (open?.of !== of) open = { of, id: randomUUID() };
    return { type: "text", of, id: open.id, text, partial: true };
  };
  const complete = (of: Of, text: string): AgentEvent => {
    const id = open?.of === of ? open.id : randomUUID();
    open = null;
    return { type: "text", of, id, text, partial: false };
  };

  const translateResult = (message: Extract<SDKMessage, { type: "result" }>): AgentEvent[] => {
    const events: AgentEvent[] = isApi ? [{ type: "cost", usd: message.total_cost_usd }] : [];
    if (message.subtype !== "success") events.push({ type: "error", text: message.errors.join("; ") || message.subtype });
    else if (message.is_error) events.push(loggedOut ? LOGIN : { type: "error", text: message.result });
    return events;
  };

  return (message) => {
    if (message.type === "result") return translateResult(message);
    if (message.type === "assistant" && message.error === "authentication_failed") {
      loggedOut = true;
      return [];
    }
    if (message.type === "system" && message.subtype === "init") {
      loggedOut = false;
      return [{ type: "session", id: message.session_id }];
    }
    if (message.type === "user") {
      const results = message.parent_tool_use_id === null
        ? toolResults(message.message.content).map((result): AgentEvent => ({ type: "result", ...result })) : [];
      if (!("isReplay" in message) || !message.uuid) return results;
      const output = commandOutput(message.message.content);
      if (output === null) return [...results, { type: "sent", id: message.uuid }];
      // O id era do resumo que o `/compact` grava, não do comando.
      return [...results, { type: "sent", id: null }, complete("assistant", output)];
    }
    if (message.type === "stream_event" && message.parent_tool_use_id === null) {
      const { event } = message;
      if (event.type === "content_block_start" && (event.content_block.type === "text" || event.content_block.type === "thinking")) open = null;
      else if (event.type === "content_block_delta" && event.delta.type === "text_delta") return [partial("assistant", event.delta.text)];
      else if (event.type === "content_block_delta" && event.delta.type === "thinking_delta") return [partial("thinking", event.delta.thinking)];
      return [];
    }
    if (message.type !== "assistant" || message.parent_tool_use_id !== null || message.error) return [];
    return message.message.content.flatMap((block): AgentEvent[] => {
      if (block.type === "text") return [complete("assistant", block.text)];
      if (block.type === "thinking") return [complete("thinking", block.thinking.trim())];
      if (block.type !== "tool_use") return [];
      const use = { id: block.id, name: block.name, input: block.input as Record<string, unknown> };
      return [{ type: "tool", item: toolItem(use), request: toolRequest(use) }];
    });
  };
}

export function createClaudeAgent(options: ClaudeOptions = {}): Agent {
  const { apiKey, query = sdkQuery, listModels = listSdkModels, rewindFiles = rewindSdkFiles, info = claudeInfo } = options;

  /** O SDK usaria a chave sempre que ela existisse; por isso ela só é passada no modo `api`. */
  const envFor = (access: string): NodeJS.ProcessEnv => {
    const env = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    return access === "api" ? { ...env, ANTHROPIC_API_KEY: apiKey } : env;
  };
  // O esforço vem da lista do próprio SDK.
  const choiceOptions = ({ access, model, effort }: Choice): Options =>
    ({ env: envFor(access), model, ...(effort ? { effort: effort as NonNullable<Options["effort"]> } : {}) });
  /** Sem ferramentas, configurações nem histórico. */
  const isolated = (cwd: string): Options => ({ cwd, tools: [], settingSources: [], strictMcpConfig: true, persistSession: false });
  const resumePoint = ({ resumeAt }: Conversation): Options => (resumeAt ? { resumeSessionAt: resumeAt } : {});

  /** Para consultar o Claude Code como a sessão o usa. Com `resume`, já com a conversa carregada. */
  const consultOptions = (conversation: Conversation, resume = false): Options => ({
    cwd: conversation.cwd,
    ...choiceOptions(conversation.choice),
    systemPrompt: { type: "preset", preset: "claude_code" },
    disallowedTools: HIDDEN_TOOLS,
    ...(resume && conversation.saved ? { resume: conversation.id, ...resumePoint(conversation) } : {}),
  });

  /** Sem as configurações, para não rodar os hooks de início de sessão. */
  const rewindOptions = ({ cwd, id, choice }: Conversation): Options => ({
    cwd, env: envFor(choice.access), tools: [], settingSources: [], strictMcpConfig: true, enableFileCheckpointing: true, resume: id,
  });

  const chatOptions = (conversation: Conversation, prompt: Prompt): Options => {
    const abort = new AbortController();
    prompt.signal.addEventListener("abort", () => abort.abort(), { once: true });
    const { cwd, id, saved, choice } = conversation;
    return {
      cwd,
      ...choiceOptions(choice),
      abortController: abort,
      systemPrompt: { type: "preset", preset: "claude_code" },
      permissionMode: permissionModes[choice.mode],
      askWhenAutoModeCannotCheck: true,
      disallowedTools: HIDDEN_TOOLS,
      includePartialMessages: true,
      // Sem isto, os pensamentos chegam vazios.
      settings: { showThinkingSummaries: true },
      canUseTool: requestApproval(cwd, prompt),
      enableFileCheckpointing: true,
      // Devolve cada mensagem enviada com o id dela, usado para voltar ou criar um fork.
      extraArgs: { "replay-user-messages": null },
      ...(saved ? { resume: id } : { sessionId: id }),
      ...resumePoint(conversation),
    };
  };

  return {
    info: {
      id: "claude",
      name: "Claude",
      access: [
        { id: "subscription", name: "Assinatura", available: true },
        apiKey ? { id: "api", name: "API (cobrada por uso)", available: true } : { id: "api", name: "API (defina ANTHROPIC_API_KEY)", available: false },
      ],
      screens: ["skills", "mcp"],
      liveMode: true,
    },
    resumeCommand: (id) => `claude --resume ${id}`,
    models: (cwd, access) => listModels({ ...isolated(cwd), env: envFor(access) }),
    run(conversation, prompt) {
      const turn = query({ prompt: prompt.text, options: chatOptions(conversation, prompt) });
      const translate = createTranslator(conversation.choice.access === "api");
      const events = (async function* () {
        for await (const message of turn) yield* translate(message);
      })();
      return Object.assign(events, { setMode: async (mode: ApprovalMode) => turn.setPermissionMode?.(permissionModes[mode]) });
    },
    sessions: createClaudeSessions(options.files),
    inspect: {
      context: (conversation) => info.context(consultOptions(conversation, true)),
      usage: (conversation) => info.usage(consultOptions(conversation)),
      skills: (conversation) => info.skills(consultOptions(conversation)),
      setSkill: (conversation, id, enabled) => info.setSkill(consultOptions(conversation), id, enabled),
      setSkillGroup: (conversation, id, enabled) => info.setSkillGroup(consultOptions(conversation), id, enabled),
      mcp: (conversation) => info.mcp(consultOptions(conversation)),
      setMcp: (conversation, name, enabled) => info.setMcp(consultOptions(conversation), name, enabled),
    },
    files: {
      async preview(conversation, messageId) {
        const { canRewind, filesChanged = [], insertions = 0, deletions = 0 } = await rewindFiles(rewindOptions(conversation), messageId, true);
        if (!canRewind) return { type: "unavailable", reason: "O Claude Code não guardou como os arquivos estavam nessa mensagem." };
        return { type: "available", files: filesChanged.map((file) => shownPath(conversation.cwd, file)), additions: insertions, deletions };
      },
      async restore(conversation, messageId) {
        const result = await rewindFiles(rewindOptions(conversation), messageId, false);
        if (!result.canRewind) throw new Error(`não foi possível restaurar o código: ${result.error ?? "sem detalhes"}`);
        return result.skippedLinks ?? 0;
      },
    },
    async ask({ cwd, choice }, prompt) {
      let loggedOut = false;
      const options: Options = { ...isolated(cwd), ...choiceOptions(choice), permissionPrompts: "none", maxTurns: 1 };
      for await (const message of query({ prompt, options })) {
        if (message.type === "assistant" && message.error === "authentication_failed") loggedOut = true;
        if (message.type !== "result") continue;
        if (message.subtype !== "success") throw new Error(message.errors.join("; ") || message.subtype);
        if (message.is_error) {
          throw new Error(loggedOut ? `O Claude Code não está logado. Rode \`${LOGIN.command}\` no terminal e envie de novo.` : message.result);
        }
        return { text: message.result, costUsd: choice.access === "api" ? message.total_cost_usd : 0 };
      }
      throw new Error("o Claude terminou sem responder");
    },
  };
}
