/**
 * W6.0 (ADR 0166): an invented LegendKeeper project for lk_read's tests, answered as LegendKeeper's v3 API answers
 * (the vendored spec's shapes). Every name and word here is made up: this repository is public, and nothing in it
 * comes from the owner's project.
 *
 * The listing is ordered by id, as LegendKeeper's is, and paged three at a time whatever `limit` asks, so the tree's
 * order comes from the ranks alone and the listing's cursors are exercised.
 */
import type { MockRequest, MockResponse } from '../contract/mock-lk.js';

type Block = Record<string, unknown>;

export interface WorldDoc {
  readonly id: string;
  readonly name: string;
  readonly type: 'page' | 'blank' | 'map' | 'board' | 'time';
  readonly rank: string;
  readonly isHidden?: boolean;
  readonly blocks?: readonly Block[];
}

export interface WorldPage {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly rank: string;
  readonly tags?: readonly string[];
  readonly aliases?: readonly string[];
  readonly isHidden?: boolean;
  readonly documents?: readonly WorldDoc[];
  readonly properties?: readonly Block[];
}

const p = (text: string): Block => ({ kind: 'paragraph', content: [{ text }] });

/** Tamsin Orrow's page: three tabs (two page tabs and a map), an infobox, columns, a callout, a secret and more. */
const TAMSIN_MAIN: readonly Block[] = [
  { id: 'b_head', kind: 'heading', level: 2, content: [{ text: 'Overview' }] },
  {
    id: 'b_info',
    kind: 'infobox',
    layout: 'wrapRight',
    width: 40,
    rows: [
      {
        id: 'ip_facts',
        kind: 'keyValue',
        title: 'Facts',
        rank: 'a0',
        rows: [
          { id: 'r1', key: 'Title', content: [], text: '' },
          {
            id: 'r2',
            key: 'Home',
            content: [{ mention: { resourceId: 'pgsaltfen01', text: 'the salt marshes', name: 'Saltfen' } }],
            text: 'the salt marshes',
          },
          { id: 'r3', key: 'Epithet', content: [], text: '' },
        ],
      },
      { id: 'ip_motto', kind: 'textField', title: 'Motto', rank: 'a1', children: [] },
    ],
  },
  {
    id: 'b_layout',
    kind: 'layout',
    children: [
      {
        id: 'b_col1',
        kind: 'layoutColumn',
        width: 60,
        children: [
          {
            id: 'b_callout',
            kind: 'callout',
            tone: 'custom',
            icon: 'flame',
            color: '#aa3300',
            children: [
              { id: 'b_call_h', kind: 'heading', level: 3, content: [{ text: 'Temper' }] },
              {
                id: 'b_call_p',
                kind: 'paragraph',
                content: [
                  { text: 'Raised among ' },
                  { mention: { resourceId: 'pgsaltfen01', text: 'the reed-cutters', name: 'Saltfen' } },
                  { text: ', she trusts ' },
                  { mention: { resourceId: 'pgnorth0001', name: 'Northmarch' } },
                  { text: ' little.' },
                ],
              },
            ],
          },
        ],
      },
      {
        id: 'b_col2',
        kind: 'layoutColumn',
        width: 40,
        children: [{ id: 'b_col2_p', ...p('A narrow column.') }],
      },
    ],
  },
  {
    id: 'b_secret',
    kind: 'secret',
    children: [{ id: 'b_secret_p', ...p('Only the game master knows this.') }],
  },
  { id: 'b_unsup', kind: 'unsupported' },
  {
    id: 'b_link',
    kind: 'paragraph',
    content: [
      { text: 'See ' },
      { text: 'the old ballad', link: 'https://example.invalid/ballad' },
      { text: '.' },
    ],
  },
];

/** Twelve plain paragraphs: the second page tab, long enough to page through. */
const TAMSIN_NOTES: readonly Block[] = Array.from({ length: 12 }, (_, i) => ({
  id: `b_note${String(i + 1).padStart(2, '0')}`,
  ...p(`Note ${i + 1}.`),
}));

