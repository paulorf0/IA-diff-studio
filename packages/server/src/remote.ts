import { existsSync } from "node:fs";
import path from "node:path";
import { runGit, runGitWithMessages, splitNul } from "./git.ts";
import { parseHosting, type Hosting } from "./hosting.ts";

/** Inclui o tempo de um login em outra janela e de um envio grande. */
const NETWORK_TIMEOUT_MS = 5 * 60_000;

export type RemoteStatus = {
  /** `null` fora de uma branch. */
  branch: string | null;
  hasCommits: boolean;
  remotes: string[];
  /** Branch remota acompanhada pela atual, como `origin/main`; `null` se ainda não foi publicada. */
  upstream: string | null;
  /** Commits a enviar e a receber, conforme o último fetch. */
  ahead: number;
  behind: number;
};

/** Commits da branch atual que não estão no remoto, do mais novo para o mais antigo. */
export type Outgoing = {
  /** O último commit da branch; `null` se ainda não há nenhum. */
  head: string | null;
  commits: { hash: string; parents: string[]; title: string; author: string }[];
  /** Quantos são, inclusive os que passam do limite e não vieram em `commits`. */
  total: number;
};

/** O que é preciso para montar o link que cria um merge no site do repositório. */
export type MergeInfo = Hosting & {
  /** Branches que estão no remoto. */
  branches: string[];
  /** A branch atual, com o nome dela no remoto; `null` se não estiver lá. */
  source: string | null;
  /** A branch principal do remoto. */
  target: string | null;
};

export type PushResult = {
  /** Link que o remoto respondeu ao push; nem todos respondem. */
  merge: { url: string; type: "new" | "existing" } | null;
};

export type PullStrategy = "merge" | "rebase";

export type PullResult =
  | { type: "done"; commits: number }
  /** Há commits dos dois lados: nada mudou, e é preciso escolher uma `PullStrategy`. */
  | { type: "diverged"; ahead: number; behind: number };

const MAX_OUTGOING = 300;

type Upstream = { name: string; remote: string; ref: string };

const read = (root: string, args: string[]) => runGit(root, args).then((output) => output.toString("utf8").trim(), () => null);

