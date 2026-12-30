import {
  archiveSession, deleteSession, forkSession, getSessionMessages, listSessions, renameSession, tagSession, unarchiveSession,
  type SDKSessionInfo, type SessionMessage,
} from "@anthropic-ai/claude-agent-sdk";

/** As conversas que o Claude Code guarda no computador. */
export type SessionFiles = {
  list(): Promise<SDKSessionInfo[]>;
  messages(id: string): Promise<SessionMessage[]>;
  rename(id: string, title: string): Promise<void>;
  tag(id: string, tag: string | null): Promise<void>;
  setArchived(id: string, archived: boolean): Promise<void>;
  /** Devolve o id da cópia. */
  duplicate(id: string, title: string): Promise<string>;
  remove(id: string): Promise<void>;
};

export const claudeSessionFiles: SessionFiles = {
  list: () => listSessions(),
  messages: (id) => getSessionMessages(id),
  rename: (id, title) => renameSession(id, title),
  tag: (id, tag) => tagSession(id, tag),
  setArchived: (id, archived) => (archived ? archiveSession(id) : unarchiveSession(id)),
  duplicate: async (id, title) => (await forkSession(id, { title })).sessionId,
  remove: (id) => deleteSession(id),
};
