import type {
  AgentInfo, Approval, ApprovalMode, ChatItem, ContextReport, McpReport, ModelOption, RewindPreview, SkillReport, ToolDetail, ToolItem, ToolRequest,
  UsageReport,
} from "../protocol.ts";

/*
 * O protocolo entre o app e uma IA. Para aceitar outra, com ou sem SDK, escreva um `Agent` e inclua-o em `agents/all.ts`:
 * a conversa, as opções, as sessões e as telas de informação passam a funcionar sem mudar mais nada.
 */

/** Em todo agente, o modelo que segue a configuração da conta. */
export const DEFAULT_MODEL = "default";

export type Choice = {
  /** Um dos `info.access`. */
  access: string;
  /** Um dos ids de `models`. */
  model: string;
  /** `null` usa o padrão do modelo. */
  effort: string | null;
  mode: ApprovalMode;
};

export type Conversation = {
  id: string;
  /** Pasta onde a IA trabalha. */
  cwd: string;
  /** A IA já gravou a conversa com este `id`; sem isso, a próxima mensagem começa uma. */
  saved: boolean;
  /** Depois de uma volta, a próxima mensagem continua deste ponto (`Cut.previous`), e o que veio depois dele é descartado. */
  resumeAt: string | null;
  choice: Choice;
};

/** O que a IA envia durante uma resposta, na ordem em que acontece. */
export type AgentEvent =
  /** A conversa foi gravada com este id. */
  | { type: "session"; id: string }
  /** A mensagem do usuário foi gravada. O id serve para voltar ou criar um fork; `null` se não der para voltar a ela. */
  | { type: "sent"; id: string | null }
  /** Um trecho novo do bloco `id` ou, sem `partial`, o texto completo dele. */
  | { type: "text"; of: "assistant" | "thinking"; id: string; text: string; partial: boolean }
  | { type: "tool"; item: ToolItem; request: ToolRequest }
  | { type: "result"; id: string; failed: boolean; output: string }
  /** Quanto custou, no acesso cobrado por uso. */
  | { type: "cost"; usd: number }
  | Extract<ChatItem, { type: "error" | "login" }>;

export type ApprovalRequest = Omit<Approval, "id">;

export type Prompt = {
  text: string;
  /** Interrompe a resposta. */
  signal: AbortSignal;
  /** Espera o usuário responder. `signal` retira o pedido da tela. */
  approve(request: ApprovalRequest, signal?: AbortSignal): Promise<"allow" | "deny" | "cancelled">;
};

export type Run = AsyncIterable<AgentEvent> & {
  /** Muda a resposta em andamento; só para agentes com `info.liveMode`. */
  setMode?: (mode: ApprovalMode) => Promise<unknown>;
};

export type SavedSession = {
  /** Único entre todas as IAs, como um UUID. */
  id: string;
  title: string | null;
  firstPrompt: string | null;
  root: string | null;
  branch: string | null;
  tag: string | null;
  archived: boolean;
  updatedAt: number;
};

/** Onde cortar a conversa: o ponto logo antes da mensagem, ou `null` se ela for a primeira, e o texto dela. */
export type Cut = { previous: string | null; text: string };

/** As conversas que a IA guarda no computador. */
export type SessionStore = {
  list(): Promise<SavedSession[]>;
  items(id: string): Promise<ChatItem[]>;
  /** O pedido e o resultado de uma ação da conversa gravada. */
  tool(id: string, toolId: string): Promise<ToolDetail | null>;
  /** `null` se a mensagem não estiver mais na conversa. */
  cutBefore(id: string, messageId: string): Promise<Cut | null>;
  rename(id: string, title: string): Promise<void>;
  /** Ausente se a IA não guarda etiquetas. */
  tag?(id: string, tag: string | null): Promise<void>;
  setArchived(id: string, archived: boolean): Promise<void>;
  /** Devolve o id da cópia, que termina em `upTo` (`Cut.previous`), se houver. */
  duplicate(id: string, title: string, upTo: string | null): Promise<string>;
  remove(id: string): Promise<void>;
};

/** O que a IA informa e permite ligar ou desligar. Nada aqui envia mensagem nem consome uso. */
export type Inspector = {
  context(conversation: Conversation): Promise<ContextReport | null>;
  usage(conversation: Conversation): Promise<UsageReport>;
  skills(conversation: Conversation): Promise<SkillReport>;
  setSkill(conversation: Conversation, id: string, enabled: boolean): Promise<SkillReport>;
  setSkillGroup(conversation: Conversation, id: string, enabled: boolean): Promise<SkillReport>;
  mcp(conversation: Conversation): Promise<McpReport>;
  setMcp(conversation: Conversation, name: string, enabled: boolean): Promise<McpReport>;
};

export type Agent = {
  info: AgentInfo;
  resumeCommand(id: string): string;
  /** O primeiro precisa ser `DEFAULT_MODEL`. */
  models(cwd: string, access: string): Promise<ModelOption[]>;
  run(conversation: Conversation, prompt: Prompt): Run;
  sessions: SessionStore;
  /** Em cada função que faltar, a tela avisa que a IA não oferece aquilo. */
  inspect: Partial<Inspector>;
  /** Ausente se a IA não guarda como os arquivos estavam em cada mensagem. */
  files?: {
    preview(conversation: Conversation, messageId: string): Promise<RewindPreview>;
    /** Devolve quantos arquivos não puderam ser restaurados. */
    restore(conversation: Conversation, messageId: string): Promise<number>;
  };
  /** Pergunta isolada: sem histórico, ferramentas nem acesso aos arquivos. */
  ask?(conversation: Conversation, prompt: string): Promise<{ text: string; costUsd: number }>;
  /** Encerra os processos que a IA mantém abertos. */
  close?(): Promise<void>;
};
