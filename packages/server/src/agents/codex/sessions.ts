import { z } from "zod";
import type { ChatItem } from "../../protocol.ts";
import type { SavedSession, SessionStore } from "../agent.ts";
import type { AppServer } from "./app-server.ts";
import { itemSchema, toActions, toItems, userText } from "./items.ts";

const threadSchema = z.object({
  id: z.string(), name: z.string().nullish(), preview: z.string(), cwd: z.string(), updatedAt: z.number(),
  gitInfo: z.object({ branch: z.string().nullish() }).nullish(),
});
const listSchema = z.object({ data: z.array(threadSchema), nextCursor: z.string().nullish() });
const turnSchema = z.object({ id: z.string(), items: z.array(z.unknown()), error: z.object({ message: z.string() }).nullish() });
const turnsSchema = z.object({ data: z.array(turnSchema), nextCursor: z.string().nullish() });
type Turn = z.output<typeof turnSchema>;

const PAGE = 100;
/** As abertas por uma pessoa, sem as dos subagentes. */
const SOURCES = ["cli", "vscode", "exec", "appServer"];

async function readPages<T>(read: (cursor: object) => Promise<{ data: T[]; nextCursor?: string | null | undefined }>): Promise<T[]> {
  const all: T[] = [];
  for (let cursor: string | null | undefined; ;) {
    const page = await read(cursor ? { cursor } : {});
    all.push(...page.data);
    cursor = page.nextCursor;
    if (!cursor) return all;
  }
}

/** Do mais antigo para o mais novo. */
export const readTurns = (server: AppServer, threadId: string, itemsView: "full" | "notLoaded"): Promise<Turn[]> =>
  readPages(async (cursor) => turnsSchema.parse(await server.request("thread/turns/list", { threadId, itemsView, sortDirection: "asc", limit: PAGE, ...cursor })));

/** As conversas que o Codex guarda no computador. */
export function createCodexSessions(connect: () => Promise<AppServer>): SessionStore {
  const list = async (archived: boolean): Promise<SavedSession[]> => {
    const server = await connect();
    const threads = await readPages(async (cursor) =>
      listSchema.parse(await server.request("thread/list", { limit: PAGE, sortKey: "updated_at", sourceKinds: SOURCES, modelProviders: [], archived, ...cursor })));
    return threads.map(({ id, name, preview, cwd, updatedAt, gitInfo }) => ({
      id, title: name ?? null, firstPrompt: preview, root: cwd, branch: gitInfo?.branch ?? null, tag: null, archived, updatedAt: updatedAt * 1000,
    }));
  };
  const cwdOf = async (server: AppServer, threadId: string) =>
    z.object({ thread: threadSchema }).parse(await server.request("thread/read", { threadId })).thread.cwd;
  const rename = async (threadId: string, name: string) => void await (await connect()).request("thread/name/set", { threadId, name });

  return {
    list: async () => (await Promise.all([list(false), list(true)])).flat(),
    async items(id): Promise<ChatItem[]> {
      const server = await connect();
      const [turns, cwd] = await Promise.all([readTurns(server, id, "full"), cwdOf(server, id)]);
      return turns.flatMap((turn) => toItems(turn, cwd));
    },
    async tool(id, toolId) {
      const server = await connect();
      const [turns, cwd] = await Promise.all([readTurns(server, id, "full"), cwdOf(server, id)]);
      for (const raw of turns.flatMap(({ items }) => items)) {
        const { data: item } = itemSchema.safeParse(raw);
        const action = item && toActions(item, cwd).find((candidate) => candidate.item.id === toolId);
        if (action) return { request: action.request, output: action.item.status === "running" ? null : action.output };
      }
      return null;
    },
    async cutBefore(id, messageId) {
      const turns = await readTurns(await connect(), id, "full");
      const index = turns.findIndex((turn) => turn.id === messageId);
      const message = turns[index]?.items.map((raw) => itemSchema.safeParse(raw).data).find((item) => item?.type === "userMessage");
      return message?.type === "userMessage" ? { previous: turns[index - 1]?.id ?? null, text: userText(message) } : null;
    },
    rename,
    setArchived: async (threadId, archived) => void await (await connect()).request(archived ? "thread/archive" : "thread/unarchive", { threadId }),
    async duplicate(threadId, title, upTo) {
      const server = await connect();
      const copy = await server.request("thread/fork", { threadId, excludeTurns: true, ...(upTo ? { lastTurnId: upTo } : {}) });
      const { thread } = z.object({ thread: threadSchema }).parse(copy);
      await rename(thread.id, title);
      return thread.id;
    },
    async remove(threadId) {
      await (await connect()).request("thread/delete", { threadId }).catch((error: Error) => {
        if (!error.message.includes("forked history")) throw error;
        throw new Error("o Codex não exclui uma conversa que tem fork: exclua o fork antes, ou arquive esta");
      });
    },
  };
}
