/**
 * W4a (ADR 0119): finding things in the reader: search (every name an entity has had, passages, facts; a type filter,
 * exact names first), browse by type with filters on identity facts and "hide stubs", the geography tree from
 * `contained_in` facts, the wiki-level documents and the generated chronology, in pages.
 */
import { createContext, lazy, useContext, useState, useRef, useEffect, useMemo, type FormEvent } from 'react';
import { useListPlace } from './list-place';
import { useLiveRead, useLiveView, includes } from './live';
import { api } from '../api';
import { useProject } from '../project';
import { Badge, Empty, ErrorNote, Loading, RefreshError, Part } from '../components';
import { useRoute } from '../router';
import { Flag, Status, TypeStatus, useEnrichmentList } from './enrichment';
import { SaveAsCollection } from './collections';
import { DescriptionLine, TYPE_NAMES, WLink, useGo, useReadApi, useReaderInfo, useTabTitle } from './common';

/** W5b.1 (ADR 0140): Chronology drawn, in the timelines' own chunk. */
const ChronologyTimeline = lazy(() => import('./timeline').then((m) => ({ default: m.ChronologyTimeline })));

interface SearchData {
  names: {
    uid: string;
    name: string;
    type: string;
    href: string;
    matched: string;
    formerly: boolean;
    /** W4f (ADR 0135, FB-028): matched a name with neither a date nor a place in the order. */
    alsoKnownAs?: boolean;
    retrospective?: boolean;
    since?: string;
    how: string;
    stub: boolean;
    /** R2.2 (ADR 0152): its description, short. */
    description?: string;
  }[];
  passages: {
    block: string;
    document: string;
    documentName: string;
    entity: string | null;
    entityName: string | null;
    snippet: string;
    href: string;
  }[];
  facts: {
    fact: string;
    entity: string;
    entityName: string;
    href: string;
    property: string;
    value: string;
    status?: string;
    /** DASH-10: its dates, as written. */
    start?: string;
    end?: string;
    /** DASH-10: at the reader's date it had ended, or had not yet begun. */
    when?: 'ended' | 'later';
    /** FB-149 (ADR 0168): where the words were found, and the note or role they were found in. */
    matchedIn?: ('value' | 'note' | 'role')[];
    snippet?: string;
  }[];
  /** FB-149 (ADR 0168): open unresolved points whose words match. */
  points?: { point: string; entity: string; entityName: string; snippet: string; href: string }[];
  /** W5c.1 (ADR 0142): map features by name. */
  features?: { feature: string; name: string; type: string; map: string; mapName: string; href: string }[];
  /** DASH-10: how many of each kind there are in all. */
  totals: Record<SearchKind, number>;
}

/** DASH-10: the kinds of result, each counted, and shown 20 more at a time. */
type SearchKind = 'names' | 'passages' | 'facts' | 'points' | 'features';
const KINDS: readonly SearchKind[] = ['names', 'passages', 'facts', 'points', 'features'];
const FIRST = 20;

/** FB-149 (ADR 0168): “note”, “role” or “note and role” for a fact found outside its value; nothing for a value hit. */
function foundIn(where: readonly string[] | undefined): string | null {
  const outside = (where ?? []).filter((w) => w === 'note' || w === 'role');
  return outside.length ? outside.join(' and ') : null;
}
const MORE = 20;
/** DASH-10: the server marks the words found with these (control characters, never in prose). */
const MATCH_OPEN = '\u0002';
const MATCH_CLOSE = '\u0003';

interface TypeCount {
  type: string;
  n: number;
  label: string;
}

/**
 * A search snippet: the words found are between `MATCH_OPEN` and `MATCH_CLOSE` (DASH-10: characters prose never holds,
 * so brackets in it show as written). The text itself is shown as text, never as HTML.
 */
