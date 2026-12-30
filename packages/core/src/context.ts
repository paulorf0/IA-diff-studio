import type {
  CommandHandler, Diff, EventMap, FileVersions, Json, Plugin, PluginContext,
} from "@studio/plugin-api";
import { toJson } from "./json.ts";
import type { HostCall, PluginInstance } from "./runtime.ts";

type EventHandler = (data: never) => void | Promise<void>;

/** Lado do plugin: transforma o `ctx` em mensagens e as mensagens em chamadas. */
export function createPluginSide(plugin: Plugin, call: HostCall): PluginInstance {
  const commands = new Map<string, CommandHandler>();
  const events = new Map<string, EventHandler[]>();
  const send = async (method: string, params: unknown) => toJson(await call(method, toJson(params)));

  const ctx: PluginContext = {
    claude: {
      ask: async (options) => (await send("claude.ask", options)) as string,
    },
    commands: {
      async register({ id, title }, handler) {
        if (commands.has(id)) throw new Error(`comando "${id}" já registrado`);
        commands.set(id, handler);
        try {
          await send("commands.register", { id, title });
        } catch (error) {
          commands.delete(id);
          throw error;
        }
      },
      execute: (id, args = null) => send("commands.execute", { id, args }),
    },
    events: {
      async on(event, handler) {
        await send("events.on", { event });
        events.set(event, [...(events.get(event) ?? []), handler as EventHandler]);
      },
    },
    git: {
      diff: async (options) => (await send("git.diff", options)) as Diff,
      file: async (options) => (await send("git.file", options)) as FileVersions,
    },
    panels: {
      register: async (panel) => void (await send("panels.register", panel)),
      update: async (id, view) => void (await send("panels.update", { id, view })),
    },
  };

  return {
    async invoke(method, params) {
      switch (method) {
        case "activate":
          await plugin.activate(ctx);
          return null;
        case "deactivate":
          await plugin.deactivate?.();
          return null;
        case "command": {
          const { id, args } = toJson(params) as { id: string; args: Json };
          const handler = commands.get(id);
          if (!handler) throw new Error(`comando "${id}" não existe`);
          return toJson(await handler(args));
        }
        case "event": {
          const { event, data } = params as { event: keyof EventMap; data: Json };
          const results = await Promise.allSettled(
            (events.get(event) ?? []).map(async (handler) => handler(toJson(data) as never)),
          );
          const failed = results.find((result) => result.status === "rejected");
          if (failed) throw failed.reason;
          return null;
        }
      }
    },
  };
}
