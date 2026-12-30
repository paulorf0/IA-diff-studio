import { pathToFileURL } from "node:url";
import type { Json, Plugin } from "@studio/plugin-api";
import { createPluginSide } from "./context.ts";

/** Mensagem do plugin para o app. Ex.: "git.diff". */
export type HostCall = (method: string, params: Json) => Promise<Json>;

/** Mensagem do app para o plugin. */
export type PluginMethod = "activate" | "deactivate" | "command" | "event";

export interface PluginInstance {
  invoke(method: PluginMethod, params: Json): Promise<Json>;
}

/** Outra linguagem entra no app implementando esta interface. */
export interface Runtime {
  start(entry: string, call: HostCall): Promise<PluginInstance>;
}

export const nodeRuntime: Runtime = {
  async start(entry, call) {
    const module = (await import(pathToFileURL(entry).href)) as { default?: Partial<Plugin> };
    if (typeof module.default?.activate !== "function") {
      throw new Error("o arquivo principal precisa ter `export default definePlugin({ activate })`");
    }
    return createPluginSide(module.default as Plugin, call);
  },
};
