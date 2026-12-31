import { stripVTControlCharacters } from "node:util";
import type { SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { ChatItem, ToolDetail } from "./protocol.ts";

type Input = Record<string, unknown>;

/** Textos que o Claude Code grava como mensagem do usuário, mas que não foram escritos por ele. */
const INTERNAL = /^(<(command-|local-command-|bash-|task-notification)|\[Request interrupted)/;
/** Um comando que vira pedido ao Claude, como `/init`. Os que só mostram algo, como `/context`, começam por `<command-name>`. */
const COMMAND = /^<command-message>[\s\S]*?<\/command-message>\s*<command-name>([\s\S]*?)<\/command-name>(?:\s*<command-args>([\s\S]*?)<\/command-args>)?[\s\S]*$/;
const REMINDERS = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

const messageSchema = z.object({ content: z.union([z.string(), z.array(z.unknown())]) });
const blockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("thinking"), thinking: z.string() }),
  z.object({ type: z.literal("tool_use"), id: z.string(), name: z.string(), input: z.record(z.string(), z.unknown()) }),
]);
const resultSchema = z.object({
  type: z.literal("tool_result"),
  tool_use_id: z.string(),
  is_error: z.boolean().optional(),
  content: z.union([z.string(), z.array(z.looseObject({ type: z.string() }))]).optional(),
});

const MAX_DETAIL_LENGTH = 100_000;

export type ToolUse = { id: string; name: string; input: Input };
export type ToolResult = { id: string; failed: boolean; output: string };

export function describeInput(input: Input): string {
  for (const key of ["command", "file_path", "notebook_path", "pattern", "url", "query", "description"]) {
    if (typeof input[key] === "string") return input[key];
  }
  return JSON.stringify(input);
}

export function toolItem({ id, name, input }: ToolUse): Extract<ChatItem, { type: "tool" }> {
  const description = typeof input.description === "string" && input.description.trim() !== "" ? input.description : null;
  return { type: "tool", id, name, description, detail: describeInput(input), status: "running" };
}

/** Os resultados de ações que uma mensagem do tipo `user` traz. */
export function toolResults(content: unknown): ToolResult[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((raw): ToolResult[] => {
    const { data } = resultSchema.safeParse(raw);
    if (!data) return [];
    const parts = typeof data.content === "string" ? [data.content] : (data.content ?? []).map((part) => {
      if (typeof part.text === "string") return part.text;
      return part.type === "image" ? "[imagem]" : JSON.stringify(part);
    });
    const output = stripVTControlCharacters(parts.join("\n")).replace(REMINDERS, "").trim();
    return [{ id: data.tool_use_id, failed: data.is_error ?? false, output }];
  });
}

const limit = (text: string) => (text.length > MAX_DETAIL_LENGTH ? `${text.slice(0, MAX_DETAIL_LENGTH)}\n… (cortado)` : text);

export function toolDetail({ name, input }: ToolUse, output: string | null): ToolDetail {
  const { file_path: path, old_string: before, new_string: after, content, command } = input;
  const result = output === null ? null : limit(output);
  if (typeof path === "string") {
    if (name === "Edit" && typeof before === "string" && typeof after === "string") {
      return { request: { type: "edit", path, before: limit(before), after: limit(after) }, output: result };
    }
    if (name === "Write" && typeof content === "string") {
      return { request: { type: "edit", path, before: "", after: limit(content) }, output: result };
    }
  }
  const text = typeof command === "string" ? command : Object.entries(input)
    .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`).join("\n");
  return { request: { type: "text", text: limit(text) }, output: result };
}

/** Procura uma ação na conversa gravada em disco. */
export function findTool(messages: SessionMessage[], id: string): ToolDetail | null {
  let use: ToolUse | undefined;
  let output: string | null = null;
  for (const { message } of messages) {
    const { data } = messageSchema.safeParse(message);
    if (!data || typeof data.content === "string") continue;
    for (const raw of data.content) {
      const { data: block } = blockSchema.safeParse(raw);
      if (block?.type === "tool_use" && block.id === id) use = block;
    }
    output = toolResults(data.content).find((result) => result.id === id)?.output ?? output;
  }
  return use ? toolDetail(use, output) : null;
}

/** A resposta de um comando como `/compact`, ou `null` se o conteúdo não for isso. */
export function commandOutput(content: unknown): string | null {
  const match = typeof content === "string" && /^<local-command-(stdout|stderr)>([\s\S]*)<\/local-command-\1>$/.exec(content.trim());
  return match ? stripVTControlCharacters(match[2]!).trim() : null;
}

/** Converte a conversa gravada em disco para o formato do chat. */
export function toItems(messages: SessionMessage[]): ChatItem[] {
  const results = new Map<string, ToolResult>();
  const items = messages.flatMap(({ type, uuid, message, parent_tool_use_id: parent }): ChatItem[] => {
    const parsed = messageSchema.safeParse(message);
    if (type === "system" || parent !== null || !parsed.success) return [];
    const { content } = parsed.data;
    for (const result of toolResults(content)) results.set(result.id, result);
    const blocks = typeof content === "string" ? [{ type: "text", text: content }] : content;
    return blocks.flatMap((raw): ChatItem[] => {
      const { data: block } = blockSchema.safeParse(raw);
      if (!block) return [];
      if (block.type === "tool_use") return [toolItem(block)];
      if (block.type === "thinking") return block.thinking.trim() === "" ? [] : [{ type: "thinking", text: block.thinking.trim() }];
      const text = type === "user" ? block.text.replace(REMINDERS, "").trim().replace(COMMAND, (_, name: string, args = "") => `${name} ${args}`.trim()) : block.text;
      return text.trim() === "" || (type === "user" && INTERNAL.test(text)) ? [] : [type === "user" ? { type, text, id: uuid } : { type, text }];
    });
  });
  for (const item of items) {
    if (item.type !== "tool") continue;
    const result = results.get(item.id);
    item.status = !result ? "stopped" : result.failed ? "error" : "done";
  }
  return items;
}

/** Ignora acentos e maiúsculas sem mudar o tamanho do texto, para as posições valerem no original. */
const fold = (text: string) => text.replace(/[^\x00-\x7f]/g, (char) => char.normalize("NFD")[0]!).toLowerCase();

export type Excerpt = { before: string; match: string; after: string };

const oneLine = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim();

/** Primeira linha que contém o texto buscado, com o que há em volta. */
export function findExcerpt(lines: string[], query: string, around = 60): Excerpt | null {
  const wanted = fold(oneLine(query));
  if (wanted === "") return null;
  for (const line of lines) {
    const text = oneLine(line);
    const start = fold(text).indexOf(wanted);
    if (start < 0) continue;
    const end = start + wanted.length;
    return {
      before: (start > around ? "…" : "") + text.slice(Math.max(0, start - around), start),
      match: text.slice(start, end),
      after: text.slice(end, end + 2 * around) + (text.length > end + 2 * around ? "…" : ""),
    };
  }
  return null;
}
