import { useMemo, useState } from "react";
import type { HistoryFilters as Filters } from "@studio/server/protocol";
import { countFilters, datePresets, noFilters, typeLabels, type HistoryPage } from "../history.ts";
import { Icon } from "../Icon.tsx";

const VISIBLE_AUTHORS = 8;
const MAX_SUGGESTIONS = 500;

const refGroups = [
  { type: "branch", label: "Branches" },
  { type: "remote", label: "Remotas" },
  { type: "tag", label: "Tags" },
] as const;

/** Pastas dos arquivos, das mais rasas para as mais fundas. */
function foldersOf(files: string[]): string[] {
  const folders = new Set<string>();
  for (const file of files) {
    for (let end = file.indexOf("/"); end !== -1; end = file.indexOf("/", end + 1)) folders.add(file.slice(0, end));
  }
  const depth = (folder: string) => folder.split("/").length;
  return [...folders].sort((a, b) => depth(a) - depth(b) || a.localeCompare(b)).slice(0, MAX_SUGGESTIONS);
}

const toggled = (list: string[], item: string) => (list.includes(item) ? list.filter((other) => other !== item) : [...list, item]);

type Props = {
  filters: Filters;
  /** `null` enquanto carrega. */
  page: HistoryPage | null;
  now: number;
  onChange: (change: Partial<Filters>) => void;
  loadFiles: () => Promise<string[]>;
};

export function HistoryFilters({ filters, page, now, onChange, loadFiles }: Props) {
  const [allAuthors, setAllAuthors] = useState(false);
  const [files, setFiles] = useState<string[] | null>(null);
  const folders = useMemo(() => foldersOf(files ?? []), [files]);
  const { since, until, ref, authors, types } = filters;

  // O que foi escolhido continua na lista mesmo sem commits, para não valer sem aparecer.
  const missing = (chosen: string[], listed: string[]) => chosen.filter((item) => !listed.includes(item));
  const listedAuthors = page?.authors ?? [];
  const authorRows = [...listedAuthors, ...missing(authors, listedAuthors.map(({ email }) => email)).map((email) => ({ name: email, email, count: 0 }))];
  const shownAuthors = authorRows.filter(({ email }, index) => allAuthors || index < VISIBLE_AUTHORS || authors.includes(email));
  const listedTypes = page?.types ?? [];
  const typeRows = [...listedTypes, ...missing(types, listedTypes.map(({ name }) => name)).map((name) => ({ name, count: 0 }))];

  return (
    <>
      {countFilters(filters) > 0 && (
        <button
          className="button history-clear"
          onClick={() => onChange({ ...noFilters, text: filters.text, code: filters.code })}
        >
          <Icon name="close" />Limpar filtros
        </button>
      )}
      <h2>Período</h2>
      <div className="history-presets">
        {datePresets(now).map((preset) => (
          <button
            key={preset.label} className="button" aria-pressed={until === null && since === preset.since}
            onClick={() => onChange({ since: preset.since, until: null })}
          >
            {preset.label}
          </button>
        ))}
      </div>
      <div className="history-dates">
        <label>De<input type="date" max={until ?? undefined} value={since ?? ""} onChange={(event) => onChange({ since: event.target.value || null })} /></label>
        <label>Até<input type="date" min={since ?? undefined} value={until ?? ""} onChange={(event) => onChange({ until: event.target.value || null })} /></label>
      </div>

      <h2>Branch ou tag</h2>
      <select aria-label="Branch ou tag" value={ref ?? ""} onChange={(event) => onChange({ ref: event.target.value || null })}>
        <option value="">Todas</option>
        <option value="HEAD">Atual{page?.branch ? ` (${page.branch})` : ""}</option>
        {refGroups.map(({ type, label }) => {
          const refs = page?.refs.filter((item) => item.type === type) ?? [];
          return refs.length > 0 && (
            <optgroup key={type} label={label}>{refs.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</optgroup>
          );
        })}
      </select>

      <h2>Autor</h2>
      {shownAuthors.map(({ name, email, count }) => (
        <button key={email} aria-pressed={authors.includes(email)} title={email} onClick={() => onChange({ authors: toggled(authors, email) })}>
          <Icon name={authors.includes(email) ? "check" : "dot"} /><span>{name}</span><small>{count}</small>
        </button>
      ))}
      {authorRows.length > VISIBLE_AUTHORS && (
        <button className="link" onClick={() => setAllAuthors(!allAuthors)}>{allAuthors ? "Mostrar menos" : `Mostrar todos (${authorRows.length})`}</button>
      )}

      {typeRows.length > 0 && <h2>Tipo</h2>}
      {typeRows.map(({ name, count }) => (
        <button key={name} aria-pressed={types.includes(name)} title={`Mensagens que começam com "${name}:"`} onClick={() => onChange({ types: toggled(types, name) })}>
          <Icon name={types.includes(name) ? "check" : "tag"} /><span>{typeLabels[name] ?? name}</span><small>{count}</small>
        </button>
      ))}

      <h2>Pasta ou arquivo</h2>
      <input
        type="search" aria-label="Pasta ou arquivo" placeholder="src ou App.tsx" list="historico-pastas" value={filters.path}
        onFocus={() => files === null && void loadFiles().then(setFiles, () => {})}
        onChange={(event) => onChange({ path: event.target.value })}
      />
      <datalist id="historico-pastas">{folders.map((folder) => <option key={folder} value={folder} />)}</datalist>

      <h2>Merges</h2>
      <select aria-label="Merges" value={filters.merges} onChange={(event) => onChange({ merges: event.target.value as Filters["merges"] })}>
        <option value="all">Mostrar</option>
        <option value="none">Esconder</option>
        <option value="only">Só merges</option>
      </select>
    </>
  );
}
