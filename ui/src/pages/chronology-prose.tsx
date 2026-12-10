import { useState } from 'react';
import { api } from '../api';
import { Badge, Button, Empty, ErrorNote, Loading, useAction, useConfirm } from '../components';
import { fmtInt, fmtTime } from '../format';
import type { Resource } from '../hooks';
import { useScopedApi } from '../project';
import { Link } from '../router';

/**
 * v3 F14 (ADR 0084): the Chronology page's chronology prose clean-up.
 *
 * - Migration map: the full snapshots that hold the chronology page (newest first, with when retention removes them;
 *   the oldest still kept and those within 7 days of it are flagged), "Build the map" from the one the owner picks (the
 *   last before the migration; snapshots only, no LegendKeeper request), the active map's counts and notes, rebuild and
 *   discard. Once built, the map is stored: the snapshot's expiry no longer matters.
 * - Chronology prose: the newest check's coverage (never "clean" without it), "Run the prose check now" (the audit, free,
 *   one at a time), and the open findings by page with "Propose a fix" and "Apply fix…" (one job per page).
 * - E3: "This is row N's event…" for an event without a row.
 */

interface Counts {
  readonly mapped: number;
  readonly dateChanged: number;
  readonly kcyOnly: number;
  readonly onlyBefore: number;
  readonly onlyNow: number;
  readonly descriptionChanged: number;
  readonly oldUnreadable: number;
}
interface StoredMap {
  readonly id: string;
  readonly state: string;
  readonly before: { readonly snapshotId: string; readonly takenAt: number };
  readonly now: { readonly snapshotId: string; readonly takenAt: number; readonly baseSnapshotId: string };
  readonly previousMapId: string | null;
  readonly counts: Counts;
  readonly notes: readonly string[];
  readonly builtAt: number;
}
interface Candidate {
  readonly snapshotId: string;
  readonly takenAt: number;
  readonly state: string;
  readonly expiresAt: number;
  readonly oldestKept: boolean;
  readonly expiresSoon: boolean;
}
export interface MigrationMapResponse {
  readonly confirmed: boolean;
  readonly active: StoredMap | null;
  readonly activeNote?: string;
  readonly candidates: readonly Candidate[];
  readonly history: readonly StoredMap[];
  /** v3 F14.1: the rows whose old date the structural reader could not read (at most 100). */
  readonly oldUnreadable?: readonly {
    readonly rowId: string;
    readonly age: string;
    readonly text: string | null;
    readonly kcy: string | null;
  }[];
}
interface ProseFindingView {
  readonly id: number;
  readonly code: string;
  readonly message: string;
  readonly fix: string | null;
  readonly old: unknown;
  readonly new: unknown;
  readonly suggestions: unknown;
}
export interface ProseResponse {
  readonly last: {
    readonly summary: string;
    readonly finishedAt: number;
    readonly coverage: {
      readonly pagesInScope: number;
      readonly units: number;
      readonly excluded: Readonly<Record<string, number>>;
      readonly unitsExcluded: Readonly<Record<string, number>>;
      readonly missing: readonly {
        readonly id: string;
        readonly name: string;
        readonly pieces: readonly string[];
      }[];
      readonly counts: Readonly<Record<string, number>>;
      readonly notes: readonly string[];
      /** v3 F14.2: absent on a run before it. */
      readonly tableDescriptionCells?: number;
      readonly resolvedAsCurrent?: number;
      readonly abbreviatedRanges?: number;
    };
  } | null;
  readonly running: boolean;
  readonly pages: readonly {
    readonly page: { readonly id: string; readonly name: string | null };
    readonly findings: readonly ProseFindingView[];
  }[];
}

const COUNT_ROWS: { key: keyof Counts; label: string }[] = [
  { key: 'mapped', label: 'Rows mapped' },
  { key: 'dateChanged', label: 'Rows whose date changed' },
  { key: 'kcyOnly', label: 'Rows whose only change was their KCY' },
  { key: 'onlyBefore', label: 'Rows only before (deleted or replaced)' },
  { key: 'onlyNow', label: 'Rows only now (added)' },
  { key: 'descriptionChanged', label: 'Rows whose description also changed' },
  { key: 'oldUnreadable', label: 'Old dates the structural reader could not read' },
];

