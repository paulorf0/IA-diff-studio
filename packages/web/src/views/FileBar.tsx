import type { DiffFile } from "@studio/plugin-api";
import type { AppState } from "@studio/server/protocol";
import { nameOf } from "../tree.ts";
import { Counts } from "./FileList.tsx";
import type { Mode, Tab } from "./Tabs.tsx";

type Props = {
  tab: Tab;
  /** Ausente quando o arquivo não tem mudanças. */
  change: DiffFile | undefined;
  commands: AppState["commands"];
  onCommand: (id: string) => void;
  onMode: (mode: Mode) => void;
};

export function FileBar({ tab: { path, mode }, change, commands, onCommand, onMode }: Props) {
  return (
    <div className="file-bar">
      <h2 className="path-name">
        {mode === "diff" && change?.oldPath && `${change.oldPath} → `}{path.slice(0, path.lastIndexOf("/") + 1)}
        <b>{nameOf(path)}</b>
      </h2>
      {change && <Counts additions={change.additions} deletions={change.deletions} />}
      <span className="space" />
      {commands.map(({ id, title }) => <button key={id} className="button" onClick={() => onCommand(id)}>{title}</button>)}
      {change && change.status !== "deleted" && (
        <div className="segmented" role="group" aria-label="Modo de visualização">
          <button aria-pressed={mode === "diff"} onClick={() => onMode("diff")}>Diff</button>
          <button aria-pressed={mode === "code"} onClick={() => onMode("code")}>Código</button>
        </div>
      )}
    </div>
  );
}
