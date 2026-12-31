import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import type { Approval, ChatItem, ToolItem, ToolKind, ToolRequest, ToolStatus } from "../../protocol.ts";
import { clip, describeInput, listInput, MAX_PREVIEW_BYTES, shownPath } from "../shared.ts";

const actionSchema = z.looseObject({
  type: z.string(), command: z.string(), path: z.string().nullish(), query: z.string().nullish(),
});
const changeSchema = z.object({ path: z.string(), kind: z.object({ type: z.enum(["add", "delete", "update"]) }), diff: z.string() });
export type FileChange = z.output<typeof changeSchema>;

const status = z.string();
/** Só os tipos que aparecem na conversa; os outros são ignorados. */
export const itemSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("userMessage"), id: z.string(), content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })) }),
  z.object({ type: z.literal("agentMessage"), id: z.string(), text: z.string() }),
  z.object({ type: z.literal("plan"), id: z.string(), text: z.string() }),
  z.object({ type: z.literal("reasoning"), id: z.string(), summary: z.array(z.string()), content: z.array(z.string()) }),
  z.object({
    type: z.literal("commandExecution"), id: z.string(), status, command: z.string(),
    commandActions: z.array(actionSchema).default([]), aggregatedOutput: z.string().nullish(), exitCode: z.number().nullish(),
  }),
  z.object({ type: z.literal("fileChange"), id: z.string(), status, changes: z.array(changeSchema) }),
  z.object({
    type: z.literal("mcpToolCall"), id: z.string(), status, server: z.string(), tool: z.string(), arguments: z.unknown().optional(),
    result: z.object({ content: z.array(z.unknown()) }).nullish(), error: z.object({ message: z.string() }).nullish(),
  }),
  z.object({
    type: z.literal("dynamicToolCall"), id: z.string(), status, tool: z.string(), arguments: z.unknown().optional(), contentItems: z.array(z.unknown()).nullish(),
  }),
  z.object({ type: z.literal("collabAgentToolCall"), id: z.string(), status, tool: z.string(), prompt: z.string().nullish() }),
  z.object({ type: z.literal("webSearch"), id: z.string(), query: z.string().nullish() }),
  z.object({ type: z.literal("imageView"), id: z.string(), path: z.string() }),
  z.object({ type: z.literal("contextCompaction"), id: z.string() }),
]);
export type CodexItem = z.output<typeof itemSchema>;

export type Action = { item: ToolItem; request: ToolRequest; failed: boolean; output: string };

const toRecord = (value: unknown): Record<string, unknown> =>
  (typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : { valor: value });

const textOf = (parts: unknown[]) => parts.map((part) => {
  const { data } = z.object({ text: z.string() }).safeParse(part);
  return data?.text ?? JSON.stringify(part);
}).join("\n");

const statuses: Record<string, ToolStatus> = { inProgress: "running", completed: "done", failed: "error", declined: "error", interrupted: "stopped" };