/** Pages, deliberately with ids whose order is not the ranks' order. */
export const PAGES: readonly WorldPage[] = [
  { id: 'pgatlas0001', name: 'Atlas of Vell', parentId: null, rank: 'a1', tags: ['nav'] },
  { id: 'pgaa0000001', name: 'Cartography', parentId: null, rank: 'a3' },
  { id: 'pgzrepo0001', name: 'AI REPOSITORY', parentId: null, rank: 'a5' },
  { id: 'pgzrepo0002', name: 'Copied Northmarch', parentId: 'pgzrepo0001', rank: 'a0' },
  { id: 'pgzrepo0003', name: 'Copied Saltfen', parentId: 'pgzrepo0001', rank: 'a1' },
  { id: 'pgzrepo0004', name: 'Copied Fen Notes', parentId: 'pgzrepo0003', rank: 'a0' },
  { id: 'pgregions01', name: 'Regions', parentId: 'pgatlas0001', rank: 'a2' },
  { id: 'pgpeoples01', name: 'Peoples', parentId: 'pgatlas0001', rank: 'a1' },
  {
    id: 'pgsaltfen01',
    name: 'Saltfen',
    parentId: 'pgregions01',
    rank: 'b',
    tags: ['region', 'wetland'],
    documents: [
      { id: 'dsaltmain01', name: 'Main', type: 'page', rank: 'a0', blocks: [p('Reeds and tides.')] },
    ],
  },
  {
    id: 'pgnorth0001',
    name: 'Northmarch',
    parentId: 'pgregions01',
    rank: 'a',
    isHidden: true,
    documents: [
      {
        id: 'dnorthmain1',
        name: 'Main',
        type: 'page',
        rank: 'a0',
        blocks: [
          { id: 'n_h1', kind: 'heading', level: 1, content: [{ text: 'Northmarch' }] },
          { id: 'n_c', kind: 'callout', tone: 'warning', icon: 'snowflake', children: [p('Cold.')] },
          { id: 'n_h2', kind: 'heading', level: 2, content: [{ text: 'History' }] },
        ],
      },
    ],
  },
  {
    id: 'pgtamsin001',
    name: 'Tamsin Orrow',
    parentId: 'pgpeoples01',
    rank: 'a0',
    tags: ['character'],
    aliases: ['The Reed Witch'],
    properties: [
      {
        id: 'sp_vitals',
        kind: 'keyValue',
        title: 'Vitals',
        rank: 'a0',
        rows: [
          { id: 'v1', key: 'Born', content: [], text: '' },
          {
            id: 'v2',
            key: 'Kin',
            content: [{ mention: { resourceId: 'pgsaltfen01', text: 'the fen-folk', name: 'Saltfen' } }],
            text: 'the fen-folk',
          },
        ],
      },
      { id: 'sp_odd', kind: 'unsupported', title: 'Something new', rank: 'a1' },
    ],
    documents: [
      { id: 'dtamsinmap1', name: 'Map of the Fen', type: 'map', rank: 'a2' },
      { id: 'dtamsinnote', name: 'Notes', type: 'page', rank: 'a1', blocks: TAMSIN_NOTES },
      { id: 'dtamsinmain', name: 'Main', type: 'page', rank: 'a0', blocks: TAMSIN_MAIN },
    ],
  },
  // A second page of the same name, in another branch.
  { id: 'pgdouble001', name: 'Saltfen', parentId: 'pgaa0000001', rank: 'a0', documents: [] },
];

