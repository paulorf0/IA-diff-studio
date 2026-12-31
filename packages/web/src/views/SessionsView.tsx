import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { SearchHit, SessionInfo } from "@studio/server/protocol";
import type { Connection } from "../connection.ts";
import { Icon, type IconName } from "../Icon.tsx";
import { Resizer } from "../Resizer.tsx";
import { RemoveDialog, TagDialog } from "../SessionDialogs.tsx";
import {
  countSessions, describeTime, groupSessions, isStopped, isWorking, needsYou, statusLabels, useNow,
  type Order, type SessionGroup,
} from "../sessions.ts";
import { SessionDetail } from "./SessionDetail.tsx";
import { Menu, type MenuItem } from "./Menu.tsx";

const SEARCH_DELAY_MS = 200;

type Situation = "all" | "needs" | "working" | "stopped" | "archived";

const situations: { id: Situation; label: string; icon: IconName; has: (session: SessionInfo) => boolean }[] = [
  { id: "all", label: "Todas", icon: "comment", has: ({ archived }) => !archived },
  { id: "needs", label: "Precisam de você", icon: "shield", has: needsYou },
  { id: "working", label: "Trabalhando", icon: "clock", has: isWorking },
  { id: "stopped", label: "Paradas", icon: "pause", has: isStopped },
  { id: "archived", label: "Arquivadas", icon: "archive", has: ({ archived }) => archived },
];

const hitGroups: { title: string; field: SearchHit["field"] }[] = [
  { title: "No nome", field: "title" },
  { title: "Na branch", field: "branch" },
  { title: "Na conversa", field: "text" },
];

type Dialog = { type: "tag" | "remove"; ids: string[] };

type Props = {
  sessions: SessionInfo[] | null;
  connection: Connection;
  offline: boolean;
  /** Sessão sendo aberta. */
  opening: string | null;
  report: (request: Promise<unknown>) => void;
  onOpen: (id: string) => void;
  onCreate: () => void;
};

