import type { CommandInfo, PanelInfo, PluginInfo } from "@studio/core";
import type { Diff, FileVersions, Json } from "@studio/plugin-api";
import { z } from "zod";
import type { BranchList } from "./branches.ts";
import type { FolderList } from "./folders.ts";
import type { CodeResult } from "./code-navigation.ts";
import type { FileContent, RepoInfo } from "./git.ts";
import type { CommitDetail, HistoryPage } from "./history.ts";
import type { MergeInfo, Outgoing, PullResult, PushResult, RemoteStatus } from "./remote.ts";
import type { FolderStatus } from "./repo-group.ts";
import type { Excerpt } from "./excerpt.ts";

const approvalModes = ["ask", "auto"] as const;

const rewindScopes = ["both", "conversation", "code"] as const;

const sessionId = z.string().min(1);
const messageId = z.string().min(1);
const sessionIds = z.array(sessionId).min(1);

const target = z.enum(["working", "staged", "unstaged"]);
const codeFile = z.object({ root: z.string(), path: z.string(), version: z.enum(["worktree", "index", "head"]) });

const changeSide = z.object({ start: z.int().min(0), lines: z.array(z.string()) });

const project = z.string().nullable();
const commitHash = z.string().regex(/^[0-9a-f]{40,64}$/);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();

const historyFilters = z.object({
  /** Todas as palavras precisam aparecer na mensagem, no autor ou no começo do hash. */
  text: z.string(),
  /** Trecho de código adicionado ou removido. */
  code: z.string(),
  /** E-mails em minúsculas; vazio inclui todos. */
  authors: z.array(z.string()),
  /** Tipos do Conventional Commits, como `feat`; vazio inclui todos. */
  types: z.array(z.string()),
  since: day,
  until: day,
  /** Pasta ou arquivo. */
  path: z.string(),
  /** `null` inclui todas as branches e tags. */
  ref: z.string().regex(/^(HEAD|refs\/.+)$/).nullable(),
  merges: z.enum(["all", "none", "only"]),
});

export type HistoryFilters = z.output<typeof historyFilters>;

export type { BranchList, SwitchTarget } from "./branches.ts";
export type { Change } from "./revert-change.ts";
export type { CodeLocation, CodeMatch, CodeResult, CodeVersion } from "./code-navigation.ts";
export type { HostingService } from "./hosting.ts";
export type { MergeInfo, Outgoing, PullStrategy, RemoteStatus } from "./remote.ts";