/** Sem o terminal que o Codex põe na frente. Se houver aspas dentro, fica inteiro, para mostrar exatamente o que roda. */
export function describeCommand(command: string): string {
  const match = /^(?:"[^"]+"|\S+) (?:-NoProfile )?-(?:Command|lc|c) (?:'([^']+)'|"([^"\\]+)")$/.exec(command);
  return match?.[1] ?? match?.[2] ?? command;
}

function describeAction(command: string, actions: z.output<typeof actionSchema>[]): { kind: ToolKind; detail: string } {
  const [action, ...others] = actions;
  if (action && others.length === 0) {
    if (action.type === "read" && action.path) return { kind: "read", detail: action.path };
    if (action.type === "search" && action.query) return { kind: "search", detail: action.query };
  }
  return { kind: "command", detail: describeCommand(command) };
}

/** As linhas que saíram e as que entraram, como mostra o cartão da ação. */
function sidesOf({ kind, diff }: FileChange): { before: string; after: string } {
  if (kind.type === "add") return { before: "", after: diff };
  if (kind.type === "delete") return { before: diff, after: "" };
  const pick = (sign: string) => diff.split("\n").filter((line) => line.startsWith(sign)).map((line) => line.slice(1)).join("\n");
  return { before: pick("-"), after: pick("+") };
}

/** Uma ação por arquivo alterado; nos outros tipos, uma só. */
export function toActions(item: CodexItem, cwd: string): Action[] {
  const build = (
    kind: ToolKind, name: string, detail: string, request: ToolRequest | string, output = "", id = item.id,
  ): Action => {
    const exitCode = item.type === "commandExecution" ? item.exitCode ?? 0 : 0;
    const known = "status" in item ? statuses[item.status] ?? "running" : "done";
    const state = known === "done" && exitCode !== 0 ? "error" : known;
    return {
      item: { type: "tool", id, kind, name, description: null, detail, status: state },
      request: typeof request === "string" ? { type: "text", text: clip(request) } : request,
      failed: state === "error",
      output: clip(stripVTControlCharacters(output).trim()),
    };
  };
  switch (item.type) {
    case "commandExecution": {
      const { kind, detail } = describeAction(item.command, item.commandActions);
      const exit = item.exitCode ? `\n(código de saída ${item.exitCode})` : "";
      return [build(kind, "Comando", detail, describeCommand(item.command), `${item.aggregatedOutput ?? ""}${exit}`)];
    }
    case "fileChange":
      return item.changes.map((change, index) => {
        const { before, after } = sidesOf(change);
        const file = shownPath(cwd, change.path);
        const output = item.status === "completed" ? change.kind.type === "delete" ? "Arquivo apagado." : "Arquivo alterado."
          : item.status === "declined" ? "Você negou esta ação." : "";
        return build(change.kind.type === "add" ? "write" : "edit", "Arquivo", file, { type: "edit", path: file, before: clip(before), after: clip(after) }, output, `${item.id}:${index}`);
      });
    case "mcpToolCall": {
      const input = toRecord(item.arguments);
      return [build("other", `${item.server}: ${item.tool}`, describeInput(input), listInput(input), item.error?.message ?? textOf(item.result?.content ?? []))];
    }
    case "dynamicToolCall": {
      const input = toRecord(item.arguments);
      return [build("other", item.tool, describeInput(input), listInput(input), textOf(item.contentItems ?? []))];
    }
    case "collabAgentToolCall":
      return [build("other", `Subagente: ${item.tool}`, item.prompt ?? "{}", item.prompt ?? item.tool)];
    case "webSearch":
      return item.query ? [build("search", "Busca na web", item.query, item.query)] : [];
    case "imageView":
      return [build("read", "Imagem", shownPath(cwd, item.path), item.path)];
    default:
      return [];
  }
}

export const reasoningText = ({ summary, content }: Extract<CodexItem, { type: "reasoning" }>) =>
  (summary.length > 0 ? summary : content).join("\n\n").trim();

export const COMPACTED = "Conversa compactada.";

export const userText = ({ content }: Extract<CodexItem, { type: "userMessage" }>) =>
  content.map(({ type, text }) => (type === "text" ? text ?? "" : `[${type}]`)).join("\n").trim();

/** Converte um turno gravado para o formato do chat. A mensagem que o começou tem o id do turno. */
export function toItems(turn: { id: string; items: unknown[]; error?: { message: string } | null | undefined }, cwd: string): ChatItem[] {
  let started = false;
  const items = turn.items.flatMap((raw): ChatItem[] => {
    const { data: item } = itemSchema.safeParse(raw);
    if (!item) return [];
    if (item.type === "userMessage") {
      const message = { type: "user" as const, text: userText(item), ...(started ? {} : { id: turn.id }) };
      started = true;
      return [message];
    }
    if (item.type === "agentMessage" || item.type === "plan") return item.text.trim() === "" ? [] : [{ type: "assistant", text: item.text }];
    if (item.type === "reasoning") return reasoningText(item) === "" ? [] : [{ type: "thinking", text: reasoningText(item) }];
    if (item.type === "contextCompaction") return [{ type: "assistant", text: COMPACTED }];
    return toActions(item, cwd).map((action) => ({ ...action.item, status: action.item.status === "running" ? "stopped" : action.item.status }));
  });
  return turn.error ? [...items, { type: "error", text: turn.error.message }] : items;
}

/** O arquivo depois do diff, ou `null` se o diff não couber nele. */
export function applyDiff(original: string, diff: string): string | null {
  const lines = original.split("\n");
  const result: string[] = [];
  let next = 0;
  let inHunk = false;
  for (const line of diff.replace(/\n$/, "").split("\n")) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(line);
    if (header) {
      // Sem linhas antigas, o número é o da linha anterior ao trecho.
      const start = Number(header[1]) - (header[2] === "0" ? 0 : 1);
      if (start < next || start > lines.length) return null;
      result.push(...lines.slice(next, start));
      next = start;
      inHunk = true;
    } else if (!inHunk || line.startsWith("\\")) {
      continue;
    } else if (line.startsWith("+")) {
      result.push(line.slice(1));
    } else {
      if (lines[next] !== line.slice(1)) return null;
      if (!line.startsWith("-")) result.push(lines[next]!);
      next++;
    }
  }
  return inHunk ? [...result, ...lines.slice(next)].join("\n") : null;
}

/** Como os arquivos ficariam; os que não dá para prever ficam de fora. */
export async function previewChanges(changes: FileChange[], cwd: string): Promise<Approval["changes"]> {
  const previews = await Promise.all(changes.map(async ({ path: file, kind, diff }) => {
    const shown = shownPath(cwd, file);
    if (kind.type === "add") return { path: shown, original: "", modified: diff };
    if (kind.type === "delete") return { path: shown, original: diff, modified: "" };
    const full = path.resolve(cwd, file);
    const info = await stat(full);
    if (!info.isFile() || info.size > MAX_PREVIEW_BYTES) return null;
    const original = (await readFile(full, "utf8")).replaceAll("\r\n", "\n");
    const modified = applyDiff(original, diff);
    return modified === null ? null : { path: shown, original, modified };
  }));
  // Com um deles de fora, o pedido mostra o diff como texto, para nada ser aprovado sem aparecer.
  return previews.some((preview) => preview === null) ? [] : previews.flatMap((preview) => preview ?? []);
}
