import type { DiffFile, FileVersions } from "@studio/plugin-api";
import { parseDiff, readBlob, runGit, splitNul, toVersions } from "./git.ts";
import type { HistoryFilters } from "./protocol.ts";

const MAX_COMMITS = 50_000;
/** Procurar no código lê o diff de cada commit e pode demorar muito. */
const LOG_TIMEOUT_MS = 90_000;
const LOG_FORMAT = "%H%x00%P%x00%ct%x00%aN%x00%aE%x00%B";
const LOG_FIELDS = 6;

const COMMIT_TYPE = /^(feat|fix|refactor|perf|docs|test|style|chore|build|ci|revert)(\([^)]*\))?!?:/i;

export type Ref = {
  /** Nome completo, como `refs/heads/main`. */
  id: string;
  name: string;
  type: "branch" | "remote" | "tag";
};

export type HistoryCommit = {
  hash: string;
  parents: string[];
  author: string;
  email: string;
  /** Quando entrou no histórico, em milissegundos. É a data usada nos filtros. */
  time: number;
  title: string;
  refs: Ref[];
};

/** As contagens de cada filtro consideram os outros filtros, mas não ele mesmo. */
export type HistoryPage = {
  commits: HistoryCommit[];
  /** Quantos atendem aos filtros, inclusive os que não vieram em `commits`. */
  total: number;
  /** Commits por dia (`2026-01-31`), do mais antigo para o mais novo. */
  days: [day: string, count: number][];
  authors: { name: string; email: string; count: number }[];
  types: { name: string; count: number }[];
  refs: Ref[];
  /** Branch atual; `null` fora de uma. */
  branch: string | null;
  /** O histórico é maior que o limite e os commits mais antigos ficaram de fora. */
  capped: boolean;
};

export type CommitDetail = HistoryCommit & {
  body: string;
  /** Quando foi escrito; difere de `time` depois de um rebase ou amend. */
  authoredAt: number;
  committer: string;
  /** Em um merge, o que mudou em relação ao primeiro pai. */
  files: DiffFile[];
};

type LoggedCommit = Omit<HistoryCommit, "refs"> & { day: string; type: string | null; searchable: string };

type State = { refs: (Ref & { hash: string })[]; head: string | null; branch: string | null };

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const splitMessage = (message: string) => {
  const [title = "", ...rest] = message.trim().split("\n");
  return { title: title.trim(), body: rest.join("\n").trim() };
};

function dayOf(time: number): string {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function describeRef(id: string): Ref | null {
  const [, kind, name] = /^refs\/(heads|remotes|tags)\/(.+)$/.exec(id) ?? [];
  // `origin/HEAD` só repete outra branch.
  if (!name || (kind === "remotes" && name.endsWith("/HEAD"))) return null;
  return { id, name, type: kind === "heads" ? "branch" : kind === "remotes" ? "remote" : "tag" };
}

async function readState(root: string): Promise<State> {
  const read = (args: string[]) => runGit(root, args).then((output) => output.toString("utf8").trim(), () => null);
  const [listed, head, branch] = await Promise.all([
    runGit(root, ["for-each-ref", "--format=%(refname)%00%(objectname)%00%(*objectname)", "refs/heads", "refs/remotes", "refs/tags"]),
    read(["rev-parse", "-q", "--verify", "HEAD"]),
    read(["symbolic-ref", "--short", "-q", "HEAD"]),
  ]);
  const refs = listed.toString("utf8").split("\n").filter(Boolean).flatMap((line) => {
    const [id, object, peeled] = line.split("\0");
    const ref = describeRef(id!);
    // Uma tag anotada é um objeto à parte, que aponta para o commit.
    return ref ? [{ ...ref, hash: peeled || object! }] : [];
  });
  return { refs, head, branch };
}

const refsOf = ({ refs }: State, hash: string): Ref[] =>
  refs.filter((ref) => ref.hash === hash).map(({ id, name, type }) => ({ id, name, type }));

function parseLog(tokens: string[]): LoggedCommit[] {
  const commits: LoggedCommit[] = [];
  for (let i = 0; i + LOG_FIELDS <= tokens.length; i += LOG_FIELDS) {
    const [hash, parents, seconds, author, email, message] = tokens.slice(i, i + LOG_FIELDS) as [string, string, string, string, string, string];
    const time = Number(seconds) * 1000;
    const { title } = splitMessage(message);
    commits.push({
      hash, author, email, time, title,
      parents: parents.split(" ").filter(Boolean),
      day: dayOf(time),
      type: COMMIT_TYPE.exec(title)?.[1]?.toLowerCase() ?? null,
      searchable: fold(`${message}\n${author} ${email}`),
    });
  }
  return commits;
}

/** O que só o git sabe filtrar; o resto é feito com os commits já lidos. */
function logArgs({ code, path, ref, merges }: HistoryFilters, { head }: State): string[] {
  const start = ref !== null ? [ref] : ["--branches", "--remotes", "--tags", ...(head === null ? [] : ["HEAD"])];
  const cleanPath = path.trim().replaceAll("\\", "/").replace(/^(\.?\/)+|\/+$/g, "");
  return [
    "log", "-z", `--format=${LOG_FORMAT}`, "--date-order", "--no-show-signature", `--max-count=${MAX_COMMITS + 1}`,
    ...(merges === "none" ? ["--no-merges"] : merges === "only" ? ["--merges"] : []),
    ...(code.trim() === "" ? [] : ["--regexp-ignore-case", `-G${code.trim().replace(/[\\^$.[|()*+?{]/g, "\\$&")}`]),
    ...start,
    "--",
    // Vale também para o fim do caminho, para achar um arquivo só pelo nome.
    ...(cleanPath === "" ? [] : [`:(icase)${cleanPath}`, `:(icase)*/${cleanPath}`]),
  ];
}

/** Palavras separadas por espaço; entre aspas, o trecho inteiro. */
const searchTerms = (text: string) => [...fold(text).matchAll(/"([^"]+)"|[^\s"]+/g)].map(([term, quoted]) => quoted ?? term);

