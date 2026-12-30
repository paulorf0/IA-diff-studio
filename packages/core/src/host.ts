import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import type {
  ClaudeApi, EventMap, GitApi, Json, PanelView, PluginManifest, PluginRuntime,
} from "@studio/plugin-api";
import { toJson } from "./json.ts";
import { describeIssues, readManifest } from "./manifest.ts";
import { messages, requiredPermission, type Method, type Params } from "./messages.ts";
import { nodeRuntime, type PluginInstance, type PluginMethod, type Runtime } from "./runtime.ts";

export type PluginInfo = {
  id: string;
  name: string;
  status: "loading" | "active" | "error";
  /** Em um plugin ativo, é o último erro de comando ou evento. */
  error: string | null;
};
export type CommandInfo = { id: string; title: string };
export type PanelInfo = {
  id: string;
  title: string;
  view: PanelView | null;
  /** Aumenta a cada atualização, mesmo que o conteúdo seja igual. */
  revision: number;
};

export type HostOptions = {
  services: { git: GitApi; claude: ClaudeApi };
  runtimes?: Record<PluginRuntime, Runtime>;
  timeoutMs?: number;
};

type LoadedPlugin = {
  info: PluginInfo;
  manifest: PluginManifest;
  instance: PluginInstance | null;
  closed: boolean;
  events: Set<keyof EventMap>;
};

type EventQueue = { next: { data: Json } | null };

