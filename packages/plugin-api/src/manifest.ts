/** Versão atual da API. Aumenta quando uma mudança quebra plugins existentes. */
export const API_VERSION = 1;

export type PluginRuntime = "node";

export type Permission = "git:read" | "claude:ask";

export type PluginManifest = {
  /** Igual ao nome da pasta. */
  id: string;
  name: string;
  version: string;
  apiVersion: number;
  runtime: PluginRuntime;
  /** Relativo à pasta do plugin. */
  main: string;
  permissions: Permission[];
};
