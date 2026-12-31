import type { HistoryFilters, Results } from "@studio/server/protocol";

export type HistoryPage = Results["history.list"];
export type HistoryCommit = HistoryPage["commits"][number];

export const noFilters: HistoryFilters = {
  text: "", code: "", authors: [], types: [], since: null, until: null, path: "", ref: null, merges: "all",
};

export const typeLabels: Record<string, string> = {
  feat: "Novidades", fix: "Correções", refactor: "Refatorações", perf: "Desempenho", docs: "Documentação", test: "Testes",
  style: "Estilo", chore: "Tarefas", build: "Build", ci: "CI", revert: "Reversões",
};

export const countCommits = (count: number) => (count === 1 ? "1 commit" : `${count.toLocaleString("pt-BR")} commits`);

export const shortHash = (hash: string) => hash.slice(0, 7);

/** Quantos filtros da lateral estão valendo. */
export function countFilters({ authors, types, since, until, path, ref, merges }: HistoryFilters): number {
  return [authors.length > 0, types.length > 0, since !== null || until !== null, path !== "", ref !== null, merges !== "all"].filter(Boolean).length;
}

/* Datas: os dias são textos como `2026-01-31`, no horário local. */

export function toDay(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function toDate(day: string): Date {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  return new Date(year, month - 1, date);
}

const addDays = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

export function datePresets(now: number): { label: string; since: string | null }[] {
  const today = new Date(now);
  return [
    { label: "Tudo", since: null },
    { label: "Hoje", since: toDay(today) },
    { label: "7 dias", since: toDay(addDays(today, -6)) },
    { label: "30 dias", since: toDay(addDays(today, -29)) },
    { label: "Este ano", since: `${today.getFullYear()}-01-01` },
  ];
}

export function describeDay(time: number, now: number): string {
  const day = toDay(new Date(time));
  if (day === toDay(new Date(now))) return "Hoje";
  if (day === toDay(addDays(new Date(now), -1))) return "Ontem";
  const sameYear = new Date(time).getFullYear() === new Date(now).getFullYear();
  return new Date(time).toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long", ...(sameYear ? {} : { year: "numeric" }) });
}

export type Bucket = { since: string; until: string; count: number; label: string };

const units = {
  day: {
    name: "dia",
    start: (date: Date) => date,
    next: (date: Date) => addDays(date, 1),
    label: (date: Date) => date.toLocaleDateString("pt-BR", { day: "numeric", month: "short", year: "numeric" }),
  },
  week: {
    name: "semana",
    start: (date: Date) => addDays(date, -((date.getDay() + 6) % 7)),
    next: (date: Date) => addDays(date, 7),
    label: (date: Date) => `semana de ${date.toLocaleDateString("pt-BR", { day: "numeric", month: "short", year: "numeric" })}`,
  },
  month: {
    name: "mês",
    start: (date: Date) => new Date(date.getFullYear(), date.getMonth(), 1),
    next: (date: Date) => new Date(date.getFullYear(), date.getMonth() + 1, 1),
    label: (date: Date) => date.toLocaleDateString("pt-BR", { month: "long", year: "numeric" }),
  },
  year: {
    name: "ano",
    start: (date: Date) => new Date(date.getFullYear(), 0, 1),
    next: (date: Date) => new Date(date.getFullYear() + 1, 0, 1),
    label: (date: Date) => String(date.getFullYear()),
  },
};

/** Junta os dias em barras de um tamanho que caiba na tela, do primeiro commit até hoje. */
export function groupDays(days: HistoryPage["days"], now: number): { unit: string; buckets: Bucket[] } {
  const today = new Date(now);
  const last = [toDay(today), days.at(-1)?.[0] ?? ""].sort().at(-1)!;
  const first = [toDay(addDays(today, -13)), days[0]?.[0] ?? toDay(today)].sort()[0]!;
  const span = (toDate(last).getTime() - toDate(first).getTime()) / (24 * 60 * 60 * 1000);
  const { name, start, next, label } = units[span <= 60 ? "day" : span <= 420 ? "week" : span <= 3700 ? "month" : "year"];
  const buckets: Bucket[] = [];
  let index = 0;
  for (let date = start(toDate(first)); toDay(date) <= last; date = next(date)) {
    const until = toDay(addDays(next(date), -1));
    let count = 0;
    while (index < days.length && days[index]![0] <= until) count += days[index++]![1];
    buckets.push({ since: toDay(date), until, count, label: label(date) });
  }
  return { unit: name, buckets };
}

/* Gráfico das branches */

type Line = [from: number, to: number];

/** Colunas ocupadas em uma linha da lista. */
export type GraphRow = {
  lane: number;
  /** Do topo da linha até o meio dela, e do meio até o fim. */
  top: Line[];
  bottom: Line[];
};

/** Recebe os commits com os filhos antes dos pais. */
export function layoutGraph(commits: HistoryCommit[]): GraphRow[] {
  /** O commit que cada coluna espera encontrar mais abaixo. */
  const lanes: (string | null)[] = [];
  const takeLane = (hash: string) => {
    const free = lanes.indexOf(null);
    const lane = free === -1 ? lanes.length : free;
    lanes[lane] = hash;
    return lane;
  };
  return commits.map(({ hash, parents }) => {
    const before = [...lanes];
    const lane = before.includes(hash) ? before.indexOf(hash) : takeLane(hash);
    const top = before.flatMap((expected, index): Line[] => (expected === null ? [] : [[index, expected === hash ? lane : index]]));
    for (const [index, expected] of lanes.entries()) if (expected === hash) lanes[index] = null;

    const bottom = lanes.flatMap((expected, index): Line[] => (expected === null ? [] : [[index, index]]));
    parents.forEach((parent, order) => {
      if (order === 0) lanes[lane] = parent;
      const target = order === 0 ? lane : lanes.includes(parent) ? lanes.indexOf(parent) : takeLane(parent);
      bottom.push([lane, target]);
    });
    while (lanes.length > 0 && lanes.at(-1) === null) lanes.pop();
    return { lane, top, bottom };
  });
}

/** Com filtros que pulam commits, os pais podem não aparecer; fica só a linha do tempo. */
export function layoutTimeline(commits: HistoryCommit[]): GraphRow[] {
  return commits.map((_, index) => ({
    lane: 0,
    top: index === 0 ? [] : [[0, 0]],
    bottom: index === commits.length - 1 ? [] : [[0, 0]],
  }));
}

export const skipsCommits = ({ text, code, authors, types, path, merges }: HistoryFilters) =>
  text.trim() !== "" || code.trim() !== "" || authors.length > 0 || types.length > 0 || path.trim() !== "" || merges !== "all";

/* Pergunta ao Claude */

export type QuestionScope =
  | { type: "history"; filters: HistoryFilters; branch: string | null }
  | { type: "commit"; hash: string; title: string; path: string | null };

const refName = (ref: string, branch: string | null) => (ref === "HEAD" ? branch ?? "HEAD" : ref.replace(/^refs\/(heads|remotes|tags)\//, ""));

function describeFilters({ text, code, authors, types, since, until, path, ref, merges }: HistoryFilters, branch: string | null): string[] {
  return [
    ref === null ? "" : `branch ou tag ${refName(ref, branch)}`,
    text.trim() && `com "${text.trim()}" na mensagem, no autor ou no hash`,
    code.trim() && `que adicionam ou removem "${code.trim()}" no código`,
    authors.length > 0 ? `de ${authors.join(" ou ")}` : "",
    types.length > 0 ? `do tipo ${types.join(" ou ")}` : "",
    since === null ? "" : `desde ${since}`,
    until === null ? "" : `até ${until}`,
    path.trim() && `que mudam ${path.trim()}`,
    merges === "none" ? "sem merges" : merges === "only" ? "só merges" : "",
  ].filter(Boolean);
}

/** Só a referência: o Claude lê os commits pelo git, e assim a mensagem gasta menos tokens. */
export function buildQuestion(question: string, repository: string, scope: QuestionScope): string {
  const lines = [`Repositório: ${repository}`];
  if (scope.type === "commit") {
    lines.push(`Commit: ${scope.hash} (${scope.title})`);
    if (scope.path !== null) lines.push(`Arquivo: ${scope.path}`);
  } else {
    const filters = describeFilters(scope.filters, scope.branch);
    lines.push(`Commits: ${filters.length === 0 ? "todo o histórico, em todas as branches" : filters.join("; ")}`);
  }
  return `${question.trim()}\n\n${lines.join("\n")}\nConsulte o histórico pelo git, sem alterar nada, e cite o hash dos commits.`;
}
