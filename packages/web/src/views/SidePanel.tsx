import { useState, type ComponentProps } from "react";
import type { Diff } from "@studio/plugin-api";
import type { AppState } from "@studio/server/protocol";
import type { Comment } from "../comments.ts";
import type { CommitRequest } from "../CommitDialog.tsx";
import type { Connection } from "../connection.ts";
import { Icon } from "../Icon.tsx";
import type { Reviews } from "../reviews.ts";
import { Resizer } from "../Resizer.tsx";
import { FileList } from "./FileList.tsx";
import { FileTree } from "./FileTree.tsx";
import type { Mode } from "./Tabs.tsx";

type Props = {
  open: boolean;
  onToggle: () => void;
  diff: Diff;
  repo: AppState["repo"];
  project: string | null;
  revision: number;
  connection: Connection;
  offline: boolean;
  comments: Comment[];
  filters: ComponentProps<typeof FileList>["filters"];
  selected: string | undefined;
  onFilter: (commandId: string) => void;
  onOpen: (path: string, mode: Mode) => void;
  onCommit: (request: CommitRequest) => void;
  onDiscard: (paths: string[]) => Promise<unknown>;
  onUndoDiscard: (() => void) | null;
  reviews: Reviews;
  onReview: (paths: string[], isReviewed: boolean) => void;
};

/** As mudanças e, na outra aba, todos os arquivos. */
export function SidePanel({ open, onToggle, diff, repo, project, revision, connection, offline, comments, filters, selected, onFilter, onOpen, onCommit, onDiscard, onUndoDiscard, reviews, onReview }: Props) {
  const [side, setSide] = useState<"changes" | "files">("changes");
  /** A lista de todos os arquivos só é pedida depois de aberta pela primeira vez. */
  const [filesVisited, setFilesVisited] = useState(false);
  const { files } = diff;
  const { root } = repo;
  const showFiles = () => {
    setSide("files");
    setFilesVisited(true);
  };
  const createGit = (path: string) => connection.request("project.create", { root, path });

  return (
    <>
      {!open && (
        <div className="side-closed">
          <button className="icon-button" aria-label="Mostrar arquivos" title="Mostrar arquivos" onClick={onToggle}><Icon name="right" /></button>
        </div>
      )}
      <aside className="side" aria-label="Arquivos" hidden={!open}>
        <Resizer name="files" label="Largura da lista de arquivos" edge="right" />
        <div className="side-tabs">
          <button aria-current={side === "changes"} onClick={() => setSide("changes")}>
            Mudanças{files.length > 0 && <span className="count">{files.length}</span>}
          </button>
          <button aria-current={side === "files"} onClick={showFiles}>Arquivos</button>
          <button className="icon-button" aria-label="Recolher arquivos" title="Recolher arquivos" onClick={onToggle}><Icon name="left" /></button>
        </div>
        <div className="side-body" hidden={side !== "changes"}>
          <FileList
            key={project}
            diff={diff} repo={repo} project={project} selected={files.find(({ path }) => path === selected)} comments={comments}
            filters={filters} offline={offline} onFilter={onFilter} onSelect={(path) => onOpen(path, "diff")}
            onDiscard={onDiscard} onUndoDiscard={onUndoDiscard} onCreateGit={createGit} onCommit={onCommit} reviews={reviews} onReview={onReview}
          />
        </div>
        {filesVisited && (
          <div className="side-body" hidden={side !== "files"}>
            <FileTree
              active={open && side === "files"} repo={repo} project={project} revision={revision} connection={connection} offline={offline}
              changes={files} selected={selected} onSelect={(path) => onOpen(path, "code")} onCreateGit={createGit}
            />
          </div>
        )}
      </aside>
    </>
  );
}
