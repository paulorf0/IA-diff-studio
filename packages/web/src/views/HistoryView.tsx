import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import type { AppState, HistoryFilters as Filters } from "@studio/server/protocol";
import { fullPath } from "../CommitDialog.tsx";
import type { Connection } from "../connection.ts";
import { buildQuestion, countCommits, countFilters, noFilters, skipsCommits, type HistoryPage } from "../history.ts";
import { Icon } from "../Icon.tsx";
import { Resizer } from "../Resizer.tsx";
import { normalize, useNow } from "../sessions.ts";
import { useLoaded } from "../useLoaded.ts";
import { CommitDetail } from "./CommitDetail.tsx";
import { CommitList } from "./CommitList.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { HistoryAsk } from "./HistoryAsk.tsx";
import { HistoryChart } from "./HistoryChart.tsx";
import { HistoryFilters } from "./HistoryFilters.tsx";
import { HistorySync } from "./HistorySync.tsx";

const CommitFile = lazy(() => import("./CommitFile.tsx"));

const PAGE_SIZE = 200;
const TYPING_DELAY_MS = 350;

type Props = {
  repo: AppState["repo"];
  /** Muda quando algo muda nos repositórios. */
  revision: number;
  connection: Connection;
  offline: boolean;
  /** Pedido de aprovação do Claude, se houver. */
  approval: ReactNode;
  onAsk: (text: string, fresh: boolean) => Promise<unknown>;
};

/** Escolhe o projeto, em uma pasta com vários, e mostra o histórico dele. */
export function HistoryView(props: Props) {
  const { root, projects } = props.repo;
  const key = `studio-historico:${root}`;
  const [chosen, setChosen] = useState(() => localStorage.getItem(key));
  const [query, setQuery] = useState("");
  const withGit = projects.filter(({ branch }) => branch !== null);
  const project = (withGit.find(({ path }) => path === chosen) ?? withGit[0])?.path ?? null;
  if (projects.length > 0 && project === null) {
    return <EmptyState icon="branch" title="Nenhum projeto com git" text="O histórico aparece quando um dos projetos da pasta tiver git." />;
  }
  const wanted = normalize(query.trim());
  const found = withGit.filter(({ path }) => normalize(path).includes(wanted));
  const choose = (path: string) => {
    localStorage.setItem(key, path);
    setChosen(path);
  };
  return (
    <ProjectHistory key={project} {...props} project={project}>
      {withGit.length > 0 && <h2>Projeto</h2>}
      {(withGit.length > 1 || query !== "") && (
        <input
          type="search" className="project-filter" aria-label="Pesquisar projetos" placeholder="Pesquisar projetos"
          value={query} onChange={(event) => setQuery(event.target.value)}
        />
      )}
      {withGit.length > 0 && found.length === 0 && <p className="nothing">Nenhum projeto encontrado.</p>}
      {found.map(({ path, branch }) => (
        <button key={path} aria-current={path === project} title={path} onClick={() => choose(path)}>
          <Icon name="folder" /><span>{path}</span><small>{branch}</small>
        </button>
      ))}
    </ProjectHistory>
  );
}