function count<T>(items: T[], keyOf: (item: T) => string | null): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = keyOf(item);
    if (key !== null) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

async function readChanges(root: string, hash: string) {
  const [parents = "", time = "", authored = "", author = "", email = "", committer = "", message = ""] = splitNul(await runGit(root, [
    "log", "-1", "-z", "--no-show-signature", "--no-patch", "--format=%P%x00%ct%x00%at%x00%aN%x00%aE%x00%cN%x00%B", hash, "--",
  ]));
  const parentList = parents.split(" ").filter(Boolean);
  const base = parentList[0] ?? (await runGit(root, ["hash-object", "-t", "tree", "--stdin"])).toString("utf8").trim();
  const diff = await runGit(root, ["diff", "--raw", "--numstat", "-z", "-M", "--no-ext-diff", "--no-textconv", base, hash, "--"]);
  return {
    base,
    files: parseDiff(splitNul(diff)),
    commit: {
      hash, parents: parentList, author, email, committer, ...splitMessage(message),
      time: Number(time) * 1000, authoredAt: Number(authored) * 1000,
    },
  };
}

export function createHistory() {
  /** Só a última leitura: serve para carregar mais commits ou mudar um filtro sem reler tudo. */
  let last: { key: string; commits: Promise<LoggedCommit[]> } | null = null;

  const readLog = (root: string, args: string[], state: State) => {
    const key = JSON.stringify([root, args, state]);
    if (last?.key === key) return last.commits;
    const commits = runGit(root, args, { timeout: LOG_TIMEOUT_MS }).then((output) => parseLog(splitNul(output)));
    const entry = { key, commits };
    last = entry;
    commits.catch(() => {
      if (last === entry) last = null;
    });
    return commits;
  };

  return {
    async list(root: string, { filters, limit }: { filters: HistoryFilters; limit: number }): Promise<HistoryPage> {
      const { text, authors, types, since, until, ref } = filters;
      const state = await readState(root);
      const publicRefs = state.refs.map(({ id, name, type }) => ({ id, name, type }));
      const isKnown = ref === null || (ref === "HEAD" ? state.head !== null : state.refs.some(({ id }) => id === ref));
      const logged = isKnown ? await readLog(root, logArgs(filters, state), state) : [];

      const terms = searchTerms(text);
      const isHash = (term: string, hash: string) => term.length >= 4 && hash.startsWith(term);
      const found = logged.slice(0, MAX_COMMITS)
        .filter(({ hash, searchable }) => terms.every((term) => searchable.includes(term) || isHash(term, hash)));

      const byAuthor = ({ email }: LoggedCommit) => authors.length === 0 || authors.includes(email.toLowerCase());
      const byType = ({ type }: LoggedCommit) => types.length === 0 || (type !== null && types.includes(type));
      const byDate = ({ day }: LoggedCommit) => (since === null || day >= since) && (until === null || day <= until);

      const names = new Map<string, string>();
      // O nome mais recente de cada e-mail.
      for (const { email, author } of found) if (!names.has(email.toLowerCase())) names.set(email.toLowerCase(), author);
      const byCount = (a: { count: number }, b: { count: number }) => b.count - a.count;

      const selected = found.filter((commit) => byAuthor(commit) && byType(commit) && byDate(commit));
      return {
        commits: selected.slice(0, limit).map(({ hash, parents, author, email, time, title }) =>
          ({ hash, parents, author, email, time, title, refs: refsOf(state, hash) })),
        total: selected.length,
        days: [...count(found.filter((commit) => byAuthor(commit) && byType(commit)), ({ day }) => day)].sort(([a], [b]) => (a < b ? -1 : 1)),
        authors: [...count(found.filter((commit) => byType(commit) && byDate(commit)), ({ email }) => email.toLowerCase())]
          .map(([email, total]) => ({ name: names.get(email)!, email, count: total })).sort(byCount),
        types: [...count(found.filter((commit) => byAuthor(commit) && byDate(commit)), ({ type }) => type)]
          .map(([name, total]) => ({ name, count: total })).sort(byCount),
        refs: publicRefs,
        branch: state.branch,
        capped: logged.length > MAX_COMMITS,
      };
    },

    async commit(root: string, hash: string): Promise<CommitDetail> {
      const [{ commit, files }, state] = await Promise.all([readChanges(root, hash), readState(root)]);
      return { ...commit, files, refs: refsOf(state, hash) };
    },

    /** Só aceita arquivos alterados pelo commit. */
    async file(root: string, { hash, path }: { hash: string; path: string }): Promise<FileVersions> {
      const { base, files } = await readChanges(root, hash);
      const file = files.find((item) => item.path === path);
      if (!file) throw new Error(`"${path}" não mudou neste commit`);
      const [original, modified] = await Promise.all([
        file.status === "added" ? null : readBlob(root, `${base}:${file.oldPath ?? path}`),
        file.status === "deleted" ? null : readBlob(root, `${hash}:${path}`),
      ]);
      return toVersions(original, modified);
    },
  };
}
