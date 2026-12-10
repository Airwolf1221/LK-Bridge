import { useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, inBackground } from '../api';
import { Badge, Button, Empty, ErrorNote, Loading, PageHeader, useAction, useConfirm } from '../components';
import { fmtAgo, fmtInt, fmtTime, principalText } from '../format';
import { useApi, useNow, type Resource } from '../hooks';
import { useProject, useScopedApi } from '../project';
import { Link } from '../router';
import { rowCandidates, tieFromError, TieChoices, type TieCandidate } from './chronology-ties';
import { UndatedCard } from './undated-events';
import { EventRowChoice, MigrationMapCard, ProseCard } from './chronology-prose';
import type {
  ChronologyAutomationResponse,
  ChronologyAgeSummary,
  ChronologyCheckResponse,
  ChronologyEvidence,
  ChronologyFindView,
  ChronologyFinding,
  ChronologyFindingKind,
  ChronologyProposeFixResponse,
  ChronologyLookupView,
  ChronologyRecordView,
  ChronologyRecordsResponse,
  ChronologySplitPlan,
  ChronologySplitPlanResponse,
  ChronologySplitRecord,
  ChronologySplitsResponse,
  ChronologyStyle,
  ChronologyTableOnlyResponse,
  ChronologyView,
} from '../types';

/**
 * Chronology (v2 D1, ADR 0038): the chronology sync of the selected project. Three cards:
 *
 * - Settings: what the lookup by name finds in the repository tree, "Read the chronology" (the calendar, the Main table,
 *   each age table and timeline: about 3 requests per age), and the owner's confirmation of what it found, including
 *   how the tables write dates and KCY values (learned from the rows; editable before confirming). Until confirmed,
 *   the chronology tools refuse. Every change is audited.
 * - Chronology check: its last run and findings, and "Run the check now". It reads only and never repairs. v2 E6 (ADR
 *   0048): each age's dates as read (plain, qualified by their anchor, unreadable, table-only) and how each row and event
 *   were paired; "Apply fix" (v3 F12: confirmed, then one job) for an event without a row (deleted, only the event); a fix that changes an event's
 *   shape asks first; "Table-only" for a row the owner never wants on the timeline.
 * - Table-only rows (v2 E6): the marks, which hold while the row's text is unchanged; "Clear the mark".
 * - Changes: the record each timeline tool's job writes, newest first, with "Mark resolved" for a change that stopped
 *   part-way and was fixed by hand (audited).
 */
export function ChronologyPage() {
  const { selected } = useProject();
  const settings = useApi<ChronologyView>(
    selected ? `/projects/${encodeURIComponent(selected)}/chronology` : null,
  );
  const check = useScopedApi<ChronologyCheckResponse>('/chronology/check');
  const records = useScopedApi<ChronologyRecordsResponse>('/chronology/records?limit=200');
  const tableOnly = useScopedApi<ChronologyTableOnlyResponse>('/chronology/table-only');
  // v3 F10 (ADR 0078, C5): what the automation synced, and when it last ran.
  const automation = useScopedApi<ChronologyAutomationResponse>('/chronology/automation');
  const reloadAll = () => {
    settings.reload();
    check.reload();
    records.reload();
    tableOnly.reload();
    automation.reload();
  };
  return (
    <>
      <PageHeader title="Chronology" project={selected}>
        <button type="button" className="small" onClick={reloadAll}>
          Refresh
        </button>
      </PageHeader>
      <p className="muted">
        The chronology sync: each age’s table and its timeline, kept in step by the timeline tools. The table
        is the authority; the timeline is a derived view of it.
      </p>
      {selected ? <SettingsCard project={selected} v={settings} /> : <Empty>No project is selected.</Empty>}
      <CheckCard project={selected} r={check} onMarked={tableOnly.reload} />
      <TableOnlyCard project={selected} r={tableOnly} check={check.data?.last ?? null} />
      {/* v3 F15 (ADR 0090): splitting an age's table into parts by year. */}
      <SplitCard project={selected} check={check.data?.last ?? null} onDone={reloadAll} />
      <AutomationCard r={automation} />
      {/* v3 F14 (ADR 0084): the migration map and the chronology prose check. */}
      <MigrationMapCard project={selected} />
      <ProseCard project={selected} />
      <UndatedCard key={selected} project={selected} />
      <RecordsCard project={selected} r={records} />
    </>
  );
}

// ================================================================================================ settings

const findText = (f: ChronologyFindView['resource']): string =>
  f.status === 'found'
    ? `found: ${f.path} (${f.id})`
    : f.status === 'missing'
      ? `no resource named “${f.name}” in the repository tree`
      : `${f.candidates.length} resources named “${f.name}”: ${f.candidates.map((c) => c.path).join('; ')}`;

/** A separator or sign, quoted so that spaces show (" - "); an empty one reads as none. */
function Sep({ value }: { value: string }) {
  return (
    <>
      <code>&quot;{value}&quot;</code>
      {value === '' && <span className="muted small-text"> (none)</span>}
    </>
  );
}

type StyleKey =
  | 'date.rangeSeparator'
  | 'date.yearGrouping'
  | 'kcy.grouping'
  | 'kcy.minus'
  | 'kcy.rangeSeparator'
  | 'kcy.sameYearRange';
const STYLE_ROWS: { key: StyleKey; label: string }[] = [
  { key: 'date.rangeSeparator', label: 'Date range separator' },
  { key: 'date.yearGrouping', label: 'Year thousands separator' },
  { key: 'kcy.grouping', label: 'KCY thousands separator' },
  { key: 'kcy.minus', label: 'KCY minus sign' },
  { key: 'kcy.rangeSeparator', label: 'KCY range separator' },
  { key: 'kcy.sameYearRange', label: 'KCY of a range inside one year' },
];
const SAME_YEAR: Record<'single' | 'range', string> = {
  single: 'one value',
  range: 'a range with the same value at both ends',
};

const styleValue = (s: ChronologyStyle, k: StyleKey): string => {
  const [group, field] = k.split('.') as ['date' | 'kcy', string];
  return (s[group] as Record<string, string>)[field] ?? '';
};
const withStyle = (s: ChronologyStyle, k: StyleKey, value: string): ChronologyStyle => {
  const [group, field] = k.split('.') as ['date' | 'kcy', string];
  return { ...s, [group]: { ...s[group], [field]: value } };
};
const evidenceOf = (l: ChronologyLookupView, k: StyleKey): ChronologyEvidence | null => {
  if (!l.style) return null;
  const [group, field] = k.split('.') as ['date' | 'kcy', string];
  return (l.style[group] as Record<string, ChronologyEvidence>)[field] ?? null;
};

