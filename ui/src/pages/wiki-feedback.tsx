import { useLayoutEffect, useState } from 'react';
import { useUnsaved } from '../unsaved';
import {
  Badge,
  Button,
  copyText,
  Empty,
  ErrorNote,
  Loading,
  PageHeader,
  useAction,
  RefreshError,
} from '../components';
import { ApiError, api as plainApi } from '../api';
import { fmtAgo, fmtTime } from '../format';
import { useApi, useNow } from '../hooks';
import { useListFilter, useActivity, feedbackChanged } from './wiki-live';
import { useLiveApi, includes, useLiveView } from '../reader/live';
import { useProject, useProjectApi } from '../project';
import { Link, useRoute } from '../router';
import { authorText } from './wiki-review';

/**
 * W4d.4 (ADR 0131): the feedback log. Agents report here what the bridge's tools did wrong or made hard (wiki_feedback);
 * the owner reads each report with the items it is about (opening in the reader), notes and sets its status (fixed with
 * the version it was fixed in), and copies entries as Markdown for a build brief. It is never canon: nothing here changes
 * the wiki's content. The live wiki's log is the default, where agents report; it updates as they do.
 */

export const FEEDBACK_STATUSES = [
  'observed',
  'reproduced',
  'fixed',
  'retested',
  'not a defect',
  'won’t fix',
  'duplicate',
] as const;
type Status = (typeof FEEDBACK_STATUSES)[number];
const KINDS = ['defect', 'data loss', 'ergonomics', 'documentation', 'schema request'] as const;

interface Summary {
  entry: string;
  title: string;
  kind: string;
  severity: string;
  status: Status;
  tool: string | null;
  author: string;
  createdAt: number;
  updatedAt: number;
  notes: number;
  items: string[];
  fixedIn?: string;
  /** W4f: for a duplicate, the entry it duplicates. */
  duplicateOf?: string;
  /** W4f: the revision that settled it (a schema request answered by a type change). */
  settledBy?: string;
}

/** W4f (ADR 0135): what an agent changed on the owner's instruction, or the owner's undo of it. */
interface Change {
  id: number;
  kind: 'status' | 'edit' | 'undo';
  author: string;
  ownerWords: string | null;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  at: number;
  undoes?: number;
  undoneBy?: number;
}

interface ListPayload {
  total: number;
  open: number;
  counts: Record<Status, number>;
  entries: Summary[];
}

interface Entry extends Omit<Summary, 'items' | 'notes'> {
  report: {
    did: { tool: string; args?: unknown; steps?: string };
    happened: string;
    expected: string;
    canon: { effect: string; revisions?: string[] };
    workaround?: string;
    confidence: string;
  };
  items: { uid: string; kind: string; label: string; href: string; exists: boolean }[];
  notes: {
    text: string;
    statusFrom?: Status;
    statusTo?: Status;
    author: string;
    build: string | null;
    at: number;
  }[];
  build: string | null;
  toolsHash: string | null;
  /** Absent from an older bridge. */
  changes?: Change[];
}

/** A change's values in words: “status fixed (in r_…)”, “title “…””, “items r_…, e_…”. */
function valuesText(v: Record<string, unknown>): string {
  return Object.entries(v)
    .filter(([, x]) => x !== null && x !== undefined)
    .map(([k, x]) =>
      k === 'status'
        ? String(x)
        : k === 'fixedIn'
          ? `fixed in ${String(x)}`
          : k === 'duplicateOf'
            ? `of ${String(x)}`
            : k === 'items'
              ? `items ${(x as string[]).join(', ') || 'none'}`
              : `${k} “${String(x)}”`,
    )
    .join(', ');
}

const SEVERITY_TONE: Record<string, 'bad' | 'warn' | 'neutral'> = {
  'wrong or lost canon': 'bad',
  'blocks work': 'warn',
  friction: 'neutral',
};
const STATUS_TONE: Record<Status, 'neutral' | 'info' | 'ok' | 'warn'> = {
  observed: 'warn',
  reproduced: 'warn',
  fixed: 'info',
  retested: 'ok',
  'not a defect': 'neutral',
  'won’t fix': 'neutral',
  duplicate: 'neutral',
};

