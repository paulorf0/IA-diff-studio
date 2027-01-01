import { useState, type ReactNode } from "react";
import type { Diff } from "@studio/plugin-api";
import type { AppState, Change, SessionInfo } from "@studio/server/protocol";
import { isAboutCurrentFile, type Comment, type useComments } from "../comments.ts";
import type { CommitRequest } from "../CommitDialog.tsx";
import type { Connection } from "../connection.ts";
import type { CodeJump, CodeLookup } from "../codeNavigation.ts";
import { isProjectFile } from "../groups.ts";
import { useReviews } from "../reviews.ts";
import { CodeNavigationDialog } from "./CodeNavigationDialog.tsx";
import { CommentList } from "./CommentList.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { FileBar } from "./FileBar.tsx";
import { codeVersions, FileContent } from "./FileContent.tsx";
import { SidePanel } from "./SidePanel.tsx";
import { Tabs, useTabs } from "./Tabs.tsx";
import { useDraft } from "./useDraft.tsx";

const emptyLabels: Record<Diff["target"], [title: string, text: string]> = {
  working: ["Nenhuma mudança para revisar", "Tudo já está no último commit. Quando um arquivo mudar, ele aparece aqui sozinho."],
  staged: ["Nada no stage", "Quando você usar git add em um arquivo, ele aparece aqui sozinho."],
  unstaged: ["Nada fora do stage", "Quando um arquivo mudar, ele aparece aqui sozinho."],
};

type Props = {
  diff: Diff;
  repo: AppState["repo"];
  project: AppState["repo"]["projects"][number] | undefined;
  onOverview: () => void;
  revision: number;
  connection: Connection;
  offline: boolean;
  filesOpen: boolean;
  onToggleFiles: () => void;
  comments: ReturnType<typeof useComments>;
  commentsOpen: boolean;
  onToggleComments: () => void;
  onSendComments: (comments: Comment[], session?: SessionInfo) => Promise<void>;
  sessions: SessionInfo[];
  recipient: string;
  currentSessionId: string | undefined;
  commands: AppState["commands"];
  onCommand: (id: string) => void;
  onAsk: () => void;
  onOpenLine: (path: string, line: number) => void;
  onCommit: (request: CommitRequest) => void;
  onDiscard: (target: Diff["target"], paths: string[]) => Promise<unknown>;
  onDiscardChange: (target: Diff["target"], path: string, change: Change) => void;
  /** `null` quando não há recusa para desfazer. */
  onUndoDiscard: (() => void) | null;
  report: (request: Promise<unknown>) => void;
  /** Pedido de aprovação aberto; ocupa o lugar da lista de comentários. */
  approval: ReactNode;
};