type Handlers = {
  [M in Method]: (plugin: LoadedPlugin, params: Params<M>) => unknown;
};

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class PluginHost {
  readonly #services: HostOptions["services"];
  readonly #runtimes: Record<PluginRuntime, Runtime>;
  readonly #timeoutMs: number;
  readonly #infos = new Map<string, PluginInfo>();
  readonly #loaded = new Map<string, LoadedPlugin>();
  readonly #commands = new Map<string, CommandInfo & { localId: string; owner: LoadedPlugin }>();
  readonly #panels = new Map<string, PanelInfo & { owner: LoadedPlugin }>();
  readonly #queues = new Map<string, EventQueue>();
  readonly #listeners = new Set<() => void>();

  constructor(options: HostOptions) {
    this.#services = options.services;
    this.#runtimes = options.runtimes ?? { node: nodeRuntime };
    this.#timeoutMs = options.timeoutMs ?? 10_000;
  }

  get plugins(): PluginInfo[] {
    return [...this.#infos.values()].map((info) => ({ ...info }));
  }

  get commands(): CommandInfo[] {
    return [...this.#commands.values()].map(({ id, title }) => ({ id, title }));
  }

  get panels(): PanelInfo[] {
    return [...this.#panels.values()].map(({ id, title, view, revision }) => ({ id, title, view, revision }));
  }

  /** Avisa quando plugins, comandos ou painéis mudam. Devolve a função que cancela. */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Carrega as subpastas que têm um `plugin.json`. */
  async loadAll(pluginsDir: string): Promise<void> {
    const entries = await readdir(pluginsDir, { withFileTypes: true });
    const dirs = entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(pluginsDir, entry.name));
    await Promise.all(dirs.map(async (dir) => {
      const hasManifest = await stat(path.join(dir, "plugin.json")).then(() => true, () => false);
      if (hasManifest) await this.#load(dir);
    }));
  }

  async execute(id: string, args: Json = null): Promise<Json> {
    const command = this.#commands.get(id);
    if (!command) throw new Error(`comando "${id}" não existe`);
    try {
      return toJson(await this.#invoke(command.owner, "command", { id: command.localId, args: toJson(args) }));
    } catch (error) {
      this.#recordError(command.owner, error);
      throw error;
    }
  }

  emit<E extends keyof EventMap>(event: E, data: EventMap[E]): void {
    for (const plugin of this.#loaded.values()) {
      if (plugin.events.has(event)) void this.#deliver(plugin, event, toJson(data));
    }
  }

  async stop(): Promise<void> {
    await Promise.all([...this.#loaded.values()].map((plugin) => this.#unload(plugin)));
  }

  async #load(dir: string): Promise<void> {
    const folder = path.basename(dir);
    const info: PluginInfo = { id: folder, name: folder, status: "loading", error: null };
    this.#infos.set(folder, info);

    let plugin: LoadedPlugin | null = null;
    try {
      const manifest = await readManifest(dir);
      info.name = manifest.name;
      const loading: LoadedPlugin = { info, manifest, instance: null, closed: false, events: new Set() };
      plugin = loading;
      this.#loaded.set(folder, loading);

      await this.#withTimeout("activate", async () => {
        const entry = path.resolve(dir, manifest.main);
        loading.instance = await this.#runtimes[manifest.runtime].start(
          entry,
          (method, params) => this.#handleCall(loading, method, params),
        );
        await this.#invoke(loading, "activate", null);
      });
      info.status = "active";
    } catch (error) {
      if (plugin) await this.#unload(plugin);
      info.status = "error";
      info.error = errorMessage(error);
    }
    this.#changed();
  }

  async #unload(plugin: LoadedPlugin): Promise<void> {
    if (plugin.closed) return;
    plugin.closed = true;
    this.#loaded.delete(plugin.manifest.id);
    for (const registry of [this.#commands, this.#panels]) {
      for (const [id, item] of registry) if (item.owner === plugin) registry.delete(id);
    }
    try {
      await this.#withTimeout("deactivate", async () => plugin.instance?.invoke("deactivate", null));
    } catch (error) {
      plugin.info.error = errorMessage(error);
    }
    this.#changed();
  }

  #invoke(plugin: LoadedPlugin, method: PluginMethod, params: Json): Promise<Json> {
    if (plugin.closed || !plugin.instance) throw new Error(`plugin "${plugin.manifest.id}" não está ativo`);
    return plugin.instance.invoke(method, params);
  }

  /** Um evento por vez; os que chegam durante a entrega viram um só, com o dado mais novo. */
  async #deliver(plugin: LoadedPlugin, event: keyof EventMap, data: Json): Promise<void> {
    const key = `${plugin.manifest.id}:${event}`;
    const running = this.#queues.get(key);
    if (running) {
      running.next = { data };
      return;
    }
    const queue: EventQueue = { next: { data } };
    this.#queues.set(key, queue);
    while (queue.next && !plugin.closed) {
      const current = queue.next;
      queue.next = null;
      try {
        await this.#invoke(plugin, "event", { event, data: current.data });
      } catch (error) {
        this.#recordError(plugin, error);
      }
    }
    this.#queues.delete(key);
  }

  async #handleCall(plugin: LoadedPlugin, method: string, params: Json): Promise<Json> {
    if (plugin.closed) throw new Error(`plugin "${plugin.manifest.id}" não está ativo`);
    if (!Object.hasOwn(messages, method)) throw new Error(`"${method}" não existe na API`);
    const known = method as Method;

    const permission = requiredPermission[known];
    if (permission && !plugin.manifest.permissions.includes(permission)) {
      throw new Error(`"${method}" exige a permissão "${permission}" no plugin.json`);
    }
    const parsed = messages[known].safeParse(params);
    if (!parsed.success) throw new Error(`"${method}" recebeu dados inválidos: ${describeIssues(parsed.error)}`);

    const handler = this.#handlers[known] as (plugin: LoadedPlugin, params: unknown) => unknown;
    return toJson(await handler(plugin, parsed.data));
  }

  readonly #handlers: Handlers = {
    "claude.ask": (_plugin, options) => this.#services.claude.ask(options),
    "commands.register": (plugin, { id: localId, title }) => {
      const id = `${plugin.manifest.id}.${localId}`;
      if (this.#commands.has(id)) throw new Error(`comando "${id}" já registrado`);
      this.#commands.set(id, { id, title, localId, owner: plugin });
      this.#changed();
    },
    "commands.execute": (_plugin, { id, args }) => this.execute(id, args as Json),
    "events.on": (plugin, { event }) => void plugin.events.add(event),
    "panels.register": (plugin, { id: localId, title }) => {
      const id = `${plugin.manifest.id}.${localId}`;
      if (this.#panels.has(id)) throw new Error(`painel "${id}" já registrado`);
      this.#panels.set(id, { id, title, view: null, revision: 0, owner: plugin });
      this.#changed();
    },
    "panels.update": (plugin, { id: localId, view }) => {
      const panel = this.#panels.get(`${plugin.manifest.id}.${localId}`);
      if (!panel) throw new Error(`painel "${localId}" não foi registrado`);
      panel.view = view;
      panel.revision++;
      this.#changed();
    },
    "git.diff": (_plugin, options) => this.#services.git.diff(options),
    "git.file": (_plugin, options) => this.#services.git.file(options),
  };

  #recordError(plugin: LoadedPlugin, error: unknown): void {
    plugin.info.error = errorMessage(error);
    this.#changed();
  }

  #changed(): void {
    for (const listener of this.#listeners) listener();
  }

  async #withTimeout<T>(label: string, run: () => Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`"${label}" não terminou em ${this.#timeoutMs / 1000}s`)),
        this.#timeoutMs,
      );
    });
    try {
      return await Promise.race([run(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
