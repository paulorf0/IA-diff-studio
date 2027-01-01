import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { CodeMatch, CodeVersion } from "@studio/server/protocol";
import type { CodeJump, CodeLookup, CodeTab } from "../codeNavigation.ts";
import type { Connection } from "../connection.ts";
import { Icon } from "../Icon.tsx";
import { Dialog } from "../SessionDialogs.tsx";
import { nameOf } from "../tree.ts";
import { useLoaded } from "../useLoaded.ts";
import { CodePreview } from "./CodePreview.tsx";

const tabs: { tab: CodeTab; label: string; empty: string }[] = [
  { tab: "definition", label: "Definição", empty: "A definição não está nos arquivos do projeto." },
  { tab: "references", label: "Referências", empty: "Nenhuma referência nos arquivos do projeto." },
  { tab: "callers", label: "Quem chama", empty: "Nenhuma chamada nos arquivos do projeto. Se a função é passada como valor, ela aparece em Referências." },
  { tab: "calls", label: "O que chama", empty: "Não chama nenhuma função do projeto." },
];

export const snapshotLabels: Record<Exclude<CodeVersion, "worktree">, string> = { head: "Último commit", index: "Stage" };

function FileName({ path }: { path: string }) {
  return <><b>{nameOf(path)}</b> <small>{path.slice(0, path.lastIndexOf("/") + 1)}</small></>;
}

type ListProps = { matches: CodeMatch[]; picked: number; onPick: (index: number) => void; onOpen: (match: CodeMatch) => void };

function MatchList({ matches, picked, onPick, onOpen }: ListProps) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => list.current!.querySelector<HTMLElement>("[aria-current=true]")?.focus(), [matches, picked]);

  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    onPick(Math.min(Math.max(picked + step, 0), matches.length - 1));
  };

  return (
    <div className="code-matches" ref={list} onKeyDown={onKeyDown}>
      {matches.map((match, index) => {
        const { path, line, column, text, within } = match;
        return (
          <div key={`${path}:${line}:${column}`}>
            {path !== matches[index - 1]?.path && <h3 title={path}><FileName path={path} /></h3>}
            <button className="code-match-row" aria-current={index === picked} onClick={() => onPick(index)} onDoubleClick={() => onOpen(match)}>
              <span className="number">{line}</span>
              <span className="code-match-text">
                <code>{text.before.length > 40 && "…"}{text.before.slice(-40)}<mark>{text.name}</mark>{text.after}</code>
                {within && <small>em {within.name}</small>}
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

type Props = {
  root: string;
  connection: Connection;
  lookup: CodeLookup;
  onOpen: (location: CodeJump) => void;
  onClose: () => void;
};

/** Definição, referências e chamadas de um nome, com o código de cada resultado ao lado da lista. */
export function CodeNavigationDialog({ root, connection, lookup, onOpen, onClose }: Props) {
  /** As consultas feitas a partir da prévia; a última é a mostrada. */
  const [trail, setTrail] = useState([{ ...lookup, picked: 0 }]);
  const { name, at, tab, picked } = trail.at(-1)!;
  const { version } = at;
  const result = useLoaded(`${version}:${at.path}:${at.line}:${at.column}`, 0, () => connection.request("code.query", { root, ...at }));
  const found = result && "value" in result ? result.value : null;
  const matches = found?.[tab] ?? [];
  const match = matches[picked];
  const path = match?.path;
  const file = useLoaded(`${version}:${path}`, 0, async () => (path === undefined ? null : connection.request("code.read", { root, path, version })));

  const update = (change: { tab?: CodeTab; picked: number }) => setTrail((all) => [...all.slice(0, -1), { ...all.at(-1)!, ...change }]);
  const look = (next: CodeLookup) => setTrail((all) => [...all, { ...next, picked: 0 }]);
  const open = ({ path: target, line, column }: CodeMatch) => onOpen({ path: target, line, column, version });
  const within = match?.within;
  const previous = trail.at(-2);

  const renderPreview = () => {
    if (!file) return <p className="empty">Carregando…</p>;
    if ("error" in file) return <p className="empty" role="alert">{file.error}</p>;
    if (!match || file.value?.type !== "text") return <p className="empty">Sem visualização para este arquivo.</p>;
    return <CodePreview path={match.path} text={file.value.text} match={match} version={version} onNavigate={look} />;
  };
  const renderBody = () => {
    if (!result) return <p className="empty" role="status">Consultando o projeto…</p>;
    if ("error" in result) return <p className="empty" role="alert">{result.error}</p>;
    if (!match) return <p className="empty">{tabs.find((item) => item.tab === tab)!.empty}</p>;
    return (
      <div className="code-results">
        <MatchList matches={matches} picked={picked} onPick={(index) => update({ picked: index })} onOpen={open} />
        <section className="code-preview">
          <header>
            <p title={match.path}><FileName path={match.path} /></p>
            {within && (
              <button className="button" title={`Ver quem chama ${within.name}`} onClick={() => look({ name: within.name, at: { path: match.path, line: within.line, column: within.column, version }, tab: "callers" })}>
                <span>Quem chama {within.name}</span>
              </button>
            )}
            <button className="button primary" onClick={() => open(match)}>Abrir arquivo</button>
          </header>
          {renderPreview()}
        </section>
      </div>
    );
  };

  const heading = (
    <header className="code-heading">
      {previous && (
        <button className="button" title={`Voltar para ${previous.name}`} onClick={() => setTrail((all) => all.slice(0, -1))}><Icon name="left" />Voltar</button>
      )}
      <h2>{name}</h2>
      {version !== "worktree" && <small>{snapshotLabels[version]}</small>}
      <span className="space" />
      <button className="icon-button" aria-label="Fechar" title="Fechar (Esc)" onClick={onClose}><Icon name="close" /></button>
    </header>
  );
  return (
    <Dialog title={`Navegação: ${name}`} className="code-screen" heading={heading} onClose={onClose}>
      <div className="segmented" role="group" aria-label="O que mostrar">
        {tabs.map((item) => (
          <button key={item.tab} aria-pressed={item.tab === tab} onClick={() => update({ tab: item.tab, picked: 0 })}>
            {item.label}{found && <span className="count">{found[item.tab].length}</span>}
          </button>
        ))}
      </div>
      {renderBody()}
    </Dialog>
  );
}