export const requestSchema = z.discriminatedUnion("method", [
  z.object({ id: z.number(), method: z.literal("command"), params: z.object({ id: z.string(), args: z.json() }) }),
  z.object({ id: z.number(), method: z.literal("git.file"), params: z.object({ target, path: z.string() }) }),
  z.object({ id: z.number(), method: z.literal("files.list"), params: z.object({}) }),
  z.object({ id: z.number(), method: z.literal("files.read"), params: z.object({ path: z.string() }) }),
  z.object({ id: z.number(), method: z.literal("code.read"), params: codeFile }),
  z.object({ id: z.number(), method: z.literal("code.query"), params: codeFile.extend({ line: z.int().positive(), column: z.int().positive() }) }),
  z.object({ id: z.number(), method: z.literal("files.open"), params: z.object({ root: z.string(), path: z.string(), line: z.int().positive() }) }),
  z.object({ id: z.number(), method: z.literal("git.discard"), params: z.object({ root: z.string(), target, paths: z.array(z.string()).min(1) }) }),
  z.object({
    id: z.number(),
    method: z.literal("git.discardChange"),
    params: z.object({ root: z.string(), target, path: z.string(), change: z.object({ before: changeSide, after: changeSide }) }),
  }),
  z.object({ id: z.number(), method: z.literal("git.undoDiscard"), params: z.object({ root: z.string(), id: z.string() }) }),
  z.object({ id: z.number(), method: z.literal("git.signatures"), params: z.object({ target, paths: z.array(z.string()) }) }),
  z.object({ id: z.number(), method: z.literal("git.branches"), params: z.object({ project }) }),
  z.object({
    id: z.number(),
    method: z.literal("git.switch"),
    params: z.object({ root: z.string(), project, to: z.object({ type: z.enum(["local", "remote", "new"]), name: z.string().trim().min(1) }) }),
  }),
  z.object({ id: z.number(), method: z.literal("git.diff"), params: z.object({ target }) }),
  z.object({
    id: z.number(),
    method: z.literal("git.commit"),
    params: z.object({
      root: z.string(),
      project: z.string().nullable(),
      target: z.enum(["working", "staged"]),
      paths: z.array(z.string()).min(1).nullable(),
      title: z.string().trim().min(1),
      message: z.string(),
    }),
  }),
  z.object({
    id: z.number(),
    method: z.literal("history.list"),
    params: z.object({ project, filters: historyFilters, limit: z.number().int().min(1).max(50_000) }),
  }),
  z.object({ id: z.number(), method: z.literal("history.commit"), params: z.object({ project, hash: commitHash }) }),
  z.object({ id: z.number(), method: z.literal("history.file"), params: z.object({ project, hash: commitHash, path: z.string() }) }),
  z.object({ id: z.number(), method: z.literal("folders.list"), params: z.object({ path: z.string().min(1).nullable().optional() }) }),
  z.object({ id: z.number(), method: z.literal("repo.open"), params: z.object({ path: z.string().min(1), create: z.boolean().optional() }) }),
  z.object({ id: z.number(), method: z.literal("remote.status"), params: z.object({ project }) }),
  z.object({ id: z.number(), method: z.literal("remote.outgoing"), params: z.object({ project }) }),
  z.object({ id: z.number(), method: z.literal("remote.mergeInfo"), params: z.object({ project }) }),
  z.object({ id: z.number(), method: z.literal("remote.fetch"), params: z.object({ root: z.string(), project }) }),
  z.object({
    id: z.number(),
    method: z.literal("remote.pull"),
    /** Sem `strategy`, não mexe em uma branch com commits dos dois lados. */
    params: z.object({ root: z.string(), project, strategy: z.enum(["merge", "rebase"]).nullable() }),
  }),
  z.object({ id: z.number(), method: z.literal("remote.push"), params: z.object({ root: z.string(), project, until: commitHash }) }),
  z.object({ id: z.number(), method: z.literal("project.create"), params: z.object({ root: z.string(), path: z.string() }) }),
  /** Mostra a última conversa desta IA no repositório aberto, ou começa uma. */
  z.object({ id: z.number(), method: z.literal("chat.agent"), params: z.object({ agent: z.string() }) }),
  /** Sem `session`, vai para a sessão aberta. */
  z.object({ id: z.number(), method: z.literal("chat.send"), params: z.object({ text: z.string().min(1), session: sessionId.optional() }) }),
  z.object({ id: z.number(), method: z.literal("chat.answer"), params: z.object({ approvalId: z.string(), allow: z.boolean() }) }),
  /** Também tenta de novo carregar os modelos, se tiver falhado. */
  z.object({
    id: z.number(),
    method: z.literal("chat.configure"),
    params: z.object({
      access: z.string().optional(),
      model: z.string().optional(),
      effort: z.string().nullable().optional(),
      mode: z.enum(approvalModes).optional(),
    }),
  }),
  z.object({ id: z.number(), method: z.literal("chat.stop"), params: z.object({}) }),
  z.object({ id: z.number(), method: z.literal("chat.context"), params: z.object({}) }),
  z.object({ id: z.number(), method: z.literal("chat.usage"), params: z.object({}) }),
  z.object({ id: z.number(), method: z.literal("chat.skills"), params: z.object({}) }),
  z.object({ id: z.number(), method: z.literal("chat.setSkill"), params: z.object({ id: z.string().min(1), enabled: z.boolean() }) }),
  z.object({ id: z.number(), method: z.literal("chat.setSkillGroup"), params: z.object({ id: z.string().min(1), enabled: z.boolean() }) }),
  z.object({ id: z.number(), method: z.literal("chat.mcp"), params: z.object({}) }),
  z.object({ id: z.number(), method: z.literal("chat.setMcp"), params: z.object({ name: z.string().min(1), enabled: z.boolean() }) }),
  /** Começa uma sessão vazia no repositório aberto, com a mesma IA. */
  z.object({ id: z.number(), method: z.literal("sessions.create"), params: z.object({}) }),
  /** Abre também a pasta da sessão, se for outra. */
  z.object({ id: z.number(), method: z.literal("sessions.open"), params: z.object({ session: sessionId }) }),
  z.object({ id: z.number(), method: z.literal("sessions.preview"), params: z.object({ session: sessionId }) }),
  /** O pedido e o resultado completos de uma ação, que não vêm no `ChatState`. */
  z.object({ id: z.number(), method: z.literal("sessions.tool"), params: z.object({ session: sessionId, tool: z.string().min(1) }) }),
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
  "code.read": FileContent;
  "code.query": CodeResult;
  "files.open": null;
  /** O id serve para `git.undoDiscard`. */
  "git.discard": { id: string };
  "git.discardChange": { id: string };
  "git.undoDiscard": null;
  "git.signatures": Record<string, string>;
  "git.branches": BranchList;
  "git.switch": null;
  "git.diff": Diff;
  "git.commit": null;
  "history.list": HistoryPage;
  "history.commit": CommitDetail;
  "history.file": FileVersions;
  "remote.status": RemoteStatus;
  "remote.outgoing": Outgoing;
  "remote.mergeInfo": MergeInfo;
  "remote.fetch": null;
  "remote.pull": PullResult;
  "remote.push": PushResult;
  "folders.list": FolderList;
  /** Com `needsGit`, nada foi aberto: a pasta não tem git e é preciso confirmar com `create`. */
  "repo.open": { needsGit: boolean };
  "project.create": null;
  "chat.agent": null;
  "chat.send": null;
  "chat.answer": null;
  "chat.configure": null;
  "chat.stop": null;
  /** `null` enquanto não há o que medir. */
  "chat.context": ContextReport | null;
  "chat.usage": UsageReport;
  "chat.skills": SkillReport;
  "chat.setSkill": SkillReport;
  "chat.setSkillGroup": SkillReport;
  "chat.mcp": McpReport;
  "chat.setMcp": McpReport;
  "sessions.create": null;
  "sessions.open": null;
  "sessions.preview": SessionPreview;
  "sessions.tool": ToolDetail;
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

/** As telas com informações da IA. */
export type InfoTab = "context" | "usage" | "skills" | "mcp";

/** Uma forma de usar a IA, como a assinatura ou a API cobrada por uso. */
export type AccessOption = { id: string; name: string; available: boolean };

/** O que a interface precisa saber de uma IA. Nenhum outro lugar do navegador trata uma IA de forma diferente. */
export type AgentInfo = {
  id: string;
  name: string;
  access: AccessOption[];
  /** Comandos que a IA não responde na conversa, como `/skills`, e por isso abrem a tela. */
  screens: InfoTab[];
  /** O modo de aprovação muda no meio de uma resposta; sem isso, vale a partir da próxima mensagem. */
  liveMode: boolean;
};

export type AppState = {
  agents: AgentInfo[];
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

/** A conversa que ficou aberta (`ChatState.key`) e o texto da mensagem retirada, para editar e enviar de novo. */
export type Restored = { chat: string; text: string | null };

/** O tipo da ação, para a interface descrever do mesmo jeito as de qualquer IA. */
export type ToolKind = "command" | "read" | "edit" | "write" | "search" | "other";

/** `stopped` não chegou a ter resultado. */
export type ToolStatus = "running" | "done" | "error" | "stopped";

export type ToolItem = {
  type: "tool";
  id: string;
  kind: ToolKind;
  name: string;
  /** A explicação que a IA dá para a ação, se houver. */
  description: string | null;
  /** O comando, o arquivo ou a busca. */
  detail: string;
  status: ToolStatus;
};

export type ChatItem =
  /** Sem `id` enquanto a IA não a gravou. */
  | { type: "user"; text: string; id?: string }
  | { type: "assistant"; text: string }
  /** Resumo do que a IA pensou antes de agir ou responder. */
  | { type: "thinking"; text: string }
  | ToolItem
  | { type: "error"; text: string }
  /** Falta o login: `command` é o que rodar no terminal. */
  | { type: "login"; product: string; command: string };

export type ToolRequest = { type: "edit"; path: string; before: string; after: string } | { type: "text"; text: string };

export type ToolDetail = {
  request: ToolRequest;
  /** `null` enquanto não há resultado. */
  output: string | null;
};

export type Approval = {
  id: string;
  kind: ToolKind;
  tool: string;
  detail: string;
  /** Por que a IA precisa disso, se ela disser. */
  reason: string | null;
  /** Como os arquivos ficam se a ação for permitida. */
  changes: { path: string; original: string; modified: string }[];
};

/** `ask` pede aprovação ao usuário; em `auto`, a IA age sozinha e só pergunta quando precisa. */
export type ApprovalMode = (typeof approvalModes)[number];

export type ModelOption = {
  id: string;
  name: string;
  description: string;
  /** Vazio quando o modelo não permite escolher o esforço. */
  efforts: string[];
  /** Aceita o modo de aprovação `auto`. */
  autoMode: boolean;
};

/** `tokens` é `null` quando a IA não informa o tamanho. */
type Sized = { name: string; tokens: number | null };

/** O que ocupa o contexto da sessão aberta. */
export type ContextReport = {
  model: string;
  used: number;
  /** `null` quando a IA não informa. */
  limit: number | null;
  parts: Sized[];
  /** Fica fora do contexto até ser usado. */
  deferred: Sized[];
  /** Arquivos de instruções, como o CLAUDE.md. */
  files: Sized[];
};

export type UsageReport = {
  /** Vazio quando não há limite do plano, como no uso pela API. */
  windows: { name: string; percent: number; resetsAt: number | null }[];
  facts: { name: string; value: string }[];
  /** O que mais gastou, e um resumo do período. */
  tips: { title: string; detail: string | null; percent: number }[];
  tipsNote: string | null;
};

export type SkillInfo = {
  id: string;
  name: string;
  description: string;
  /** Quanto ocupa em toda mensagem quando está ligada, se a IA informar. */
  tokens: number | null;
  enabled: boolean;
};

export type SkillGroup = { id: string; title: string; note: string | null; enabled: boolean; skills: SkillInfo[] };

/** `note` diz para quem e a partir de quando uma mudança vale. */
export type SkillReport = { note: string; groups: SkillGroup[] };

export type McpServer = {
  name: string;
  /** Situação, origem e erro, prontos para mostrar. */
  detail: string;
  tools: number | null;
  enabled: boolean;
  /** Não dá para ligar nem desligar por aqui. */
  locked: boolean;
};

export type McpReport = { note: string; servers: McpServer[] };

/** `answered` terminou e ainda não foi vista. Sessões abertas em outro programa aparecem como `idle`. */
export type SessionStatus = "approval" | "answered" | "working" | "idle";

export type SessionInfo = {
  id: string;
  agent: { id: string; name: string };
  /** Continua a sessão no terminal. */
  resumeCommand: string;
  /** A IA guarda etiquetas. */
  canTag: boolean;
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
  /** Não muda enquanto a conversa está aberta aqui, ao contrário de `sessionId`, que algumas IAs só definem ao gravar. */
  key: string;
  sessionId: string;
  agent: AgentInfo;
  /** Mensagens antigas que ficaram fora de `items`. */
  omitted: number;
  /** Um dos `agent.access`. */
  access: string;
  /** Vazio enquanto a lista não foi carregada. */
  models: ModelOption[];
  /** Por que a lista de modelos não carregou. */
  modelsError: string | null;
  model: string;
  /** `null` usa o padrão do modelo. */
  effort: string | null;
  mode: ApprovalMode;
  running: boolean;
  /** Mensagens esperando a atual terminar. */
  queue: string[];
  items: ChatItem[];
  approvals: Approval[];
  /** Só o que foi gasto com a API, se a IA informar. */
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
