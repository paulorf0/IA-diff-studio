#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { startApp } from "./app.ts";

const usage = `Uso: claude-diff-studio [pasta] [opções]

  pasta          repositório git a abrir (padrão: pasta atual)
  --port <n>     porta (padrão: 4000; se ocupada, usa a próxima livre)
  --no-open      não abre o navegador e encerra após a última janela fechar`;

function openBrowser(url: string) {
  const [command, ...args] = process.platform === "win32" ? ["cmd", "/c", "start", "", url]
    : process.platform === "darwin" ? ["open", url] : ["xdg-open", url];
  spawn(command!, args, { stdio: "ignore", detached: true, windowsHide: true })
    .on("error", () => {})
    .unref();
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    allowNegative: true,
    options: {
      port: { type: "string", default: "4000" },
      open: { type: "boolean", default: true },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(usage);
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`porta inválida: "${values.port}"`);

  const fromProject = (relative: string) => fileURLToPath(new URL(`../../../${relative}`, import.meta.url));
  const webDir = fromProject("packages/web/dist");
  if (!existsSync(path.join(webDir, "index.html"))) {
    throw new Error("a interface ainda não foi gerada; rode `npm run build` na pasta do projeto");
  }

  // O npm troca a pasta atual pela do projeto; INIT_CWD guarda a original.
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const app = await startApp({
    repoDir: path.resolve(cwd, positionals[0] ?? "."),
    pluginsDir: fromProject("plugins"),
    webDir,
    port,
    closeAfterDisconnectMs: values.open ? undefined : 5000,
  });
  console.log(`Aberto em ${app.url}\nCtrl+C para encerrar.`);
  if (values.open) openBrowser(app.url);

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void app.close().finally(() => process.exit(0)));
  }
}

main().catch((error: Error) => {
  console.error(`Erro: ${error.message}`);
  process.exitCode = 1;
});
