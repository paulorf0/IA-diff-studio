import type { CommandInfo, PanelInfo, PluginInfo } from "@studio/core";
import type { Diff, FileVersions, Json } from "@studio/plugin-api";
import { z } from "zod";
import type { FolderList } from "./folders.ts";
import type { FileContent, RepoInfo } from "./git.ts";
import type { FolderStatus } from "./repo-group.ts";
import type { Excerpt } from "./transcript.ts";

const efforts = ["low", "medium", "high", "xhigh", "max"] as const;

const approvalModes = ["ask", "auto"] as const;

const rewindScopes = ["both", "conversation", "code"] as const;

const sessionId = z.string().min(1);
const messageId = z.string().min(1);
const sessionIds = z.array(sessionId).min(1);

const target = z.enum(["working", "staged", "unstaged"]);

export const requestSchema = z.discriminatedUnion("method", [
  z.object({ id: z.number(), method: z.literal("command"), params: z.object({ id: z.string(), args: z.json() }) }),
  z.object({ id: z.number(), method: z.literal("git.file"), params: z.object({ target, path: z.string() }) }),
  z.object({ id: z.number(), method: z.literal("files.list"), params: z.object({}) }),
  z.object({ id: z.number(), method: z.literal("files.read"), params: z.object({ path: z.string() }) }),
  z.object({ id: z.number(), method: z.literal("git.discard"), params: z.object({ root: z.string(), target, path: z.string() }) }),
  z.object({ id: z.number(), method: z.literal("git.diff"), params: z.object({ target }) }),
  z.object({
    id: z.number(),
    method: z.literal("git.commit"),
    params: z.object({
      root: z.string(),
      project: z.string().nullable(),
      target: z.enum(["working", "staged"]),
      title: z.string().trim().min(1),
      message: z.string(),
    }),
  }),
  z.object({ id: z.number(), method: z.literal("folders.list"), params: z.object({ path: z.string().min(1).nullable().optional() }) }),
  z.object({ id: z.number(), method: z.literal("repo.open"), params: z.object({ path: z.string().min(1), create: z.boolean().optional() }) }),
  z.object({ id: z.number(), method: z.literal("project.create"), params: z.object({ root: z.string(), path: z.string() }) }),
  /** Sem `session`, vai para a sessão aberta. */
  z.object({ id: z.number(), method: z.literal("claude.send"), params: z.object({ text: z.string().min(1), session: sessionId.optional() }) }),
  z.object({ id: z.number(), method: z.literal("claude.answer"), params: z.object({ approvalId: z.string(), allow: z.boolean() }) }),
  z.object({
    id: z.number(),
    method: z.literal("claude.configure"),
    params: z.object({
      auth: z.enum(["subscription", "api"]).optional(),
      model: z.string().optional(),
      effort: z.enum(efforts).nullable().optional(),
      mode: z.enum(approvalModes).optional(),
    }),
  }),
  z.object({ id: z.number(), method: z.literal("claude.stop"), params: z.object({}) }),
  /** Começa uma sessão vazia no repositório aberto. */
  z.object({ id: z.number(), method: z.literal("sessions.create"), params: z.object({}) }),
  /** Abre também a pasta da sessão, se for outra. */
  z.object({ id: z.number(), method: z.literal("sessions.open"), params: z.object({ session: sessionId }) }),
  z.object({ id: z.number(), method: z.literal("sessions.preview"), params: z.object({ session: sessionId }) }),
  z.object({ id: z.number(), method: z.literal("sessions.folder"), params: z.object({ session: sessionId }) }),
  z.object({ id: z.number(), method: z.literal("sessions.search"), params: z.object({ query: z.string(), archived: z.boolean() }) }),
  z.object({ id: z.number(), method: z.literal("sessions.rename"), params: z.object({ session: sessionId, title: z.string().trim().min(1).max(200) }) }),
  z.object({ id: z.number(), method: z.literal("sessions.tag"), params: z.object({ sessions: sessionIds, tag: z.string().trim().min(1).max(40).nullable() }) }),
  z.object({ id: z.number(), method: z.literal("sessions.archive"), params: z.object({ sessions: sessionIds, archived: z.boolean() }) }),
  z.object({ id: z.number(), method: z.literal("sessions.duplicate"), params: z.object({ session: sessionId }) }),
  /** Com `message`, a cópia vai até antes dessa mensagem. A cópia é aberta em seguida. */
  z.object({ id: z.number(), method: z.literal("sessions.fork"), params: z.object({ session: sessionId, message: messageId.nullable() }) }),
  z.object({ id: z.number(), method: z.literal("sessions.rewindPreview"), params: z.object({ session: sessionId, message: messageId }) }),
  /** Volta a sessão aberta para antes da mensagem. */
  z.object({
    id: z.number(),
    method: z.literal("sessions.rewind"),
    params: z.object({ session: sessionId, message: messageId, restore: z.enum(rewindScopes) }),
  }),
  z.object({ id: z.number(), method: z.literal("sessions.remove"), params: z.object({ sessions: sessionIds }) }),
]);