export function MigrationMapCard({ project }: { project: string | null }) {
  const r = useScopedApi<MigrationMapResponse>('/chronology/migration-map');
  const { run, busy } = useAction();
  const confirm = useConfirm();
  const [pick, setPick] = useState<string>('');
  if (!project) return null;
  if (!r.data) return r.error ? <ErrorNote error={r.error} onRetry={r.reload} /> : <Loading />;
  const d = r.data;
  const build = async () => {
    const c = d.candidates.find((x) => x.snapshotId === pick);
    if (!c) return;
    const ok = await confirm({
      title: d.active ? 'Rebuild the migration map?' : 'Build the migration map?',
      message: (
        <>
          <p>
            “Before” is the full snapshot of {fmtTime(c.takenAt)}; “now” the newest snapshot and its changes.
            It reads snapshots only: no request to LegendKeeper.
          </p>
          {d.active && <p>The current map is kept, replaced; findings made from it name it.</p>}
        </>
      ),
      confirmLabel: d.active ? 'Rebuild' : 'Build',
    });
    if (!ok) return;
    await run(
      () => api.post('/chronology/migration-map', { confirm: true, project, snapshotId: pick }),
      'The migration map is built.',
    );
    r.reload();
  };
  const discard = async () => {
    if (!d.active) return;
    const ok = await confirm({
      title: 'Discard the migration map?',
      message: (
        <p>The prose check then checks KCYs only, until a map is built again. The map is kept, discarded.</p>
      ),
      confirmLabel: 'Discard',
    });
    if (!ok) return;
    await run(() =>
      api.post('/chronology/migration-map/discard', { confirm: true, project, mapId: d.active!.id }),
    );
    r.reload();
  };
  return (
    <section className="card table-wrap" aria-labelledby="chronology-map-h">
      <h2 id="chronology-map-h">Migration map</h2>
      <p className="muted small-text">
        After a calendar migration, the map gives each chronology row its date and KCY before and now (rows
        joined by their id). The prose check uses it to find old dates and KCYs in Main CANON. Build it from
        the last full snapshot before the migration.
      </p>
      {!d.confirmed && <p className="warn">Confirm the chronology first.</p>}
      {d.active ? (
        <>
          <p data-map-active>
            Active map <code>{d.active.id}</code>, built {fmtTime(d.active.builtAt)}: before{' '}
            <code>{d.active.before.snapshotId}</code> ({fmtTime(d.active.before.takenAt)}), now{' '}
            <code>{d.active.now.snapshotId}</code> ({fmtTime(d.active.now.takenAt)}).
          </p>
          {d.activeNote && <p className="muted small-text">{d.activeNote}</p>}
          <table data-map-counts>
            <tbody>
              {COUNT_ROWS.map((c) => (
                <tr key={c.key}>
                  <th scope="row">{c.label}</th>
                  <td>{fmtInt(d.active!.counts[c.key])}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {d.oldUnreadable && d.oldUnreadable.length > 0 && (
            <>
              <p className="small-text">Old dates the structural reader could not read:</p>
              <ul className="small-text">
                {d.oldUnreadable.map((u) => (
                  <li key={u.rowId}>
                    “{u.text ?? ''}”{u.kcy ? ` (${u.kcy})` : ''}, {u.age}, row {u.rowId}
                  </li>
                ))}
              </ul>
            </>
          )}
          {d.active.notes.map((n, i) => (
            <p key={i} className="muted small-text">
              {n}
            </p>
          ))}
          <Button className="small" disabled={busy} onClick={() => void discard()}>
            Discard the map…
          </Button>
        </>
      ) : (
        <Empty>No migration map is built: the prose check checks KCYs only.</Empty>
      )}
      <h3>Full snapshots holding the chronology</h3>
      {d.candidates.length === 0 ? (
        <Empty>No full snapshot holds the chronology page.</Empty>
      ) : (
        <table data-map-candidates>
          <thead>
            <tr>
              <th />
              <th>Taken</th>
              <th>Kept until</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {d.candidates.map((c) => (
              <tr key={c.snapshotId}>
                <td>
                  <input
                    type="radio"
                    name="map-before"
                    aria-label={`Use the snapshot of ${fmtTime(c.takenAt)}`}
                    checked={pick === c.snapshotId}
                    onChange={() => setPick(c.snapshotId)}
                  />
                </td>
                <td>
                  {fmtTime(c.takenAt)} <code className="small-text">{c.snapshotId}</code>
                </td>
                <td>{fmtTime(c.expiresAt)}</td>
                <td>
                  {c.oldestKept && <Badge tone="warn">oldest still kept</Badge>}{' '}
                  {c.expiresSoon && <Badge tone="bad">expires within 7 days</Badge>}{' '}
                  {c.state !== 'complete' && <Badge tone="warn">{c.state}</Badge>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Button disabled={busy || !pick || !d.confirmed} onClick={() => void build()}>
        {d.active ? 'Rebuild the map from this snapshot…' : 'Build the map from this snapshot…'}
      </Button>
    </section>
  );
}

const CODE: Record<string, { label: string; tone: 'ok' | 'warn' | 'bad' | 'info' | 'neutral' }> = {
  chronology_prose_kcy: { label: 'KCY', tone: 'warn' },
  chronology_prose_old_date: { label: 'Old date', tone: 'warn' },
  chronology_prose_review: { label: 'For the author', tone: 'info' },
  chronology_prose_unreadable: { label: 'Unreadable', tone: 'neutral' },
};

export function ProseCard({ project }: { project: string | null }) {
  const r: Resource<ProseResponse> = useScopedApi<ProseResponse>('/chronology/prose');
  const { run, busy } = useAction();
  const confirm = useConfirm();
  if (!project) return null;
  if (!r.data) return r.error ? <ErrorNote error={r.error} onRetry={r.reload} /> : <Loading />;
  const d = r.data;
  const runNow = async () => {
    await run(
      () => api.post('/chronology/prose/run', { confirm: true, project }),
      'The prose check is running.',
    );
    r.reload();
  };
  const fix = async (findingId: number, propose: boolean, name: string | null) => {
    if (!propose) {
      const ok = await confirm({
        title: 'Apply this page’s fixes?',
        message: (
          <p>
            Every open fixable prose finding of {name ?? 'the page'} is applied as one job: each mention found
            again where the audit found it, replaced in its one text run, read back. Follow it on the Jobs
            page.
          </p>
        ),
        confirmLabel: 'Apply fix',
      });
      if (!ok) return;
    }
    await run(
      () =>
        api.post(`/audits/findings/${findingId}/propose-fix`, {
          confirm: true,
          project,
          ...(propose ? { propose: true } : {}),
        }),
      propose ? 'Proposed: approve it on the Proposals page.' : 'Applied as one job.',
    );
    r.reload();
  };
  const c = d.last?.coverage;
  return (
    <section className="card table-wrap" aria-labelledby="chronology-prose-h">
      <h2 id="chronology-prose-h">Chronology prose {d.running && <Badge tone="info">running</Badge>}</h2>
      <p className="muted small-text">
        Dates and KCYs in Main CANON prose, checked against the calendar engine and the migration map, from
        the snapshots (no request to LegendKeeper). It runs with the nightly audit. Fixable findings are
        applied one page at a time; the rest are for the author. The automation codes are on the{' '}
        <Link to="/automation">Automation</Link> page.
      </p>
      <p data-prose-summary>{d.last ? d.last.summary : 'The prose check has not run yet.'}</p>
      {c && (
        <p className="muted small-text" data-prose-coverage>
          {fmtInt(c.pagesInScope)} pages in scope, {fmtInt(c.units)} units scanned
          {c.tableDescriptionCells !== undefined &&
            `, ${fmtInt(c.tableDescriptionCells)} table description cells`}
          {c.resolvedAsCurrent !== undefined && `; resolved as current ${fmtInt(c.resolvedAsCurrent)}`}
          {c.abbreviatedRanges !== undefined && `; abbreviated ranges read ${fmtInt(c.abbreviatedRanges)}`}
          {Object.keys(c.unitsExcluded).length > 0 &&
            `; left out inside them: ${Object.entries(c.unitsExcluded)
              .map(([k, v]) => `${k} ${fmtInt(v)}`)
              .join(', ')}`}
          {c.missing.length > 0 &&
            `; not fully in the index: ${c.missing
              .slice(0, 10)
              .map((m) => m.name)
              .join(', ')}${c.missing.length > 10 ? ' …' : ''}`}
          {c.notes.length > 0 && ` ${c.notes.join(' ')}`}
        </p>
      )}
      <Button disabled={busy || d.running} onClick={() => void runNow()}>
        Run the prose check now
      </Button>
      {d.pages.length === 0 ? (
        <Empty>No open chronology prose finding.</Empty>
      ) : (
        <table data-prose-pages>
          <thead>
            <tr>
              <th>Page</th>
              <th>Findings</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {d.pages.map((p) => {
              const fixable = p.findings.find((f) => f.fix !== null);
              return (
                <tr key={p.page.id}>
                  <td>{p.page.name ?? p.page.id}</td>
                  <td>
                    <ul className="plain">
                      {p.findings.map((f) => (
                        <li key={f.id}>
                          <Badge tone={CODE[f.code]?.tone ?? 'neutral'}>
                            {CODE[f.code]?.label ?? f.code}
                          </Badge>{' '}
                          {typeof f.old === 'string' && typeof f.new === 'string' ? (
                            <>
                              <del>{f.old}</del> → <ins>{f.new}</ins>{' '}
                            </>
                          ) : null}
                          <span className="small-text">{f.message}</span>
                          {Array.isArray(f.suggestions) && f.suggestions.length > 0 && (
                            <div className="muted small-text">
                              Suggestion:{' '}
                              {(f.suggestions as unknown[]).filter((x) => typeof x === 'string').join('; ')}
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  </td>
                  <td>
                    {fixable && (
                      <>
                        <Button
                          className="small"
                          disabled={busy}
                          onClick={() => void fix(fixable.id, true, p.page.name)}
                        >
                          Propose a fix
                        </Button>{' '}
                        <Button disabled={busy} onClick={() => void fix(fixable.id, false, p.page.name)}>
                          Apply fix…
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

interface EventRowCandidate {
  readonly rowId: string;
  readonly index: number;
  readonly date: string;
  readonly description: string;
  readonly days: number | null;
  readonly sharedWords: readonly string[];
  readonly namePrefix: boolean;
}

/** E3: "This is row N's event…": the candidate rows (nearest by date and name), and the owner's pick records the link. */
export function EventRowChoice({
  project,
  age,
  eventId,
  onLinked,
}: {
  project: string;
  age: string;
  eventId: string;
  onLinked: () => void;
}) {
  const { run, busy } = useAction();
  const [list, setList] = useState<readonly EventRowCandidate[] | null>(null);
  const load = async () => {
    const r = await run(() =>
      api.get<{ candidates: EventRowCandidate[] }>(
        `/chronology/event-rows?project=${encodeURIComponent(project)}&age=${encodeURIComponent(age)}&eventId=${encodeURIComponent(eventId)}`,
      ),
    );
    if (r) setList(r.candidates);
  };
  const link = async (c: EventRowCandidate) => {
    await run(
      () => api.post('/chronology/event-row', { confirm: true, project, age, eventId, rowId: c.rowId }),
      `Linked to row ${c.index + 1}: run the check, then apply its date fix if the dates differ.`,
    );
    onLinked();
  };
  if (list === null)
    return (
      <Button className="small" disabled={busy} onClick={() => void load()}>
        This is row N’s event…
      </Button>
    );
  if (list.length === 0) return <span className="muted small-text">No row is near it by date or name.</span>;
  return (
    <ul className="plain" data-event-rows>
      {list.map((c) => (
        <li key={c.rowId}>
          <Button className="small" disabled={busy} onClick={() => void link(c)}>
            Row {c.index + 1}
          </Button>{' '}
          {c.date}: {c.description.slice(0, 80)}
          <span className="muted small-text">
            {c.days !== null ? ` (${fmtInt(c.days)} days away)` : ''}
            {c.namePrefix ? ', its name starts the row' : ''}
            {c.sharedWords.length > 0 ? `, shares “${c.sharedWords.join('”, “')}”` : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}
