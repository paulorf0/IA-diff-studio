import { runGit } from "./git.ts";

export type BranchList = {
  /** `null` fora de uma branch. */
  current: string | null;
  /** Da que tem o commit mais novo para a mais antiga. */
  local: { name: string; updatedAt: number }[];
  /** As que só existem no remoto, como `origin/nova`. */
  remote: { name: string; updatedAt: number }[];
};

/** Uma branch "remote" ganha uma cópia local que a acompanha; uma "new" parte do commit atual. */
export type SwitchTarget = { type: "local" | "remote" | "new"; name: string };

/** Arquivos que o git lista ao se recusar a sobrescrevê-los. */
export const listedFiles = (message: string) =>
  message.split("\n").filter((line) => line.startsWith("\t")).map((line) => line.trim()).slice(0, 5).join(", ");

export async function listBranches(root: string): Promise<BranchList> {
  const [current, listed] = await Promise.all([
    runGit(root, ["symbolic-ref", "--short", "-q", "HEAD"]).then((output) => output.toString("utf8").trim(), () => null),
    runGit(root, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)%09%(refname:lstrip=3)%09%(committerdate:unix)", "refs/heads", "refs/remotes"]),
  ]);
  const refs = listed.toString("utf8").split("\n").filter(Boolean).map((line) => {
    const [ref, inRemote, seconds] = line.split("\t") as [string, string, string];
    return { ref, inRemote, updatedAt: Number(seconds) * 1000 };
  });
  const under = (prefix: string) => refs.filter(({ ref }) => ref.startsWith(prefix)).map((item) => ({ ...item, name: item.ref.slice(prefix.length) }));
  const local = under("refs/heads/");
  const names = new Set(local.map(({ name }) => name));
  return {
    current,
    local: local.map(({ name, updatedAt }) => ({ name, updatedAt })),
    remote: under("refs/remotes/").filter(({ inRemote }) => inRemote !== "HEAD" && !names.has(inRemote)).map(({ name, updatedAt }) => ({ name, updatedAt })),
  };
}

/** Leva junto as mudanças sem commit; se alguma fosse sobrescrita, nada muda. */
export async function switchBranch(root: string, { type, name }: SwitchTarget): Promise<void> {
  const branches = await listBranches(root);
  if (type === "new") {
    if (branches.local.some((branch) => branch.name === name)) throw new Error(`a branch "${name}" já existe`);
    await runGit(root, ["check-ref-format", "--branch", name]).catch(() => {
      throw new Error(`"${name}" não serve como nome de branch; evite espaços e os símbolos ~ ^ : ? * [ \\`);
    });
  } else if (!branches[type].some((branch) => branch.name === name)) {
    throw new Error(`a branch "${name}" não existe mais`);
  }
  const args = { local: ["--no-guess", name], remote: ["--track", name], new: ["-c", name] }[type];
  await runGit(root, ["switch", "-q", ...args]).catch((error: Error) => {
    const { message } = error;
    if (/would be overwritten|would be removed/i.test(message)) {
      throw new Error(`há mudanças que a troca sobrescreveria (${listedFiles(message)}); comite ou recuse antes`, { cause: error });
    }
    if (/cannot switch branch|you need to resolve/i.test(message)) throw new Error("há um merge ou rebase pela metade; termine-o antes de trocar de branch", { cause: error });
    if (/already (used by worktree|checked out)/i.test(message)) throw new Error(`"${name}" está aberta em outra pasta de trabalho (git worktree)`, { cause: error });
    throw error;
  });
}
