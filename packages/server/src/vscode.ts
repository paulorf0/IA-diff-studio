import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export type OpenEditor = (file: string, line: number) => Promise<void>;

/** No Windows, `code` é um .cmd, que só roda pelo shell; o Code.exe fica na pasta acima dele. */
function findCommand(): string | undefined {
  if (process.platform !== "win32") return "code";
  const { PATH = "", LOCALAPPDATA = "", ProgramFiles = "" } = process.env;
  const fromPath = PATH.split(path.delimiter).filter((dir) => dir && existsSync(path.join(dir, "code.cmd"))).map((dir) => path.dirname(path.resolve(dir)));
  const installs = [...fromPath, path.join(LOCALAPPDATA, "Programs", "Microsoft VS Code"), path.join(ProgramFiles, "Microsoft VS Code")];
  return installs.map((dir) => path.join(dir, "Code.exe")).find((file) => existsSync(file));
}

export const openInVsCode: OpenEditor = (file, line) => new Promise((resolve, reject) => {
  const notFound = () => reject(new Error("VS Code não encontrado; instale-o e deixe o comando `code` disponível no terminal"));
  const command = findCommand();
  if (!command) return notFound();
  // Com esta variável, o Code.exe rodaria como Node, sem abrir janela.
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(command, ["--goto", `${file}:${line}`], { stdio: "ignore", detached: true, env });
  child.once("error", (error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? notFound() : reject(error)));
  child.once("spawn", () => {
    child.unref();
    resolve();
  });
});
