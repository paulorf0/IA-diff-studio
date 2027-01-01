import { useState } from "react";
import type { DiffFile } from "@studio/plugin-api";
import type { CodeVersion } from "@studio/server/protocol";
import { isProjectFile } from "../groups.ts";
import { Icon } from "../Icon.tsx";
import { nameOf } from "../tree.ts";

/** `code` mostra o arquivo atual inteiro, tenha ele mudanças ou não. */
export type Mode = "diff" | "code";
export type Tab = { path: string; mode: Mode; version?: CodeVersion };

/** Sem nenhuma aba aberta, mostra a primeira mudança. Uma aba de diff some quando o arquivo sai de `changes`. */
export function useTabs(changes: DiffFile[], project: string | null) {
  const [selections, setSelections] = useState(() => new Map<string | null, string | null>());
  const [opened, setOpened] = useState<Tab[]>([]);

  const inProject = (path: string) => project === null || isProjectFile(path, project);
  const selected = selections.get(project);
  const select = (path: string | null, scope = project) => setSelections((all) => new Map(all).set(scope, path));
  const available = opened.filter(({ path, mode }) => inProject(path) && (mode === "code" || changes.some((file) => file.path === path)));
  const firstChange = changes.find(({ path }) => inProject(path));
  const first: Tab | undefined = firstChange && { path: firstChange.path, mode: "diff" };
  const current = available.find(({ path }) => path === selected) ?? available[0] ?? first;
  const tabs = current && !available.includes(current) ? [...available, current] : available;

  return {
    tabs,
    current,
    select,
    open: (path: string, mode: Mode, scope = project, version?: CodeVersion) => {
      const next = version === undefined ? { path, mode } : { path, mode, version };
      setOpened((all) => all.some((tab) => tab.path === path)
        ? all.map((tab) => (tab.path === path ? next : tab))
        : [...all, next]);
      select(path, scope);
    },
    close: (path: string) => {
      const index = tabs.findIndex((tab) => tab.path === path);
      const rest = tabs.filter((tab) => tab.path !== path);
      setOpened((all) => [...all.filter((tab) => !inProject(tab.path)), ...rest]);
      if (path === current?.path) select((rest[index] ?? rest[index - 1])?.path ?? null);
    },
  };
}

type Props = { tabs: Tab[]; current: Tab; onSelect: (path: string) => void; onClose: (path: string) => void };

export function Tabs({ tabs, current, onSelect, onClose }: Props) {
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
