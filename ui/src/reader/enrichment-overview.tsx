/**
 * UI-1: the Overview's Enrichment section. A summary line, then a table of the types with work due (most due first),
 * then one line naming the types that are up to date. The rows keep their order while the pointer is over the table,
 * so a live update never moves a row from under it; they re-sort when the pointer leaves.
 */
import { useRef, useState } from 'react';
import { fmtInt } from '../format';
import { Link } from '../router';
import type { EnrichmentCounts } from '../../../src/wiki/enrichment-types';

const REASONS: [keyof EnrichmentCounts['reasons'], string][] = [
  ['own', 'edited'],
  ['checklist', 'type changed'],
  ['never', 'never enriched'],
  ['owner', 'flagged'],
];
const REASONS_TITLE =
  'A page can be due for more than one reason, so these needn’t add up to the Due figure.';

const typeLink = (t: string) => '/w/browse?type=' + encodeURIComponent(t);
const checksLink = (t: string) => '/enrichment?checks=' + encodeURIComponent(t);
const plural = (n: number, one: string, many: string) => `${fmtInt(n)} ${n === 1 ? one : many}`;
/** Rounded down, so 100% means every page of the type. */
export const enrichedShare = (t: EnrichmentCounts) =>
  t.total ? Math.floor((t.enriched * 100) / t.total) : 100;
const working = (t: EnrichmentCounts) => t.due > 0 || t.inProgress > 0;
const mostDue = (a: EnrichmentCounts, b: EnrichmentCounts) =>
  b.due - a.due || b.inProgress - a.inProgress || a.label.localeCompare(b.label, 'en-GB');

function reasonText(t: EnrichmentCounts) {
  return REASONS.filter(([k]) => t.reasons[k] > 0)
    .map(([k, words]) => `${fmtInt(t.reasons[k])} ${words}`)
    .join(' · ');
}

function Row({ t }: { t: EnrichmentCounts }) {
  const share = enrichedShare(t);
  const why = reasonText(t);
  return (
    <tr data-type={t.type}>
      <th scope="row" className="enrich-type">
        <Link to={typeLink(t.type)}>{t.label}</Link>
        <div className="muted small-text" title={REASONS_TITLE}>
          <span className="enrich-share-inline">
            {share}% enriched{why ? ' · ' : ''}
          </span>
          {why}
        </div>
      </th>
      <td className="num enrich-share">
        <span className="enrich-bar" aria-hidden="true">
          <span style={{ width: share + '%' }} />
        </span>
        <span className="enrich-share-n">{share}%</span>
      </td>
      <td className="num enrich-due">
        <strong>{fmtInt(t.due)}</strong>
        {t.inProgress > 0 && <div className="muted small-text">+{fmtInt(t.inProgress)} in progress</div>}
        {/* TOOL-5: part of due, skipped or partly done and waiting for a change. */}
        {t.waiting > 0 && <div className="muted small-text">{fmtInt(t.waiting)} waiting</div>}
      </td>
      <td className="num enrich-checks">
        <Link to={checksLink(t.type)} aria-label={`${plural(t.checks, 'check', 'checks')} for ${t.label}`}>
          {fmtInt(t.checks)}
        </Link>
      </td>
    </tr>
  );
}

/** Keeps the last order while the pointer is over the table; new types go at the end, gone ones drop out. */
function useSteadyOrder(rows: EnrichmentCounts[]) {
  const order = useRef<string[]>([]);
  const [held, setHeld] = useState(false);
  const sorted = [...rows].sort(mostDue);
  if (held) {
    const byType = new Map(rows.map((t) => [t.type, t]));
    const kept = order.current.flatMap((k) => byType.get(k) ?? []);
    const added = sorted.filter((t) => !order.current.includes(t.type));
    const result = [...kept, ...added];
    order.current = result.map((t) => t.type);
    return { rows: result, hold: setHeld };
  }
  order.current = sorted.map((t) => t.type);
  return { rows: sorted, hold: setHeld };
}

export function EnrichmentSection({ types }: { types: EnrichmentCounts[] }) {
  const due = types.filter(working);
  const done = types.filter((t) => !working(t)).sort((a, b) => a.label.localeCompare(b.label, 'en-GB'));
  const { rows, hold } = useSteadyOrder(due);
  const sum = (k: 'due' | 'enriched' | 'checks' | 'inProgress' | 'waiting') =>
    types.reduce((n, t) => n + t[k], 0);
  const inProgress = sum('inProgress');
  const figures: [string, number][] = [
    ['Due', sum('due')],
    ['Enriched', sum('enriched')],
    ['Checks open', sum('checks')],
    ...(inProgress ? ([['In progress', inProgress]] as [string, number][]) : []),
    ...(sum('waiting') ? ([['Waiting', sum('waiting')]] as [string, number][]) : []),
  ];
  return (
    <section className="sweep-report enrichment-overview" aria-labelledby="enrichment-h">
      <div className="row row-between">
        <h3 id="enrichment-h">Enrichment</h3>
        <Link to="/enrichment">Manage enrichment</Link>
      </div>
      <dl className="enrich-summary" data-testid="enrichment-summary">
        {figures.map(([label, n]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{fmtInt(n)}</dd>
          </div>
        ))}
      </dl>
      {rows.length > 0 && (
        <table
          className="enrich-table"
          data-testid="enrichment-table"
          onPointerEnter={() => hold(true)}
          onPointerLeave={() => hold(false)}
        >
          <caption className="visually-hidden">Types with enrichment due, most due first</caption>
          <thead>
            <tr>
              <th scope="col">Type</th>
              <th scope="col" className="num enrich-share">
                Enriched
              </th>
              <th scope="col" className="num">
                Due
              </th>
              <th scope="col" className="num">
                Checks
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((t) => (
              <Row key={t.type} t={t} />
            ))}
          </tbody>
        </table>
      )}
      {types.length === 0 ? (
        <p className="enrich-done">All up to date</p>
      ) : (
        done.length > 0 && (
          <p className="enrich-done" data-testid="enrichment-done">
            <span aria-hidden="true">✓ </span>Up to date:{' '}
            {done.map((t, i) => (
              <span key={t.type}>
                {i > 0 && ', '}
                <Link to={typeLink(t.type)}>{t.label}</Link>
                {t.checks > 0 && (
                  <>
                    {' '}
                    (<Link to={checksLink(t.type)}>{plural(t.checks, 'check', 'checks')}</Link>)
                  </>
                )}
              </span>
            ))}
          </p>
        )
      )}
    </section>
  );
}