/** Templates: top-level ones under the reserved `templates` parent, one nested. */
export const TEMPLATES: readonly WorldPage[] = [
  {
    id: 'tpperson001',
    name: 'Person',
    parentId: 'templates',
    rank: 'a1',
    tags: ['character'],
    documents: [
      {
        id: 'dtpperson01',
        name: 'Main',
        type: 'page',
        rank: 'a0',
        blocks: [
          { id: 't_h', kind: 'heading', level: 2, content: [{ text: 'Appearance' }] },
          {
            id: 't_i',
            kind: 'infobox',
            rows: [
              {
                id: 't_ip',
                kind: 'keyValue',
                title: '',
                rows: [
                  { id: 't1', key: 'Born', content: [], text: '' },
                  { id: 't2', key: 'Died', content: [], text: '' },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  { id: 'tpplace0001', name: 'Place', parentId: 'templates', rank: 'a0', documents: [] },
  { id: 'tpcity00001', name: 'City', parentId: 'tpplace0001', rank: 'a0', documents: [] },
];

const ALL = [...PAGES, ...TEMPLATES];
const ok = (body: unknown): MockResponse => ({ status: 200, body });
const notFound = (): MockResponse => ({
  status: 404,
  body: { code: 'NOT_FOUND', message: 'Not found', requestId: 'mock' },
});

function listed(page: WorldPage) {
  return {
    id: page.id,
    name: page.name,
    parentId: page.parentId,
    tags: page.tags ?? [],
    aliases: page.aliases ?? [],
    rank: page.rank,
    isHidden: page.isHidden === true,
    documents: (page.documents ?? []).map((d) => ({ id: d.id, name: d.name, type: d.type })),
  };
}

function list(items: readonly WorldPage[], query: Record<string, string>): MockResponse {
  const sorted = [...items].sort((a, b) => (a.id < b.id ? -1 : 1));
  const start = query.cursor ? Number(query.cursor) : 0;
  const size = Math.min(Number(query.limit ?? 50), 3);
  const page = sorted.slice(start, start + size);
  const more = start + size < sorted.length;
  return ok({ data: page.map(listed), hasMore: more, nextCursor: more ? String(start + size) : null });
}

function pathOf(page: WorldPage): { id: string; name: string }[] {
  const out: { id: string; name: string }[] = [];
  let parent = ALL.find((x) => x.id === page.parentId);
  while (parent) {
    out.unshift({ id: parent.id, name: parent.name });
    parent = ALL.find((x) => x.id === parent!.parentId);
  }
  return out;
}

/** Answers the read operations lk_read uses; anything else falls through to the mock's defaults. */
export function worldRespond(req: MockRequest): MockResponse | undefined {
  if (req.method !== 'GET') return undefined;
  const path = req.path.replace(/\/+$/, '');
  let m: RegExpExecArray | null;
  if (/\/projects\/[^/]+\/resources$/.test(path)) return list(PAGES, req.query);
  if (/\/projects\/[^/]+\/templates$/.test(path)) return list(TEMPLATES, req.query);
  if ((m = /\/resources\/([^/]+)\/docs\/([^/]+)\/blocks$/.exec(path))) {
    const page = ALL.find((x) => x.id === m![1]);
    const doc = page?.documents?.find((d) => d.id === m![2]);
    if (!doc) return notFound();
    return ok({ id: doc.id, version: 'v1', schema: 1, text: '', blocks: doc.blocks ?? [] });
  }
  if ((m = /\/resources\/([^/]+)$/.exec(path))) {
    const page = ALL.find((x) => x.id === m![1]);
    if (!page) return notFound();
    return ok({
      ...listed(page),
      documents: (page.documents ?? []).map((d) => ({
        id: d.id,
        name: d.name,
        type: d.type,
        rank: d.rank,
        isHidden: d.isHidden === true,
      })),
      properties: page.properties ?? [],
    });
  }
  if (/\/search$/.test(path)) {
    const q = (req.query.q ?? '').toLowerCase();
    const hits = PAGES.filter((x) => q !== '' && x.name.toLowerCase().includes(q)).map((x) => ({
      resource: {
        id: x.id,
        name: x.name,
        parentId: x.parentId,
        tags: x.tags ?? [],
        ...(x.parentId ? { path: pathOf(x) } : {}),
      },
    }));
    return ok({ data: hits.slice(0, Number(req.query.limit ?? 32)), hasMore: false, nextCursor: null });
  }
  return undefined;
}

/** The same answers as a fetch, for a client with no server behind it. */
export function worldTransport(
  seen: { method: string; path: string }[],
): (input: string | URL | Request, init?: RequestInit) => Promise<Response> {
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const method = (init?.method ?? 'GET').toUpperCase();
    seen.push({ method, path: url.pathname.replace(/\/+$/, '') });
    const r = worldRespond({
      method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: undefined,
      headers: {},
    }) ?? { status: 404, body: { code: 'NOT_FOUND', message: 'Not modelled' } };
    return Promise.resolve(
      new Response(JSON.stringify(r.body), {
        status: r.status,
        headers: { 'content-type': 'application/json', 'x-request-id': 'req-test' },
      }),
    );
  };
}
