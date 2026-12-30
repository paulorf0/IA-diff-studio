import type { Diff } from "./git.ts";

export type TextView = {
  type: "text";
  markdown: string;
};

export type TableView = {
  type: "table";
  columns: string[];
  rows: (string | number | null)[][];
};

export type DiffView = {
  type: "diff";
  diff: Diff;
};

export type PanelView = TextView | TableView | DiffView;

export interface PanelsApi {
  register(panel: { id: string; title: string }): Promise<void>;
  /** Substitui todo o conteúdo do painel. */
  update(id: string, view: PanelView): Promise<void>;
}
