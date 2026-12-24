/**
 * W4a (ADR 0119): finding things in the reader: search (every name an entity has had, passages, facts; a type filter,
 * exact names first), browse by type with filters on identity facts and "hide stubs", the geography tree from
 * `contained_in` facts, the wiki-level documents and the generated chronology, in pages.
 */
import { lazy, useState, useRef, useEffect, type FormEvent } from 'react';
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
  }[];
}

interface TypeCount {
  type: string;
  n: number;
  label: string;
}

/** A search snippet: `[` and `]` mark the words found (the text itself is shown as text, never as HTML). */
function Snippet({ text }: { text: string }) {
  const parts = text.split(/(\[[^\]]*\])/g);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith('[') && p.endsWith(']') ? (
          <mark key={i}>{p.slice(1, -1)}</mark>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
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
  const r = useReadApi<SearchData>(
    q ? `search?q=${encodeURIComponent(q)}${type ? `&type=${encodeURIComponent(type)}` : ''}` : null,
    {},
    false,
  );
  const types = useLiveRead<{ types: TypeCount[] }>('browse?limit=1', (s) => !!s.types);
  const { labels, chip } = useResultLabels(
    q ? query.toString() : '',
    r.data
      ? [
          ...r.data.names.map((n) => n.uid),
          ...r.data.passages.flatMap((p) => (p.entity ? [p.entity] : [])),
          ...r.data.facts.map((f) => f.entity).filter(Boolean),
        ]
      : [],
    () => {
      r.reload();
      types.reload();
    },
  );
  const writable = useReaderInfo()?.writable === true;
  return (
    <article>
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
            <h2>Names</h2>
            {r.data.names.length === 0 ? (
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
                {r.data.names
                  .map((n) => ({ ...n, ...labels.get(n.uid) }))
                  .map((n) => (
                    <li className="entity-entry" key={n.uid}>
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
          </section>
          <section>
            <h2>Passages</h2>
            {r.data.passages.length === 0 ? (
              <Empty>No passage has those words.</Empty>
            ) : (
              <ul className="plain-list">
                {r.data.passages.map((p) => (
                  <li key={p.block} className="card-lite">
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
          </section>
          {r.data.facts.length > 0 && (
            <section>
              <h2>Facts</h2>
              <ul className="plain-list">
                {r.data.facts.map((f) => (
                  <li key={f.fact}>
                    <WLink href={labels.get(f.entity)?.href ?? f.href}>
                      {labels.get(f.entity)?.name ?? f.entityName}
                    </WLink>{' '}
                    <span className="muted small-text">{f.property.replace(/_/g, ' ')}:</span> {f.value}
                    {f.status && <span className="truth"> {f.status}</span>}
                  </li>
                ))}
              </ul>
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
    <article>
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
              <li className="entity-entry" key={e.uid}>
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

/** One level of the geography tree, opened on request (the first page loads only the top). */
function GeoLevel({ parent, depth }: { parent: string | null; depth: number }) {
  const r = useReadApi<GeoData>(`geography${parent ? `?parent=${parent}` : ''}`);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (r.error && r.data === undefined) return <ErrorNote error={r.error} onRetry={r.reload} />;
  if (!r.data) return <Loading />;
  if (r.data.places.length === 0 && depth === 0)
    return <Empty>No place is within another at this date.</Empty>;
  return (
    <>
      <RefreshError of={r} />
      <ul className="tree" role={depth === 0 ? 'tree' : 'group'}>
        {r.data.places.map((p) => (
          <li key={p.uid} role="treeitem" aria-expanded={p.children ? open[p.uid] === true : undefined}>
            {p.children > 0 ? (
              <button
                type="button"
                className="tree-toggle"
                aria-label={`${open[p.uid] ? 'Close' : 'Open'} ${p.name}`}
                onClick={() => setOpen({ ...open, [p.uid]: !open[p.uid] })}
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
  return (
    <article>
      <h1>Geography</h1>
      <p className="muted small-text">What is within what at this date, from the wiki’s facts.</p>
      <GeoLevel parent={null} depth={0} />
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