function describeError(message: string): string {
  const files = message.split("\n").filter((line) => line.startsWith("\t")).map((line) => line.trim()).slice(0, 5).join(", ");
  if (/would be overwritten/i.test(message)) return `há mudanças não comitadas que o pull sobrescreveria (${files}); comite ou recuse antes`;
  if (/cannot rebase|cannot pull with rebase/i.test(message)) return "o rebase exige que não haja mudanças sem commit; comite ou recuse antes";
  if (/non-fast-forward|fetch first/i.test(message)) return "o remoto tem commits que você ainda não tem; faça o pull antes";
  if (/could not read (Username|Password)|Authentication failed|Permission denied \(|Host key verification failed|returned error: 40[13]/i.test(message)) {
    return "o remoto recusou o acesso; faça login pelo terminal, rodando git fetch ou git push, e tente de novo";
  }
  if (/Could not resolve host|unable to access|Could not read from remote|does not appear to be a git repository/i.test(message)) {
    return `não foi possível acessar o remoto; confira a internet e o endereço\n${message}`;
  }
  return message;
}

/** Procura nas linhas do remoto, que também podem ter links de avisos e de documentação. */
function findMergeLink(messages: string): PushResult["merge"] {
  const links = messages.split("\n").filter((line) => line.startsWith("remote:")).flatMap((line) => line.match(/https?:\/\/\S+/g) ?? []);
  const url = links.find((link) => /\/(merge_requests|pull|pulls|pull-requests|compare)\//.test(link));
  return url ? { url, type: /\/\d+\/?$/.test(url) ? "existing" : "new" } : null;
}

/** Devolve as mensagens do git e do remoto. */
async function run(root: string, args: string[]): Promise<string> {
  try {
    // Sem isto, o git e o ssh esperariam uma senha no terminal, que ninguém veria.
    const { stderr } = await runGitWithMessages(root, args, { timeout: NETWORK_TIMEOUT_MS, env: { GIT_TERMINAL_PROMPT: "0", SSH_ASKPASS_REQUIRE: "force" } });
    return stderr;
  } catch (error) {
    // O endereço do remoto pode ter uma senha.
    throw new Error(describeError((error as Error).message.replace(/\/\/[^/@\s]+@/g, "//")), { cause: error });
  }
}

async function readStatus(root: string): Promise<{ status: RemoteStatus; tracked: Upstream | null }> {
  const [branch, head, remotes] = await Promise.all([
    read(root, ["symbolic-ref", "--short", "-q", "HEAD"]),
    read(root, ["rev-parse", "-q", "--verify", "HEAD"]),
    read(root, ["remote"]),
  ]);
  const line = branch === null ? null : await read(root, [
    "for-each-ref", "--format=%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream:track)", `refs/heads/${branch}`,
  ]);
  const [name = "", remote = "", ref = "", track = ""] = (line ?? "").split("\0");
  // O remoto "." é outra branch deste repositório; "gone" é uma que foi apagada do remoto.
  const tracked = name && ref && remote && remote !== "." && !track.includes("gone") ? { name, remote, ref } : null;
  const count = (side: string) => (tracked ? Number(new RegExp(`${side} (\\d+)`).exec(track)?.[1] ?? 0) : 0);
  return {
    status: {
      branch, hasCommits: head !== null, remotes: (remotes ?? "").split("\n").filter(Boolean),
      upstream: tracked?.name ?? null, ahead: count("ahead"), behind: count("behind"),
    },
    tracked,
  };
}

/** Onde publicar uma branch que ainda não acompanha nenhuma. */
function defaultRemote({ remotes, branch }: RemoteStatus): string {
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  if (!remote) throw new Error("o repositório não tem um remoto; adicione um com git remote add origin <endereço>");
  if (remotes.length > 1 && remote !== "origin") throw new Error(`há vários remotos; publique pelo terminal com git push -u <remoto> ${branch}`);
  return remote;
}

/** Merge, rebase, cherry-pick ou revert esperando para ser concluído. */
async function inProgress(root: string): Promise<boolean> {
  const states = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"];
  const files = await read(root, ["rev-parse", ...states.flatMap((state) => ["--git-path", state])]);
  return (files ?? "").split("\n").some((file) => file !== "" && existsSync(path.resolve(root, file)));
}

/** Junta os dois lados ou, se não der, volta ao que era antes. */
async function reconcile(root: string, strategy: PullStrategy): Promise<void> {
  try {
    await run(root, strategy === "merge" ? ["merge", "--no-edit", "@{upstream}"] : ["rebase", "@{upstream}"]);
  } catch (error) {
    if (!await inProgress(root)) throw error;
    const conflicts = splitNul(await runGit(root, ["diff", "--name-only", "--diff-filter=U", "-z"]));
    await runGit(root, [strategy, "--abort"]);
    if (conflicts.length === 0) throw error;
    throw new Error(`o pull foi desfeito porque há conflitos em ${conflicts.join(", ")}; resolva pelo terminal ou peça ao Claude`, { cause: error });
  }
}

/** Fetch, pull e push, um por vez em cada repositório. */
export function createRemote() {
  const busy = new Set<string>();
  const exclusive = async <T>(root: string, action: () => Promise<T>): Promise<T> => {
    if (busy.has(root)) throw new Error("já há um fetch, pull ou push em andamento neste repositório");
    busy.add(root);
    try {
      return await action();
    } finally {
      busy.delete(root);
    }
  };

  return {
    status: async (root: string): Promise<RemoteStatus> => (await readStatus(root)).status,

    async outgoing(root: string): Promise<Outgoing> {
      const { status, tracked } = await readStatus(root);
      const head = await read(root, ["rev-parse", "-q", "--verify", "HEAD"]);
      if (head === null) return { head, commits: [], total: 0 };
      const range = [head, "--not", tracked ? "@{upstream}" : `--remotes=${defaultRemote(status)}`];
      const [listed, total] = await Promise.all([
        runGit(root, ["log", "-z", "--topo-order", "--no-show-signature", `--max-count=${MAX_OUTGOING}`, "--format=%H%x00%P%x00%aN%x00%s", ...range, "--"]),
        runGit(root, ["rev-list", "--count", ...range, "--"]),
      ]);
      const fields = splitNul(listed);
      const commits = Array.from({ length: fields.length / 4 }, (_, index) => {
        const [hash, parents, author, title] = fields.slice(index * 4, index * 4 + 4) as [string, string, string, string];
        return { hash, parents: parents.split(" ").filter(Boolean), author, title };
      });
      return { head, commits, total: Number(total) };
    },

    async mergeInfo(root: string): Promise<MergeInfo> {
      const { status: { remotes }, tracked } = await readStatus(root);
      const remote = tracked?.remote ?? (remotes.includes("origin") ? "origin" : remotes[0]);
      if (!remote) throw new Error("o repositório não tem um remoto");
      const prefix = `refs/remotes/${remote}/`;
      const [address, listed, main] = await Promise.all([
        read(root, ["remote", "get-url", remote]),
        read(root, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)", prefix]),
        read(root, ["symbolic-ref", "-q", `${prefix}HEAD`]),
      ]);
      const hosting = parseHosting(address ?? "");
      if (!hosting) throw new Error(`o remoto "${remote}" é uma pasta, e não um site como GitHub ou GitLab`);
      const branches = (listed ?? "").split("\n").filter(Boolean).map((ref) => ref.slice(prefix.length)).filter((name) => name !== "HEAD");
      const source = tracked?.ref.replace(/^refs\/heads\//, "") ?? null;
      const target = main?.slice(prefix.length) ?? ["main", "master"].find((name) => branches.includes(name)) ?? null;
      return { ...hosting, branches, source, target };
    },

    fetch: (root: string) => exclusive(root, () => run(root, ["fetch", "--all"])),

    pull: (root: string, strategy: PullStrategy | null) => exclusive(root, async (): Promise<PullResult> => {
      const { tracked } = await readStatus(root);
      if (!tracked) throw new Error("a branch atual não acompanha nenhuma do remoto; publique-a antes");
      await run(root, ["fetch", tracked.remote]);
      const { status: { upstream, ahead, behind } } = await readStatus(root);
      if (upstream === null) throw new Error(`"${tracked.name}" não existe mais no remoto`);
      if (behind > 0 && await inProgress(root)) throw new Error("há um merge ou rebase pela metade; termine-o antes do pull");
      if (behind > 0 && ahead > 0) {
        if (!strategy) return { type: "diverged", ahead, behind };
        await reconcile(root, strategy);
      } else if (behind > 0) {
        await run(root, ["merge", "--ff-only", "@{upstream}"]);
      }
      return { type: "done", commits: behind };
    }),

    /** Envia a branch atual até o commit `until`, nunca à força. Sem branch remota, cria uma com o mesmo nome. */
    push: (root: string, until: string) => exclusive(root, async (): Promise<PushResult> => {
      const { status, tracked } = await readStatus(root);
      const { branch } = status;
      if (branch === null) throw new Error("você não está em uma branch; troque para uma antes do push");
      const isInBranch = await runGit(root, ["merge-base", "--is-ancestor", until, `refs/heads/${branch}`]).then(() => true, () => false);
      if (!isInBranch) throw new Error("o commit escolhido não está mais na branch atual; escolha de novo");
      if (tracked) {
        return { merge: findMergeLink(await run(root, ["push", tracked.remote, `${until}:${tracked.ref}`])) };
      }
      const remote = defaultRemote(status);
      const messages = await run(root, ["push", remote, `${until}:refs/heads/${branch}`]);
      // O --set-upstream só vale ao enviar a branch inteira.
      await runGit(root, ["config", `branch.${branch}.remote`, remote]);
      await runGit(root, ["config", `branch.${branch}.merge`, `refs/heads/${branch}`]);
      return { merge: findMergeLink(messages) };
    }),
  };
}
