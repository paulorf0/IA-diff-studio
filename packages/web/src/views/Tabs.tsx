import { useState } from "react";
import type { DiffFile } from "@studio/plugin-api";
import { Icon } from "../Icon.tsx";
import { nameOf } from "../tree.ts";

/** `code` mostra o arquivo atual inteiro, tenha ele mudanças ou não. */
export type Mode = "diff" | "code";
export type Tab = { path: string; mode: Mode };

/** Sem nenhuma aba aberta, mostra a primeira mudança. Uma aba de diff some quando o arquivo sai de `changes`. */
export function useTabs(changes: DiffFile[]) {
  const [selected, setSelected] = useState<string | null>(null);
  const [opened, setOpened] = useState<Tab[]>([]);

  const available = opened.filter(({ path, mode }) => mode === "code" || changes.some((file) => file.path === path));
  const first: Tab | undefined = changes[0] && { path: changes[0].path, mode: "diff" };
  const current = available.find(({ path }) => path === selected) ?? available[0] ?? first;
  const tabs = current && !available.includes(current) ? [...available, current] : available;

  return {
    tabs,
    current,
    select: setSelected,
    open: (path: string, mode: Mode) => {
      const isOpen = opened.some((tab) => tab.path === path);
      setOpened(isOpen ? opened.map((tab) => (tab.path === path ? { path, mode } : tab)) : [...opened, { path, mode }]);
      setSelected(path);
    },
    close: (path: string) => {
      const index = tabs.findIndex((tab) => tab.path === path);
      const rest = tabs.filter((tab) => tab.path !== path);
      setOpened(rest);
      if (path === current?.path) setSelected((rest[index] ?? rest[index - 1])?.path ?? null);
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
