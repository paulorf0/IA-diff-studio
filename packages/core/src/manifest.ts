import { readFile } from "node:fs/promises";
import path from "node:path";
import { API_VERSION, type PluginManifest } from "@studio/plugin-api";
import { z } from "zod";

z.config(z.locales.pt());

const manifestSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "use só letras minúsculas, números e hífen"),
  name: z.string().min(1),
  version: z.string().min(1),
  apiVersion: z.literal(API_VERSION, `este app usa a versão ${API_VERSION} da API`),
  runtime: z.enum(["node"]),
  main: z.string().min(1),
  permissions: z.array(z.enum(["git:read", "claude:ask"])),
}) satisfies z.ZodType<PluginManifest>;

export function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => (issue.path.length ? `"${issue.path.join(".")}": ${issue.message}` : issue.message))
    .join("; ");
}

export async function readManifest(dir: string): Promise<PluginManifest> {
  const text = await readFile(path.join(dir, "plugin.json"), "utf8");
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`plugin.json não é um JSON válido: ${(error as Error).message}`);
  }

  const result = manifestSchema.safeParse(raw);
  if (!result.success) throw new Error(`plugin.json inválido: ${describeIssues(result.error)}`);

  const manifest = result.data;
  const folder = path.basename(dir);
  if (manifest.id !== folder) {
    throw new Error(`plugin.json inválido: "id" é "${manifest.id}", mas a pasta é "${folder}"`);
  }
  const main = path.relative(dir, path.resolve(dir, manifest.main));
  if (main.startsWith("..") || path.isAbsolute(main)) {
    throw new Error('plugin.json inválido: "main" aponta para fora da pasta do plugin');
  }
  return manifest;
}
