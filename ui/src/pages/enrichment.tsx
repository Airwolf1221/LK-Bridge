import { useState } from 'react';
import {
  Badge,
  Button,
  Empty,
  ErrorNote,
  Loading,
  PageHeader,
  useAction,
  useConfirm,
  RefreshError,
} from '../components';
import { fmtTime } from '../format';
import { useProject, useProjectApi } from '../project';
import { useLiveApi } from '../reader/live';
import { Link, useRoute } from '../router';

const kinds = { enriched: 'Enriched', covered: 'Covered unchanged', progress: 'In progress' };
interface Row {
  entity: string;
  name: string;
  type: string;
  workstream: string;
  title: string;
  kind: keyof typeof kinds;
  at: number;
}
function Counts({ rows }: { rows: Row[] }) {
  return (
    <span className="row">
      {Object.entries(kinds).map(([kind, label]) => (
        <Badge key={kind} tone={kind === 'progress' ? 'warn' : kind === 'enriched' ? 'ok' : 'neutral'}>
          {label} · {rows.filter((r) => r.kind === kind).length}
        </Badge>
      ))}
    </span>
  );
}

export function EnrichmentPage() {
  const { query } = useRoute();
  const type = query.get('checks');
  return type ? (
    <OpenChecks type={type} offset={Math.max(0, Number.parseInt(query.get('offset') ?? '0', 10) || 0)} />
  ) : (
    <Inferred />
  );
}

function OpenChecks({ type, offset }: { type: string; offset: number }) {
  const { selected } = useProject();
  const result = useLiveApi<{
    checks: { entity: string; name: string; neighbour: string; changed: string; revision: string }[];
    more: boolean;
  }>(
    '/wiki/enrichment?checks=1&type=' + encodeURIComponent(type) + '&offset=' + offset,
    (s, _d, c) => c.change === 'enrichment' || !!s.entities || !!s.types,
  );
  if (result.error && result.data === undefined)
    return <ErrorNote error={result.error} onRetry={result.reload} />;
  if (!result.data) return <Loading />;
  const link = (start: number) => '/enrichment?checks=' + encodeURIComponent(type) + '&offset=' + start;
  return (
    <>
      <RefreshError of={result} />
      <PageHeader title="Open checks" project={selected}>
        <Link to={'/w/browse?type=' + encodeURIComponent(type)}>Browse {type}</Link>
      </PageHeader>
      <section className="card">
        {!result.data.checks.length && <Empty>No open checks on this page.</Empty>}
        <ul className="plain stack">
          {result.data.checks.map((c) => (
            <li key={c.entity + c.neighbour}>
              <Link to={'/w/' + c.entity}>{c.name}</Link> · <Link to={'/w/' + c.neighbour}>{c.changed}</Link>{' '}
              changed · <Link to={'/review?revision=' + c.revision}>Latest revision</Link>
            </li>
          ))}
        </ul>
        {offset > 0 && <Link to={link(Math.max(0, offset - 100))}>Previous checks</Link>}{' '}
        {result.data.more && <Link to={link(offset + 100)}>Next checks</Link>}
      </section>
    </>
  );
}

interface Hold {
  reservation: string;
  kind: 'page' | 'check';
  changed: string | null;
  entity: string;
  name: string;
  type: string;
  connection: string;
  expires: number;
  deleted: number;
}

