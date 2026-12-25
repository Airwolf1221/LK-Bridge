import { useEffect, useState } from 'react';
import { Badge, Button, ErrorNote, useAction, RefreshError } from '../components';
import { fmtTime } from '../format';
import { useProjectApi } from '../project';
import { Link } from '../router';
import { useReaderInfo } from './common';
import { useLiveApi, includes, underOwnerDialog } from './live';
import type { Reason, Check, EnrichmentCounts } from '../../../src/wiki/enrichment-types';

interface Page {
  entity: string;
  state: 'due' | 'never' | 'enriched' | 'waiting' | 'inProgress';
  connection?: string;
  until?: number;
  last: number | null;
  reasons: Reason[];
}
interface Detail extends Page {
  checks: Check[];
  history: {
    outcome: string;
    author: string;
    at: number;
    workstream: string | null;
    title: string | null;
    revisions: string[];
    note: string | null;
    application_seq: number;
    checklist: number;
    fields: number;
    type: string;
    inferred: boolean;
  }[];
}
const revisionLink = (uid: string) => <Link to={'/review?revision=' + uid}>{uid}</Link>;
function ReasonDetail({ reason: r }: { reason: Reason }) {
  switch (r.kind) {
    case 'owner':
      return (
        <>
          Flagged by owner{r.origin ? ' for this type' : ''}
          {r.note ? ' · ' + r.note : ''}
        </>
      );
    case 'never':
      return 'Never enriched';
    case 'checklist':
      return (
        <>
          Checklist or fields changed{' '}
          {r.revision ? <>in {revisionLink(r.revision)}</> : <Link to="/w/types">View type</Link>}
        </>
      );
    case 'own': {
      const label = 'Content';
      return (
        <details>
          <summary>
            {label} changed ({r.revisions.length} {r.revisions.length === 1 ? 'revision' : 'revisions'},
            latest {r.revision})
          </summary>
          <ol>
            {r.revisions.map((uid) => (
              <li key={uid}>{revisionLink(uid)}</li>
            ))}
          </ol>
        </details>
      );
    }
  }
}

function chip(r: Reason) {
  switch (r.kind) {
    case 'own':
      return 'Content changed';
    case 'owner':
      return 'Flagged';
    case 'never':
      return 'Never enriched';
    case 'checklist':
      return 'Checklist or fields changed';
  }
}

export function TypeStatus({ counts: t }: { counts: EnrichmentCounts }) {
  return (
    <span>
      {!t.due && !t.inProgress && (
        <>
          <Badge tone="ok">Enriched</Badge>{' '}
        </>
      )}
      <Link to={'/w/browse?type=' + encodeURIComponent(t.type)}>
        {t.label} · {t.due} due
      </Link>
      {' · '}
      {t.enriched} enriched · {t.never} never
      {!!t.waiting && <> · {t.waiting} waiting</>}
      {!!t.inProgress && <> · {t.inProgress} in progress</>}
      {' · '}
      <Link to={'/enrichment?checks=' + encodeURIComponent(t.type)}>checks: {t.checks}</Link>
    </span>
  );
}

export function Status({ page, compact = true }: { page: Page | undefined; compact?: boolean }) {
  if (!page) return null;
  const never = page.state === 'never' && page.reasons.length === 1;
  return (
    <span className="enrichment-status small-text">
      {page.state === 'inProgress' ? (
        <>
          <Badge>In progress</Badge> (handed to {page.connection}, until {fmtTime(page.until)})
        </>
      ) : page.state === 'enriched' ? (
        <>
          <Badge tone="ok">Enriched</Badge> {fmtTime(page.last)}
        </>
      ) : page.state === 'waiting' ? (
        // TOOL-5: still due, but skipped or partly done and unchanged since; next hands it out again with retry.
        <span title="Skipped or partly done, and nothing about it has changed since. Still due.">
          <Badge>Waiting</Badge>
          {!compact && <> (skipped or partly done; back when something about it changes)</>}
        </span>
      ) : never ? (
        <Badge>Never enriched</Badge>
      ) : (
        <>
          <Badge tone="warn">Due</Badge>{' '}
          {compact &&
            page.reasons.slice(0, 3).map((r, i) => (
              <span key={i} title={'note' in r ? (r.note ?? undefined) : undefined}>
                <Badge>{chip(r)}</Badge>{' '}
              </span>
            ))}
          {compact && page.reasons.length > 3 && <>+{page.reasons.length - 3} more</>}
        </>
      )}
    </span>
  );
}