const qs = (o: Record<string, string>) => {
  const p = new URLSearchParams(Object.entries(o).filter(([, v]) => v !== ''));
  const s = p.toString();
  return s ? `?${s}` : '';
};

const ignoreDraft = () => {};
/** DASH-11: the list's page. */
export const FEEDBACK_PAGE = 100;
export function WikiFeedbackPage() {
  const { selected } = useProject();
  const linked = useRoute()
    .query.get('entry')
    ?.match(/^FB-\d+$/)?.[0];
  // Preserve specific filters from old history entries. A deliberate new
  // choice of Open or All is remembered under the new key as usual.
  const [old] = useListFilter<string>(selected + '.status', '');
  const [status, setStatus] = useListFilter<string>(
    selected + '.feedback.status',
    FEEDBACK_STATUSES.some((s) => s === old) ? old : 'todo',
  );
  const [kind, setKind] = useListFilter<string>(selected + '.kind', '');
  const [tool, setTool] = useListFilter<string>(selected + '.tool', '');
  const [item, setItem] = useListFilter<string>(selected + '.item', '');
  const filter = { status: status === 'all' ? '' : status, kind, tool: tool.trim(), item: item.trim() };
  const filterKey = JSON.stringify([selected, status, kind, tool, item]);
  // DASH-11: the list in pages of 100, the first again whenever the filter changes.
  const [page, setPage] = useState({ key: filterKey, offset: 0 });
  const offset = page.key === filterKey ? page.offset : 0;
  const list = useLiveApi<ListPayload>(
    `/wiki/feedback${qs({ ...filter, offset: offset ? String(offset) : '', limit: String(FEEDBACK_PAGE) })}`,
    feedbackChanged,
  );
  const { root, notice } = useActivity(
    filterKey,
    list.data?.entries.map((e) => e.entry),
  );
  const now = useNow(30_000);
  const [open, setOpen] = useState<Summary | null>(null);
  const [drafting, setDrafting] = useState(false);
  // The entry can leave the filter or fall off the end during a sweep.
  // Keep its keyed editor mounted while still admitting new reports.
  const entries = list.data?.entries ?? [];
  const pinned = drafting && open && !entries.some((e) => e.entry === open.entry) ? open : null;
  const visible = pinned ? [...entries, pinned] : entries;
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [brief, setBrief] = useState<{
    text: string;
    copied: boolean;
    count: number;
    leftOut: number;
  } | null>(null);
  const api = useProjectApi();
  const { run, busy } = useAction();

  const toggle = (e: string) =>
    setChosen((s) => {
      const n = new Set(s);
      if (n.has(e)) n.delete(e);
      else n.add(e);
      return n;
    });
  // DASH-11: the entries chosen, or else every entry the filter matches (on every page), not only those shown.
  const copyBrief = async () => {
    if (!chosen.size && !list.data?.total) return;
    const r = await run(() =>
      api.post<{ markdown: string; count?: number; leftOut?: number }>(
        '/wiki/feedback/brief',
        chosen.size ? { entries: [...chosen] } : { filter },
      ),
    );
    if (r)
      setBrief({
        text: r.markdown,
        copied: await copyText(r.markdown),
        count: r.count ?? (chosen.size || (list.data?.entries.length ?? 0)),
        leftOut: r.leftOut ?? 0,
      });
  };
  const total = list.data?.total ?? 0;
  const shown = list.data?.entries.length ?? 0;

  return (
    <div ref={root}>
      {notice}
      <PageHeader title="Feedback" project={selected} />
      {linked && (
        <section className="card">
          <h2>{linked}</h2>
          <Detail
            key={linked}
            entry={linked}
            now={now}
            pinned={false}
            onDraft={ignoreDraft}
            onChanged={list.reload}
          />
        </section>
      )}
      <p className="muted">
        What agents found wrong or hard in the bridge’s tools: defects, lost data, friction, unclear words, a
        missing type or field. It is never canon. Open an entry to read its report and the items it is about;
        note it, set its status, and copy entries for a build brief.
      </p>
      <div className="filters" role="group" aria-label="Filters">
        <label>
          Status{' '}
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="todo">Still to fix (observed, reproduced)</option>
            <option value="open">Open (observed, reproduced, fixed)</option>
            <option value="all">All</option>
            {FEEDBACK_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s === 'fixed' ? 'Fixed, awaiting retest' : s}
                {list.data ? ` (${list.data.counts[s] ?? 0})` : ''}
              </option>
            ))}
          </select>
        </label>{' '}
        <label>
          Kind{' '}
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Any</option>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </label>{' '}
        <label>
          Tool <input type="text" value={tool} maxLength={80} onChange={(e) => setTool(e.target.value)} />
        </label>{' '}
        <label>
          Item{' '}
          <input
            type="text"
            value={item}
            maxLength={40}
            placeholder="e_…, r_…"
            onChange={(e) => setItem(e.target.value)}
          />
        </label>
      </div>

      <DriveExport now={now} />

      <section className="card" aria-labelledby="fb-h">
        <h2 id="fb-h">
          Entries{list.data ? ` (${list.data.total})` : ''}
          {list.data && list.data.open > 0 && (
            <>
              {' '}
              <Badge tone="warn">{list.data.open} waiting for you</Badge>
            </>
          )}
        </h2>
        <div className="actions">
          <Button busy={busy} disabled={!chosen.size && !total} onClick={() => void copyBrief()}>
            Copy for a build brief
            {chosen.size ? ` (${chosen.size} chosen)` : ` (all ${total} matching)`}
          </Button>
        </div>
        {brief && (
          <div role="status" data-testid="brief">
            <p className={brief.copied ? 'ok' : 'muted'}>
              {brief.copied
                ? `Copied ${brief.count === 1 ? '1 entry' : `${brief.count} entries`} as Markdown.`
                : 'Copying was refused by the browser: select the text below.'}
            </p>
            {brief.leftOut > 0 && (
              <p className="note note-warn" data-testid="brief-left-out">
                {brief.leftOut === 1 ? '1 more entry matches' : `${brief.leftOut} more entries match`} the
                filter but {brief.leftOut === 1 ? 'was' : 'were'} left out: a brief holds at most{' '}
                {brief.count}. Narrow the filter, or choose the entries.
              </p>
            )}
            <textarea readOnly rows={8} value={brief.text} aria-label="The build brief, as Markdown" />
          </div>
        )}
        <RefreshError of={list} />
        {list.error && list.data === undefined ? (
          <ErrorNote error={list.error} onRetry={list.reload} />
        ) : !list.data ? (
          <Loading />
        ) : visible.length === 0 ? (
          <Empty>No entries {status === 'open' ? 'open ' : ''}in the log.</Empty>
        ) : (
          <ul className="feedback-list" data-testid="feedback-list">
            {visible.map((e) => (
              <li key={e.entry} data-entry={e.entry} data-live-row={e.entry} className="card-lite">
                <label className="inline">
                  <input
                    type="checkbox"
                    checked={chosen.has(e.entry)}
                    onChange={() => toggle(e.entry)}
                    aria-label={`Choose ${e.entry} for the brief`}
                  />
                </label>{' '}
                <button
                  type="button"
                  className="link-button"
                  aria-expanded={open?.entry === e.entry}
                  onClick={() => {
                    // DASH-2: closing an entry with a note being written asks first; opening another keeps it asked too.
                    if (
                      drafting &&
                      open &&
                      !window.confirm('Your note on this entry is not saved. Discard it?')
                    )
                      return;
                    setOpen(open?.entry === e.entry ? null : e);
                  }}
                >
                  <strong>{e.entry}</strong> <span dir="auto">{e.title}</span>
                </button>{' '}
                <Badge tone={STATUS_TONE[e.status]}>{e.status}</Badge> <Badge>{e.kind}</Badge>{' '}
                <Badge tone={SEVERITY_TONE[e.severity] ?? 'neutral'}>{e.severity}</Badge>
                <span className="muted small-text">
                  {e.tool && <> · {e.tool}</>} · {authorText(e.author)} · {fmtAgo(e.updatedAt, now)}
                  {e.notes > 0 && <> · {e.notes === 1 ? '1 note' : `${e.notes} notes`}</>}
                </span>
                {open?.entry === e.entry && (
                  <Detail
                    pinned={pinned === e}
                    onDraft={setDrafting}
                    entry={e.entry}
                    now={now}
                    onChanged={list.reload}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
        {list.data && total > FEEDBACK_PAGE && (
          <nav className="pager" aria-label="Pages of entries" data-testid="feedback-pager">
            <span className="muted">
              {shown ? `${offset + 1}–${offset + shown}` : 'None'} of {total}
            </span>{' '}
            <Button
              disabled={offset === 0}
              onClick={() => setPage({ key: filterKey, offset: Math.max(0, offset - FEEDBACK_PAGE) })}
            >
              Newer
            </Button>{' '}
            <Button
              disabled={offset + FEEDBACK_PAGE >= total}
              onClick={() => setPage({ key: filterKey, offset: offset + FEEDBACK_PAGE })}
            >
              Older
            </Button>
          </nav>
        )}
      </section>
    </div>
  );
}

/** One entry: its report, its items (opening in the reader), its notes, and the owner's note and status. */
/** OPS5 (ADR 0148): what the off-site runner uploads, from the feedback log, for build sessions. */
interface ExportPayload {
  enabled: boolean;
  folder: string;
  file: string;
  written: boolean;
  pendingWrite: boolean;
  link: string | null;
  uploadRequested: boolean;
  state: {
    writtenAt: number | null;
    uploadedAt: number | null;
    attemptedAt: number | null;
    driveFolder: string | null;
    error: string | null;
    errorAt: number | null;
  };
  drive: { ready: boolean; connection: string; missing: string[]; brokenReason: string | null };
}

/**
 * OPS5 (ADR 0148): the log on Google Drive. The bridge keeps it as one Markdown file; the off-site runner uploads it when
 * it changes, so build sessions read the entries a brief names there. The link, the last upload, "Upload now" and any
 * error; when Drive is not connected, a pointer to the Off-site copy page.
 */
function DriveExport({ now }: { now: number }) {
  const x = useApi<ExportPayload>('/wiki/feedback/export', false);
  useLiveView('drive-export', {
    match: (_, c) => c.change === 'feedback',
    refresh: x.reload,
    blocked: () => x.loading,
  });
  const { run, busy } = useAction();
  const d = x.data;
  const upload = async () => {
    const r = await run(
      () => plainApi.post<{ message: string }>('/wiki/feedback/export/upload', { confirm: true }),
      'Upload requested: the off-site runner sends it within a minute or so.',
    );
    if (r) x.reload();
  };
  return (
    <section className="card" aria-labelledby="fb-drive-h" data-testid="feedback-drive">
      <h2 id="fb-drive-h">On Google Drive, for build sessions</h2>
      {x.error && <ErrorNote error={x.error} onRetry={x.reload} />}
      {!d && !x.error && <Loading />}
      {d && !d.enabled && (
        <p className="muted" data-testid="drive-off">
          Off (FEEDBACK_DRIVE_EXPORT on the <Link to="/settings">Settings</Link> page): the file is no longer
          written or uploaded, and stays where it is.
        </p>
      )}
      {d && d.enabled && !d.drive.ready && (
        <p className="note note-warn" data-testid="drive-not-connected">
          Google Drive is not connected
          {d.drive.connection === 'broken' && d.drive.brokenReason ? ` (${d.drive.brokenReason})` : ''}, so
          the log is not uploaded. Connect it on the <Link to="/offsite">Off-site copy</Link> page.
        </p>
      )}
      {d && d.enabled && (
        <>
          <dl className="facts">
            <dt>The file</dt>
            <dd data-testid="drive-link">
              {d.link ? (
                <a href={d.link} target="_blank" rel="noreferrer">
                  {d.state.driveFolder ?? d.folder}/{d.file}
                </a>
              ) : (
                `Not uploaded yet (it goes to “${d.folder}/${d.file}”).`
              )}
            </dd>
            <dt>Last uploaded</dt>
            <dd data-testid="drive-uploaded">
              {d.state.uploadedAt
                ? `${fmtTime(d.state.uploadedAt)} (${fmtAgo(d.state.uploadedAt, now)})`
                : 'Never.'}
            </dd>
            <dt>Last written here</dt>
            <dd>
              {d.state.writtenAt
                ? `${fmtTime(d.state.writtenAt)} (${fmtAgo(d.state.writtenAt, now)})`
                : 'Not yet.'}
              {d.pendingWrite ? ' A change is waiting to be written (within a minute).' : ''}
            </dd>
          </dl>
          {d.state.error && (
            <p className="note note-bad" role="alert" data-testid="drive-error">
              The last upload failed{d.state.errorAt ? ` (${fmtTime(d.state.errorAt)})` : ''}: {d.state.error}
            </p>
          )}
          <div className="actions">
            <Button
              busy={busy}
              disabled={!d.drive.ready || d.uploadRequested}
              onClick={() => void upload()}
              data-testid="drive-upload"
            >
              {d.uploadRequested ? 'Upload requested' : 'Upload now'}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

function Detail(props: {
  pinned: boolean;
  onDraft: (v: boolean) => void;
  entry: string;
  now: number;
  onChanged: () => void;
}) {
  const e = useLiveApi<Entry>(
    `/wiki/feedback/${props.entry}`,
    (s, _d, c) => c.change === 'feedback' && (!s.feedback || includes(s.feedback, props.entry)),
  );
  const api = useProjectApi();
  const { run, busy } = useAction();
  const [text, setText] = useState('');
  const [status, setStatus] = useState<Status | ''>('');
  // DASH-8b (#394): the status the entry showed when the owner chose another, sent with it.
  const [seen, setSeen] = useState<Status | null>(null);
  const [changed, setChanged] = useState<string | null>(null);
  const [fixedIn, setFixedIn] = useState('');
  const [of, setOf] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const drafting = !!(text || status || fixedIn || of);
  useUnsaved(drafting ? 'Your note on this feedback entry is not saved. Leave anyway?' : null);
  useLayoutEffect(() => {
    props.onDraft(drafting);
    return () => props.onDraft(false);
  }, [drafting, props.onDraft]);
  if (e.error && !e.data) return <ErrorNote error={e.error} onRetry={e.reload} />;
  if (!e.data) return <Loading />;
  const f = e.data;
  const r = f.report;
  const save = async () => {
    setChanged(null);
    const out = await run(async () => {
      try {
        return await api.post<{ message: string }>(`/wiki/feedback/${f.entry}/note`, {
          text,
          ...(status ? { status, seen: seen ?? f.status } : {}),
          ...(status === 'fixed' ? { fixedIn } : {}),
          ...(status === 'duplicate' ? { of } : {}),
        });
      } catch (x) {
        // DASH-8b (#394): changed by someone else meanwhile: the page shows the status now, and the owner chooses again
        // (their note stays in the box).
        if (x instanceof ApiError && x.code === 'CONFLICT') {
          setChanged(x.message);
          setSaid(null);
          setStatus('');
          setSeen(null);
          e.reload();
          props.onChanged();
          return undefined;
        }
        throw x;
      }
    });
    if (out) {
      setSaid(out.message);
      setText('');
      setStatus('');
      setSeen(null);
      setFixedIn('');
      setOf('');
      e.reload();
      props.onChanged();
    }
  };
  const undo = async (change: number) => {
    const out = await run(() =>
      api.post<{ message: string }>(`/wiki/feedback/${f.entry}/changes/${change}/undo`, {}),
    );
    if (out) {
      setSaid(out.message);
      e.reload();
      props.onChanged();
    }
  };
  return (
    <article className="feedback-detail" aria-label={`Entry ${f.entry}`}>
      {props.pinned && <p role="status">This entry has left the list. Your draft is kept here.</p>}
      <dl>
        <dt>What was done</dt>
        <dd>
          <code>{r.did.tool}</code>
          {r.did.args !== undefined && <pre data-testid="args">{JSON.stringify(r.did.args, null, 2)}</pre>}
          {r.did.steps && <p>{r.did.steps}</p>}
        </dd>
        <dt>What happened</dt>
        <dd>{r.happened}</dd>
        <dt>Expected</dt>
        <dd>{r.expected}</dd>
        <dt>Effect on canon</dt>
        <dd>
          {r.canon.effect}
          {r.canon.revisions?.length ? ` (${r.canon.revisions.join(', ')})` : ''}
        </dd>
        {r.workaround && (
          <>
            <dt>Workaround</dt>
            <dd>{r.workaround}</dd>
          </>
        )}
        <dt>Confidence</dt>
        <dd>{r.confidence}</dd>
        <dt>Reported</dt>
        <dd>
          by {authorText(f.author)}, {fmtAgo(f.createdAt, props.now)}
          {f.build && <> · build {f.build}</>}
          {f.toolsHash && <> · tools {f.toolsHash}</>}
          {f.fixedIn && <> · fixed in {f.fixedIn}</>}
          {f.duplicateOf && <> · a duplicate of {f.duplicateOf}</>}
          {f.settledBy && <> · settled by {f.settledBy}</>}
        </dd>
      </dl>
      {f.items.length > 0 && (
        <>
          <h4>About</h4>
          <ul data-testid="items">
            {f.items.map((i) => (
              <li key={i.uid}>
                {i.href ? <Link to={i.href}>{i.label}</Link> : i.label}{' '}
                <span className="muted small-text">
                  {i.kind} {i.uid}
                  {!i.exists && ' · no longer there'}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {f.notes.length > 0 && (
        <>
          <h4>Notes</h4>
          <ol data-testid="notes">
            {f.notes.map((n, i) => (
              <li key={i}>
                {n.statusTo && (
                  <>
                    <Badge tone={STATUS_TONE[n.statusTo]}>
                      {n.statusFrom} → {n.statusTo}
                    </Badge>{' '}
                  </>
                )}
                {n.text}{' '}
                <span className="muted small-text">
                  {authorText(n.author)} · {fmtAgo(n.at, props.now)}
                </span>
              </li>
            ))}
          </ol>
        </>
      )}
      {(f.changes ?? []).some((c) => c.kind !== 'undo') && (
        <>
          <h4>Changed on your instruction</h4>
          <ol data-testid="changes">
            {(f.changes ?? [])
              .filter((c) => c.kind !== 'undo')
              .map((c) => (
                <li key={c.id} data-change={c.id}>
                  <span data-testid="set-by">
                    {c.kind === 'status' ? `${valuesText(c.after)}: set` : `${valuesText(c.after)}: changed`}{' '}
                    by {authorText(c.author)} on the owner’s instruction: ‘{c.ownerWords}’
                  </span>{' '}
                  <span className="muted small-text">
                    {fmtAgo(c.at, props.now)} · was {valuesText(c.before) || 'unset'}
                  </span>{' '}
                  {c.undoneBy !== undefined ? (
                    <Badge tone="neutral">undone</Badge>
                  ) : (
                    <Button
                      busy={busy}
                      onClick={() => void undo(c.id)}
                      aria-label={`Undo the change ${c.id} to ${f.entry}`}
                    >
                      Undo
                    </Button>
                  )}
                </li>
              ))}
          </ol>
        </>
      )}
      <label htmlFor={`note-${f.entry}`}>Your note</label>
      <textarea
        id={`note-${f.entry}`}
        rows={3}
        maxLength={4000}
        value={text}
        onChange={(x) => setText(x.target.value)}
      />
      <label>
        Status{' '}
        <select
          value={status}
          onChange={(x) => {
            setStatus(x.target.value as Status | '');
            setSeen(x.target.value ? f.status : null);
            setChanged(null);
          }}
        >
          <option value="">Unchanged ({f.status})</option>
          {FEEDBACK_STATUSES.filter((s) => s !== f.status).map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
      {status === 'duplicate' && (
        <label>
          A duplicate of (FB-…){' '}
          <input type="text" value={of} maxLength={12} onChange={(x) => setOf(x.target.value)} />
        </label>
      )}
      {status === 'fixed' && (
        <label>
          Fixed in (the version){' '}
          <input type="text" value={fixedIn} maxLength={80} onChange={(x) => setFixedIn(x.target.value)} />
        </label>
      )}
      <div className="actions">
        <Button
          busy={busy}
          disabled={
            !text.trim() || (status === 'fixed' && !fixedIn.trim()) || (status === 'duplicate' && !of.trim())
          }
          onClick={() => void save()}
          aria-label={`Save the note on ${f.entry}`}
        >
          {status ? `Set ${status}` : 'Add the note'}
        </Button>
      </div>
      {changed && (
        <p className="note note-warn" role="alert">
          {changed}
        </p>
      )}
      {said && (
        <p className="ok" role="status">
          {said}
        </p>
      )}
    </article>
  );
}
