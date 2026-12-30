import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Diff, DiffFile, FileVersions } from "@studio/plugin-api";
import type { AppState, SessionInfo } from "@studio/server/protocol";
import type { Comment, useComments } from "../comments.ts";
import type { Connection } from "../connection.ts";
import { Icon, type IconName } from "../Icon.tsx";
import { CommentBox } from "./CommentBox.tsx";
import { CommentList } from "./CommentList.tsx";
import DiffEditor, { type LineSelection } from "./DiffEditor.tsx";
import { Counts, FileList } from "./FileList.tsx";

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
  binary: ["file", "Arquivo binário: sem visualização", "O diff mostra só arquivos de texto."],
  "too-large": ["warning", "Arquivo grande demais: sem visualização", "O limite é 2 MB. Ele continua na lista e você pode falar dele no chat."],
  submodule: ["folder", "Submódulo git: sem visualização", "Abra o repositório do submódulo para ver o que mudou nele."],
};

type Loaded = { key: string; path: string; versions: FileVersions } | { key: string; path: string; error: string };

function useFile(connection: Connection, target: Target, path: string | undefined, revision: number) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const key = `${target}:${path}`;
  useEffect(() => {
    if (path === undefined) return;
    let current = true;
    connection.request("git.file", { target, path }).then(
      (versions) => current && setLoaded({ key, path, versions }),
      (error: Error) => current && setLoaded({ key, path, error: error.message }),
    );
    return () => void (current = false);
  }, [connection, target, path, key, revision]);
  return loaded?.key === key ? loaded : null;
}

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

type TabsProps = { files: DiffFile[]; current: DiffFile; onSelect: (path: string) => void; onClose: (path: string) => void };

function Tabs({ files, current, onSelect, onClose }: TabsProps) {
  return (
    <div className="tabs" role="group" aria-label="Arquivos abertos">
      {files.map((file) => {
        const name = file.path.split("/").at(-1);
        return (
          <div key={file.path} className="tab" data-selected={file === current}>
            <button aria-current={file === current} title={file.path} onClick={() => onSelect(file.path)}>{name}</button>
            {files.length > 1 && (
              <button className="close" aria-label={`Fechar ${file.path}`} title="Fechar" onClick={() => onClose(file.path)}><Icon name="close" /></button>
            )}
          </div>
        );
      })}
    </div>
  );
}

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
  const [openPaths, setOpenPaths] = useState<string[]>([]);
  const [draft, setDraft] = useState<Comment | null>(null);

  const find = (path: string | null) => diff.files.find((item) => item.path === path);
  const openFiles = openPaths.flatMap((path) => find(path) ?? []);
  const file = find(selected) ?? openFiles[0] ?? diff.files[0];
  const tabs = file && !openFiles.includes(file) ? [...openFiles, file] : openFiles;
  const loaded = useFile(connection, diff.target, file?.path, revision);

  const open = (path: string) => {
    setOpenPaths([...new Set([...openPaths, path])]);
    setSelected(path);
  };
  const close = (path: string) => {
    const index = tabs.findIndex((item) => item.path === path);
    const rest = tabs.filter((item) => item.path !== path);
    setOpenPaths(rest.map((item) => item.path));
    if (path === file?.path) setSelected((rest[index] ?? rest[index - 1])?.path ?? null);
  };

  const filePath = file?.path;
  const marks = useMemo(
    () => comments.filter(({ target, path }) => target === diff.target && path === filePath),
    [comments, diff.target, filePath],
  );

  const isFilter = (id: string) => id.slice(id.indexOf(".") + 1) in versionLabels;
  const filters = commands.filter(({ id }) => isFilter(id))
    .map((command) => ({ command, target: command.id.slice(command.id.indexOf(".") + 1) }));
  const otherCommands = commands.filter(({ id }) => !isFilter(id));

  const startComment = (path: string, lines: LineSelection) =>
    setDraft({ id: crypto.randomUUID(), target: diff.target, path, lines, text: "" });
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
  const versions = loaded && "versions" in loaded && !loaded.versions.omitted ? loaded.versions : null;
  // Um comentário pode ser de um arquivo que já saiu do diff ou de outro filtro; ainda assim dá para editar.
  const isDraftHere = draft?.path === file?.path && draft?.target === diff.target;
  const isDraftLost = draft && (!find(draft.path) || (draft.path === file?.path && (!isDraftHere || (loaded && !versions))));

  const renderContent = () => {
    if (!file) {
      const [title, text] = emptyLabels[diff.target];
      return (
        <EmptyState icon="check" title={title} text={text}>
          <button className="button primary" onClick={props.onAskClaude}>Pedir uma mudança ao Claude</button>
        </EmptyState>
      );
    }
    if (!loaded) return <p className="empty">Carregando…</p>;
    if ("error" in loaded) return <EmptyState icon="warning" title="Não foi possível abrir o arquivo" text={loaded.error} />;
    if (!versions) {
      const [icon, title, text] = omittedLabels[loaded.versions.omitted!];
      return <EmptyState icon={icon} title={title} text={text} />;
    }
    const [before, after] = versionLabels[diff.target];
    return (
      <>
        <div className="versions"><span>Antes: {before}</span><span>Depois: {after}</span></div>
        <DiffEditor
          path={loaded.path}
          original={versions.original ?? ""}
          modified={versions.modified ?? ""}
          marks={marks}
          inset={draft && isDraftHere ? { lines: draft.lines, content: box } : null}
          onSelectLines={(lines) => startComment(file.path, lines)}
        />
      </>
    );
  };

  return (
    <div className="diff">
      <FileList
        diff={diff}
        repo={props.repo}
        selected={file}
        comments={comments}
        filters={filters}
        offline={offline}
        onFilter={onCommand}
        onSelect={open}
        onDiscard={(path) => connection.request("git.discard", { root: props.repo.root, target: diff.target, path })}
        onCreateGit={(path) => connection.request("project.create", { root: props.repo.root, path })}
      />
      <section className="file">
        {file && <Tabs files={tabs} current={file} onSelect={setSelected} onClose={close} />}
        {file && (
          <div className="file-bar">
            <h2 className="path-name">
              {file.oldPath && `${file.oldPath} → `}{file.path.slice(0, file.path.lastIndexOf("/") + 1)}
              <b>{file.path.slice(file.path.lastIndexOf("/") + 1)}</b>
            </h2>
            <Counts additions={file.additions} deletions={file.deletions} />
            <span className="space" />
            {otherCommands.map(({ id, title }) => <button key={id} className="button" onClick={() => onCommand(id)}>{title}</button>)}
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
            onEdit={(comment) => {
              if (find(comment.path)) open(comment.path);
              setDraft(comment);
            }}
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
