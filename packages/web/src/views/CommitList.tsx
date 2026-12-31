import { useMemo, type KeyboardEvent } from "react";
import { describeDay, layoutGraph, layoutTimeline, shortHash, type GraphRow, type HistoryCommit } from "../history.ts";
import { Icon } from "../Icon.tsx";

const LANE_WIDTH = 14;
const MAX_LANES = 10;
const ROW_HEIGHT = 46;
const DAY_HEIGHT = 30;
const VISIBLE_REFS = 3;

const center = (lane: number) => lane * LANE_WIDTH + LANE_WIDTH / 2;

function curve([from, to]: [number, number], start: number, end: number): string {
  const middle = (start + end) / 2;
  return `M${center(from)} ${start}C${center(from)} ${middle} ${center(to)} ${middle} ${center(to)} ${end}`;
}

/** `row` é nulo na linha do dia, por onde as colunas só passam. */
function Graph({ row, passing, lanes, height }: { row: GraphRow | null; passing: number[]; lanes: number; height: number }) {
  const width = lanes * LANE_WIDTH;
  const half = height / 2;
  const isMerge = row !== null && row.bottom.filter(([from]) => from === row.lane).length > 1;
  return (
    <svg className="graph" aria-hidden="true" width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
      {passing.map((lane) => <path key={lane} data-lane={lane % 6} d={`M${center(lane)} 0V${height}`} />)}
      {row?.top.map((line) => <path key={`t${line}`} data-lane={line[0] % 6} d={curve(line, 0, half)} />)}
      {row?.bottom.map((line) => <path key={`b${line}`} data-lane={line[1] % 6} d={curve(line, half, height)} />)}
      {row && <circle data-lane={row.lane % 6} data-merge={isMerge} cx={center(row.lane)} cy={half} r={isMerge ? 3.5 : 4.5} />}
    </svg>
  );
}

export function Avatar({ name, email }: { name: string; email: string }) {
  const words = name.trim().split(/\s+/);
  const initials = [words[0], words.length > 1 ? words.at(-1) : ""].map((word) => [...(word ?? "")][0] ?? "").join("").toUpperCase();
  const hue = [...email.toLowerCase()].reduce((sum, char) => (sum * 31 + char.codePointAt(0)!) % 360, 7);
  return <span className="avatar" aria-hidden="true" style={{ background: `hsl(${hue} 40% 32%)` }}>{initials || "?"}</span>;
}

export function RefBadges({ refs, branch, limit = Infinity }: { refs: HistoryCommit["refs"]; branch: string | null; limit?: number }) {
  return (
    <>
      {refs.slice(0, limit).map(({ id, name, type }) => (
        <span key={id} className="tag ref" data-current={type === "branch" && name === branch} title={name}>
          <Icon name={type === "tag" ? "tag" : "branch"} size={12} /><span>{name}</span>
        </span>
      ))}
      {refs.length > limit && <span className="tag" title={refs.slice(limit).map(({ name }) => name).join("\n")}>+{refs.length - limit}</span>}
    </>
  );
}

type Props = {
  commits: HistoryCommit[];
  /** Há commits escondidos entre os da lista, então as branches não são desenhadas. */
  filtered: boolean;
  branch: string | null;
  selected: string | undefined;
  now: number;
  onSelect: (hash: string) => void;
};

export function CommitList({ commits, filtered, branch, selected, now, onSelect }: Props) {
  const rows = useMemo(() => (filtered ? layoutTimeline(commits) : layoutGraph(commits)), [commits, filtered]);
  const lanes = Math.min(MAX_LANES, Math.max(1, ...rows.flatMap(({ lane, top, bottom }) => [lane, ...top.flat(), ...bottom.flat()].map((index) => index + 1))));

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".commit-row")];
    const next = buttons[buttons.indexOf(document.activeElement as HTMLButtonElement) + step];
    next?.focus();
    next?.click();
  };

  return (
    <ul className="commit-list" data-filtered={filtered} onKeyDown={onKeyDown}>
      {commits.map(({ hash, title, author, email, time, refs }, index) => {
        const row = rows[index]!;
        const day = describeDay(time, now);
        const isNewDay = index === 0 || day !== describeDay(commits[index - 1]!.time, now);
        return (
          <li key={hash}>
            {isNewDay && (
              <h3 className="commit-day">
                <Graph row={null} passing={row.top.map(([from]) => from)} lanes={lanes} height={DAY_HEIGHT} />{day}
              </h3>
            )}
            <button className="commit-row" aria-current={hash === selected} onClick={() => onSelect(hash)}>
              <Graph row={row} passing={[]} lanes={lanes} height={ROW_HEIGHT} />
              <Avatar name={author} email={email} />
              <span className="commit-text">
                <span><b title={title}>{title || "(sem mensagem)"}</b><RefBadges refs={refs} branch={branch} limit={VISIBLE_REFS} /></span>
                <small>{author}</small>
              </span>
              <span className="commit-when">
                <time dateTime={new Date(time).toISOString()}>{new Date(time).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</time>
                <code>{shortHash(hash)}</code>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
