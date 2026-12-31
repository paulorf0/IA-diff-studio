import { useMemo, useState, type ReactNode } from "react";
import type { Diff, FileVersions } from "@studio/plugin-api";
import type { AppState, SessionInfo } from "@studio/server/protocol";
import type { Comment, useComments } from "../comments.ts";
import type { Connection } from "../connection.ts";
import type { LineSelection } from "../editor.ts";
import { Icon, type IconName } from "../Icon.tsx";
import { Resizer } from "../Resizer.tsx";
import { nameOf } from "../tree.ts";
import { useLoaded } from "../useLoaded.ts";
import { CodeEditor } from "./CodeEditor.tsx";
import { CommentBox } from "./CommentBox.tsx";
import { CommentList } from "./CommentList.tsx";
import DiffEditor from "./DiffEditor.tsx";
import { Counts, FileList } from "./FileList.tsx";
import { FileTree } from "./FileTree.tsx";

type Target = Diff["target"];

const versionLabels: Record<Target, [before: string, after: string]> = {
  working: ["último commit", "arquivo atual"],
  staged: ["último commit", "stage"],
  unstaged: ["stage", "arquivo atual"],
};

const emptyLabels: Record<Target, [title: string, text: string]> = {
  working: ["Nenhuma mudança para revisar", "Tudo já está no último commit. Quando um arquivo mudar, ele aparece aqui sozinho."],
  staged: ["Nada no stage", "Quando você usar git add em um arquivo, ele aparece aqui sozinho."],
  unstaged: ["Nada fora do stage", "Quando um arquivo mudar, ele aparece aqui sozinho."],
};

const omittedLabels: Record<NonNullable<FileVersions["omitted"]>, [icon: IconName, title: string, text: string]> = {
  binary: ["file", "Arquivo binário: sem visualização", "Só arquivos de texto podem ser mostrados."],
  "too-large": ["warning", "Arquivo grande demais: sem visualização", "O limite é 2 MB. Ele continua na lista e você pode falar dele no chat."],
  submodule: ["folder", "Submódulo git: sem visualização", "Abra o repositório do submódulo para ver o que mudou nele."],
};

function EmptyState({ icon, title, text, children }: { icon: IconName; title: string; text: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <Icon name={icon} size={24} />
      <h2>{title}</h2>
      <p>{text}</p>
      {children}
    </div>
  );
}

/** `code` mostra o arquivo atual inteiro, tenha ele mudanças ou não. */
type Mode = "diff" | "code";
type Tab = { path: string; mode: Mode };

type TabsProps = { tabs: Tab[]; current: Tab; onSelect: (path: string) => void; onClose: (path: string) => void };

function Tabs({ tabs, current, onSelect, onClose }: TabsProps) {
  return (
    <div className="tabs" role="group" aria-label="Arquivos abertos">
      {tabs.map((tab) => (
        <div key={tab.path} className="tab" data-selected={tab === current}>
          <button aria-current={tab === current} title={tab.path} onClick={() => onSelect(tab.path)}>{nameOf(tab.path)}</button>
          {(tabs.length > 1 || tab.mode === "code") && (
            <button className="close" aria-label={`Fechar ${tab.path}`} title="Fechar" onClick={() => onClose(tab.path)}><Icon name="close" /></button>
          )}
        </div>
      ))}
    </div>
  );
}

/** O comentário fala do arquivo como está em disco, que é o que o modo `code` mostra. */
const isAboutCurrentFile = ({ target, lines }: Comment) => target !== "staged" && lines.side === "modified";

type Props = {
  diff: Diff;
  repo: AppState["repo"];
  revision: number;
  connection: Connection;
  offline: boolean;
  comments: ReturnType<typeof useComments>;
  commentsOpen: boolean;
  onToggleComments: () => void;
  onSendComments: (comments: Comment[], session?: SessionInfo) => Promise<void>;
  sessions: SessionInfo[];
  currentSessionId: string | undefined;
  commands: AppState["commands"];
  onCommand: (id: string) => void;
  onAskClaude: () => void;
  /** Pedido de aprovação aberto; ocupa o lugar da lista de comentários. */
  approval: ReactNode;
};

