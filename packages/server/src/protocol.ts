import type { CommandInfo, PanelInfo, PluginInfo } from "@studio/core";
import type { FileVersions, Json } from "@studio/plugin-api";
import { z } from "zod";
import type { RepoInfo } from "./git.ts";

const target = z.enum(["working", "staged", "unstaged"]);

export const requestSchema = z.discriminatedUnion("method", [
  z.object({ id: z.number(), method: z.literal("command"), params: z.object({ id: z.string(), args: z.json() }) }),
  z.object({ id: z.number(), method: z.literal("git.file"), params: z.object({ target, path: z.string() }) }),
]);

export type Request = z.output<typeof requestSchema>;

export type Results = {
  command: Json;
  "git.file": FileVersions;
};

export type AppState = {
  repo: RepoInfo;
  plugins: PluginInfo[];
  commands: CommandInfo[];
  panels: PanelInfo[];
};

export type ServerMessage =
  | { type: "state"; state: AppState }
  | { type: "response"; id: number; ok: true; value: unknown }
  | { type: "response"; id: number; ok: false; error: string };

/** O navegador envia o token como subprotocolo, porque WebSocket não aceita cabeçalhos. */
export const WS_PROTOCOL = "claude-diff-studio";