function SettingsCard({ project, v }: { project: string; v: Resource<ChronologyView> }) {
  const { run, busy } = useAction();
  const confirm = useConfirm();
  const [lookup, setLookup] = useState<ChronologyLookupView | null>(null);
  const [style, setStyle] = useState<ChronologyStyle | null>(null);
  const path = `/projects/${encodeURIComponent(project)}/chronology`;

  const read = () =>
    void run(() => api.post<ChronologyLookupView>(`${path}/lookup`), 'The chronology has been read.').then(
      (r) => {
        if (!r) return;
        setLookup(r);
        setStyle(r.proposed?.style ?? r.style?.proposed ?? null);
      },
    );

  // v3 F14 (ADR 0084, E1): an age whose table document changed: how many links and table-only marks moved with it.
  const [moved, setMoved] = useState<
    readonly { age: string; links: number; tableOnly: number; noRow: number; unread?: boolean }[]
  >([]);
  const put = (body: Record<string, unknown>, ok: string) =>
    void run(
      () =>
        api.put<
          ChronologyView & {
            moved?: { age: string; links: number; tableOnly: number; noRow: number; unread?: boolean }[];
          }
        >(path, { ...body, confirm: true }),
      ok,
    ).then((r) => {
      if (!r) return;
      setMoved(r.moved ?? []);
      v.set(() => r);
      setLookup(null);
      setStyle(null);
    });

  const confirmSettings = (l: ChronologyLookupView) => {
    const proposed = l.proposed;
    if (!proposed) return;
    const settings = { ...proposed, ...(style ? { style } : {}) };
    void confirm({
      title: `Confirm the chronology settings for ${project}?`,
      message: (
        <p>
          {l.found.length} {l.found.length === 1 ? 'age' : 'ages'} ({l.found.map((a) => a.name).join(', ')})
          {l.calendar ? `, the calendar ${l.calendar.name}` : ''}. The chronology tools use these settings
          from the next call.
        </p>
      ),
      confirmLabel: 'Confirm',
    }).then((yes) => yes && put({ settings }, 'Chronology settings confirmed.'));
  };

  const reset = () =>
    void confirm({
      title: `Clear the chronology settings for ${project}?`,
      message: (
        <p>
          The confirmed resource, calendar, documents and writing style are forgotten. The chronology tools
          refuse until the chronology is read and confirmed again.
        </p>
      ),
      confirmLabel: 'Clear the settings',
      danger: true,
    }).then((yes) => yes && put({ reset: true }, 'Chronology settings cleared.'));

  if (!v.data) return v.error ? <ErrorNote error={v.error} onRetry={v.reload} /> : <Loading />;
  const d = v.data;
  const c = d.config;
  const docName = (id: string | null): ReactNode => {
    if (!id) return '–';
    const all = [d.find.main, ...d.find.ages.flatMap((a) => [a.table, a.timeline])];
    const doc = all.find((x) => x?.id === id);
    return (
      <>
        {doc && <>{doc.name} </>}
        <span className="mono small-text">{id}</span>
      </>
    );
  };
  return (
    <section className="card" aria-labelledby="chronology-settings-h">
      <h2 id="chronology-settings-h">
        Settings {d.ready.ok ? <Badge tone="ok">confirmed</Badge> : <Badge tone="warn">not confirmed</Badge>}
      </h2>
      <p className="muted small-text">
        Until these settings are confirmed, the chronology tools refuse. The table is the authority; the
        timeline is a derived view.
      </p>
      {c.problem && <p className="note note-warn small-text">{c.problem}</p>}
      {moved.length > 0 && (
        <p className="note small-text" data-records-moved>
          {moved
            .map((m) =>
              m.unread
                ? `${m.age}: its new table could not be read, so its links stayed where they were.`
                : `${m.age}: ${m.links} link${m.links === 1 ? '' : 's'} and ${m.tableOnly} table-only mark${m.tableOnly === 1 ? '' : 's'} moved to the new table; ${m.noRow} had no row there.`,
            )
            .join(' ')}
        </p>
      )}
      {!d.ready.ok && (
        <p className="note note-warn small-text" data-testid="chronology-ready">
          {d.ready.code && <span className="mono">{d.ready.code}</span>} {d.ready.message}
        </p>
      )}

      <h3>Confirmed settings</h3>
      {c.confirmed ? (
        <>
          <dl className="kv">
            <dt>Resource</dt>
            <dd>
              <span className="mono small-text">{c.resourceId ?? '–'}</span>
            </dd>
            <dt>Calendar</dt>
            <dd>
              <span className="mono small-text">{c.calendarId ?? '–'}</span>
              {c.calendarId && !d.calendarCached && <span className="muted small-text"> (not read yet)</span>}
            </dd>
            <dt>Main document</dt>
            <dd>{docName(c.mainDocumentId)}</dd>
            <dt>Confirmed</dt>
            <dd>{c.confirmedAt ? fmtTime(c.confirmedAt) : '–'}</dd>
          </dl>
          <div className="table-wrap">
            <table aria-label="Confirmed ages">
              <thead>
                <tr>
                  <th>Age</th>
                  <th>Table document</th>
                  <th>Timeline document</th>
                  <th>Lane</th>
                  <th>Main row</th>
                </tr>
              </thead>
              <tbody>
                {c.ages.map((a) => (
                  <tr key={a.name}>
                    <td>{a.name}</td>
                    <td>{docName(a.tableDocumentId)}</td>
                    <td>{docName(a.timelineDocumentId)}</td>
                    <td>
                      {a.laneName} <span className="mono small-text">{a.laneId}</span>
                    </td>
                    <td>
                      <span className="mono small-text">{a.mainRowId}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <Empty>Nothing is confirmed yet.</Empty>
      )}

      <h3>Found in the repository tree</h3>
      <p className="muted small-text">By name, without any LegendKeeper request.</p>
      <dl className="kv">
        <dt>Resource “{c.names.resource}”</dt>
        <dd>{findText(d.find.resource)}</dd>
        <dt>Main document “{c.names.mainDocument}”</dt>
        <dd>
          {d.find.main ? (
            <>
              {d.find.main.name} <span className="mono small-text">{d.find.main.id}</span>
            </>
          ) : (
            'not found'
          )}
        </dd>
      </dl>
      {d.find.ages.length > 0 && (
        <div className="table-wrap">
          <table aria-label="Ages found in the tree">
            <thead>
              <tr>
                <th>Age</th>
                <th>Table document</th>
                <th>Timeline document</th>
              </tr>
            </thead>
            <tbody>
              {d.find.ages.map((a) => (
                <tr key={a.name}>
                  <td>{a.name}</td>
                  <td>
                    {a.table ? (
                      <>
                        {a.table.name} <span className="mono small-text">{a.table.id}</span>
                      </>
                    ) : (
                      'not found'
                    )}
                  </td>
                  <td>
                    {a.timeline ? (
                      <>
                        {a.timeline.name} <span className="mono small-text">{a.timeline.id}</span>
                      </>
                    ) : (
                      'not found'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Problems list={d.find.problems} />

      <div className="row mt">
        <Button variant="primary" busy={busy} onClick={read}>
          Read the chronology
        </Button>
        <Button variant="danger" busy={busy} onClick={reset}>
          Clear the chronology settings
        </Button>
      </div>
      <p className="muted small-text">
        Reading the chronology reads the calendar, the Main table, and each age’s table and timeline: about
        three requests per age.
      </p>

      {lookup && (
        <LookupResult
          lookup={lookup}
          style={style}
          onStyle={setStyle}
          busy={busy}
          onConfirm={() => confirmSettings(lookup)}
        />
      )}
    </section>
  );
}

function Problems({ list }: { list: string[] }) {
  if (list.length === 0) return null;
  return (
    <ul className="note note-warn small-text" aria-label="Problems">
      {list.map((p) => (
        <li key={p}>{p}</li>
      ))}
    </ul>
  );
}

function LookupResult({
  lookup: l,
  style,
  onStyle,
  busy,
  onConfirm,
}: {
  lookup: ChronologyLookupView;
  style: ChronologyStyle | null;
  onStyle: (s: ChronologyStyle) => void;
  busy: boolean;
  onConfirm: () => void;
}) {
  return (
    <section aria-label="What reading the chronology found" className="mt">
      <h3>What reading the chronology found</h3>
      <dl className="kv">
        <dt>Requests made</dt>
        <dd>{fmtInt(l.requests)}</dd>
        <dt>Resource</dt>
        <dd>{findText(l.resource)}</dd>
        <dt>Calendar</dt>
        <dd>
          {l.calendar ? (
            <>
              {l.calendar.name} <span className="mono small-text">{l.calendar.id}</span>
              {l.calendar.eras.length > 0 && (
                <span className="muted small-text">
                  {' '}
                  · eras: {l.calendar.eras.map((e) => (e.abbr ? `${e.name} (${e.abbr})` : e.name)).join(', ')}
                </span>
              )}
            </>
          ) : (
            'not found'
          )}
        </dd>
      </dl>
      {l.found.length > 0 && (
        <div className="table-wrap">
          <table aria-label="Ages read">
            <thead>
              <tr>
                <th>Age</th>
                <th>Era</th>
                <th className="num">Rows</th>
                <th>Main count</th>
                <th>Lane</th>
                <th>Problems</th>
              </tr>
            </thead>
            <tbody>
              {l.found.map((a) => (
                <tr key={a.name}>
                  <td>{a.name}</td>
                  <td>{a.era}</td>
                  <td className="num">{fmtInt(a.rows)}</td>
                  <td>{a.count}</td>
                  <td>{a.laneName}</td>
                  <td>{a.problems.length === 0 ? '–' : a.problems.join('; ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Problems list={l.problems} />

      {l.style && (
        <>
          <h3>How the tables write dates and KCY values</h3>
          <p className="muted small-text">
            Learned from the rows. Where the rows show nothing, the default is proposed. Check each value, and
            change it before confirming if the tables should be written differently.
          </p>
          <div className="table-wrap">
            <table aria-label="Writing style">
              <thead>
                <tr>
                  <th>Aspect</th>
                  <th>The rows show</th>
                  <th>Rows</th>
                  <th>Examples</th>
                  {l.proposed && style && <th>To confirm</th>}
                </tr>
              </thead>
              <tbody>
                {STYLE_ROWS.map(({ key, label }) => {
                  const e = evidenceOf(l, key);
                  const id = `chron-style-${key.replace('.', '-')}`;
                  return (
                    <tr key={key} data-style={key}>
                      <td>{label}</td>
                      <td>
                        {!e || e.value === null ? (
                          <span className="muted">not shown by the rows</span>
                        ) : key === 'kcy.sameYearRange' ? (
                          (SAME_YEAR[e.value as 'single' | 'range'] ?? e.value)
                        ) : (
                          <Sep value={e.value} />
                        )}
                      </td>
                      <td>
                        {e && Object.keys(e.seen).length > 0
                          ? Object.entries(e.seen).map(([val, n]) => (
                              <span key={val} className="small-text">
                                {key === 'kcy.sameYearRange' ? val : <Sep value={val} />}: {fmtInt(n)}{' '}
                              </span>
                            ))
                          : '–'}
                      </td>
                      <td>
                        {e && e.examples.length > 0
                          ? e.examples.slice(0, 3).map((x, i) => (
                              <span key={i}>
                                {i > 0 && ' · '}
                                <code className="small-text">{x}</code>
                              </span>
                            ))
                          : '–'}
                      </td>
                      {l.proposed && style && (
                        <td>
                          <label className="offscreen" htmlFor={id}>
                            {label}
                          </label>
                          {key === 'kcy.sameYearRange' ? (
                            <select
                              id={id}
                              value={style.kcy.sameYearRange}
                              onChange={(ev) => onStyle(withStyle(style, key, ev.target.value))}
                            >
                              <option value="single">{SAME_YEAR.single}</option>
                              <option value="range">{SAME_YEAR.range}</option>
                            </select>
                          ) : (
                            <input
                              id={id}
                              className="mono"
                              size={6}
                              value={styleValue(style, key)}
                              onChange={(ev) => onStyle(withStyle(style, key, ev.target.value))}
                            />
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {l.style.conflicts.length > 0 && (
            <div className="note note-warn small-text">
              The rows write these more than one way; choose one before confirming:{' '}
              {l.style.conflicts.join(', ')}.
            </div>
          )}
        </>
      )}

      {l.proposed ? (
        <div className="row mt">
          <Button variant="primary" busy={busy} onClick={onConfirm}>
            Confirm these settings
          </Button>
        </div>
      ) : (
        <p className="note note-warn small-text">
          Nothing can be confirmed yet: something is missing (see the problems above).
        </p>
      )}
    </section>
  );
}

// ================================================================================================== check

/** v3 F15 (ADR 0090): the part of a split age a count or order finding is of. */
const partOf = (f: ChronologyFinding): { tableDocumentId?: string } =>
  typeof f.detail?.tableDocumentId === 'string' ? { tableDocumentId: f.detail.tableDocumentId } : {};

/** v3 F15: a size in KB, as the settings give it. */
const kbText = (bytes: number): string => `${fmtInt(Math.round(bytes / 1024))} KB`;

const KIND: Record<ChronologyFindingKind, string> = {
  row_without_event: 'Row without an event',
  date_mismatch: 'Row and event disagree about the date',
  name_drift: 'Event name’s date out of step with its row',
  event_without_row: 'Event without a row',
  row_out_of_order: 'Row out of order',
  wrong_kcy: 'Wrong KCY',
  count_mismatch: 'Count mismatch',
  wrong_uri: 'Event link not to its table',
  unreadable_date: 'Date the engine cannot read',
  event_in_tie: 'Event in a tie',
  date_text_differs: 'Written differently',
  // v3 F15 (ADR 0090)
  row_in_wrong_part: 'Row in the wrong part',
  // v3 F15.1
  main_link_label: 'Main link label is not the document’s name',
  parts_out_of_order: 'Part documents out of order',
  table_size_warning: 'Table nearing the size limit',
  table_split_due: 'Table due to be split',
  not_found: 'Not found',
};
const CHECK_STATE: Record<string, { text: string; tone: 'ok' | 'warn' | 'bad' | 'info' }> = {
  running: { text: 'running', tone: 'info' },
  succeeded: { text: 'finished', tone: 'ok' },
  failed: { text: 'failed', tone: 'bad' },
};

/** A finding's detail field as text (an empty string when it is not one). */
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** v2 E6 (ADR 0048): how a pair was made, in words. */
const PAIRED_BY: Record<string, string> = {
  link: 'the bridge’s link',
  'date+name': 'date and name',
  date: 'date alone',
  // v3 F2.1
  plain: 'plain row preferred over qualified anchor',
  'start+year': 'the same start and final year',
  'start+end': 'the same start and end',
  'start+shape': 'the same start and shape',
  name: 'the name',
  start: 'the same start',
};

/** v3 F2.1: the owner's choice in a tie (decision 2 and 3 of the F2.1 amendments). */
type TieChoice =
  | { readonly eventId: string; readonly rowId?: string }
  | { readonly createNew: true }
  | { readonly rowId: string; readonly eventId: string };

function CheckCard({
  project,
  r,
  onMarked,
}: {
  project: string | null;
  r: Resource<ChronologyCheckResponse>;
  onMarked: () => void;
}) {
  const { run, busy } = useAction();
  const confirm = useConfirm();
  const now = useNow();
  // After "Run the check now", poll a few times even before the run shows as running.
  const [kick, setKick] = useState(0);
  const running = r.data?.running === true;
  const { reload } = r;
  useEffect(() => {
    if (!running && kick <= 0) return;
    // CR-2026-11-R4: the card's own refresh, not the owner's use of the session.
    const t = setInterval(() => {
      inBackground(reload);
      setKick((n) => Math.max(0, n - 1));
    }, 2000);
    return () => clearInterval(t);
  }, [running, kick, reload]);

  // "Propose a fix": one `sync_timeline_event` proposal for the finding's row, or (a count mismatch) one proposal
  // setting the age's Main count to its table's row count; the owner approves it as normal.
  const [proposing, setProposing] = useState<string | null>(null);
  const [proposed, setProposed] = useState<Record<string, string>>({});
  // v3 F2.1: a refused fix's candidates, by finding: each with "Use this event" (or "Pair with this row").
  const [ties, setTies] = useState<Record<string, TieCandidate[]>>({});
  /**
   * v3 F12 (ADR 0081): every fix is one confirmed action: the dialog says what it does, then it runs at once as one job
   * (no proposal to approve next). A fix that changes an event's shape says so in its own dialog instead.
   */
  const confirmApply = (f: ChronologyFinding) =>
    confirm({
      title: f.kind === 'event_without_row' ? 'Delete this event?' : 'Apply this fix?',
      message: (
        <>
          <p>{f.message}</p>
          <p className="small-text">
            It runs at once as one job, checked again against the table and the timeline as they are now;
            follow it on the Jobs page.
          </p>
        </>
      ),
      confirmLabel: f.kind === 'event_without_row' ? 'Delete the event' : 'Apply fix',
    });
  const propose = async (f: ChronologyFinding, key: string, choice?: TieChoice) => {
    if (choice) return proposeChoice(f, key, choice);
    const shapeAsked = typeof f.detail?.shapeChange === 'string' && !REPAIR_KIND[f.kind];
    if (!shapeAsked && !(await confirmApply(f))) return;
    const rowId = typeof f.detail?.rowId === 'string' ? f.detail.rowId : null;
    const count = f.kind === 'count_mismatch';
    // v2 E6 (ADR 0048): an event without a row: the proposal deletes only the event.
    const eventId =
      f.kind === 'event_without_row' && typeof f.detail?.eventId === 'string' ? f.detail.eventId : null;
    // v3 F10 (ADR 0078): the four repairs (a KCY from the calendar, a date in the confirmed style, an event's link,
    // the rows in calendar order).
    const repair = REPAIR_KIND[f.kind];
    if (repair) {
      const id = repair === 'uri' ? (typeof f.detail?.eventId === 'string' ? f.detail.eventId : null) : rowId;
      const ageWide = repair === 'order' || repair === 'label' || repair === 'tabs';
      if (!ageWide && !id) return;
      setProposing(key);
      void run(() =>
        api.post<ChronologyProposeFixResponse>('/chronology/propose-fix', {
          confirm: true,
          project,
          age: f.age,
          kind: repair,
          ...(repair === 'uri'
            ? { eventId: id }
            : repair === 'order'
              ? partOf(f)
              : repair === 'label' || repair === 'tabs'
                ? {}
                : { rowId: id }),
        }),
      )
        .then((res) => done(key, res))
        .finally(() => setProposing(null));
      return;
    }
    if (!rowId && !count && !eventId) return;
    // A fix that turns a range into a single date (or the reverse) is never one click.
    const shape = typeof f.detail?.shapeChange === 'string' ? f.detail.shapeChange : null;
    if (shape) {
      const yes = await confirm({
        title: 'This fix changes the event’s shape',
        message: (
          <>
            <p>
              The timeline event would change: <strong>{shape}</strong>.
            </p>
            <p className="small-text">
              The row says “{text(f.detail?.rowDate)}”; the event is at {text(f.detail?.eventDate)}. Check
              that they are the same chronology event (paired by{' '}
              {PAIRED_BY[text(f.detail?.pairedBy)] ?? text(f.detail?.pairedBy)}) first. Confirmed, it runs at
              once as one job.
            </p>
          </>
        ),
        confirmLabel: 'Apply the change',
      });
      if (!yes) return;
    }
    setProposing(key);
    void run(() =>
      withTie(key, () =>
        api.post<ChronologyProposeFixResponse>('/chronology/propose-fix', {
          confirm: true,
          project,
          age: f.age,
          ...(count
            ? { kind: 'count', ...partOf(f) }
            : eventId
              ? { kind: 'orphan', eventId }
              : { rowId, ...(shape ? { confirmShapeChange: true } : {}) }),
        }),
      ),
    )
      .then((res) => done(key, res))
      .finally(() => setProposing(null));
  };

  /** A refused fix's candidates are kept for the finding (the error is still shown). */
  const withTie = async <T,>(key: string, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      const t = tieFromError(e);
      if (t && t.length > 0) setTies((x) => ({ ...x, [key]: t }));
      throw e;
    }
  };
  const done = (key: string, res: ChronologyProposeFixResponse | undefined) => {
    if (!res) return;
    setTies((x) => {
      const { [key]: _gone, ...rest } = x;
      return rest;
    });
    setProposed((p) => ({
      ...p,
      [key]:
        res.status === 'proposal_captured'
          ? `Proposal ${res.proposalId} is waiting on the Proposals page.`
          : res.status === 'job_submitted'
            ? `Applying: job ${res.jobId} (on the Jobs page).`
            : res.message,
    }));
  };

  /**
   * v3 F2.1: "Use this event", "Make a new event" or "Pair with this row": ONE sync proposal for the row with the
   * owner's choice (an event that already agrees is linked). A choice that changes the event's shape asks first.
   */
  const proposeChoice = async (f: ChronologyFinding, key: string, choice: TieChoice) => {
    const rowId = 'rowId' in choice && choice.rowId ? choice.rowId : text(f.detail?.rowId);
    if (!rowId) return;
    // v3 F12 (ADR 0081): confirmed first; then it runs at once as one job.
    const yes = await confirm({
      title: 'Apply this choice?',
      message: (
        <p>
          {'createNew' in choice
            ? 'A new timeline event is made for this row.'
            : 'rowId' in choice && choice.rowId
              ? 'The event is paired with the row you chose, and brought into line with it.'
              : 'The row is paired with the event you chose, and the event brought into line with it.'}{' '}
          It runs at once as one job; follow it on the Jobs page.
        </p>
      ),
      confirmLabel: 'Apply',
    });
    if (!yes) return;
    const body = {
      confirm: true,
      project,
      age: f.age,
      rowId,
      ...('createNew' in choice ? { createNew: true } : { eventId: choice.eventId }),
    };
    setProposing(key);
    const send = (confirmShapeChange: boolean) =>
      api.post<ChronologyProposeFixResponse>('/chronology/propose-fix', {
        ...body,
        ...(confirmShapeChange ? { confirmShapeChange: true } : {}),
      });
    try {
      let res: ChronologyProposeFixResponse | undefined;
      try {
        res = await send(false);
      } catch (e) {
        if (!(e instanceof ApiError && e.code === 'SHAPE_CHANGE_UNCONFIRMED')) throw e;
        const shape = text((e.extra.details as Record<string, unknown> | undefined)?.shapeChange);
        const yes = await confirm({
          title: 'This choice changes the event’s shape',
          message: (
            <p>
              The timeline event would change: <strong>{shape || 'its shape'}</strong>. Check that the row and
              the event are the same chronology event first. Confirmed, it runs at once as one job.
            </p>
          ),
          confirmLabel: 'Apply the change',
        });
        if (!yes) return;
        res = await run(() => withTie(key, () => send(true)));
      }
      done(key, res);
    } catch (e) {
      // Shown as every refusal is (with its candidates kept for the finding).
      await run(() =>
        withTie(key, () => {
          throw e;
        }),
      );
    } finally {
      setProposing(null);
    }
  };

  /** v2 E6 (ADR 0048): the owner never wants this row on the timeline (audited; holds while the row is unchanged). */
  const markTableOnly = (f: ChronologyFinding) =>
    void confirm({
      title: 'Keep this row in the table only?',
      message: (
        <p>
          “{text(f.detail?.date)}” stays in the {f.age} table and is never put on the timeline. The check
          stops reporting it while the row’s text is unchanged; if the row changes, it comes back.
        </p>
      ),
      confirmLabel: 'Table-only',
    }).then((yes) => {
      if (!yes) return;
      void run(
        () =>
          api.post('/chronology/table-only', {
            confirm: true,
            project,
            age: f.age,
            rowId: f.detail?.rowId,
            tableOnly: true,
          }),
        'Marked table-only. Run the check again to see it hidden.',
      ).then((ok) => ok && onMarked());
    });

  const start = () =>
    void run(
      () => api.post('/chronology/check', { confirm: true, project }),
      'The chronology check has started.',
    ).then((ok) => {
      if (!ok) return;
      setKick(5);
      reload();
    });

  if (!r.data) return r.error ? <ErrorNote error={r.error} onRetry={r.reload} /> : <Loading />;
  const last = r.data.last;
  const counts = new Map<ChronologyFindingKind, number>();
  for (const f of last?.findings ?? []) counts.set(f.kind, (counts.get(f.kind) ?? 0) + 1);
  const state = last ? (CHECK_STATE[last.state] ?? { text: last.state, tone: 'info' as const }) : undefined;
  return (
    <section className="card" aria-labelledby="chronology-check-h">
      <h2 id="chronology-check-h">Chronology check</h2>
      <p className="muted small-text">
        Compares each age’s table with its timeline and the Main counts. The check itself only reads and never
        repairs anything; “Apply fix…” on a row without an event, a row and event that disagree about the
        date, an event without a row (deleted: only the event), or a Main count that differs from its table
        says what it does and, confirmed, runs it as one job (the table is the authority). An event in a tie
        (rows of the table could be its own) is never deleted: pair it with one of its rows. A fix refused
        because several events could be a row’s own shows them, each with “Use this event”, and “Make a new
        event”. A qualified date (“c. 4A 563; exact date unresolved”) is read by its anchor and never
        rewritten. It also runs weekly (Maintenance Jobs page).
      </p>
      {last && state ? (
        <dl className="kv">
          <dt>Last run</dt>
          <dd>
            <Badge tone={state.tone}>{state.text}</Badge>{' '}
            <span className="muted small-text">({last.trigger})</span>
          </dd>
          <dt>Started</dt>
          <dd>
            {fmtTime(last.startedAt)} ({fmtAgo(last.startedAt, now)})
          </dd>
          <dt>Finished</dt>
          <dd>{last.finishedAt ? fmtTime(last.finishedAt) : '–'}</dd>
          <dt>Requests</dt>
          <dd>{fmtInt(last.requests)}</dd>
          {last.summary && (
            <>
              <dt>Summary</dt>
              <dd>{last.summary}</dd>
            </>
          )}
          {last.error && (
            <>
              <dt>Error</dt>
              <dd className="note note-bad small-text">{last.error}</dd>
            </>
          )}
        </dl>
      ) : (
        <Empty>The chronology check has not run yet.</Empty>
      )}
      <div className="row mt">
        <Button variant="primary" busy={busy} disabled={running || !project} onClick={start}>
          Run the check now
        </Button>
        {running && <span className="muted small-text">A check is running…</span>}
      </div>
      {last && last.findings.length > 0 && (
        <>
          <p className="small-text" data-testid="finding-counts">
            {[...counts.entries()].map(([k, n]) => `${KIND[k] ?? k}: ${n}`).join(' · ')}
          </p>
          <div className="table-wrap">
            <table aria-label="Findings">
              <thead>
                <tr>
                  <th>Finding</th>
                  <th>Age</th>
                  <th>Message</th>
                  <th>Fix</th>
                </tr>
              </thead>
              <tbody>
                {last.findings.map((f, i) => {
                  const key = `${f.kind}:${typeof f.detail?.rowId === 'string' ? f.detail.rowId : typeof f.detail?.eventId === 'string' ? f.detail.eventId : i}`;
                  const fixable =
                    ((f.kind === 'row_without_event' ||
                      f.kind === 'date_mismatch' ||
                      f.kind === 'name_drift') &&
                      typeof f.detail?.rowId === 'string') ||
                    // A count mismatch has a fix when the Main table has a row (a count) for the age.
                    (f.kind === 'count_mismatch' && typeof f.detail?.main === 'string') ||
                    // v2 E6: an event without a row is deleted (only the event).
                    (f.kind === 'event_without_row' && typeof f.detail?.eventId === 'string') ||
                    // v3 F10 (ADR 0078): the four repairs (each needs its row, its event, or only its age).
                    REPAIR_KIND[f.kind] === 'order' ||
                    REPAIR_KIND[f.kind] === 'label' ||
                    REPAIR_KIND[f.kind] === 'tabs' ||
                    (REPAIR_KIND[f.kind] === 'uri' && typeof f.detail?.eventId === 'string') ||
                    ((REPAIR_KIND[f.kind] === 'kcy' || REPAIR_KIND[f.kind] === 'style') &&
                      typeof f.detail?.rowId === 'string');
                  const tableOnly =
                    (f.kind === 'row_without_event' || f.kind === 'unreadable_date') &&
                    typeof f.detail?.rowId === 'string';
                  const shape = typeof f.detail?.shapeChange === 'string' ? f.detail.shapeChange : null;
                  const nearest = Array.isArray(f.detail?.nearest)
                    ? (f.detail.nearest as { date: string; words: string }[])
                    : [];
                  // v3 F2.1: an event in a tie offers each candidate row; a refused fix its candidates.
                  const tieRows =
                    f.kind === 'event_in_tie' && typeof f.detail?.eventId === 'string'
                      ? rowCandidates(f.detail.candidates)
                      : [];
                  const tie = ties[key] ?? (tieRows.length > 0 ? tieRows : null);
                  const tieEventId = text(f.detail?.eventId);
                  return (
                    <tr key={i} data-kind={f.kind}>
                      <td>{KIND[f.kind] ?? f.kind}</td>
                      <td>{f.age}</td>
                      <td>
                        {f.message}
                        {typeof f.detail?.reading === 'string' && (
                          <div className="muted small-text">Read as {f.detail.reading}.</div>
                        )}
                        {typeof f.detail?.pairedBy === 'string' && (
                          <div className="muted small-text">
                            Paired by {PAIRED_BY[f.detail.pairedBy] ?? f.detail.pairedBy}.
                          </div>
                        )}
                        {shape && (
                          <div className="note note-warn small-text" data-testid="shape-change">
                            A fix would change the event: {shape}. It asks for your confirmation.
                          </div>
                        )}
                        {nearest.length > 0 && (
                          <div className="small-text" data-testid="nearest-rows">
                            Nearest rows:{' '}
                            {nearest.map((n, j) => (
                              <span key={j}>
                                {j > 0 && '; '}
                                {n.date}: {n.words}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td>
                        {/* v3 F14 (E3): an event without a row is first offered to a row; deleting it is the second choice. */}
                        {f.kind === 'event_without_row' &&
                          typeof f.detail?.eventId === 'string' &&
                          project &&
                          !proposed[key] && (
                            <EventRowChoice
                              project={project}
                              age={f.age}
                              eventId={f.detail.eventId}
                              onLinked={reload}
                            />
                          )}
                        {fixable && !proposed[key] && (
                          <Button
                            busy={busy && proposing === key}
                            disabled={busy || !project}
                            onClick={() => void propose(f, key)}
                          >
                            {f.kind === 'event_without_row' ? 'Delete the event…' : 'Apply fix…'}
                          </Button>
                        )}
                        {tableOnly && (
                          <Button
                            className="small"
                            disabled={busy || !project}
                            onClick={() => markTableOnly(f)}
                          >
                            Table-only
                          </Button>
                        )}
                        {tie && !proposed[key] && (
                          <TieChoices
                            candidates={tie}
                            busy={busy && proposing === key}
                            disabled={busy || !project}
                            onUse={(c) =>
                              void propose(
                                f,
                                key,
                                c.kind === 'event'
                                  ? { eventId: c.eventId }
                                  : { rowId: c.rowId, eventId: tieEventId },
                              )
                            }
                            onCreateNew={() => void propose(f, key, { createNew: true })}
                          />
                        )}
                        {proposed[key] && (
                          <span className="small-text">
                            {proposed[key]} <Link to="/proposals">Open Proposals</Link>
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
      {last && last.state === 'succeeded' && last.findings.length === 0 && (
        <p className="note note-ok small-text">No findings: the tables and timelines agree.</p>
      )}
      {last && (last.ages ?? []).length > 0 && <AgesTable ages={last.ages ?? []} />}
    </section>
  );
}

/**
 * v2 E6 (ADR 0048): each age as the last check saw it: its dates (qualified ones read by their anchor, those that stay
 * unreadable, table-only rows) and how its rows and events were paired, with every pair on request.
 */
function AgesTable({ ages }: { ages: readonly ChronologyAgeSummary[] }) {
  return (
    <div className="table-wrap mt">
      <table aria-label="Ages">
        <thead>
          <tr>
            <th>Age</th>
            <th>Rows</th>
            <th>Events</th>
            <th>Main count</th>
            <th>Size</th>
            <th>Dates</th>
            <th>Paired by</th>
          </tr>
        </thead>
        <tbody>
          {ages.map((a) => (
            <tr key={a.age} data-age={a.age}>
              <td>{a.age}</td>
              <td>{fmtInt(a.rows)}</td>
              <td>{fmtInt(a.events)}</td>
              <td>{a.count ?? '–'}</td>
              <td className="small-text" data-testid={`size-${a.age}`}>
                {a.splitInProgress ? (
                  <Badge tone="warn">Being split</Badge>
                ) : Array.isArray(a.parts) && a.parts.length > 1 ? (
                  <ul className="plain">
                    {a.parts.map((p) => (
                      <li key={p.tableDocumentId}>
                        {p.range ?? p.label}: {kbText(p.bytes)} · {fmtInt(p.rows)} rows
                      </li>
                    ))}
                  </ul>
                ) : a.bytes !== undefined ? (
                  kbText(a.bytes)
                ) : (
                  '–'
                )}
              </td>
              <td className="small-text">
                {a.dates
                  ? [
                      `${fmtInt(a.dates.qualified)} qualified (read by their anchor)`,
                      `${fmtInt(a.dates.unreadable)} unreadable`,
                      `${fmtInt(a.dates.tableOnly)} table-only`,
                    ].join(' · ')
                  : '–'}
                {(a.tableOnlyLapsed ?? []).length > 0 && (
                  <div className="note note-warn">
                    {a.tableOnlyLapsed!.length} table-only mark{a.tableOnlyLapsed!.length === 1 ? '' : 's'} no
                    longer hold (the row changed): {a.tableOnlyLapsed!.map((x) => x.date).join('; ')}
                  </div>
                )}
              </td>
              <td className="small-text">
                {Object.entries(a.pairedBy ?? {})
                  .map(([how, n]) => {
                    const [m, by] = how.startsWith('mismatch:')
                      ? ['date mismatch by ', how.slice(9)]
                      : ['', how];
                    return `${m}${PAIRED_BY[by] ?? by}: ${fmtInt(n)}`;
                  })
                  .join(' · ') || '–'}
                {(a.pairs ?? []).length > 0 && (
                  <details>
                    <summary>Every pair ({fmtInt(a.pairs!.length)})</summary>
                    <ul className="small-text" data-testid={`pairs-${a.age}`}>
                      {a.pairs!.map((p, i) => (
                        <li key={i}>
                          {p.date} — {PAIRED_BY[p.by] ?? p.by}
                          {p.mismatch ? ' (dates disagree)' : ''}
                          {p.qualified ? ' (qualified date)' : ''}{' '}
                          <span className="muted mono">
                            {p.rowId ?? '?'} ↔ {p.eventId}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ================================================================================================ splits

const SPLIT_STATE: Record<
  ChronologySplitRecord['state'],
  { label: string; tone: 'ok' | 'warn' | 'bad' | 'info' }
> = {
  running: { label: 'Running', tone: 'info' },
  stopped: { label: 'Stopped', tone: 'bad' },
  complete: { label: 'Complete', tone: 'ok' },
  cancelled: { label: 'Cancelled', tone: 'warn' },
};
const SPLIT_PHASE: Record<ChronologySplitRecord['phase'], string> = {
  create: 'creating the new parts',
  fill: 'copying the rows',
  verify: 'checking the copies',
  links: 'repointing the timeline events',
  main: 'adding the Main rows',
  settings: 'saving the settings',
  remove: 'removing the moved rows from the original',
  rename: 'renaming the original',
  done: 'done',
};

/**
 * v3 F15 (ADR 0090): an age's table split into parts by year, before it reaches LegendKeeper's document limit. "Plan
 * the split" reads the table and writes nothing; the owner can move each cut to another year, then approves it. The
 * split runs in the background as journalled steps (each checked before the next), and a stopped split resumes from
 * where it stopped. While it runs, the age's automation, repairs and timeline tools wait.
 */
function SplitCard({
  project,
  check,
  onDone,
}: {
  project: string | null;
  check: ChronologyCheckResponse['last'];
  onDone: () => void;
}) {
  const splits = useScopedApi<ChronologySplitsResponse>('/chronology/splits');
  const { run, busy } = useAction();
  const confirm = useConfirm();
  const [age, setAge] = useState('');
  const [part, setPart] = useState('');
  const [cuts, setCuts] = useState<string[] | null>(null);
  const [plan, setPlan] = useState<ChronologySplitPlan | null>(null);
  const active = (splits.data?.splits ?? []).some((x) => x.state === 'running');
  const { reload } = splits;
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => inBackground(reload), 3000);
    return () => clearInterval(t);
  }, [active, reload]);
  const ages = (check?.ages ?? []).filter((a) => !a.splitInProgress);
  const due = new Set((check?.findings ?? []).filter((f) => f.kind === 'table_split_due').map((f) => f.age));
  const chosen = ages.find((a) => a.age === age);
  const parts = Array.isArray(chosen?.parts) ? chosen.parts : [];

  const makePlan = (withCuts: string[] | null) => {
    if (!age) return;
    const q = new URLSearchParams({ project: project ?? '', age });
    if (part) q.set('tableDocumentId', part);
    if (withCuts && withCuts.length > 0) q.set('cuts', withCuts.join(','));
    void run(() => api.get<ChronologySplitPlanResponse>(`/chronology/split-plan?${q.toString()}`)).then(
      (r) => {
        if (!r) return;
        setPlan(r.plan);
        setCuts(r.plan.cuts.map((c) => String(c.kcy)));
      },
    );
  };
  const approve = async () => {
    if (!plan) return;
    const yes = await confirm({
      title: `Split the ${plan.age} table into ${plan.parts.length} parts?`,
      message: (
        <>
          <ul>
            {plan.parts.map((p) => (
              <li key={p.index}>
                <strong>{p.name}</strong>: {fmtInt(p.rows)} rows, about {kbText(p.bytes)}
              </li>
            ))}
          </ul>
          <p className="small-text">
            At most {fmtInt(plan.estimate.reads)} reads and {fmtInt(plan.estimate.writes)} writes. The new
            parts are made and checked first, the events and Main rows moved next, and only then are the moved
            rows removed from the original. It can be stopped and resumed safely.
          </p>
        </>
      ),
      confirmLabel: 'Approve the split',
    });
    if (!yes) return;
    void run(
      () =>
        api.post('/chronology/split', {
          confirm: true,
          project,
          age: plan.age,
          tableDocumentId: plan.source.tableDocumentId,
          cuts: plan.cuts.map((c) => c.kcy),
          planKey: plan.planKey,
        }),
      'The split has started.',
    ).then(() => {
      setPlan(null);
      reload();
    });
  };
  const act = (x: ChronologySplitRecord, what: 'resume' | 'cancel') =>
    void run(
      () => api.post(`/chronology/splits/${x.id}/${what}`, { confirm: true, project }),
      what === 'resume' ? 'The split is running again.' : 'The split was cancelled.',
    ).then(() => {
      reload();
      onDone();
    });

  return (
    <section className="card" aria-label="Table splits">
      <h2>Table sizes and splits</h2>
      <p className="muted small-text">
        LegendKeeper refuses a document near 1 MB, so a long age’s table is split by year into parts (each a
        document beside it, with its own Main row; the age keeps one timeline). The sizes are on the check
        above.
      </p>
      {splits.error && <ErrorNote error={splits.error} />}
      {(splits.data?.splits ?? []).length > 0 && (
        <div className="table-wrap">
          <table aria-label="Splits">
            <thead>
              <tr>
                <th>Age</th>
                <th>Parts</th>
                <th>State</th>
                <th>Updated</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {splits.data!.splits.map((x) => (
                <tr key={x.id}>
                  <td>{x.age}</td>
                  <td className="small-text">{x.plan.parts.map((p) => p.range).join(' · ')}</td>
                  <td>
                    <Badge tone={SPLIT_STATE[x.state].tone}>{SPLIT_STATE[x.state].label}</Badge>{' '}
                    {x.state !== 'complete' && x.state !== 'cancelled' && (
                      <span className="small-text">{SPLIT_PHASE[x.phase]}</span>
                    )}
                    {x.error && <div className="note note-bad small-text">{x.error}</div>}
                  </td>
                  <td className="small-text">{fmtTime(x.updatedAt)}</td>
                  <td>
                    {x.state === 'stopped' && (
                      <>
                        <Button className="small" disabled={busy} onClick={() => act(x, 'resume')}>
                          Resume
                        </Button>{' '}
                        {['create', 'fill', 'verify'].includes(x.phase) && (
                          <Button className="small" disabled={busy} onClick={() => act(x, 'cancel')}>
                            Cancel
                          </Button>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {ages.length === 0 ? (
        <Empty>Run the chronology check to see the tables’ sizes.</Empty>
      ) : (
        <div className="row mt">
          <label>
            Age{' '}
            <select
              value={age}
              onChange={(e) => {
                setAge(e.target.value);
                setPart('');
                setPlan(null);
              }}
            >
              <option value="">Choose an age</option>
              {ages.map((a) => (
                <option key={a.age} value={a.age}>
                  {a.age}
                  {a.bytes !== undefined ? ` (${kbText(a.bytes)})` : ''}
                  {due.has(a.age) ? ' — due to be split' : ''}
                </option>
              ))}
            </select>
          </label>{' '}
          {parts.length > 1 && (
            <label>
              Part{' '}
              <select value={part} onChange={(e) => setPart(e.target.value)}>
                <option value="">The largest</option>
                {parts.map((p) => (
                  <option key={p.tableDocumentId} value={p.tableDocumentId}>
                    {p.range ?? p.label} ({kbText(p.bytes)})
                  </option>
                ))}
              </select>
            </label>
          )}{' '}
          <Button disabled={busy || !age} onClick={() => makePlan(null)}>
            Plan the split
          </Button>
        </div>
      )}
      {plan && (
        <div className="mt" data-testid="split-plan">
          <h3>
            {plan.source.name}: {fmtInt(plan.source.rows)} rows, {kbText(plan.source.bytes)}
          </h3>
          <table aria-label="Planned parts">
            <thead>
              <tr>
                <th>Part</th>
                <th>Rows</th>
                <th>Size</th>
                <th>From</th>
                <th>To</th>
              </tr>
            </thead>
            <tbody>
              {plan.parts.map((p) => (
                <tr key={p.index}>
                  <td>
                    {p.name}
                    {p.warning && <div className="note note-warn small-text">{p.warning}</div>}
                  </td>
                  <td>{fmtInt(p.rows)}</td>
                  <td>{kbText(p.bytes)}</td>
                  <td className="small-text">{p.first ? `${p.first.date}: ${p.first.description}` : '–'}</td>
                  <td className="small-text">{p.last ? `${p.last.date}: ${p.last.description}` : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {cuts && (
            <div className="mt">
              <p className="small-text">Each cut starts a new part with its year (a year is never split).</p>
              {cuts.map((c, i) => (
                <label key={i} className="mr">
                  Cut {i + 1}{' '}
                  <select
                    value={c}
                    onChange={(e) => setCuts(cuts.map((x, j) => (j === i ? e.target.value : x)))}
                  >
                    {plan.years.map((y) => (
                      <option key={y.kcy} value={String(y.kcy)}>
                        {y.year} ({fmtInt(y.rows)} rows)
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              <Button className="small" disabled={busy} onClick={() => setCuts([...cuts, cuts.at(-1) ?? ''])}>
                Add a cut
              </Button>{' '}
              {cuts.length > 1 && (
                <Button className="small" disabled={busy} onClick={() => setCuts(cuts.slice(0, -1))}>
                  Remove the last cut
                </Button>
              )}{' '}
              <Button className="small" disabled={busy} onClick={() => makePlan(cuts)}>
                Plan again with these cuts
              </Button>
            </div>
          )}
          {plan.kept.length > 0 && (
            <div className="note note-info small-text mt">
              {fmtInt(plan.kept.length)} row{plan.kept.length === 1 ? '' : 's'} stay in the first part (their
              content cannot be copied): {plan.kept.map((k) => `${k.date} (${k.why})`).join('; ')}.
            </div>
          )}
          {plan.problems.length > 0 && <Problems list={plan.problems} />}
          <p className="small-text">
            Running it: at most {fmtInt(plan.estimate.reads)} reads and {fmtInt(plan.estimate.writes)} writes.
          </p>
          <Button disabled={busy || plan.problems.length > 0} onClick={() => void approve()}>
            Approve the split
          </Button>
        </div>
      )}
    </section>
  );
}

// ============================================================================================ table-only

/**
 * v2 E6 (ADR 0048): the rows the owner never wants on the timeline. Each mark holds while its row's text is unchanged
 * (as an audit acknowledgement does); "Clear the mark" puts the row back in the check. Both are audited.
 */
function TableOnlyCard({
  project,
  r,
  check,
}: {
  project: string | null;
  r: Resource<ChronologyTableOnlyResponse>;
  check: ChronologyCheckResponse['last'];
}) {
  const { run, busy } = useAction();
  if (!r.data) return r.error ? <ErrorNote error={r.error} onRetry={r.reload} /> : <Loading />;
  const lapsed = new Set(
    (check?.ages ?? []).flatMap((a) => (a.tableOnlyLapsed ?? []).map((x) => `${a.age}:${x.rowId}`)),
  );
  const clear = (age: string, rowId: string) =>
    void run(
      () => api.post('/chronology/table-only', { confirm: true, project, age, rowId, tableOnly: false }),
      'The mark is cleared; the row is back in the check.',
    ).then((ok) => ok && r.reload());
  return (
    <section className="card table-wrap" aria-labelledby="chronology-table-only-h">
      <h2 id="chronology-table-only-h">Table-only rows ({r.data.marks.length})</h2>
      <p className="muted small-text">
        Rows you never want on the timeline. The check does not report them while their text is unchanged; if
        a row changes, its mark no longer holds and it is back in the check. Mark a row from its finding
        above.
      </p>
      {r.data.marks.length === 0 ? (
        <Empty>No row is marked table-only.</Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Age</th>
              <th>Date</th>
              <th>Row</th>
              <th>Reason</th>
              <th>Marked</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {r.data.marks.map((m) => (
              <tr key={`${m.tableDocumentId}:${m.rowId}`} data-row={m.rowId}>
                <td>{m.age}</td>
                <td>{m.texts.date}</td>
                <td>
                  {m.texts.description.length > 120
                    ? `${m.texts.description.slice(0, 119)}…`
                    : m.texts.description}
                  {lapsed.has(`${m.age}:${m.rowId}`) && (
                    <div>
                      <Badge tone="warn">no longer holds: the row changed</Badge>
                    </div>
                  )}
                </td>
                <td className="small-text">{m.reason ?? '–'}</td>
                <td className="small-text">
                  {m.markedBy} · {fmtTime(m.markedAt)}
                </td>
                <td>
                  <Button className="small" busy={busy} onClick={() => clear(m.age, m.rowId)}>
                    Clear the mark
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** v3 F10 (ADR 0078): the findings the four deterministic repairs fix, and the kind each proposes. */
const REPAIR_KIND: Readonly<Record<string, 'kcy' | 'style' | 'uri' | 'order' | 'part' | 'label' | 'tabs'>> = {
  // v3 F15.1: an age's Main links relabelled; an age's part documents put in range order (one job each).
  main_link_label: 'label',
  parts_out_of_order: 'tabs',
  // v3 F15 (ADR 0090): a row moved to the part of its age its start year belongs in.
  row_in_wrong_part: 'part',
  wrong_kcy: 'kcy',
  date_text_differs: 'style',
  wrong_uri: 'uri',
  row_out_of_order: 'order',
};

// ================================================================================================ changes

const TOOL: Record<ChronologyRecordView['tool'], string> = {
  create_timeline_event: 'Created',
  update_timeline_event: 'Updated',
  delete_timeline_event: 'Deleted',
  sync_timeline_event: 'Repaired the timeline',
  chronology_count_fix: 'Set the Main count',
  chronology_kcy_fix: 'Set a KCY from the calendar',
  chronology_uri_fix: 'Set an event’s link',
  chronology_order_fix: 'Put rows in calendar order',
  chronology_style_fix: 'Wrote a date in the confirmed style',
  chronology_part_fix: 'Moved a row to its part',
  chronology_label_fix: 'Set Main link labels to the documents’ names',
  chronology_tab_fix: 'Put part documents in range order',
};

const OUTCOME: Record<string, { label: string; tone: 'ok' | 'warn' | 'bad' | 'info' | 'neutral' }> = {
  applied: { label: 'Synced', tone: 'ok' },
  proposed: { label: 'Proposed', tone: 'info' },
  guarded: { label: 'Left for you', tone: 'warn' },
  skipped: { label: 'Skipped', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'bad' },
  stopped: { label: 'Stopped', tone: 'warn' },
};

/** v3 F10 (ADR 0078, C5): the rows the automation synced (or proposed), and when it last ran. */
function AutomationCard({ r }: { r: Resource<ChronologyAutomationResponse> }) {
  if (!r.data) return r.error ? <ErrorNote error={r.error} onRetry={r.reload} /> : <Loading />;
  const d = r.data;
  if (!d.available) return null;
  const items = d.items ?? [];
  const name = new Map((d.codes ?? []).map((c) => [c.code, c.name]));
  const run = d.lastRun ?? null;
  const after = d.lastChronologyRun ?? null;
  return (
    <section className="card table-wrap" aria-labelledby="chronology-automation-h">
      <h2 id="chronology-automation-h">
        Repairs by the automation {d.paused && <Badge tone="warn">all automation paused</Badge>}
      </h2>
      <p className="muted small-text">
        A few minutes after an edit of a chronology document, and every night, the chronology is checked and
        the automation&rsquo;s chronology codes act on what it finds (the table is the authority). Each
        code&rsquo;s mode (Off, Propose, Apply) is on the <Link to="/automation">Automation</Link> page.{' '}
        {(d.codes ?? []).filter((c) => c.mode === 'apply').length > 0
          ? `Applied directly: ${(d.codes ?? [])
              .filter((c) => c.mode === 'apply')
              .map((c) => c.name)
              .join(', ')}.`
          : 'None is set to Apply: every repair is a proposal for you.'}
      </p>
      <p data-automation-last-run>
        {run ? (
          <>
            The automation last ran {fmtTime(run.startedAt)} ({run.trigger}, {run.state})
            {run.summary ? `: ${run.summary}` : ''}
          </>
        ) : (
          'The automation has not run yet.'
        )}
        {after && after.id !== run?.id && (
          <span className="muted small-text">
            {' '}
            · last after a chronology check {fmtTime(after.startedAt)} ({after.state})
          </span>
        )}
      </p>
      {items.length === 0 ? (
        <Empty>The automation has not repaired anything in the chronology yet.</Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>What</th>
              <th>Finding</th>
              <th>Outcome</th>
              <th>Job or proposal</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id} data-automation-item={i.outcome}>
                <td>{fmtTime(i.at)}</td>
                <td>{name.get(i.code) ?? i.code}</td>
                <td className="small-text">{i.pageName ?? '—'}</td>
                <td>
                  <Badge tone={OUTCOME[i.outcome]?.tone ?? 'neutral'}>
                    {OUTCOME[i.outcome]?.label ?? i.outcome}
                  </Badge>
                  {i.reason && <div className="muted small-text">{i.reason}</div>}
                </td>
                <td>
                  {i.jobId ? (
                    <Link to={`/jobs/${encodeURIComponent(i.jobId)}`}>{i.jobId}</Link>
                  ) : i.proposalId ? (
                    <Link to="/proposals">{i.proposalId}</Link>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function RecordsCard({ project, r }: { project: string | null; r: Resource<ChronologyRecordsResponse> }) {
  const { run, busy } = useAction();
  const confirm = useConfirm();
  if (!r.data) return r.error ? <ErrorNote error={r.error} onRetry={r.reload} /> : <Loading />;
  const d = r.data;
  const resolve = (x: ChronologyRecordView) =>
    void confirm({
      title: 'Mark this change resolved?',
      message: (
        <p>
          “{x.summary}” stopped part-way. Mark it resolved only if you have finished or undone it yourself in
          LegendKeeper; it is then no longer listed as incomplete.
        </p>
      ),
      confirmLabel: 'Mark resolved',
    }).then((yes) => {
      if (!yes) return;
      void run(
        () => api.post(`/chronology/records/${x.id}/resolve`, { confirm: true, project }),
        'Marked resolved.',
      ).then((ok) => ok && r.reload());
    });
  const records = [...d.records].sort((a, b) => b.createdAt - a.createdAt);
  return (
    <section className="card table-wrap" aria-labelledby="chronology-records-h">
      <h2 id="chronology-records-h">
        Changes ({d.total}) {d.incomplete > 0 && <Badge tone="warn">{d.incomplete} incomplete</Badge>}
      </h2>
      <p className="muted small-text">
        Every chronology change the timeline tools made, newest first. A change that stopped part-way is
        finished by the same request again; mark it resolved only after fixing it yourself in LegendKeeper.
      </p>
      {records.length === 0 ? (
        <Empty>No chronology change yet.</Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Change</th>
              <th>Ages</th>
              <th>Writes</th>
              <th>By</th>
              <th>Date</th>
              <th>State</th>
              <th>Journal</th>
            </tr>
          </thead>
          <tbody>
            {records.map((x) => (
              <tr key={x.id} data-record={x.id}>
                <td>
                  {TOOL[x.tool] ?? x.tool}: {x.summary}
                </td>
                <td>{x.ages.join(', ')}</td>
                <td className="small-text">{x.writes.join(', ')}</td>
                <td>
                  {principalText(x.principalId, d.principals)}
                  {x.approver && <span className="muted small-text"> · approved by {x.approver}</span>}
                </td>
                <td>
                  {fmtTime(x.createdAt)}
                  {x.completedAt && (
                    <span className="muted small-text"> · done {fmtTime(x.completedAt)}</span>
                  )}
                </td>
                <td>
                  {x.state === 'complete' ? (
                    <Badge tone="ok">complete</Badge>
                  ) : x.state === 'resolved' ? (
                    <Badge>resolved</Badge>
                  ) : (
                    <>
                      <Badge tone="warn">incomplete</Badge>{' '}
                      <Button className="small" busy={busy} onClick={() => resolve(x)}>
                        Mark resolved
                      </Button>
                    </>
                  )}
                </td>
                <td>
                  {x.jobs.map((j) => (
                    <span key={j}>
                      <Link to={`/journal?jobId=${encodeURIComponent(j)}`}>{j}</Link>{' '}
                    </span>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