export function Flag({
  entity,
  type,
  on,
  reload,
}: {
  entity?: string;
  type?: string;
  on: boolean;
  reload: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState('');
  const { busy, run } = useAction();
  const api = useProjectApi();
  const writable = useReaderInfo()?.writable;
  if (!writable) return null;
  const save = async () => {
    if (await run(() => api.post('/wiki/enrichment', { action: 'flag', type, entity, on: !on, note }))) {
      setEditing(false);
      setNote('');
      reload();
    }
  };
  const target = type ? 'whole type' : 'page';
  if (!editing || on)
    return (
      <button
        type="button"
        className="link-button"
        disabled={busy}
        onClick={() => (on ? void save() : setEditing(true))}
      >
        {on ? 'Unflag ' + target : 'Flag ' + target + ' for re-enrichment'}
      </button>
    );
  return (
    <form
      className="row enrichment-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label>
        Note (optional) <input maxLength={600} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <Button type="submit" busy={busy}>
        Flag {target}
      </Button>
      <button type="button" className="link-button" onClick={() => setEditing(false)}>
        Cancel
      </button>
    </form>
  );
}

function useExpiry(until: number, reload: () => void) {
  useEffect(() => {
    if (!Number.isFinite(until)) return;
    const timer = window.setTimeout(reload, Math.max(1000, until - Date.now()));
    return () => window.clearTimeout(timer);
  }, [until, reload]);
}

// A change outside the visible ids may be the other end of a reference.
// Refresh only enrichment, leaving the list, reading position and drafts alone.
export function useEnrichmentList(type: string, ids: string[]) {
  const r = useLiveApi<{ pages: Page[]; flagged: boolean; counts?: EnrichmentCounts }>(
    type ? '/wiki/enrichment?' + new URLSearchParams({ type, ids: ids.join(',') }).toString() : null,
    (s, _d, c) => c.change === 'enrichment' || !!s.entities || includes(s.types, type),
  );
  useExpiry(Math.min(...(r.data?.pages.map((p) => p.until ?? Infinity) ?? [])), r.reload);
  return r;
}

export function EnrichmentHistory({ entity }: { entity: string }) {
  const r = useLiveApi<Detail>(
    '/wiki/enrichment?entity=' + entity,
    (s, _d, c) => c.change === 'enrichment' || !!s.entities || !!s.types || !!s.workstreams,
    underOwnerDialog,
  );
  useExpiry(r.data?.until ?? Infinity, r.reload);
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return null;
  const d = r.data;
  return (
    <details className="enrichment-history" data-testid="enrichment-history">
      <RefreshError of={r} />
      <summary>
        Enrichment · <Status page={d} compact={false} />
        {d.checks?.length > 0 && <> · checks: {d.checks.length}</>}
      </summary>
      {d.state !== 'inProgress' && d.reasons.length > 0 && (
        <ul className="plain stack">
          {d.reasons.map((reason, i) => (
            <li key={i}>
              <ReasonDetail reason={reason} />
            </li>
          ))}
        </ul>
      )}
      {d.checks?.length > 0 && (
        <>
          <h3>Open checks</h3>
          <ul className="plain stack">
            {d.checks.map((c) => (
              <li key={c.entity}>
                <Link to={'/w/' + c.entity}>{c.name}</Link> changed ·{' '}
                {c.revisions.map((uid) => (
                  <span key={uid}>{revisionLink(uid)} </span>
                ))}
              </li>
            ))}
          </ul>
        </>
      )}
      <Flag entity={entity} on={d.reasons.some((x) => x.kind === 'owner')} reload={r.reload} />
      <h3>Enrichment history</h3>
      {!d.history.length ? (
        'No records yet.'
      ) : (
        <ol className="plain stack">
          {d.history.map((a, i) => (
            <li key={i}>
              <strong>
                {a.outcome === 'enriched'
                  ? 'Enriched'
                  : a.outcome === 'partly'
                    ? 'Partly enriched'
                    : 'Skipped'}
              </strong>{' '}
              · {fmtTime(a.at)} · {a.author}
              {a.workstream && (
                <>
                  {' '}
                  · <Link to={'/workstreams/' + a.workstream}>{a.title}</Link>
                </>
              )}
              {a.note && <div>{a.note}</div>}
              <div className="muted small-text">
                Application {a.application_seq} · {a.type} checklist v{a.checklist} · fields v{a.fields}
                {a.revisions.map((uid) => (
                  <span key={uid}> · {revisionLink(uid)}</span>
                ))}
              </div>
            </li>
          ))}
        </ol>
      )}
      {d.history.some((h) => h.inferred) && <Link to="/enrichment">Review inferred records</Link>}
    </details>
  );
}