export function SessionsView({ sessions, connection, offline, opening, report, onOpen, onCreate }: Props) {
  const [situation, setSituation] = useState<Situation>("all");
  const [chosenRepo, setRepo] = useState<string | null>(null);
  const [chosenTag, setTag] = useState<string | null>(null);
  const [chosenAgent, setAgent] = useState<string | null>(null);
  const [order, setOrder] = useState<Order>("recent");
  const [query, setQuery] = useState("");
  const [alsoArchived, setAlsoArchived] = useState(false);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** `null` fora do modo de seleção. */
  const [marked, setMarked] = useState<ReadonlySet<string> | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const now = useNow();

  const searching = query.trim() !== "";
  const includeArchived = situation === "archived" || alsoArchived;
  useEffect(() => {
    if (!searching) return setHits(null);
    let active = true;
    const timer = setTimeout(() => {
      connection.request("sessions.search", { query, archived: true }).then((found) => active && setHits(found), () => {});
    }, SEARCH_DELAY_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [connection, query, searching]);

  if (!sessions) return <p className="empty">Carregando sessões…</p>;

  const hitOf = new Map(hits?.map((hit) => [hit.id, hit]));
  const isFound = ({ id }: SessionInfo) => !searching || !hits || hitOf.has(id);
  const inSituation = (session: SessionInfo, id: Situation) =>
    situations.find((item) => item.id === id)!.has(session) || (id === "all" && searching && alsoArchived);
  const inRepo = ({ root }: SessionInfo, repo: string | null) => repo === null || (root ?? "") === repo;
  const hasTag = (session: SessionInfo, tag: string | null) => tag === null || session.tag === tag;
  const isOf = (session: SessionInfo, agent: string | null) => agent === null || session.agent.id === agent;

  const repo = sessions.some((session) => inRepo(session, chosenRepo)) ? chosenRepo : null;
  const tag = sessions.some((session) => hasTag(session, chosenTag)) ? chosenTag : null;
  const agent = sessions.some((session) => isOf(session, chosenAgent)) ? chosenAgent : null;
  const agents = [...new Map(sessions.map((session) => [session.agent.id, session.agent.name]))];
  // O filtro escolhido fica na lateral mesmo vazio, para não valer sem aparecer.
  const repos = [...Map.groupBy(sessions.filter((item) => inSituation(item, "all") || (repo !== null && inRepo(item, repo))), ({ root }) => root ?? "")];
  const tags = [...new Set(sessions.filter((item) => inRepo(item, repo) || item.tag === tag).flatMap((item) => item.tag ?? []))];
  const filtered = sessions.filter((item) => inSituation(item, situation) && inRepo(item, repo) && hasTag(item, tag) && isOf(item, agent));
  /** Quantas sessões aparecem ao trocar um dos filtros, mantendo os outros. */
  const countWith = (change: { situation?: Situation; repo?: string | null; tag?: string | null; agent?: string | null }) => {
    const wanted = { situation, repo, tag, agent, ...change };
    return sessions.filter((item) => inSituation(item, wanted.situation) && inRepo(item, wanted.repo) && hasTag(item, wanted.tag) && isOf(item, wanted.agent) && isFound(item)).length;
  };

  const groups: SessionGroup[] = searching
    ? hitGroups.map(({ title, field }) => ({ title, sessions: filtered.filter(({ id }) => hitOf.get(id)?.field === field) })).filter((group) => group.sessions.length > 0)
    : groupSessions(filtered, order, now);
  const visible = groups.flatMap((group) => group.sessions);
  const selected = visible.find(({ id }) => id === selectedId) ?? visible[0];
  const markedSessions = marked ? sessions.filter(({ id }) => marked.has(id)) : [];

  const toggle = (id: string) => setMarked((all) => {
    const next = new Set(all);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  /** Mostra tudo do repositório: a situação e a etiqueta são escolhidas dentro dele. */
  const showRepo = (root: string | null) => {
    setRepo(root);
    setSituation("all");
    setTag(null);
    setMarked(null);
  };
  const countRepo = (root: string | null) => countWith({ situation: "all", repo: root, tag: null });

  const closeDialog = () => setDialog(null);
  const rename = (session: SessionInfo, title: string) => {
    setRenaming(null);
    if (title.trim() !== "" && title.trim() !== session.title) report(connection.request("sessions.rename", { session: session.id, title }));
  };
  const duplicate = (id: string) => report(connection.request("sessions.duplicate", { session: id }).then((copy) => setSelectedId(copy.session)));
  const archive = (ids: string[], archived: boolean) => {
    closeDialog();
    // A próxima da lista fica escolhida, para seguir arrumando.
    const next = visible.slice(visible.findIndex(({ id }) => id === selected?.id)).find(({ id }) => !ids.includes(id));
    report(connection.request("sessions.archive", { sessions: ids, archived }).then(() => {
      setMarked(null);
      if (next) setSelectedId(next.id);
    }));
  };
  const remove = (ids: string[]) => {
    closeDialog();
    report(connection.request("sessions.remove", { sessions: ids }).then(() => setMarked(null)));
  };
  const saveTag = (ids: string[], value: string | null) => {
    closeDialog();
    report(connection.request("sessions.tag", { sessions: ids, tag: value }).then(() => setMarked(null)));
  };
  const copyResume = (command: string) => void navigator.clipboard.writeText(command).catch(() => {});

  const openMenu = (event: MouseEvent, id: string) => {
    event.preventDefault();
    if (offline) return;
    setSelectedId(id);
    // Pelo teclado, o clique vem sem posição.
    const box = event.currentTarget.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    setMenu({ id, x: x || box.left, y: y || box.bottom });
  };
  const menuItems = ({ id, agent, archived, status, resumeCommand, canTag }: SessionInfo): MenuItem[] => [
    { icon: "comment", label: status === "idle" ? "Continuar" : "Abrir", onSelect: () => onOpen(id) },
    { icon: "terminal", label: "Copiar comando do terminal", onSelect: () => copyResume(resumeCommand) },
    "separator",
    { icon: "pencil", label: "Renomear", onSelect: () => setRenaming(id) },
    { icon: "tag", label: "Etiquetar", blocked: canTag ? undefined : `O ${agent.name} não guarda etiquetas`, onSelect: () => setDialog({ type: "tag", ids: [id] }) },
    { icon: "copy", label: "Duplicar", onSelect: () => duplicate(id) },
    "separator",
    { icon: "archive", label: archived ? "Desarquivar" : "Arquivar", onSelect: () => archive([id], !archived) },
    { icon: "trash", label: "Remover…", onSelect: () => setDialog({ type: "remove", ids: [id] }) },
  ];

  const filterButton = (key: string, icon: IconName, label: string, count: number, current: boolean, onSelect: () => void, title?: string) => (
    <button key={key} aria-current={current} title={title} onClick={onSelect}>
      <Icon name={icon} /><span>{label}</span>
      <small className={key === "needs" && count > 0 ? "badge" : undefined}>{count}</small>
    </button>
  );

  const renderEmpty = (): ReactNode => {
    if (sessions.length === 0) {
      return (
        <div className="empty-state">
          <Icon name="comment" size={24} /><h2>Nenhuma sessão ainda</h2>
          <p>As conversas com as IAs neste computador aparecem aqui, inclusive as abertas no terminal.</p>
          <button className="button primary" disabled={offline} onClick={onCreate}><Icon name="plus" />Nova sessão</button>
        </div>
      );
    }
    if (searching && !hits) return <p className="empty">Buscando…</p>;
    if (!searching) {
      return (
        <div className="empty-state">
          <Icon name={situation === "archived" ? "archive" : "comment"} size={24} />
          <h2>{situation === "archived" && repo === null && tag === null && agent === null ? "Nenhuma sessão arquivada" : "Nenhuma sessão com esses filtros"}</h2>
          <button className="button" onClick={() => {
            setAgent(null);
            showRepo(null);
          }}>Ver todas as sessões</button>
        </div>
      );
    }
    return (
      <div className="empty-state">
        <Icon name="comment" size={24} /><h2>Nada encontrado para “{query.trim()}”</h2>
        <p>A busca olhou o nome, a conversa e a branch de {countSessions(filtered.length)}.</p>
        {!includeArchived && <button className="button" onClick={() => setAlsoArchived(true)}>Buscar também nas arquivadas</button>}
      </div>
    );
  };

  const clearSearch = () => {
    setQuery("");
    setAlsoArchived(false);
    search.current?.focus();
  };

  const target = menu && sessions.find(({ id }) => id === menu.id);
  const markedIds = markedSessions.map(({ id }) => id);
  const untaggable = markedSessions.find(({ canTag }) => !canTag);
  const archiving = situation !== "archived";
  const archiveLabel = archiving ? "Arquivar" : "Desarquivar";

  return (
    <div className="sessions">
      <div className="session-side">
        <Resizer name="filters" label="Largura dos filtros" edge="right" />
        <section className="session-filters" aria-label="Filtrar sessões">
          <button className="button primary" disabled={offline} onClick={onCreate}><Icon name="plus" />Nova sessão</button>
          <h2>Situação</h2>
          {situations.map(({ id, label, icon }) =>
            filterButton(id, icon, label, countWith({ situation: id }), id === situation, () => {
              setSituation(id);
              setMarked(null);
            }))}
          {agents.length > 1 && <h2>Assistentes</h2>}
          {agents.length > 1 && agents.map(([id, name]) =>
            filterButton(`agent:${id}`, "terminal", name, countWith({ agent: id }), agent === id, () => setAgent(agent === id ? null : id)))}
          <h2>Repositórios</h2>
          {filterButton("", "folder", "Todos", countRepo(null), repo === null, () => showRepo(null))}
          {repos.map(([root, items]) => filterButton(`repo:${root}`, "folder", items[0]!.repo, countRepo(root), repo === root, () => showRepo(root), root))}
          {tags.length > 0 && <h2>Etiquetas</h2>}
          {tags.map((name) => filterButton(`tag:${name}`, "tag", name, countWith({ tag: name }), tag === name, () => setTag(tag === name ? null : name)))}
        </section>
      </div>

      <section className="session-main" aria-label="Sessões">
        {marked ? (
          <div className="session-bar">
            <b>{markedSessions.length} {markedSessions.length === 1 ? "selecionada" : "selecionadas"}</b><span className="space">de {visible.length}</span>
            <button className="button" disabled={offline || markedIds.length === 0 || untaggable !== undefined} title={untaggable && `O ${untaggable.agent.name} não guarda etiquetas`} onClick={() => setDialog({ type: "tag", ids: markedIds })}><Icon name="tag" />Etiquetar</button>
            <button className="button" disabled={offline || markedIds.length === 0} onClick={() => archive(markedIds, archiving)}><Icon name="archive" />{archiveLabel}</button>
            <button className="button" disabled={offline || markedIds.length === 0} onClick={() => setDialog({ type: "remove", ids: markedIds })}><Icon name="trash" />Remover</button>
            <button className="link" onClick={() => setMarked(null)}>Cancelar</button>
          </div>
        ) : (
          <div className="session-bar">
            <input
              ref={search} type="search" aria-label="Buscar sessões" placeholder="Buscar por nome, conversa ou branch" value={query} disabled={offline}
              onChange={(event) => setQuery(event.target.value)}
            />
            {searching ? <button className="button" onClick={clearSearch}>Limpar</button> : (
              <>
                <select aria-label="Ordem" value={order} onChange={(event) => setOrder(event.target.value as Order)}>
                  <option value="recent">Mais recentes</option>
                  <option value="repo">Por repositório</option>
                </select>
                <button className="button" disabled={visible.length === 0} onClick={() => setMarked(new Set())}>Selecionar</button>
              </>
            )}
          </div>
        )}
        <div className="session-list">
          {visible.length === 0 && renderEmpty()}
          {groups.map((group) => (
            <section key={group.title} aria-label={group.title}>
              <h2 className="session-group">{group.title} <span>{group.sessions.length}</span></h2>
              <ul>
                {group.sessions.map((session) => renaming === session.id ? (
                  <RenameRow key={session.id} session={session} onSave={(title) => rename(session, title)} onCancel={() => setRenaming(null)} />
                ) : (
                  <li key={session.id} data-selected={marked ? marked.has(session.id) : session.id === selected?.id} onContextMenu={(event) => openMenu(event, session.id)}>
                    {marked && <input type="checkbox" aria-label={`Selecionar ${session.title}`} checked={marked.has(session.id)} onChange={() => toggle(session.id)} />}
                    <button
                      className="session-row" data-needs={needsYou(session)} aria-current={session.id === selected?.id}
                      onClick={() => {
                        setSelectedId(session.id);
                        if (marked) toggle(session.id);
                      }}
                      onDoubleClick={() => !marked && !offline && onOpen(session.id)}
                    >
                      <SessionRow session={session} hit={searching ? hitOf.get(session.id) : undefined} time={describeTime(session.updatedAt, now)} />
                    </button>
                    <button className="icon-button" aria-label={`Mais ações de ${session.title}`} title="Mais ações" disabled={offline} onClick={(event) => openMenu(event, session.id)}>
                      <Icon name="dots" />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </section>

      {marked ? (
        <aside className="session-detail" aria-label="Sessões selecionadas">
          <Resizer name="detail" label="Largura dos detalhes" edge="left" />
          <header><h2>{countSessions(markedSessions.length)} {markedSessions.length === 1 ? "selecionada" : "selecionadas"}</h2></header>
          <ul className="session-last">
            {markedSessions.map(({ id, title, repo: name }) => (
              <li key={id}>
                <span>{title}</span><small>{name}</small>
                <button className="icon-button" aria-label={`Tirar ${title} da seleção`} title="Tirar da seleção" onClick={() => toggle(id)}><Icon name="close" /></button>
              </li>
            ))}
          </ul>
          {markedIds.length > 0 && (
            <footer>
              <button className="button large primary" disabled={offline} onClick={() => archive(markedIds, archiving)}>{archiveLabel} {countSessions(markedIds.length)}</button>
              <small>{archiving ? "Saem da lista, mas a conversa continua guardada em Arquivadas." : "Voltam para a lista de sessões."}</small>
              <button className="button large" disabled={offline} onClick={() => setDialog({ type: "remove", ids: markedIds })}>Remover {countSessions(markedIds.length)}…</button>
              <small>Apaga as conversas do computador. Não dá para desfazer. O código não muda.</small>
            </footer>
          )}
        </aside>
      ) : selected && (
        <SessionDetail
          key={selected.id} session={selected} connection={connection} offline={offline} opening={opening === selected.id} report={report}
          onOpen={() => onOpen(selected.id)}
          onRename={() => setRenaming(selected.id)}
          onDuplicate={() => duplicate(selected.id)}
          onArchive={() => archive([selected.id], !selected.archived)}
          onRemove={() => setDialog({ type: "remove", ids: [selected.id] })}
          onMenu={(event) => openMenu(event, selected.id)}
        />
      )}

      {menu && target && (
        <Menu
          label="Ações da sessão" x={menu.x} y={menu.y} items={menuItems(target)}
          onClose={() => setMenu(null)}
        />
      )}
      {dialog?.type === "remove" && (
        <RemoveDialog
          count={dialog.ids.length} canArchive={archiving}
          onArchive={() => archive(dialog.ids, true)} onRemove={() => remove(dialog.ids)} onClose={closeDialog}
        />
      )}
      {dialog?.type === "tag" && (
        <TagDialog
          count={dialog.ids.length} known={[...new Set(sessions.flatMap((session) => session.tag ?? []))]}
          current={dialog.ids.length === 1 ? sessions.find(({ id }) => id === dialog.ids[0])?.tag ?? null : null}
          onSave={(value) => saveTag(dialog.ids, value)} onClose={closeDialog}
        />
      )}
    </div>
  );
}

const Match = ({ before, match, after }: SearchHit) => <>{before}<mark>{match}</mark>{after}</>;

function SessionRow({ session, hit, time }: { session: SessionInfo; hit: SearchHit | undefined; time: string }) {
  const { title, agent, status, detail, repo, branch, tag, archived } = session;
  const { icon, label } = archived ? { icon: "archive" as const, label: "Arquivada" } : statusLabels[status];
  return (
    <>
      <span className="session-icon" role="img" aria-label={label} title={label}><Icon name={icon} /></span>
      <span className="session-text">
        <span>
          <b>{hit?.field === "title" ? <Match {...hit} /> : title}</b>
          {tag && <span className="tag"><Icon name="tag" size={12} />{tag}</span>}
        </span>
        <small>
          {(status === "approval" || status === "working") && <strong>{label}. </strong>}
          {hit?.field === "text" ? <>“<Match {...hit} />”</> : detail}
        </small>
      </span>
      <span className="session-place"><span>{repo}</span><small>{agent.name}{hit?.field === "branch" ? <>, <Match {...hit} /></> : branch && `, ${branch}`}</small></span>
      <small className="session-time">{time}</small>
    </>
  );
}

function RenameRow({ session, onSave, onCancel }: { session: SessionInfo; onSave: (title: string) => void; onCancel: () => void }) {
  const [title, setTitle] = useState(session.title);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current!.select(), []);
  return (
    <li data-selected="true">
      <form
        className="rename"
        onSubmit={(event) => {
          event.preventDefault();
          onSave(title);
        }}
        onKeyDown={(event) => event.key === "Escape" && onCancel()}
      >
        <Icon name={statusLabels[session.status].icon} />
        <input ref={input} aria-label="Nome da sessão" maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} />
        <button type="button" className="button" onClick={onCancel}>Cancelar</button>
        <button className="button primary" disabled={title.trim() === ""}>Salvar</button>
      </form>
    </li>
  );
}