/** Junta a lista de arquivos, as abas, o conteúdo e os comentários; cada parte cuida do próprio estado. */
export default function DiffView(props: Props) {
  const { diff, repo, project, revision, connection, offline, commands, onCommand, approval, onOverview } = props;
  const { comments, save, remove } = props.comments;
  const { tabs, current, close, ...tabActions } = useTabs(diff.files, project?.path ?? null);
  const [lookup, setLookup] = useState<CodeLookup | null>(null);
  const [jump, setJump] = useState<CodeJump | null>(null);
  // Voltar depois ao mesmo arquivo não deve repetir o salto.
  const select = (path: string) => {
    setJump(null);
    tabActions.select(path);
  };
  const open: typeof tabActions.open = (...args) => {
    setJump(null);
    tabActions.open(...args);
  };
  const reviews = useReviews(repo.root, diff, revision, connection, offline);
  const { draft, ...drafting } = useDraft(save);
  const find = (path: string | undefined) => diff.files.find((file) => file.path === path);
  const visibleDiff = project ? { ...diff, files: diff.files.filter(({ path }) => isProjectFile(path, project.path)) } : diff;
  const visibleRepo = project ? { ...repo, projects: [project] } : repo;

  const targetOf = (id: string) => id.slice(id.indexOf(".") + 1);
  const isFilter = ({ id }: Props["commands"][number]) => targetOf(id) in emptyLabels;
  const filters = commands.filter(isFilter).map((command) => ({ command, target: targetOf(command.id) }));

  const editComment = (comment: Comment) => {
    const { path, target } = comment;
    const fitsCode = isAboutCurrentFile(comment);
    const isShown = fitsCode && current?.mode === "code" && current.path === path;
    const outsideProject = project !== undefined && !isProjectFile(path, project.path);
    if (outsideProject) onOverview();
    const tabProject = outsideProject ? null : project?.path ?? null;
    if (!isShown && find(path) && (target === diff.target || !fitsCode)) open(path, "diff", tabProject);
    else if (!isShown && fitsCode) open(path, "code", tabProject);
    drafting.edit(comment);
  };
  const removeComments = (ids: string[]) => {
    remove(ids);
    if (draft && ids.includes(draft.comment.id)) drafting.close();
  };
  const isDraftUnreachable = draft && !find(draft.comment.path) && !tabs.some(({ path }) => path === draft.comment.path);
  const change = find(current?.path);
  const jumpTo = (location: CodeJump) => {
    const [before, after] = codeVersions[diff.target];
    const { path, version } = location;
    const isCurrent = current?.mode === "code" && current.path === path && (current.version ?? "worktree") === version;
    const changed = diff.files.find((file) =>
      (version === after && file.status !== "deleted" && file.path === path) ||
      (version === before && file.status !== "added" && (file.oldPath ?? file.path) === path));
    if (!isCurrent) {
      const outside = project && !isProjectFile(path, project.path);
      if (outside) onOverview();
      const scope = outside ? null : project?.path ?? null;
      if (changed) open(changed.path, "diff", scope);
      else open(path, "code", scope, version);
    }
    setLookup(null);
    setJump(location);
  };
  const review = current ? reviews.statusOf(current.path) : null;
  const toggleReview = (paths: string[], isReviewed: boolean) => (isReviewed ? reviews.unmark(paths) : props.report(reviews.mark(paths)));
  const canDiscardChange = !offline && (change?.status === "modified" || change?.status === "renamed");
  const [emptyTitle, emptyText] = emptyLabels[diff.target];

  return (
    <div className="diff">
      <SidePanel
        open={props.filesOpen} onToggle={props.onToggleFiles}
        diff={visibleDiff} repo={visibleRepo} project={project?.path ?? null}
        revision={revision} connection={connection} offline={offline} comments={comments}
        filters={filters} selected={current?.path} onFilter={onCommand} onOpen={open} onCommit={props.onCommit}
        onDiscard={(paths) => props.onDiscard(diff.target, paths)} onUndoDiscard={props.onUndoDiscard} reviews={reviews} onReview={toggleReview}
      />
      <section className="file">
        {current && (
          <>
            <Tabs tabs={tabs} current={current} onSelect={select} onClose={close} />
            <FileBar
              tab={current} change={change} review={review} offline={offline} onReview={() => toggleReview([current.path], review === "reviewed")} commands={commands.filter((command) => !isFilter(command))}
              onCommand={onCommand} onMode={(mode) => open(current.path, mode)}
            />
          </>
        )}
        {isDraftUnreachable && draft.box}
        {current ? (
          <FileContent
            tab={current} root={repo.root} oldPath={change?.oldPath ?? null} target={diff.target} revision={revision} connection={connection}
            comments={comments} draft={draft} onComment={drafting.start} onOpenLine={props.onOpenLine}
            jump={jump} onNavigate={setLookup}
            onDiscardChange={canDiscardChange ? (part) => props.onDiscardChange(diff.target, current.path, part) : undefined}
          />
        ) : (
          <EmptyState icon="check" title={emptyTitle} text={emptyText}>
            <button className="button primary" onClick={props.onAsk}>Pedir uma mudança no chat</button>
          </EmptyState>
        )}
        {lookup && <CodeNavigationDialog root={repo.root} connection={connection} lookup={lookup} onOpen={jumpTo} onClose={() => setLookup(null)} />}
        {approval || (
          <CommentList
            comments={comments} sessions={props.sessions} currentId={props.currentSessionId} recipient={props.recipient} offline={offline}
            open={props.commentsOpen} onToggle={props.onToggleComments} onSend={props.onSendComments}
            onEdit={editComment} onRemove={removeComments}
          />
        )}
      </section>
    </div>
  );
}