export function Snippet({ text }: { text: string }) {
  const parts = text.split(new RegExp(`(${MATCH_OPEN}[^${MATCH_CLOSE}]*${MATCH_CLOSE})`, 'g'));
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith(MATCH_OPEN) && p.endsWith(MATCH_CLOSE) ? (
          <mark key={i}>{p.slice(1, -1)}</mark>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

/** DASH-10: a fact's dates in words, as a search result shows them. */
export function factDates(f: { start?: string; end?: string }): string {
  if (f.start && f.end) return `${f.start} to ${f.end}`;
  if (f.start) return `from ${f.start}`;
  if (f.end) return `until ${f.end}`;
  return '';
}

interface Label {
  uid: string;
  name: string;
  href: string;
  description: string | null;
}

/** Leave order, membership and the pointer alone. Even a renamed item
 * that moved off this page still gets its current label by permanent id. */
function useResultLabels(key: string, ids: string[], reload: () => void) {
  const { withProject } = useProject();
  const [changed, setChanged] = useState(false);
  const [labels, setLabels] = useState(new Map<string, Label>());
  const pending = useRef(new Set<string>());
  const request = useRef<AbortController | null>(null);
  const clear = () => {
    request.current?.abort();
    request.current = null;
    pending.current.clear();
    setChanged(false);
    setLabels(new Map());
  };
  useEffect(() => {
    clear();
    return () => request.current?.abort();
  }, [key]);
  useLiveView(
    'results:' + key,
    {
      match: (s) => {
        for (const id of ids)
          if (includes(s.names, id) || includes(s.renamed, id) || includes(s.descriptions, id))
            pending.current.add(id);
        return !!(
          pending.current.size ||
          s.entities ||
          s.types ||
          s.facts ||
          s.points ||
          s.documents ||
          s.features ||
          s.gone
        );
      },
      blocked: () => !!request.current,
      refresh: (c) => {
        setChanged(true);
        const dirty = c?.scope ? [...pending.current] : [...new Set(ids)];
        pending.current.clear();
        if (!dirty.length) return;
        const controller = new AbortController();
        request.current = controller;
        void api
          .get<Label[]>(withProject('/wiki/read/result-labels?ids=' + dirty.join(',')), {
            own: true,
            signal: controller.signal,
          })
          .then(
            (rows) => {
              if (!controller.signal.aborted)
                setLabels((old) => {
                  const next = new Map(old);
                  for (const row of rows) next.set(row.uid, row);
                  return next;
                });
            },
            () => {
              /* The explicit refresh remains available. */
            },
          )
          .finally(() => {
            if (request.current === controller) request.current = null;
          });
      },
    },
    !!key,
  );
  const chip = changed && (
    <button
      className="small live-results"
      onClick={() => {
        clear();
        reload();
      }}
    >
      Results changed · refresh
    </button>
  );
  return { labels, chip };
}

export function SearchView() {
  useTabTitle('Search');
  const { query } = useRoute();
  const q = query.get('q') ?? '';
  const type = query.get('type') ?? '';
  const go = useGo();
  // DASH-10: how many of each kind are shown (the address keeps it, so Back returns to the same results).
  const shown = Object.fromEntries(
    KINDS.map((k) => [k, Math.max(FIRST, Math.floor(Number(query.get(k)) || 0))]),
  ) as Record<SearchKind, number>;
  const base = q
    ? `search?q=${encodeURIComponent(q)}${type ? `&type=${encodeURIComponent(type)}` : ''}`
    : null;
  const r = useReadApi<SearchData>(base, {}, false);
  const extraOf = (k: SearchKind) =>
    base && shown[k] > FIRST ? `${base}&kind=${k}&offset=${FIRST}&limit=${shown[k] - FIRST}` : null;
  const extra: Record<SearchKind, ReturnType<typeof useReadApi<SearchData>>> = {
    names: useReadApi<SearchData>(extraOf('names'), {}, false),
    passages: useReadApi<SearchData>(extraOf('passages'), {}, false),
    facts: useReadApi<SearchData>(extraOf('facts'), {}, false),
    points: useReadApi<SearchData>(extraOf('points'), {}, false),
    features: useReadApi<SearchData>(extraOf('features'), {}, false),
  };
  const types = useLiveRead<{ types: TypeCount[] }>('browse?limit=1', (s) => !!s.types);
  const rowsOf = <K extends SearchKind>(k: K): NonNullable<SearchData[K]> =>
    [...((r.data?.[k] ?? []) as unknown[]), ...((extra[k].data?.[k] ?? []) as unknown[])] as NonNullable<
      SearchData[K]
    >;
  const names = rowsOf('names');
  const passages = rowsOf('passages');
  const facts = rowsOf('facts');
  const points = rowsOf('points');
  const features = rowsOf('features');
  const { labels, chip } = useResultLabels(
    q ? query.toString() : '',
    [
      ...names.map((n) => n.uid),
      ...passages.flatMap((p) => (p.entity ? [p.entity] : [])),
      ...facts.map((f) => f.entity).filter(Boolean),
      ...points.map((p) => p.entity),
    ],
    () => {
      r.reload();
      for (const k of KINDS) extra[k].reload();
      types.reload();
    },
  );
  // DASH-10: Back returns to the same place in the results.
  const root = useRef<HTMLElement>(null);
  const content = useMemo(
    () => (r.data ? [r.data, ...KINDS.map((k) => extra[k].data)] : null),
    [r.data, extra.names.data, extra.passages.data, extra.facts.data, extra.points.data, extra.features.data],
  );
  useListPlace(q ? 'search:' + query.toString() : '', root, content);
  const writable = useReaderInfo()?.writable === true;
  const total = (k: SearchKind) => r.data?.totals?.[k] ?? 0;
  const more = (k: SearchKind, have: number) => {
    const left = total(k) - have;
    if (left <= 0) return null;
    if (extra[k].error) return <ErrorNote error={extra[k].error} onRetry={extra[k].reload} />;
    if (extraOf(k) && !extra[k].data) return <Loading what="Loading more…" />;
    return (
      <button
        type="button"
        className="small show-more"
        onClick={() => {
          const keep = Object.fromEntries(
            KINDS.filter((x) => shown[x] > FIRST).map((x) => [x, String(shown[x])]),
          );
          go(
            '/w/search',
            { q, ...(type ? { type } : {}), ...keep, [k]: String(shown[k] + MORE) },
            { replace: true, scroll: 'keep' },
          );
        }}
      >
        {left <= MORE ? `Show the last ${left}` : `Show ${MORE} more of ${left.toLocaleString('en-GB')}`}
      </button>
    );
  };
  const heading = (label: string, k: SearchKind, have: number) => (
    <h2>
      {label}{' '}
      {total(k) > 0 && (
        <span className="muted small-text" data-testid={`search-total-${k}`}>
          {have < total(k)
            ? `${have.toLocaleString('en-GB')} of ${total(k).toLocaleString('en-GB')}`
            : total(k).toLocaleString('en-GB')}
        </span>
      )}
    </h2>
  );
  return (
    <article ref={root}>
      {chip}
      <h1>Search{q ? `: “${q}”` : ''}</h1>
      <form
        className="filter-row"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const v = (k: string) => {
            const x = f.get(k);
            return typeof x === 'string' ? x.trim() : '';
          };
          go('/w/search', { q: v('q'), type: v('type') });
        }}
      >
        <label>
          Words <input name="q" type="search" defaultValue={q} key={q} />
        </label>
        <label>
          Type{' '}
          <select name="type" defaultValue={type} key={type}>
            <option value="">Any type</option>
            {(types.data?.types ?? []).map((t) => (
              <option key={t.type} value={t.type}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="small">
          Search
        </button>
      </form>
      {q && <RefreshError of={r} />}
      {!q ? (
        <Empty>Search for a name (any name it has had), words in a passage, or a fact.</Empty>
      ) : r.error && r.data === undefined ? (
        <ErrorNote error={r.error} onRetry={r.reload} />
      ) : !r.data ? (
        <Loading what="Searching…" />
      ) : (
        <div className="results" data-testid="search-results">
          <div className="save-collection">
            <SaveAsCollection query={{ text: q, ...(type ? { type } : {}) }} />
          </div>
          <section>
            {heading('Names', 'names', names.length)}
            {names.length === 0 ? (
              <>
                <Empty>No entity has had that name.</Empty>
                {writable && (
                  <p className="small-text">
                    <WLink href="/w/new" extra={{ name: q, ...(type ? { type } : {}) }}>
                      Make “{q}” a new entity
                    </WLink>
                  </p>
                )}
              </>
            ) : (
              <ul className="plain-list">
                {names
                  .map((n) => ({ ...n, ...labels.get(n.uid) }))
                  .map((n) => (
                    <li className="entity-entry" key={n.uid} data-live-row={n.uid}>
                      <WLink href={n.href}>{n.name}</WLink> <Badge>{n.type}</Badge>
                      {n.formerly && <span className="muted small-text"> · formerly “{n.matched}”</span>}
                      {n.retrospective && (
                        <span className="muted small-text">
                          {' '}
                          · later known as “{n.matched}”{n.since ? `, in use from ${n.since}` : ''}
                        </span>
                      )}
                      {(n.how === 'alias' || n.alsoKnownAs) && (
                        <span className="muted small-text"> · also known as “{n.matched}”</span>
                      )}
                      {n.stub && <span className="muted small-text"> · stub</span>}
                      {n.description && <DescriptionLine text={n.description} />}
                    </li>
                  ))}
              </ul>
            )}
            {more('names', names.length)}
          </section>
          <section>
            {heading('Passages', 'passages', passages.length)}
            {passages.length === 0 ? (
              <Empty>No passage has those words.</Empty>
            ) : (
              <ul className="plain-list">
                {passages.map((p) => (
                  <li key={p.block} className="card-lite" data-live-row={p.block}>
                    <p className="small-text">
                      <WLink href={p.href}>
                        {labels.get(p.entity ?? '')?.name ?? p.entityName ?? 'Wiki document'} ·{' '}
                        {p.documentName}
                      </WLink>
                    </p>
                    <p className="passage">
                      <Snippet text={p.snippet} />
                    </p>
                  </li>
                ))}
              </ul>
            )}
            {more('passages', passages.length)}
          </section>
          {facts.length > 0 && (
            <section>
              {heading('Facts', 'facts', facts.length)}
              <ul className="plain-list">
                {facts.map((f) => (
                  <li key={f.fact} data-live-row={f.fact} className={f.when ? 'fact-not-now' : undefined}>
                    <WLink href={labels.get(f.entity)?.href ?? f.href}>
                      {labels.get(f.entity)?.name ?? f.entityName}
                    </WLink>{' '}
                    <span className="muted small-text">{f.property.replace(/_/g, ' ')}:</span> {f.value}
                    {factDates(f) && <span className="muted small-text"> · {factDates(f)}</span>}
                    {f.when === 'ended' && <span className="truth"> ended</span>}
                    {f.when === 'later' && <span className="truth"> not yet</span>}
                    {f.status && <span className="truth"> {f.status}</span>}
                    {foundIn(f.matchedIn) && (
                      <span className="muted small-text"> · found in the {foundIn(f.matchedIn)}</span>
                    )}
                    {f.snippet && (
                      <p className="passage small-text">
                        <Snippet text={f.snippet} />
                      </p>
                    )}
                  </li>
                ))}
              </ul>
              {more('facts', facts.length)}
            </section>
          )}
          {points.length > 0 && (
            <section>
              {heading('Unresolved points', 'points', points.length)}
              <ul className="plain-list">
                {points.map((p) => (
                  <li key={p.point} className="card-lite" data-live-row={p.point}>
                    <p className="small-text">
                      <WLink href={labels.get(p.entity)?.href ?? p.href}>
                        {labels.get(p.entity)?.name ?? p.entityName}
                      </WLink>
                    </p>
                    <p className="passage">
                      <Snippet text={p.snippet} />
                    </p>
                  </li>
                ))}
              </ul>
              {more('points', points.length)}
            </section>
          )}
          {features.length > 0 && (
            <section>
              {heading('On maps', 'features', features.length)}
              <ul className="plain-list">
                {features.map((f) => (
                  <li key={f.feature} data-live-row={f.feature}>
                    <WLink href={f.href}>{f.name}</WLink>{' '}
                    <span className="muted small-text">
                      · {f.type} on {f.mapName}
                    </span>
                  </li>
                ))}
              </ul>
              {more('features', features.length)}
            </section>
          )}
        </div>
      )}
    </article>
  );
}

interface BrowseData {
  types: TypeCount[];
  total: number;
  offset: number;
  entities: { uid: string; name: string; type: string; href: string; stub: boolean; description?: string }[];
  facets: {
    species: { value: string; n: number }[];
    culture: { value: string; n: number }[];
    lifeState: { value: string; n: number }[];
    memberOf: { uid: string; name: string; n: number }[];
  };
}

const FILTERS = [
  'type',
  'species',
  'culture',
  'lifeState',
  'memberOf',
  'hideStubs',
  'text',
  'offset',
] as const;

export function BrowseView() {
  useTabTitle('Browse');
  const { query } = useRoute();
  const go = useGo();
  const f = Object.fromEntries(FILTERS.map((k) => [k, query.get(k) ?? ''])) as Record<
    (typeof FILTERS)[number],
    string
  >;
  const params = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== ''));
  params.set('limit', '100');
  const r = useReadApi<BrowseData>(`browse?${params.toString()}`, {}, false);
  const { labels, chip } = useResultLabels(
    params.toString(),
    r.data?.entities.map((e) => e.uid) ?? [],
    r.reload,
  );
  const enrichment = useEnrichmentList(f.type, r.data?.entities.map((e) => e.uid) ?? []);
  // DASH-10: Back returns to the same place in the list.
  const root = useRef<HTMLElement>(null);
  useListPlace('browse:' + params.toString(), root, r.data);
  const set = (k: (typeof FILTERS)[number], v: string) => {
    // Any change starts at the first page, except a change of page itself: reset first, then apply.
    const next: Record<string, string> = { ...f, offset: '', [k]: v };
    // A new type starts its filters afresh.
    if (k === 'type') for (const x of ['species', 'culture', 'lifeState', 'memberOf']) next[x] = '';
    go('/w/browse', Object.fromEntries(Object.entries(next).filter(([, x]) => x !== '')));
  };
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const d = r.data;
  const offset = Number(f.offset || 0);
  const facet = (k: 'species' | 'culture' | 'lifeState', label: string) =>
    d.facets[k].length > 0 && (
      <label>
        {label}{' '}
        <select value={f[k]} onChange={(e) => set(k, e.target.value)}>
          <option value="">Any</option>
          {d.facets[k].map((o, i) => (
            <option key={`${i}:${o.value}`} value={o.value}>
              {o.value} ({o.n})
            </option>
          ))}
        </select>
      </label>
    );
  return (
    <article ref={root}>
      <RefreshError of={r} />
      {chip}
      <h1>Browse{f.type ? `: ${d.types.find((t) => t.type === f.type)?.label ?? f.type}` : ''}</h1>
      <nav className="type-list" aria-label="Types">
        {d.types.map((t) => (
          <button
            key={t.type}
            type="button"
            className={`chip ${f.type === t.type ? 'chip-on' : ''}`}
            aria-pressed={f.type === t.type}
            onClick={() => set('type', f.type === t.type ? '' : t.type)}
          >
            {TYPE_NAMES[t.type] ?? t.label} <span className="muted">{t.n}</span>
          </button>
        ))}
      </nav>
      <div className="filter-row">
        {facet('species', 'Race')}
        {facet('culture', 'Cultural belonging')}
        {facet('lifeState', 'Life state')}
        {d.facets.memberOf.length > 0 && (
          <label>
            Member of{' '}
            <select value={f.memberOf} onChange={(e) => set('memberOf', e.target.value)}>
              <option value="">Any</option>
              {d.facets.memberOf.map((o) => (
                <option key={o.uid} value={o.uid}>
                  {o.name} ({o.n})
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={f.hideStubs === '1'}
            onChange={(e) => set('hideStubs', e.target.checked ? '1' : '')}
          />{' '}
          Hide stubs
        </label>
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            const x = new FormData(e.currentTarget).get('text');
            set('text', typeof x === 'string' ? x.trim() : '');
          }}
        >
          <label>
            Words in a name{' '}
            <input name="text" type="search" defaultValue={f.text} key={f.text} maxLength={200} />
          </label>{' '}
          <button type="submit" className="small">
            Filter
          </button>
        </form>
      </div>
      <p className="muted small-text">
        {d.total} {d.total === 1 ? 'entity' : 'entities'}; filters follow the date.
      </p>
      {f.type && enrichment.error && <ErrorNote error={enrichment.error} onRetry={enrichment.reload} />}
      {f.type && enrichment.data && (
        <div className="row">
          {enrichment.data.counts && <TypeStatus counts={enrichment.data.counts} />}
          <Flag key={f.type} type={f.type} on={enrichment.data.flagged} reload={enrichment.reload} />
        </div>
      )}
      <div className="save-collection">
        <SaveAsCollection
          query={{
            ...(f.type ? { type: f.type } : {}),
            ...(f.species ? { species: f.species } : {}),
            ...(f.culture ? { culture: f.culture } : {}),
            ...(f.lifeState ? { lifeState: f.lifeState } : {}),
            ...(f.memberOf ? { memberOf: f.memberOf } : {}),
            ...(f.hideStubs === '1' ? { hideStubs: true } : {}),
            ...(f.text ? { text: f.text } : {}),
          }}
        />
      </div>
      {d.entities.length === 0 ? (
        <Empty>Nothing matches.</Empty>
      ) : (
        <ul className="browse-list" data-testid="browse-list">
          {d.entities
            .map((e) => ({ ...e, ...labels.get(e.uid) }))
            .map((e) => (
              <li className="entity-entry" key={e.uid} data-live-row={e.uid}>
                <WLink href={e.href}>{e.name}</WLink>
                {!f.type && <span className="muted small-text"> · {e.type}</span>}
                {e.stub && <span className="muted small-text"> · stub</span>}
                {e.description && <DescriptionLine text={e.description} />}
                {f.type && <Status page={enrichment.data?.pages.find((p) => p.entity === e.uid)} />}
              </li>
            ))}
        </ul>
      )}
      <Pager total={d.total} offset={offset} limit={100} onPage={(o) => set('offset', o ? String(o) : '')} />
    </article>
  );
}

function Pager({
  total,
  offset,
  limit,
  onPage,
}: {
  total: number;
  offset: number;
  limit: number;
  onPage: (o: number) => void;
}) {
  if (total <= limit) return null;
  return (
    <nav className="pager" aria-label="Pages">
      <button
        type="button"
        className="small"
        disabled={offset === 0}
        onClick={() => onPage(Math.max(0, offset - limit))}
      >
        Previous
      </button>
      <span className="muted small-text">
        {offset + 1}–{Math.min(total, offset + limit)} of {total}
      </span>
      <button
        type="button"
        className="small"
        disabled={offset + limit >= total}
        onClick={() => onPage(offset + limit)}
      >
        Next
      </button>
    </nav>
  );
}

interface GeoData {
  parent: { uid: string; name: string } | null;
  places: { uid: string; name: string; type: string; href: string; children: number }[];
}

/**
 * DASH-10: the branches open in the geography tree, kept with the history entry, so Back returns with the same ones
 * open (and `useListPlace` to the same place).
 */
interface GeoState {
  open: Record<string, boolean>;
  toggle: (uid: string) => void;
  loaded: () => void;
}
const GeoContext = createContext<GeoState | null>(null);

function openBranches(): Record<string, boolean> {
  const saved = (history.state as { geoOpen?: unknown } | null)?.geoOpen;
  return Array.isArray(saved)
    ? Object.fromEntries(saved.filter((x): x is string => typeof x === 'string').map((u) => [u, true]))
    : {};
}

/** One level of the geography tree, opened on request (the first page loads only the top). */
function GeoLevel({ parent, depth }: { parent: string | null; depth: number }) {
  const r = useReadApi<GeoData>(`geography${parent ? `?parent=${parent}` : ''}`);
  const geo = useContext(GeoContext)!;
  const { open } = geo;
  useEffect(() => {
    if (r.data) geo.loaded();
  }, [r.data]);
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  if (r.data.places.length === 0 && depth === 0)
    return <Empty>No place is within another at this date.</Empty>;
  return (
    <>
      <RefreshError of={r} />
      <ul className="tree" role={depth === 0 ? 'tree' : 'group'}>
        {r.data.places.map((p) => (
          <li
            key={p.uid}
            role="treeitem"
            data-live-row={`${parent ?? ''}/${p.uid}`}
            aria-expanded={p.children ? open[p.uid] === true : undefined}
          >
            {p.children > 0 ? (
              <button
                type="button"
                className="tree-toggle"
                aria-label={`${open[p.uid] ? 'Close' : 'Open'} ${p.name}`}
                onClick={() => geo.toggle(p.uid)}
              >
                {open[p.uid] ? '▾' : '▸'}
              </button>
            ) : (
              <span className="tree-leaf" aria-hidden="true">
                ·
              </span>
            )}{' '}
            <WLink href={p.href}>{p.name}</WLink>
            {p.children > 0 && <span className="muted small-text"> ({p.children})</span>}
            {open[p.uid] && <GeoLevel parent={p.uid} depth={depth + 1} />}
          </li>
        ))}
      </ul>
    </>
  );
}

export function GeographyView() {
  useTabTitle('Geography');
  const [open, setOpen] = useState<Record<string, boolean>>(openBranches);
  const [loads, setLoads] = useState(0);
  const root = useRef<HTMLElement>(null);
  const geo = useMemo<GeoState>(
    () => ({
      open,
      toggle: (uid) => {
        const next = { ...open, [uid]: !open[uid] };
        setOpen(next);
        try {
          history.replaceState({ ...history.state, geoOpen: Object.keys(next).filter((u) => next[u]) }, '');
        } catch {
          /* storage unavailable */
        }
      },
      loaded: () => setLoads((n) => n + 1),
    }),
    [open],
  );
  // Each level that loads may move the rows, so the place is put right again after each.
  useListPlace('geography', root, loads || null);
  return (
    <article ref={root}>
      <h1>Geography</h1>
      <p className="muted small-text">What is within what at this date, from the wiki’s facts.</p>
      <GeoContext.Provider value={geo}>
        <GeoLevel parent={null} depth={0} />
      </GeoContext.Provider>
    </article>
  );
}

const KIND_NAMES: Record<string, string> = {
  governance: 'Governance',
  guide: 'Guides',
  narrative: 'Narratives',
};

export function DocumentsView() {
  useTabTitle('Documents');
  const r = useLiveRead<{
    documents: { uid: string; name: string; kind: string; folder: string }[];
    stories?: {
      uid: string;
      role: string;
      title: string;
      continuity: string;
      chapters: number;
      plans: number;
    }[];
  }>('documents', (s) => !!s.wikiDocuments && !!s.tabs);
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  const kinds = [...new Set(r.data.documents.map((d) => d.kind))];
  return (
    <article>
      <RefreshError of={r} />
      <h1>Wiki documents</h1>
      <p className="muted small-text">
        Guides, narratives and governance: the wiki’s own pages, not about one entity.
      </p>
      {kinds.length === 0 && <Empty>No wiki-level document yet.</Empty>}
      {(r.data.stories ?? []).length > 0 && (
        <section data-testid="stories">
          <h2>Stories</h2>
          <ul className="plain-list">
            {r.data.stories!.map((s) => (
              <li key={s.uid}>
                <WLink href={s.role === 'story' ? `/w/story/${s.uid}` : `/w/doc/${s.uid}`}>{s.title}</WLink>
                <span className="muted small-text">
                  {' '}
                  · {s.continuity}
                  {s.role === 'story'
                    ? ` · ${s.chapters} chapter${s.chapters === 1 ? '' : 's'}, ${s.plans} plan${s.plans === 1 ? '' : 's'}`
                    : ' · life map'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {kinds.map((k) => (
        <section key={k}>
          <h2>{KIND_NAMES[k] ?? k}</h2>
          <ul className="plain-list">
            {r
              .data!.documents.filter((d) => d.kind === k)
              .map((d) => (
                <li key={d.uid}>
                  <WLink href={`/w/doc/${d.uid}`}>{d.name}</WLink>
                  {d.folder && <span className="muted small-text"> · {d.folder}</span>}
                </li>
              ))}
          </ul>
        </section>
      ))}
    </article>
  );
}

/**
 * R1.2 (ADR 0151): Chronology is the whole wiki's timeline as the vertical list, the chart a click away
 * (`view=chart`). It replaces W4a's list; `view=list` still opens it. `wiki:view/chronology` is unchanged for agents.
 */
export function ChronologyView() {
  useTabTitle('Chronology');
  return (
    <article>
      <h1>Chronology</h1>
      <Part fallback={<Loading />}>
        <ChronologyTimeline />
      </Part>
    </article>
  );
}

/** The reader's front page: search, the types to browse, and the other ways in. */
export function ReaderHome() {
  useTabTitle(null);
  const r = useReadApi<BrowseData>('browse?limit=1');
  const go = useGo();
  const [q, setQ] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (q.trim()) go('/w/search', { q: q.trim() });
  };
  return (
    <article className="reader-home">
      <h1>The wiki</h1>
      <form className="home-search" onSubmit={submit} role="search">
        <label htmlFor="home-q" className="offscreen">
          Search the wiki
        </label>
        <input
          id="home-q"
          type="search"
          placeholder="A name, words, a fact…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button type="submit">Search</button>
      </form>
      <section>
        <h2>Browse</h2>
        <RefreshError of={r} />
        {r.error && r.data === undefined ? (
          <ErrorNote error={r.error} onRetry={r.reload} />
        ) : !r.data ? (
          <Loading />
        ) : (
          <ul className="type-grid">
            {r.data.types.map((t) => (
              <li key={t.type}>
                <WLink href="/w/browse" extra={{ type: t.type }}>
                  {TYPE_NAMES[t.type] ?? t.label}
                </WLink>{' '}
                <span className="muted small-text">{t.n}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h2>Also</h2>
        <ul className="plain-list">
          <li>
            <WLink href="/w/geography">Geography</WLink>{' '}
            <span className="muted small-text">· what is within what</span>
          </li>
          <li>
            <WLink href="/w/chronology">Chronology</WLink>{' '}
            <span className="muted small-text">· every dated event</span>
          </li>
          <li>
            <WLink href="/w/documents">Wiki documents</WLink>{' '}
            <span className="muted small-text">· guides, narratives and governance</span>
          </li>
        </ul>
      </section>
    </article>
  );
}