// FB-119: one connection's open handouts, with Release all (optionally of one type) beside its heading.
function ConnectionHolds(props: {
  connection: string;
  holds: Hold[];
  writable: boolean;
  busy: boolean;
  release: (h: Hold) => void;
  releaseAll: (connection: string, type: string, count: number) => void;
}) {
  const { connection, holds, writable, busy } = props;
  const [type, setType] = useState('');
  const types = Array.from(new Set(holds.map((h) => h.type))).sort();
  const chosen = types.includes(type) ? type : '';
  const count = chosen ? holds.filter((h) => h.type === chosen).length : holds.length;
  return (
    <section aria-label={`Handouts of ${connection}`}>
      <div className="row row-between">
        <h3>
          {connection} ({holds.length})
        </h3>
        {writable && (
          <span className="row">
            {types.length > 1 && (
              <select
                aria-label={`Type to release for ${connection}`}
                value={chosen}
                disabled={busy}
                onChange={(e) => setType(e.target.value)}
              >
                <option value="">All types</option>
                {types.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            )}
            <Button busy={busy} onClick={() => props.releaseAll(connection, chosen, count)}>
              Release all ({count})
            </Button>
          </span>
        )}
      </div>
      <ul className="plain stack">
        {holds.map((h) => (
          <li key={h.reservation} className="row row-between">
            <div>
              {h.deleted ? <strong>{h.name} (removed)</strong> : <Link to={'/w/' + h.entity}>{h.name}</Link>}
              {h.kind === 'check' && <> · Check against {h.changed}</>}
              <div className="small-text">until {fmtTime(h.expires)}</div>
            </div>
            {writable && (
              <Button busy={busy} onClick={() => props.release(h)}>
                Release
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Inferred() {
  const { selected } = useProject();
  const api = useProjectApi();
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const result = useLiveApi<{ rows: Row[]; holds: Hold[]; writable: boolean }>(
    '/wiki/enrichment',
    (s, _d, c) => c.change === 'enrichment' || !!s.workstreams || !!s.names,
  );
  if (result.error && result.data === undefined)
    return <ErrorNote error={result.error} onRetry={result.reload} />;
  if (!result.data) return <Loading />;
  const { rows, holds, writable } = result.data;
  async function release(h: Hold) {
    if (
      !(await confirm({
        title: 'Release handout?',
        message: (
          <p>
            End the reservation for {h.name}
            {h.kind === 'check' && ' with ' + h.changed} held by {h.connection}? Their token will stop
            working. This records no outcome.
          </p>
        ),
        confirmLabel: 'Release handout',
      }))
    )
      return;
    if (
      await run(() =>
        api.post('/wiki/enrichment', {
          action: 'release',
          entity: h.entity,
          reservation: h.reservation,
        }),
      )
    )
      result.reload();
  }
  async function releaseAll(connection: string, type: string, count: number) {
    if (
      !(await confirm({
        title: `Release all of ${connection}'s handouts?`,
        message: (
          <p>
            End {count === 1 ? 'the 1 reservation' : `all ${count} reservations`}
            {type && ' of type ' + type} held by {connection}? Their tokens will stop working. This records no
            outcome.
          </p>
        ),
        confirmLabel: `Release ${count}`,
      }))
    )
      return;
    if (
      await run(() =>
        api.post('/wiki/enrichment', {
          action: 'release_connection',
          connection,
          ...(type ? { type } : {}),
        }),
      )
    )
      result.reload();
  }
  const connections = new Map<string, Hold[]>();
  for (const h of holds) connections.set(h.connection, [...(connections.get(h.connection) ?? []), h]);
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const group = groups.get(r.workstream) ?? [];
    group.push(r);
    groups.set(r.workstream, group);
  }
  async function clear(row: Row, whole: boolean) {
    if (
      !(await confirm({
        title: 'Clear inferred records?',
        message: (
          <p>
            Remove all inferences for{' '}
            {whole ? 'the workstream ' + row.title : row.name + ' across workstreams'}? A page with no other
            record becomes never enriched. Agent records and canon stay as they are.
          </p>
        ),
        confirmLabel: 'Clear inferences',
      }))
    )
      return;
    if (
      await run(() =>
        api.post('/wiki/enrichment', {
          action: 'clear',
          ...(whole ? { workstream: row.workstream } : { entity: row.entity }),
        }),
      )
    )
      result.reload();
  }
  return (
    <>
      <RefreshError of={result} />
      <PageHeader title="Enrichment" project={selected}>
        <Link to="/w/browse">Browse by type</Link>
      </PageHeader>
      {holds.length > 0 && (
        <section className="card" aria-label="Open handouts">
          <h2>Open handouts ({holds.length})</h2>
          <p>
            Release a handout if the connection has stopped working on the page, or all of a connection's
            handouts at once. Their history stays unchanged.
          </p>
          {[...connections].map(([connection, own]) => (
            <ConnectionHolds
              key={connection}
              connection={connection}
              holds={own}
              writable={writable}
              busy={busy}
              release={(h) => void release(h)}
              releaseAll={(c, type, count) => void releaseAll(c, type, count)}
            />
          ))}
        </section>
      )}
      <section className="card">
        <h2>Inferred records</h2>
        <p>
          These records come from earlier enrichment workstreams. A closed workstream can cover a page without
          changing it. Open work stays due.
        </p>
        <Counts rows={rows} />
      </section>
      {rows.length === 0 ? (
        <Empty>No inferred records.</Empty>
      ) : (
        [...groups].map(([uid, group]) => (
          <section key={uid} className="card">
            <div className="row row-between">
              <h3>
                <Link to={'/workstreams/' + uid}>{group[0]!.title}</Link>
              </h3>
              {writable && (
                <Button busy={busy} onClick={() => void clear(group[0]!, true)}>
                  Clear workstream inferences
                </Button>
              )}
            </div>
            {Array.from(new Set(group.map((r) => r.type))).map((type) => {
              const subset = group.filter((r) => r.type === type);
              return (
                <details key={type} className="inferred-group">
                  <summary>
                    <strong>{type}</strong> <Counts rows={subset} />
                  </summary>
                  <ul className="plain">
                    {subset.map((r) => (
                      <li key={r.entity} className="row row-between">
                        <span>
                          <Link to={'/w/' + r.entity}>{r.name}</Link> · {kinds[r.kind]} · {fmtTime(r.at)}
                        </span>
                        {writable && (
                          <button
                            type="button"
                            disabled={busy}
                            className="link-button"
                            onClick={() => void clear(r, false)}
                          >
                            Clear for this page
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </details>
              );
            })}
          </section>
        ))
      )}
    </>
  );
}