function ProjectHistory({ repo, project, revision, connection, offline, approval, onAsk, children }: Props & { project: string | null; children: ReactNode }) {
  const [filters, setFilters] = useState(noFilters);
  /** Os filtros digitados só valem depois de uma pausa. */
  const [applied, setApplied] = useState(filters);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchIn, setSearchIn] = useState<"text" | "code">("text");
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [chosen, setChosen] = useState<string | null>(null);
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [scope, setScope] = useState<"history" | "commit">("history");
  const now = useNow();

  useEffect(() => {
    const isTyping = filters.text !== applied.text || filters.code !== applied.code || filters.path !== applied.path;
    const timer = setTimeout(() => setApplied(filters), isTyping ? TYPING_DELAY_MS : 0);
    return () => clearTimeout(timer);
  }, [filters]);

  useEffect(() => {
    if (offline) return;
    let active = true;
    setLoading(true);
    connection.request("history.list", { project, filters: applied, limit }).then(
      (value) => active && (setPage(value), setError(null)),
      (reason: Error) => active && setError(reason.message),
    ).finally(() => active && setLoading(false));
    return () => void (active = false);
  }, [connection, project, applied, limit, revision, offline]);

  const hash = chosen ?? page?.commits[0]?.hash;
  const detail = useLoaded(hash ?? "", 0, async () => (hash ? connection.request("history.commit", { project, hash }) : null));
  const commit = detail && "value" in detail ? detail.value : null;

  const change = (next: Partial<Filters>) => {
    setFilters((all) => ({ ...all, ...next }));
    setLimit(PAGE_SIZE);
    setChosen(null);
    setOpenPath(null);
    setScope("history");
  };
  const select = (next: string) => {
    setChosen(next);
    setOpenPath(null);
    setScope("commit");
  };
  const loadFiles = async () => {
    const files = await connection.request("files.list", {});
    return project === null ? files : files.filter((file) => file.startsWith(`${project}/`)).map((file) => file.slice(project.length + 1));
  };
  const ask = (question: string, fresh: boolean) => onAsk(buildQuestion(question, fullPath(repo.root, project), scope === "commit" && hash
    ? { type: "commit", hash, title: commit?.title ?? "", path: openPath }
    : { type: "history", filters, branch: page?.branch ?? null }), fresh);

  const active = countFilters(filters);
  const isFiltered = active > 0 || filters.text.trim() !== "" || filters.code.trim() !== "";
  const isPending = loading || filters !== applied;

  const renderList = (): ReactNode => {
    if (error) return <EmptyState icon="warning" title="Não foi possível ler o histórico" text={error} />;
    if (!page) return <p className="empty">Carregando histórico…</p>;
    if (page.commits.length === 0) {
      return isFiltered ? (
        <EmptyState icon="clock" title={isPending ? "Procurando…" : "Nenhum commit com esses filtros"} text="">
          <button className="button" onClick={() => change(noFilters)}>Ver todo o histórico</button>
        </EmptyState>
      ) : <EmptyState icon="clock" title="Nenhum commit ainda" text="Os commits deste projeto aparecem aqui." />;
    }
    return (
      <>
        <CommitList commits={page.commits} filtered={skipsCommits(applied)} branch={page.branch} selected={hash} now={now} onSelect={select} />
        {page.total > page.commits.length && (
          <button className="button history-more" disabled={offline || isPending} onClick={() => setLimit(limit + PAGE_SIZE)}>
            {isPending ? "Carregando…" : `Mostrar mais (${countCommits(page.total - page.commits.length)})`}
          </button>
        )}
      </>
    );
  };

  return (
    <div className="history">
      {filtersOpen && (
        <div className="session-side">
          <Resizer name="filters" label="Largura dos filtros" edge="right" />
          <section className="session-filters" aria-label="Filtrar commits">
            {children}
            <HistoryFilters filters={filters} page={page} now={now} onChange={change} loadFiles={loadFiles} />
          </section>
        </div>
      )}
      <div className="history-work">
        <section className="session-main" aria-label="Commits">
          {openPath !== null && hash ? (
            <Suspense fallback={<p className="empty">Carregando editor…</p>}>
              <CommitFile
                project={project} hash={hash} path={openPath} files={commit?.files ?? []} connection={connection}
                onOpen={setOpenPath} onClose={() => setOpenPath(null)}
              />
            </Suspense>
          ) : (
            <>
              <HistorySync root={repo.root} project={project} revision={revision} connection={connection} offline={offline} />
              <div className="session-bar">
                <button className="button" aria-pressed={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
                  <Icon name="sidebar" />Filtros{active > 0 && <span className="badge">{active}</span>}
                </button>
                <input
                  type="search" aria-label="Pesquisar commits" value={filters[searchIn]} disabled={offline}
                  placeholder={searchIn === "text" ? "Pesquisar por mensagem, autor ou hash" : "Trecho de código adicionado ou removido"}
                  onChange={(event) => change({ [searchIn]: event.target.value })}
                />
                <select
                  aria-label="Onde pesquisar" value={searchIn}
                  onChange={(event) => {
                    const next = event.target.value as typeof searchIn;
                    setSearchIn(next);
                    change({ text: "", code: "", [next]: filters[searchIn] });
                  }}
                >
                  <option value="text">Na mensagem</option>
                  <option value="code">No código</option>
                </select>
              </div>
              {page && (
                <HistoryChart days={page.days} since={filters.since} until={filters.until} now={now} onPeriod={(since, until) => change({ since, until })} />
              )}
              <p className="history-total" role="status">
                {isPending ? "Procurando…" : page && !error && countCommits(page.total)}
                {page?.capped && " entre os 50 mil mais recentes; os mais antigos ficam de fora"}
              </p>
              <div className="history-list" aria-busy={isPending}>{renderList()}</div>
            </>
          )}
          {approval}
          <HistoryAsk scope={scope} hash={hash} filtered={isFiltered} offline={offline} onScope={setScope} onAsk={ask} />
        </section>
        {hash && (
          <CommitDetail
            key={hash} loaded={commit ? { value: commit } : detail && "error" in detail ? detail : null} branch={page?.branch ?? null}
            openPath={openPath} onOpenFile={setOpenPath} onSelect={select}
          />
        )}
      </div>
    </div>
  );
}
