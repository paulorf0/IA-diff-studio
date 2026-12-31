import { stripVTControlCharacters } from "node:util";
import type { SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { ChatItem } from "./protocol.ts";

type Input = Record<string, unknown>;

/** Textos que o Claude Code grava como mensagem do usuário, mas que não foram escritos por ele. */
const INTERNAL = /^(<(command-|local-command-|bash-|task-notification)|\[Request interrupted)/;
/** Um comando que vira pedido ao Claude, como `/init`. Os que só mostram algo, como `/context`, começam por `<command-name>`. */
const COMMAND = /^<command-message>[\s\S]*?<\/command-message>\s*<command-name>([\s\S]*?)<\/command-name>(?:\s*<command-args>([\s\S]*?)<\/command-args>)?[\s\S]*$/;
const REMINDERS = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

const messageSchema = z.object({ content: z.union([z.string(), z.array(z.unknown())]) });
const blockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("tool_use"), name: z.string(), input: z.record(z.string(), z.unknown()) }),
]);

export function describeInput(input: Input): string {
  for (const key of ["command", "file_path", "notebook_path", "pattern", "url", "query", "description"]) {
    if (typeof input[key] === "string") return input[key];
  }
  return JSON.stringify(input);
}

/** A resposta de um comando como `/compact`, ou `null` se o conteúdo não for isso. */
export function commandOutput(content: unknown): string | null {
  const match = typeof content === "string" && /^<local-command-(stdout|stderr)>([\s\S]*)<\/local-command-\1>$/.exec(content.trim());
  return match ? stripVTControlCharacters(match[2]!).trim() : null;
}

/** Converte a conversa gravada em disco para o formato do chat. */
export function toItems(messages: SessionMessage[]): ChatItem[] {
  return messages.flatMap(({ type, uuid, message, parent_tool_use_id: parent }): ChatItem[] => {
    const parsed = messageSchema.safeParse(message);
    if (type === "system" || parent !== null || !parsed.success) return [];
    const { content } = parsed.data;
    const blocks = typeof content === "string" ? [{ type: "text", text: content }] : content;
    return blocks.flatMap((raw): ChatItem[] => {
      const { data: block } = blockSchema.safeParse(raw);
      if (!block) return [];
      if (block.type === "tool_use") return [{ type: "tool", name: block.name, detail: describeInput(block.input) }];
      const text = type === "user" ? block.text.replace(REMINDERS, "").trim().replace(COMMAND, (_, name: string, args = "") => `${name} ${args}`.trim()) : block.text;
      return text.trim() === "" || (type === "user" && INTERNAL.test(text)) ? [] : [type === "user" ? { type, text, id: uuid } : { type, text }];
    });
  });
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