export type Request = z.output<typeof requestSchema>;

export type Results = {
  command: Json;
  "git.file": FileVersions;
  "files.list": string[];
  "files.read": FileContent;
  "git.discard": null;
  "git.diff": Diff;
  "git.commit": null;
  "folders.list": FolderList;
  /** Com `needsGit`, nada foi aberto: a pasta não tem git e é preciso confirmar com `create`. */
  "repo.open": { needsGit: boolean };
  "project.create": null;
  "claude.send": null;
  "claude.answer": null;
  "claude.configure": null;
  "claude.stop": null;
  "sessions.create": null;
  "sessions.open": null;
  "sessions.preview": SessionPreview;
  "sessions.folder": FolderStatus;
  "sessions.search": SearchHit[];
  "sessions.rename": null;
  "sessions.tag": null;
  "sessions.archive": null;
  /** A cópia. */
  "sessions.duplicate": { session: string };
  "sessions.fork": Restored;
  "sessions.rewindPreview": RewindPreview;
  "sessions.rewind": Restored & { skipped: number };
  "sessions.remove": null;
};

export type AppState = {
  repo: RepoInfo;
  plugins: PluginInfo[];
  commands: CommandInfo[];
  panels: PanelInfo[];
};

/** O que uma volta desfaz. */
export type RewindScope = (typeof rewindScopes)[number];

/** O que mudaria nos arquivos se o código voltasse. */
export type RewindPreview =
  | { type: "available"; files: string[]; additions: number; deletions: number }
  | { type: "unavailable"; reason: string };

/** A sessão que ficou aberta e o texto da mensagem retirada, para editar e enviar de novo. */
export type Restored = { session: string; text: string | null };

export type ChatItem =
  /** Sem `id` enquanto o Claude Code não a gravou. */
  | { type: "user"; text: string; id?: string }
  | { type: "assistant"; text: string }
  | { type: "tool"; name: string; detail: string }
  | { type: "error"; text: string }
  /** O Claude Code não está logado. */
  | { type: "login" };

export type Approval = {
  id: string;
  tool: string;
  detail: string;
  /** Como o arquivo fica se a ação for permitida. */
  preview: { path: string; original: string; modified: string } | null;
};

/** `subscription` usa o login do Claude Code; `api` usa a ANTHROPIC_API_KEY, com cobrança por uso. */
export type ClaudeAuth = "subscription" | "api";

export type Effort = (typeof efforts)[number];

/** `ask` pede aprovação ao usuário; em `auto`, o Claude Code avalia cada ação e só pergunta quando não consegue decidir. */
export type ApprovalMode = (typeof approvalModes)[number];

export type ModelOption = {
  id: string;
  name: string;
  description: string;
  /** Vazio quando o modelo não permite escolher o esforço. */
  efforts: Effort[];
  /** Aceita o modo de aprovação `auto`. */
  autoMode: boolean;
};

/** `answered` terminou e ainda não foi vista. Sessões abertas em outro programa aparecem como `idle`. */
export type SessionStatus = "approval" | "answered" | "working" | "idle";

export type SessionInfo = {
  id: string;
  title: string;
  status: SessionStatus;
  /** O que ela está fazendo ou, se estiver parada, o primeiro pedido. */
  detail: string;
  /** Pasta onde a sessão roda. */
  root: string | null;
  repo: string;
  /** A pasta está dentro do repositório aberto. */
  isHere: boolean;
  branch: string | null;
  tag: string | null;
  archived: boolean;
  updatedAt: number;
};

/** O último pedido e o que veio depois dele. */
export type SessionPreview = { items: ChatItem[]; approvals: Approval[] };

export type SearchHit = Excerpt & { id: string; field: "title" | "branch" | "text" };

export type ChatState = {
  sessionId: string;
  /** Mensagens antigas que ficaram fora de `items`. */
  omitted: number;
  auth: ClaudeAuth;
  /** Vazio enquanto a lista não foi carregada. */
  models: ModelOption[];
  model: string;
  /** `null` usa o padrão do modelo. */
  effort: Effort | null;
  mode: ApprovalMode;
  hasApiKey: boolean;
  running: boolean;
  /** Mensagens esperando a atual terminar. */
  queue: string[];
  items: ChatItem[];
  approvals: Approval[];
  /** Só o que foi gasto com a API. */
  costUsd: number;
};

export type ServerMessage =
  | { type: "chat"; chat: ChatState }
  | { type: "state"; state: AppState }
  | { type: "sessions"; sessions: SessionInfo[] }
  | { type: "response"; id: number; ok: true; value: unknown }
  | { type: "response"; id: number; ok: false; error: string };

/** O navegador envia o token como subprotocolo, porque WebSocket não aceita cabeçalhos. */
export const WS_PROTOCOL = "claude-diff-studio";
