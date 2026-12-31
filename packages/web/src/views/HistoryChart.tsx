import type { HistoryFilters } from "@studio/server/protocol";
import { countCommits, groupDays, type HistoryPage } from "../history.ts";

type Props = {
  days: HistoryPage["days"];
  since: HistoryFilters["since"];
  until: HistoryFilters["until"];
  now: number;
  onPeriod: (since: string | null, until: string | null) => void;
};

/** Commits ao longo do tempo; clicar em uma barra filtra por ela. */
export function HistoryChart({ days, since, until, now, onPeriod }: Props) {
  const { unit, buckets } = groupDays(days, now);
  const highest = Math.max(1, ...buckets.map(({ count }) => count));
  return (
    <section className="history-chart" aria-label={`Commits por ${unit}`}>
      <div className="history-bars">
        {buckets.map((bucket) => {
          const isChosen = bucket.since === since && bucket.until === until;
          const isInside = (since === null || bucket.until >= since) && (until === null || bucket.since <= until);
          const label = `${bucket.label}: ${countCommits(bucket.count)}`;
          return (
            <button
              key={bucket.since} title={label} aria-label={label} aria-pressed={isChosen} data-outside={!isInside} disabled={bucket.count === 0}
              onClick={() => (isChosen ? onPeriod(null, null) : onPeriod(bucket.since, bucket.until))}
            >
              <span style={{ height: bucket.count === 0 ? 1 : `${Math.max(8, (bucket.count / highest) * 100)}%` }} />
            </button>
          );
        })}
      </div>
      <p><span>{buckets[0]?.label}</span><span>Commits por {unit}</span><span>{buckets.at(-1)?.label}</span></p>
    </section>
  );
}
