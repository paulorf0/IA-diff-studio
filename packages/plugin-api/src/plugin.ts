import type { ClaudeApi } from "./claude.ts";
import type { GitApi } from "./git.ts";
import type { Json } from "./json.ts";
import type { PanelsApi } from "./panels.ts";

export type CommandHandler = (args: Json) => Json | void | Promise<Json | void>;

export interface CommandsApi {
  /** O `id` é local: "staged" no plugin "diff" vira "diff.staged". */
  register(command: { id: string; title: string }, handler: CommandHandler): Promise<void>;
  /** Chama um comando de qualquer plugin pelo id completo. */
  execute(fullId: string, args?: Json): Promise<Json>;
}

export type EventMap = {
  /** Algo mudou no repositório: arquivos, stage ou commit atual. */
  "repo:changed": { root: string };
};

export interface EventsApi {
  on<E extends keyof EventMap>(
    event: E,
    handler: (data: EventMap[E]) => void | Promise<void>,
  ): Promise<void>;
}

export interface PluginContext {
  claude: ClaudeApi;
  commands: CommandsApi;
  events: EventsApi;
  git: GitApi;
  panels: PanelsApi;
}

export interface Plugin {
  activate(ctx: PluginContext): void | Promise<void>;
  /** Só para recursos próprios, como timers; o app remove o resto. */
  deactivate?(): void | Promise<void>;
}

export function definePlugin(plugin: Plugin): Plugin {
  return plugin;
}
