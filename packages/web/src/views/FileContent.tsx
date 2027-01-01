import { useMemo } from "react";
import type { DiffTarget, FileVersions } from "@studio/plugin-api";
import type { Change, CodeVersion } from "@studio/server/protocol";
import type { CodeJump, NavigateCode } from "../codeNavigation.ts";
import { isAboutCurrentFile, type Comment } from "../comments.ts";
import type { Connection } from "../connection.ts";
import type { LineSelection } from "../editor.ts";
import type { IconName } from "../Icon.tsx";
import { useLoaded } from "../useLoaded.ts";
import { CodeEditor } from "./CodeEditor.tsx";
import { snapshotLabels } from "./CodeNavigationDialog.tsx";
import DiffEditor from "./DiffEditor.tsx";
import { EmptyState } from "./EmptyState.tsx";
import type { Tab } from "./Tabs.tsx";
import type { Draft } from "./useDraft.tsx";

type OmittedReason = NonNullable<FileVersions["omitted"]>;

const versionLabels: Record<DiffTarget, [before: string, after: string]> = {
  working: ["último commit", "arquivo atual"],
  staged: ["último commit", "stage"],
  unstaged: ["stage", "arquivo atual"],
};

export const codeVersions: Record<DiffTarget, [CodeVersion, CodeVersion]> = {
  working: ["head", "worktree"],
  staged: ["head", "index"],
  unstaged: ["index", "worktree"],
};

export const omittedLabels: Record<OmittedReason, [icon: IconName, title: string, text: string]> = {
  binary: ["file", "Arquivo binário: sem visualização", "Só arquivos de texto podem ser mostrados."],
  "too-large": ["warning", "Arquivo grande demais: sem visualização", "O limite é 2 MB. Ele continua na lista e você pode falar dele no chat."],
  submodule: ["folder", "Submódulo git: sem visualização", "Abra o repositório do submódulo para ver o que mudou nele."],
};

type Content =
  | { type: "text"; text: string }
  /** `modified` é `null` quando o arquivo foi apagado. */
  | { type: "diff"; original: string | null; modified: string | null }
  | { type: "omitted"; reason: OmittedReason };

async function loadContent(connection: Connection, root: string, { path, mode, version }: Tab, target: DiffTarget): Promise<Content> {
  if (mode === "code" && version && version !== "worktree") return connection.request("code.read", { root, path, version });
  if (mode === "code") return connection.request("files.read", { path });
  const { original, modified, omitted } = await connection.request("git.file", { target, path });
  return omitted ? { type: "omitted", reason: omitted } : { type: "diff", original, modified };
}

type Props = {
  tab: Tab;
  root: string;
  oldPath: string | null;
  target: DiffTarget;
  revision: number;
  connection: Connection;
  comments: Comment[];
  draft: Draft | null;
  onComment: (target: DiffTarget, path: string, lines: LineSelection) => void;
  onOpenLine: (path: string, line: number) => void;
  jump: CodeJump | null;
  onNavigate: NavigateCode;
  /** Ausente quando não dá para recusar só um trecho. */
  onDiscardChange: ((change: Change) => void) | undefined;
};

/** O arquivo da aba, como diff ou inteiro, com os comentários dele. */
export function FileContent({ tab, root, oldPath, target, revision, connection, comments, draft, onComment, onOpenLine, jump, onNavigate, onDiscardChange }: Props) {
  const { path, mode } = tab;
  const version = tab.version ?? "worktree";
  const loaded = useLoaded(`${root}:${mode === "code" ? version : target}:${path}`, revision, () => loadContent(connection, root, tab, target));

  const isShown = (comment: Comment) =>
    comment.path === path && (mode === "code" ? version === "worktree" && isAboutCurrentFile(comment) : comment.target === target);
  const marks = useMemo(() => comments.filter(isShown), [comments, path, mode, target, version]);
  const hasLines = !loaded || ("value" in loaded && loaded.value.type !== "omitted");
  const inset = draft && hasLines && isShown(draft.comment) ? { lines: draft.comment.lines, content: draft.box } : null;

  const openLine = (line: number) => onOpenLine(path, line);

  const renderContent = () => {
    if (!loaded) return <p className="empty">Carregando…</p>;
    if ("error" in loaded) return <EmptyState icon="warning" title="Não foi possível abrir o arquivo" text={loaded.error} />;
    const { value } = loaded;
    if (value.type === "omitted") {
      const [icon, title, text] = omittedLabels[value.reason];
      return <EmptyState icon={icon} title={title} text={text} />;
    }
    if (value.type === "text") {
      return (
        <>
          {version !== "worktree" && <div className="versions"><span>{snapshotLabels[version]}</span></div>}
          <CodeEditor
            path={path} text={value.text} marks={marks} inset={inset} jump={jump} version={version} onNavigate={onNavigate}
            onSelectLines={(lines) => { if (version === "worktree") onComment("working", path, lines); }}
            {...(version === "worktree" ? { onOpenLine: openLine } : {})}
          />
        </>
      );
    }
    const [before, after] = versionLabels[target];
    const [beforeVersion, afterVersion] = codeVersions[target];
    return (
      <>
        <div className="versions"><span>Antes: {before}</span><span>Depois: {after}</span></div>
        <DiffEditor
          path={path} original={value.original ?? ""} modified={value.modified ?? ""} marks={marks} inset={inset}
          navigation={{
            original: value.original === null ? null : { path: oldPath ?? path, version: beforeVersion },
            modified: value.modified === null ? null : { path, version: afterVersion },
            run: onNavigate, jump,
          }}
          onSelectLines={(lines) => onComment(target, path, lines)} onOpenLine={value.modified === null ? undefined : openLine}
          onDiscardChange={onDiscardChange}
        />
      </>
    );
  };

  return (
    <>
      {/* O comentário é deste arquivo, mas de linhas que não aparecem aqui; ainda assim dá para editar. */}
      {draft?.comment.path === path && !inset && draft.box}
      {renderContent()}
    </>
  );
}
