import {
  archiveSession, deleteSession, forkSession, getSessionMessages, listSessions, renameSession, tagSession, unarchiveSession,
  type SDKSessionInfo, type SessionMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { SessionStore } from "../agent.ts";
import { cutBefore, findTool, toItems } from "./transcript.ts";

/** Leitura das conversas gravadas; simulada nos testes. */
export type SessionFiles = {
  list(): Promise<SDKSessionInfo[]>;
  messages(id: string): Promise<SessionMessage[]>;
};

const claudeFiles: SessionFiles = { list: () => listSessions(), messages: (id) => getSessionMessages(id) };

/** As conversas que o Claude Code guarda no computador. */
export const createClaudeSessions = (files = claudeFiles): SessionStore => ({
  list: async () => (await files.list()).map((session) => ({
    id: session.sessionId,
    title: session.customTitle ?? session.summary ?? null,
    firstPrompt: session.firstPrompt ?? null,
    root: session.cwd ?? null,
    // Sem git, o Claude Code grava "HEAD".
    branch: session.gitBranch && session.gitBranch !== "HEAD" ? session.gitBranch : null,
    tag: session.tag ?? null,
    archived: session.archived ?? false,
    updatedAt: session.lastModified,
  })),
  items: async (id) => toItems(await files.messages(id)),
  tool: async (id, toolId) => findTool(await files.messages(id), toolId),
  cutBefore: async (id, messageId) => cutBefore(await files.messages(id), messageId),
  rename: (id, title) => renameSession(id, title),
  tag: (id, tag) => tagSession(id, tag),
  setArchived: (id, archived) => (archived ? archiveSession(id) : unarchiveSession(id)),
  duplicate: async (id, title, upTo) => (await forkSession(id, { title, ...(upTo ? { upToMessageId: upTo } : {}) })).sessionId,
  remove: (id) => deleteSession(id),
});
