import type { DiffTarget, PanelView, Permission } from "@studio/plugin-api";
import { z } from "zod";

const localId = z.string().regex(/^[a-zA-Z0-9-]+$/, "use só letras, números e hífen");
const target = z.enum(["working", "staged", "unstaged"]) satisfies z.ZodType<DiffTarget>;

const panelView = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), markdown: z.string() }),
  z.object({
    type: z.literal("table"),
    columns: z.array(z.string()),
    rows: z.array(z.array(z.union([z.string(), z.number(), z.null()]))),
  }),
  z.object({
    type: z.literal("diff"),
    diff: z.object({
      target,
      files: z.array(z.object({
        path: z.string(),
        oldPath: z.string().nullable(),
        status: z.enum(["added", "modified", "deleted", "renamed"]),
        additions: z.number().nullable(),
        deletions: z.number().nullable(),
      })),
    }),
  }),
]) satisfies z.ZodType<PanelView>;

/** Tudo que um plugin pode pedir ao app. */
export const messages = {
  "claude.ask": z.object({ prompt: z.string().min(1) }),
  "commands.register": z.object({ id: localId, title: z.string().min(1) }),
  "commands.execute": z.object({ id: z.string(), args: z.json() }),
  "events.on": z.object({ event: z.enum(["repo:changed"]) }),
  "panels.register": z.object({ id: localId, title: z.string().min(1) }),
  "panels.update": z.object({ id: localId, view: panelView }),
  "git.diff": z.object({ target }),
  "git.file": z.object({ target, path: z.string() }),
};

export type Method = keyof typeof messages;
export type Params<M extends Method> = z.output<(typeof messages)[M]>;

export const requiredPermission: Partial<Record<Method, Permission>> = {
  "claude.ask": "claude:ask",
  "git.diff": "git:read",
  "git.file": "git:read",
};
