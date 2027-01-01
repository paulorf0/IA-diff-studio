import { lazy, Suspense, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { DiffTarget } from "@studio/plugin-api";
import type { AppState, Change, ChatState, Restored, SessionInfo } from "@studio/server/protocol";
import { ApprovalCard, showApproval } from "./ApprovalCard.tsx";
import { BranchDialog } from "./BranchDialog.tsx";
import { Chat, focusMessage } from "./Chat.tsx";
import { buildPrompt, useComments, type Comment } from "./comments.ts";
import { CommitDialog, type CommitRequest } from "./CommitDialog.tsx";
import type { Connection } from "./connection.ts";
import { isProjectFile } from "./groups.ts";
import { Icon, type IconName } from "./Icon.tsx";
import { ProjectBranch, ProjectSidebar } from "./ProjectSidebar.tsx";
import { rememberRecent } from "./recents.ts";
import { RepoPicker } from "./RepoPicker.tsx";
import { SessionSwitcher } from "./SessionSwitcher.tsx";
import { countSessions, isWorking, needsYou } from "./sessions.ts";
import { nameOf } from "./tree.ts";
import { HistoryView } from "./views/HistoryView.tsx";
import { SessionsView } from "./views/SessionsView.tsx";
import { TableView } from "./views/TableView.tsx";
import { TextView } from "./views/TextView.tsx";

const DiffView = lazy(() => import("./views/DiffView.tsx"));

/** Abas que não vêm de um plugin; os ids dos painéis sempre têm ponto. */
const SESSIONS = "sessoes";
const HISTORY = "historico";

const AGENT_KEY = "studio-agent";

const pluginOf = (id: string) => id.split(".")[0];

export function App({ connection }: { connection: Connection }) {
  const { status, app, chat, sessions } = useSyncExternalStore(connection.subscribe, connection.getSnapshot);
  /** Texto ainda não enviado de cada conversa. */
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  if (!app) {
    return (
      <p className="empty">
        {status === "closed"
          ? "Sem conexão. Rode o programa de novo no terminal e abra o endereço que ele mostrar."
          : "Conectando…"}
      </p>
    );
  }
  return (
    <Workspace
      key={app.repo.root} app={app} chat={chat} sessions={sessions} offline={status !== "open"} connection={connection}
      draft={(chat && drafts[chat.key]) ?? ""}
      onDraft={(text) => chat && setDrafts((all) => ({ ...all, [chat.key]: text }))}
      onRestored={({ chat: key, text }) => {
        // O que já estava escrito nessa conversa continua, depois da mensagem devolvida.
        if (text !== null) setDrafts((all) => ({ ...all, [key]: [text, all[key]].filter(Boolean).join("\n\n") }));
        requestAnimationFrame(focusMessage);
      }}
    />
  );
}

type WorkspaceProps = {
  app: AppState;
  chat: ChatState | null;
  sessions: SessionInfo[] | null;
  offline: boolean;
  connection: Connection;
  draft: string;
  onDraft: (text: string) => void;
  onRestored: (result: Restored) => void;
};

function Workspace({ app, chat, sessions, offline, connection, draft, onDraft, onRestored }: WorkspaceProps) {
  const [selected, setSelected] = useState<string | null>(null);
  const [chosenProject, setChosenProject] = useState<string | null>(null);
  const [filesOpen, setFilesOpen] = useState(true);
  const [chatOpen, setChatOpen] = useState(true);
  const [commentsOpen, setCommentsOpen] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  /** Sessão que recebeu comentários sem estar aberta. */
  const [sentTo, setSentTo] = useState<SessionInfo | null>(null);
  const [committing, setCommitting] = useState<CommitRequest | null>(null);
  /** Aviso do que acabou de ser feito. */
  const [done, setDone] = useState<ReactNode>(null);
  const [switchingBranch, setSwitchingBranch] = useState<{ project: string | null } | null>(null);
  /** Recusas que ainda dá para desfazer, da mais antiga para a mais nova. */
  const [discards, setDiscards] = useState<{ id: string; text: string; paths: string[] }[]>([]);
  const [discardShown, setDiscardShown] = useState(false);
  const { root, name, branch, projects } = app.repo;
  const project = projects.find(({ path }) => path === chosenProject);
  const gitProjects = projects.filter((entry) => entry.branch !== null);
  const currentBranch = project?.branch ?? branch;
  const branchLabel = currentBranch ?? (gitProjects.length === 1 ? "1 projeto" : `${gitProjects.length} projetos`);
  const branchIcon = currentBranch === null ? "folder" : "branch";
  const comments = useComments(root);
  useEffect(() => rememberRecent({ name, path: root }), [name, root]);
  // O servidor começa sempre com a mesma IA; se nada foi feito ainda, volta para a última usada aqui.
  useEffect(() => {
    const last = localStorage.getItem(AGENT_KEY)?.toLowerCase();
    if (!last || !chat || chat.items.length > 0 || chat.agent.id === last || !app.agents.some(({ id }) => id === last)) return;
    connection.request("chat.agent", { agent: last }).catch(() => {});
  }, []);
  useEffect(() => {
    if (chat) localStorage.setItem(AGENT_KEY, chat.agent.id);
  }, [chat?.agent.id]);

  const panels = [...app.panels].sort((a, b) => a.id.localeCompare(b.id));
  const panel = panels.find((item) => item.id === selected) ?? panels[0];
  const changesPanel = panels.find(({ view }) => view?.type === "diff");
  const workspaceDiff = changesPanel?.view?.type === "diff" ? changesPanel.view.diff : undefined;
  const commands = app.commands.filter((command) => panel && pluginOf(command.id) === pluginOf(panel.id));
  const problems = app.plugins.filter((plugin) => plugin.error);
  const approval = chat?.approvals[0];
  const inSessions = selected === SESSIONS;
  const inHistory = selected === HISTORY;
  const inPanel = !inSessions && !inHistory;
  const waiting = sessions?.filter(needsYou).length ?? 0;
  const working = sessions?.filter(isWorking).length ?? 0;
  const currentSession = sessions?.find(({ id }) => id === chat?.sessionId);
  const title = currentSession?.title ?? "Nova sessão";
  const agent = chat?.agent.name ?? "assistente";
  const historyKey = `studio-historico:${root}`;
  const openBranch = (path: string | null) => setSwitchingBranch({ project: path });
  const chooseProject = (path: string | null) => {
    setChosenProject(path);
    if (path !== null && gitProjects.some((entry) => entry.path === path)) localStorage.setItem(historyKey, path);
    if (path === null || (!inHistory && (!inPanel || panel?.view?.type !== "diff"))) setSelected(changesPanel?.id ?? null);
  };
  const showHistory = () => {
    if (!project && gitProjects.length > 0) {
      const saved = localStorage.getItem(historyKey);
      setChosenProject((gitProjects.find(({ path }) => path === saved) ?? gitProjects[0])?.path ?? null);
    }
    setSelected(HISTORY);
  };

  const report = (request: Promise<unknown>) => {
    setError(null);
    request.catch((reason: Error) => setError(reason.message));
  };
  const lastDiscard = discards.at(-1);
  const keepDiscard = (text: string, paths: string[]) => ({ id }: { id: string }) => {
    setDiscards((all) => [...all.slice(-19), { id, text, paths }]);
    setDiscardShown(true);
  };
  const discard = (target: DiffTarget, paths: string[]) => {
    const isOne = paths.length === 1;
    const what = isOne ? nameOf(paths[0]!) : `${paths.length} arquivos`;
    const text = target === "staged" ? `${what} fora do stage.` : `Mudanças de ${what} recusadas.`;
    return connection.request("git.discard", { root, target, paths }).then(keepDiscard(text, paths));
  };
  const discardChange = (target: DiffTarget, path: string, change: Change) =>
    report(connection.request("git.discardChange", { root, target, path, change }).then(keepDiscard(`Trecho de ${nameOf(path)} recusado.`, [path])));
  const undoDiscard = () => lastDiscard && report(connection.request("git.undoDiscard", { root, id: lastDiscard.id }).then(() => {
    setDiscards((all) => all.filter(({ id }) => id !== lastDiscard.id));
    setDiscardShown(discards.length > 1);
  }));
  const run = (id: string) => report(connection.request("command", { id, args: null }));
  const askAgent = () => {
    setChatOpen(true);
    requestAnimationFrame(focusMessage);
  };
  const showSession = () => {
    // O histórico também tem a conversa ao lado.
    setSelected((now) => (now === HISTORY ? now : null));
    askAgent();
  };
  const selectAgent = (id: string) => {
    report(connection.request("chat.agent", { agent: id }).then(showSession));
  };
  const sendToAgent = async (text: string, fresh = false) => {
    if (fresh) await connection.request("sessions.create", {});
    return connection.request("chat.send", { text });
  };
  const sendComments = async (list: Comment[], session?: SessionInfo) => {
    const target = session ?? currentSession;
    const text = buildPrompt(list, root, target?.root ?? root);
    if (session) await connection.request("chat.send", { text, session: session.id });
    else await sendToAgent(text);
    setSentTo(session && session.id !== chat?.sessionId ? session : null);
  };
  const openSession = (id: string) => {
    setSwitcherOpen(false);
    setSentTo(null);
    if (id === chat?.sessionId) return showSession();
    setOpening(id);
    report(connection.request("sessions.open", { session: id }).then(showSession).finally(() => setOpening(null)));
  };
  const createSession = () => {
    setSwitcherOpen(false);
    report(connection.request("sessions.create", {}).then(showSession));
  };
  const askAboutHistory = async (text: string, fresh: boolean) => {
    await sendToAgent(text, fresh);
    setChatOpen(true);
  };
  const showSessions = () => {
    setSwitcherOpen(false);
    setSelected(SESSIONS);
  };

  const card = chat && approval && (
    <ApprovalCard
      key={approval.id}
      approval={approval}
      agent={agent}
      total={chat.approvals.length}
      offline={offline}
      onAnswer={(allow) => report(connection.request("chat.answer", { approvalId: approval.id, allow }))}
    />
  );

  const renderPanel = (): ReactNode => {
    if (inSessions) {
      return (
        <SessionsView
          sessions={sessions} connection={connection} offline={offline} opening={opening} report={report}
          onOpen={openSession} onCreate={createSession}
        />
      );
    }
    if (inHistory) {
      return (
        <HistoryView
          repo={app.repo} project={project?.path ?? null} revision={changesPanel?.revision ?? 0}
          connection={connection} offline={offline} approval={card} onAsk={askAboutHistory}
        />
      );
    }
    if (!panel) return <div className="page"><p className="empty">Nenhum painel.</p>{card}</div>;
    const { view } = panel;
    if (view?.type === "diff") {
      return (
        <Suspense fallback={<p className="empty">Carregando editor…</p>}>
          <DiffView
            diff={view.diff}
            repo={app.repo}
            project={project}
            onOverview={() => chooseProject(null)}
            revision={panel.revision}
            connection={connection}
            offline={offline}
            filesOpen={filesOpen}
            onToggleFiles={() => setFilesOpen(!filesOpen)}
            comments={comments}
            commentsOpen={commentsOpen}
            onToggleComments={() => setCommentsOpen(!commentsOpen)}
            onSendComments={sendComments}
            sessions={sessions ?? []}
            currentSessionId={chat?.sessionId} recipient={title}
            commands={commands}
            onCommand={run}
            onAsk={askAgent}
            onOpenLine={(path, line) => report(connection.request("files.open", { root, path, line }))}
            onCommit={(request) => {
              setDone(null);
              setCommitting(request);
            }}
            onDiscard={discard}
            onDiscardChange={discardChange}
            onUndoDiscard={lastDiscard && (!project || lastDiscard.paths.every((path) => isProjectFile(path, project.path))) ? undoDiscard : null}
            report={report}
            approval={card}
          />
        </Suspense>
      );
    }
    return (
      <div className="page">
        <div className="panel-bar">
          <h2>{panel.title}</h2>
          {commands.map(({ id, title }) => <button key={id} className="button" onClick={() => run(id)}>{title}</button>)}
        </div>
        {!view ? <p className="empty">Carregando…</p>
          : view.type === "table" ? <TableView columns={view.columns} rows={view.rows} />
          : <TextView markdown={view.markdown} />}
        {card}
      </div>
    );
  };

  const panelTab = (item: (typeof panels)[number]) => (
    <button key={item.id} aria-current={inPanel && item.id === panel?.id} onClick={() => setSelected(item.id)}>{item.title}</button>
  );

  return (
    <div className="app">
      <header className="topbar">
        <button className="repo" title={`${root}\nClique para abrir outra pasta`} aria-haspopup="dialog" disabled={offline} onClick={() => setPickerOpen(true)}>
          <Icon name="folder" />{name}<Icon name="down" size={12} />
        </button>
        {pickerOpen && (
          <RepoPicker currentRoot={root} connection={connection} onClose={() => setPickerOpen(false)} />
        )}
        <button
          className="branch" title="Trocar ou criar branch" aria-haspopup="dialog" disabled={offline || (branch === null && gitProjects.length === 0)}
          onClick={() => openBranch(project?.branch ? project.path : null)}
        >
          <Icon name={branchIcon} />{branchLabel}<Icon name="down" size={12} />
        </button>
        <nav aria-label="Painéis">
          {panels.slice(0, 1).map(panelTab)}
          <button aria-current={inSessions} onClick={showSessions}>
            Sessões{waiting > 0 && <span className="badge" aria-label={`${waiting} esperando você`}>{waiting}</span>}
          </button>
          <button aria-current={inHistory} onClick={showHistory}>Histórico</button>
          {panels.slice(1).map(panelTab)}
        </nav>
        <button
          className="toggle"
          aria-pressed={inPanel && filesOpen}
          onClick={() => {
            setFilesOpen(!inPanel || !filesOpen);
            if (!inPanel) setSelected(null);
          }}
        >
          <Icon name="sidebar" />Arquivos
        </button>
        <button
          className="toggle"
          aria-pressed={inPanel && commentsOpen && comments.comments.length > 0}
          disabled={comments.comments.length === 0}
          title={comments.comments.length === 0 ? "Clique no número de uma linha para comentar" : undefined}
          onClick={() => {
            setCommentsOpen(!inPanel || !commentsOpen);
            if (!inPanel) setSelected(null);
          }}
        >
          <Icon name="comment" />Comentários <span className="count">{comments.comments.length}</span>
        </button>
        <select aria-label="Assistente" title="Assistente" value={chat?.agent.id} disabled={offline || !chat} onChange={({ target }) => selectAgent(target.value)}>
          {app.agents.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
        <button className="toggle" aria-pressed={!inSessions && chatOpen} onClick={() => (inSessions ? showSession() : setChatOpen(!chatOpen))}>
          <Icon name="terminal" />Chat
        </button>
      </header>
      {offline && (
        <p className="notice" role="alert">
          <Icon name="offline" />
          <span><b>Conexão perdida.</b> Tentando de novo a cada 2 segundos. O diff pode estar desatualizado; seus comentários continuam guardados.</span>
        </p>
      )}
      {error && (
        <p className="notice" role="alert">
          <Icon name="warning" /><span>{error}</span>
          <button className="icon-button" aria-label="Fechar aviso" onClick={() => setError(null)}><Icon name="close" /></button>
        </p>
      )}
      {sentTo && (
        <p className="notice sent" role="status">
          <Icon name="check" /><span>Enviado para <b>{sentTo.title}</b>.</span>
          <button className="button" disabled={offline} onClick={() => openSession(sentTo.id)}>Abrir sessão</button>
          <button className="icon-button" aria-label="Fechar aviso" onClick={() => setSentTo(null)}><Icon name="close" /></button>
        </p>
      )}
      {discardShown && lastDiscard && (
        <p className="notice sent" role="status">
          <Icon name="undo" /><span>{lastDiscard.text}</span>
          <button className="button" disabled={offline} onClick={undoDiscard}>Desfazer</button>
          <button className="icon-button" aria-label="Fechar aviso" onClick={() => setDiscardShown(false)}><Icon name="close" /></button>
        </p>
      )}
      {done && (
        <p className="notice sent" role="status">
          <Icon name="check" /><span>{done}</span>
          <button className="icon-button" aria-label="Fechar aviso" onClick={() => setDone(null)}><Icon name="close" /></button>
        </p>
      )}
      {problems.map((plugin) => (
        <p key={plugin.id} className="notice" role="alert">
          <Icon name="warning" /><span><b>Plugin {plugin.name}:</b> {plugin.error}</span>
        </p>
      ))}
      <main>
        {projects.length > 0 && (
          <ProjectSidebar
            repo={app.repo} diff={workspaceDiff} selected={project?.path ?? null}
            offline={offline} onSelect={chooseProject} onBranch={openBranch}
          />
        )}
        <div className="workspace-content">
          {projects.length > 0 && (inHistory || (inPanel && panel?.view?.type === "diff")) && (
            <div className="workspace-heading">
              <div>
                <h2>{project ? nameOf(project.path) : "Visão geral"}</h2>
                {project && project.path.includes("/") && <small title={project.path}>{project.path}</small>}
              </div>
              {project && <ProjectBranch project={project} offline={offline} onBranch={openBranch} />}
            </div>
          )}
          <div className="panel">{renderPanel()}</div>
        </div>
        {chat && chatOpen && !inSessions && (
          <Chat
            chat={chat} title={title} draft={draft} offline={offline} connection={connection} onDraft={onDraft} onRestored={onRestored}
            onSwitch={() => setSwitcherOpen(true)} onCreate={createSession} onClose={() => setChatOpen(false)}
          />
        )}
      </main>
      {committing && panel && (
        <CommitDialog
          request={committing} repo={app.repo} revision={panel.revision} connection={connection} offline={offline} agent={agent} onSend={sendToAgent} sessionTitle={title}
          onClose={() => setCommitting(null)}
          onSent={() => {
            setCommitting(null);
            askAgent();
          }}
          onCommitted={(repository, commitTitle) => {
            setCommitting(null);
            setDone(<>Commit criado em <b>{repository}</b>: {commitTitle}</>);
          }}
        />
      )}
      {switchingBranch && (
        <BranchDialog
          repo={app.repo} targetProject={switchingBranch.project} revision={changesPanel?.revision ?? 0}
          connection={connection} offline={offline} working={working > 0}
          onClose={() => setSwitchingBranch(null)}
          onSwitched={(repository, name) => {
            setSwitchingBranch(null);
            setDone(<><b>{repository}</b> agora está na branch <b>{name}</b>.</>);
          }}
        />
      )}
      {switcherOpen && (
        <SessionSwitcher
          title="Trocar de sessão" sessions={sessions ?? []} currentId={chat?.sessionId}
          onChoose={({ id }) => openSession(id)} onClose={() => setSwitcherOpen(false)}
          footer={
            <>
              <button className="link" onClick={createSession}>Nova sessão</button>
              <button className="link" onClick={showSessions}>Todas as sessões</button>
            </>
          }
        />
      )}
      <footer className="statusbar">
        <span><Icon name={branchIcon} size={14} />{branchLabel}</span>
        <span className="space" />
        {!offline && waiting > 0 && (inSessions || !approval) && (
          <button onClick={showSessions}>{waiting === 1 ? "1 sessão precisa" : `${waiting} sessões precisam`} de você</button>
        )}
        {!offline && working > (chat?.running && !approval ? 1 : 0) && <span><Icon name="clock" size={14} />{countSessions(working)} trabalhando</span>}
        {chat && <AgentStatus chat={chat} offline={offline} canAnswer={!inSessions} />}
      </footer>
    </div>
  );
}

function describeStatus({ agent: { name }, running, queue, items }: ChatState, offline: boolean): [IconName, string] {
  if (offline) return ["offline", `${name} indisponível`];
  if (running) return ["clock", `${name} trabalhando${queue.length > 0 ? `, ${queue.length} na fila` : ""}`];
  if (items.at(-1)?.type === "login") return ["warning", `${name} sem login`];
  return ["check", `${name} pronto`];
}

function AgentStatus({ chat, offline, canAnswer }: { chat: ChatState; offline: boolean; canAnswer: boolean }) {
  if (!offline && canAnswer && chat.approvals.length > 0) {
    return <button className="waiting" onClick={showApproval}><Icon name="shield" size={14} />{chat.agent.name} aguarda sua aprovação</button>;
  }
  const [icon, text] = describeStatus(chat, offline);
  return <span role="status"><Icon name={icon} size={14} />{text}</span>;
}