export default function DiffView(props: Props) {
  const { diff, revision, connection, offline, commands, onCommand, approval } = props;
  const { comments, save, remove } = props.comments;
  const [selected, setSelected] = useState<string | null>(null);
  const [openTabs, setOpenTabs] = useState<Tab[]>([]);
  const [draft, setDraft] = useState<Comment | null>(null);
  const [side, setSide] = useState<"changes" | "files">("changes");
  /** A lista de todos os arquivos só é pedida depois de aberta pela primeira vez. */
  const [filesVisited, setFilesVisited] = useState(false);

  const find = (path: string | undefined) => diff.files.find((item) => item.path === path);
  const available = openTabs.filter(({ path, mode }) => mode === "code" || find(path));
  const first = diff.files[0];
  const current = available.find(({ path }) => path === selected) ?? available[0] ?? (first && { path: first.path, mode: "diff" as const });
  const tabs = current && !available.includes(current) ? [...available, current] : available;
  const currentPath = current?.path;
  const isCode = current?.mode === "code";
  const file = find(currentPath);

  const versions = useLoaded(
    current && !isCode ? `${diff.target}:${current.path}` : null, revision,
    () => connection.request("git.file", { target: diff.target, path: current!.path }),
  );
  const code = useLoaded(
    current && isCode ? current.path : null, revision,
    () => connection.request("files.read", { path: current!.path }),
  );

  const open = (path: string, mode: Mode) => {
    const isOpen = openTabs.some((tab) => tab.path === path);
    setOpenTabs(isOpen ? openTabs.map((tab) => (tab.path === path ? { path, mode } : tab)) : [...openTabs, { path, mode }]);
    setSelected(path);
  };
  const close = (path: string) => {
    const index = tabs.findIndex((tab) => tab.path === path);
    const rest = tabs.filter((tab) => tab.path !== path);
    setOpenTabs(rest);
    if (path === currentPath) setSelected((rest[index] ?? rest[index - 1])?.path ?? null);
  };
  const showSide = (next: typeof side) => {
    setSide(next);
    if (next === "files") setFilesVisited(true);
  };

  const marks = useMemo(
    () => comments.filter((comment) => comment.path === currentPath && (isCode ? isAboutCurrentFile(comment) : comment.target === diff.target)),
    [comments, diff.target, currentPath, isCode],
  );

  const isFilter = (id: string) => id.slice(id.indexOf(".") + 1) in versionLabels;
  const filters = commands.filter(({ id }) => isFilter(id))
    .map((command) => ({ command, target: command.id.slice(command.id.indexOf(".") + 1) }));
  const otherCommands = commands.filter(({ id }) => !isFilter(id));

  const startComment = (target: Target, path: string, lines: LineSelection) =>
    setDraft({ id: crypto.randomUUID(), target, path, lines, text: "" });
  const box = draft && (
    <CommentBox
      key={draft.id}
      draft={draft}
      onSave={(comment) => {
        save(comment);
        setDraft(null);
      }}
      onClose={() => setDraft(null)}
    />
  );
  // Um comentário pode ser de um arquivo que já saiu do diff ou de outro filtro; ainda assim dá para editar.
  const isReady = isCode ? code && "value" in code && code.value.type === "text"
    : versions && "value" in versions && !versions.value.omitted;
  const isLoading = isCode ? !code : !versions;
  const isDraftHere = draft?.path === currentPath && (isCode ? draft && isAboutCurrentFile(draft) : draft?.target === diff.target);
  const isDraftLost = draft && (draft.path === currentPath ? !isDraftHere || (!isLoading && !isReady)
    : !find(draft.path) && !tabs.some(({ path }) => path === draft.path));
  const inset = draft && isDraftHere ? { lines: draft.lines, content: box } : null;

  const editComment = (comment: Comment) => {
    const { path, target } = comment;
    const isShown = path === currentPath && isCode && isAboutCurrentFile(comment);
    if (!isShown) {
      if (find(path) && (target === diff.target || !isAboutCurrentFile(comment))) open(path, "diff");
      else if (isAboutCurrentFile(comment)) open(path, "code");
    }
    setDraft(comment);
  };

  const renderContent = () => {
    if (!current) {
      const [title, text] = emptyLabels[diff.target];
      return (
        <EmptyState icon="check" title={title} text={text}>
          <button className="button primary" onClick={props.onAskClaude}>Pedir uma mudança ao Claude</button>
        </EmptyState>
      );
    }
    const loaded = isCode ? code : versions;
    if (!loaded) return <p className="empty">Carregando…</p>;
    if ("error" in loaded) return <EmptyState icon="warning" title="Não foi possível abrir o arquivo" text={loaded.error} />;
    const { value } = loaded;
    const omitted = "type" in value ? (value.type === "omitted" ? value.reason : null) : value.omitted;
    if (omitted) {
      const [icon, title, text] = omittedLabels[omitted];
      return <EmptyState icon={icon} title={title} text={text} />;
    }
    if ("type" in value) {
      return value.type === "text" && (
        <CodeEditor
          path={current.path} text={value.text} marks={marks} inset={inset}
          onSelectLines={(lines) => startComment("working", current.path, lines)}
        />
      );
    }
    const [before, after] = versionLabels[diff.target];
    return (
      <>
        <div className="versions"><span>Antes: {before}</span><span>Depois: {after}</span></div>
        <DiffEditor
          path={current.path}
          original={value.original ?? ""}
          modified={value.modified ?? ""}
          marks={marks}
          inset={inset}
          onSelectLines={(lines) => startComment(diff.target, current.path, lines)}
        />
      </>
    );
  };
  const createGit = (path: string) => connection.request("project.create", { root: props.repo.root, path });

  return (
    <div className="diff">
      <aside className="side" aria-label="Arquivos">
        <Resizer name="files" label="Largura da lista de arquivos" edge="right" />
        <div className="side-tabs">
          <button aria-current={side === "changes"} onClick={() => showSide("changes")}>
            Mudanças{diff.files.length > 0 && <span className="count">{diff.files.length}</span>}
          </button>
          <button aria-current={side === "files"} onClick={() => showSide("files")}>Arquivos</button>
        </div>
        <div className="side-body" hidden={side !== "changes"}>
          <FileList
            diff={diff}
            repo={props.repo}
            selected={file}
            comments={comments}
            filters={filters}
            offline={offline}
            onFilter={onCommand}
            onSelect={(path) => open(path, "diff")}
            onDiscard={(path) => connection.request("git.discard", { root: props.repo.root, target: diff.target, path })}
            onCreateGit={createGit}
          />
        </div>
        {filesVisited && (
          <div className="side-body" hidden={side !== "files"}>
            <FileTree
              active={side === "files"}
              repo={props.repo}
              revision={revision}
              connection={connection}
              offline={offline}
              changes={diff.files}
              selected={currentPath}
              onSelect={(path) => open(path, "code")}
              onCreateGit={createGit}
            />
          </div>
        )}
      </aside>
      <section className="file">
        {current && <Tabs tabs={tabs} current={current} onSelect={setSelected} onClose={close} />}
        {current && (
          <div className="file-bar">
            <h2 className="path-name">
              {!isCode && file?.oldPath && `${file.oldPath} → `}{current.path.slice(0, current.path.lastIndexOf("/") + 1)}
              <b>{nameOf(current.path)}</b>
            </h2>
            {file && <Counts additions={file.additions} deletions={file.deletions} />}
            <span className="space" />
            {otherCommands.map(({ id, title }) => <button key={id} className="button" onClick={() => onCommand(id)}>{title}</button>)}
            {file && file.status !== "deleted" && (
              <div className="segmented" role="group" aria-label="Modo de visualização">
                <button aria-pressed={!isCode} onClick={() => open(file.path, "diff")}>Diff</button>
                <button aria-pressed={isCode} onClick={() => open(file.path, "code")}>Código</button>
              </div>
            )}
          </div>
        )}
        {isDraftLost && box}
        {renderContent()}
        {approval || (
          <CommentList
            comments={comments}
            sessions={props.sessions}
            currentId={props.currentSessionId}
            offline={offline}
            open={props.commentsOpen}
            onToggle={props.onToggleComments}
            onSend={props.onSendComments}
            onEdit={editComment}
            onRemove={(ids) => {
              remove(ids);
              if (draft && ids.includes(draft.id)) setDraft(null);
            }}
          />
        )}
      </section>
    </div>
  );
}
