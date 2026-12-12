/**
 * W2a (ADR 0105): a LegendKeeper-shaped world for the import's budgets, sized from Arkona as measured on 12 December
 * 2026 (docs/design/W-wiki.md) and scaled. Streaming: the manifest holds hashes only, and each piece (a resource, a
 * sidebar, a document's blocks) is generated when the import asks for it, from its key and a seed, so the generator
 * holds no content in memory and the import's peak memory is its own.
 *
 * The tree follows the AI REPOSITORY's shapes: the registry's [INDEX] Characters with a subject index per character
 * (Character Core, Biography, sometimes a joint Relationship page), polities, places and events, a chronology whose
 * timeline documents hold the timeline events, Working, Archived, the Legacy Canon Archive and a governance page.
 * Documents carry paragraphs with marks, links and mentions, headings, nested lists, tables with a merged cell,
 * callouts, layouts and images; sidebars carry PROPERTIES rows (Dependencies and Related Sources as linked items).
 *
 * Also seeds a bridge database file with the stores the import reads (project, pack, registry, calendar, life dates).
 *
 * W2b (ADR 0108): with `imageDir`, the snapshot store holds every image's bytes (files the image budgets generate in
 * that directory beforehand, named by `imageKeys`, with their SHA-256 in its index.json: the store's object names, so an
 * unchanged re-run reads no bytes, as on the server), and a share of the library is the page images themselves, so the
 * world holds about 700 distinct images at 1× as Arkona does.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SnapshotSource } from '../../../src/audits/reader.js';
import { createCalendar } from '../../../src/calendar/index.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { openDatabase } from '../../../src/db/open.js';
import type { Manifest, PageEntry } from '../../../src/snapshots/manifest.js';
import { ARKONA_CALENDAR } from '../helpers.js';

/** Arkona as measured on 12 December 2026. */
export const ARKONA_MEASURED = {
  pages: 1_607,
  documents: 1_636,
  blocks: 36_166,
  characters: 9_660_000,
  largestDocument: 153_682,
  mentions: 2_321,
  pageImages: 406,
  libraryAssets: 384,
  infoboxRows: 15_476,
  linkedItems: 7_635,
  timelineEvents: 1_356,
} as const;

export const LK_PROJECT = 'prj_perf';
const ROOT = 'root';
const cal = createCalendar(ARKONA_CALENDAR);
const yearStart = new Map<number, number>();
const minutesOfYear = (y: number) => {
  let m = yearStart.get(y);
  if (m === undefined) {
    m = cal.parser.parse(`5A ${y}`).start;
    yearStart.set(y, m);
  }
  return m;
};

/** A small, fast, seeded generator (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const seedOf = (key: string) => createHash('sha1').update(key).digest().readUInt32LE(0);

const SYL = [
  'ka',
  'ra',
  'mel',
  'ash',
  'tor',
  'vin',
  'sel',
  'dra',
  'quo',
  'lin',
  'mar',
  'thi',
  'zen',
  'oru',
  'bel',
  'nai',
];
/** A unique pronounceable name for an index (base-16 over syllables). */
function nameOf(n: number, parts: number): string {
  const s: string[] = [];
  let x = n + 4096;
  while (x > 0) {
    s.push(SYL[x % 16]!);
    x = Math.floor(x / 16);
  }
  const w = s.join('');
  const out: string[] = [];
  for (let i = 0; i < parts; i++) {
    const cut = w.slice(i * 3) + SYL[(n + i * 7) % 16]!;
    out.push(cut.charAt(0).toUpperCase() + cut.slice(1));
  }
  return out.join(' ');
}

const WORDS =
  'the river kingdom court tide salt reed archive duel oath crown banner harbour ember glass marsh vow silver ash hollow lantern scholar envoy treaty winter garrison chronicle quarry orchard spire ferry cistern'.split(
    ' ',
  );

type Kind =
  | 'char-index'
  | 'core'
  | 'bio'
  | 'rel'
  | 'polity'
  | 'place'
  | 'event'
  | 'working'
  | 'archived'
  | 'legacy'
  | 'nav'
  | 'root'
  | 'gov'
  | 'chrono';

interface Plan {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly kind: Kind;
  /** The subject's display name (for Subject rows and mentions). */
  readonly subject?: string;
  /** The subject index page (for Subject mentions). */
  readonly index?: string;
  readonly partner?: string;
  docs: {
    id: string;
    name: string;
    type: 'page' | 'time';
    blocks: number;
    mentions: number;
    images: number;
    events: number;
    giant?: boolean;
  }[];
  rows: number;
  linked: number;
}

/** W2b: Arkona's distinct images (page images and library assets, those the library shares with pages counted once). */
export const ARKONA_DISTINCT_IMAGES = 700;

export interface LkWorld {
  readonly source: SnapshotSource;
  readonly counts: Record<string, number>;
  /** W2b: the image files the snapshot store reads from `imageDir` (one per distinct image), by name. */
  readonly imageKeys: readonly string[];
  /** Seeds the bridge database file at `path` (migrated) with the stores the import reads. */
  seedBridge(path: string): void;
}

/** Builds the plan at `scale` times Arkona (pieces are generated later, on demand). */
export function lkWorld(scale: number, seed = 1, imageDir: string | null = null): LkWorld {
  const M = ARKONA_MEASURED;
  const k = (n: number) => Math.max(1, Math.round(n * scale));
  const P = k(M.pages);
  const r = rng(seed);
  const plans: Plan[] = [];
  const add = (p: Omit<Plan, 'docs' | 'rows' | 'linked'>) => {
    const full: Plan = { ...p, docs: [], rows: 0, linked: 0 };
    plans.push(full);
    return full;
  };
  add({ id: ROOT, parentId: null, name: 'AI REPOSITORY', kind: 'root' });
  const gov = add({ id: 'gov', parentId: ROOT, name: 'Repository Governance', kind: 'gov' });
  const navs = {
    chars: add({ id: 'n-chars', parentId: ROOT, name: '[INDEX] Characters', kind: 'nav' }),
    pols: add({ id: 'n-pols', parentId: ROOT, name: '[INDEX] Polities', kind: 'nav' }),
    places: add({ id: 'n-places', parentId: ROOT, name: '[INDEX] Places', kind: 'nav' }),
    events: add({ id: 'n-events', parentId: ROOT, name: '[INDEX] Events', kind: 'nav' }),
    working: add({ id: 'n-working', parentId: ROOT, name: '[INDEX] Working', kind: 'nav' }),
    archived: add({ id: 'n-archived', parentId: ROOT, name: '[INDEX] Archived', kind: 'nav' }),
    legacy: add({ id: 'n-legacy', parentId: ROOT, name: '[INDEX] Legacy Canon Archive', kind: 'nav' }),
  };
  const chrono = add({
    id: 'chrono',
    parentId: navs.events.id,
    name: '[BSRC] Fifth Age Chronology - Chronology Reference',
    kind: 'chrono',
  });
  const left = P - plans.length;
  const share = (f: number) => Math.round(left * f);
  const nWorking = share(0.03);
  const nArchived = share(0.03);
  const nLegacy = share(0.03);
  const nRel = share(0.04);
  const nPol = share(0.12);
  const nPlace = share(0.12);
  const nEvent = share(0.1);
  const nChar = Math.floor((left - nWorking - nArchived - nLegacy - nRel - nPol - nPlace - nEvent) / 3);
  const chars: Plan[] = [];
  let n = 0;
  for (let i = 0; i < nChar; i++) {
    const name = nameOf(n++, 2);
    const idx = add({
      id: `c${i}`,
      parentId: navs.chars.id,
      name: `[INDEX] ${name}`,
      kind: 'char-index',
      subject: name,
    });
    add({
      id: `c${i}-core`,
      parentId: idx.id,
      name: `[BSRC] ${name} - Character Core`,
      kind: 'core',
      subject: name,
      index: idx.id,
    });
    add({
      id: `c${i}-bio`,
      parentId: idx.id,
      name: `[BSRC] ${name} - Biography`,
      kind: 'bio',
      subject: name,
      index: idx.id,
    });
    chars.push(idx);
  }
  for (let i = 0; i < nRel && chars.length > 1; i++) {
    const a = chars[i % chars.length]!;
    const b = chars[(i * 7 + 1) % chars.length]!;
    if (a === b) continue;
    add({
      id: `rel${i}`,
      parentId: a.id,
      name: `[BSRC] ${a.subject!} & ${b.subject!} - Relationship`,
      kind: 'rel',
      subject: `${a.subject!} & ${b.subject!}`,
      index: a.id,
      partner: b.id,
    });
  }
  const simple = (count: number, kind: Kind, parent: Plan, role: string, prefix: string) => {
    for (let i = 0; i < count; i++) {
      const name = nameOf(n++, 2);
      add({
        id: `${prefix}${i}`,
        parentId: parent.id,
        name: `[BSRC] ${name} - ${role}`,
        kind,
        subject: name,
      });
    }
  };
  simple(nPol, 'polity', navs.pols, 'Polity Reference', 'pol');
  simple(nPlace, 'place', navs.places, 'Place Reference', 'pl');
  simple(nEvent, 'event', navs.events, 'Conflict Reference', 'ev');
  for (let i = 0; i < nWorking; i++) {
    const c = chars[i % chars.length]!;
    add({
      id: `wrk${i}`,
      parentId: navs.working.id,
      name: `[BWRK] ${c.subject!} - Personality & Lifestyle ${i}`,
      kind: 'working',
      subject: c.subject!,
      index: c.id,
    });
  }
  for (let i = 0; i < nArchived; i++)
    add({ id: `arc${i}`, parentId: navs.archived.id, name: `[BARC] Old Notes ${i}`, kind: 'archived' });
  for (let i = 0; i < nLegacy; i++)
    add({ id: `leg${i}`, parentId: navs.legacy.id, name: `[BSRC] Old Canon ${i}`, kind: 'legacy' });
  while (plans.length < P)
    add({
      id: `nav${plans.length}`,
      parentId: navs.places.id,
      name: `[NAV] Region Guide ${plans.length}`,
      kind: 'nav',
    });

  // Documents: one per page with content (the subject index's own), the governance page's two tabs, the timeline
  // documents, and further tabs until the measured count.
  const events = k(M.timelineEvents);
  const timelines = Math.max(1, Math.ceil(events / 500));
  for (let t = 0; t < timelines; t++)
    chrono.docs.push({
      id: `chrono-t${t}`,
      name: `Timeline ${t + 1}`,
      type: 'time',
      blocks: 0,
      mentions: 0,
      images: 0,
      events: Math.min(500, events - t * 500),
    });
  chrono.docs.push({
    id: 'chrono-table',
    name: 'Table',
    type: 'page',
    blocks: 0,
    mentions: 0,
    images: 0,
    events: 0,
  });
  gov.docs.push({
    id: 'gov-sf',
    name: 'Source Formatting',
    type: 'page',
    blocks: 0,
    mentions: 0,
    images: 0,
    events: 0,
  });
  gov.docs.push({
    id: 'gov-ts',
    name: 'Tagging Standard',
    type: 'page',
    blocks: 0,
    mentions: 0,
    images: 0,
    events: 0,
  });
  const content = plans.filter((p) => !['root', 'nav', 'gov', 'chrono'].includes(p.kind));
  for (const p of content)
    p.docs.push({
      id: `${p.id}-d0`,
      name: 'Main',
      type: 'page',
      blocks: 0,
      mentions: 0,
      images: 0,
      events: 0,
    });
  const D = k(M.documents);
  let docCount = plans.reduce((a, p) => a + p.docs.length, 0);
  for (let i = 0; docCount < D; i++, docCount++) {
    const p = content[(i * 13) % content.length]!;
    p.docs.push({
      id: `${p.id}-d${p.docs.length}`,
      name: `Notes ${p.docs.length}`,
      type: 'page',
      blocks: 0,
      mentions: 0,
      images: 0,
      events: 0,
    });
  }
  const pageDocs = plans.flatMap((p) => p.docs.filter((d) => d.type === 'page'));
  // The largest document (a long subject page), then the rest of the blocks spread with some variance.
  const meanChars = M.characters / M.blocks;
  const giant = pageDocs.find((d) => d.id.startsWith('c0-core'))!;
  giant.giant = true;
  giant.blocks = Math.round(M.largestDocument / meanChars);
  let blocksLeft = k(M.blocks) - giant.blocks;
  const rest = pageDocs.filter((d) => d !== giant);
  rest.forEach((d, i) => {
    const mean = blocksLeft / (rest.length - i);
    const b = i === rest.length - 1 ? blocksLeft : Math.max(1, Math.round(mean * (0.4 + r() * 1.2)));
    d.blocks = Math.min(b, blocksLeft - (rest.length - i - 1));
    blocksLeft -= d.blocks;
  });
  const spread = (total: number, field: 'mentions' | 'images') => {
    for (let i = 0; i < total; i++) {
      const d = rest[Math.floor(r() * rest.length)]!;
      d[field]++;
    }
  };
  spread(k(M.mentions), 'mentions');
  spread(k(M.pageImages), 'images');
  // Sidebar rows on the source pages, and the linked items among them.
  const sources = plans.filter((p) =>
    ['core', 'bio', 'rel', 'polity', 'place', 'event', 'working'].includes(p.kind),
  );
  const rowsEach = k(M.infoboxRows) / sources.length;
  const linkedEach = k(M.linkedItems) / sources.length;
  for (const p of sources) {
    p.rows = Math.max(4, Math.round(rowsEach * (0.6 + r() * 0.8)));
    p.linked = Math.round(linkedEach * (0.5 + r()));
  }
  // Exactly the measured totals (scaled): the difference goes to the last source page.
  const last = sources[sources.length - 1]!;
  last.rows += k(M.infoboxRows) - sources.reduce((a, p) => a + p.rows, 0);
  last.linked += k(M.linkedItems) - sources.reduce((a, p) => a + p.linked, 0);

  const byId = new Map(plans.map((p) => [p.id, p]));
  const targets = plans
    .filter((p) => ['char-index', 'polity', 'place', 'event'].includes(p.kind))
    .map((p) => p.id);
  const docById = new Map(plans.flatMap((p) => p.docs.map((d) => [d.id, { plan: p, doc: d }] as const)));

  // ------------------------------------------------------------------------------------------ pieces, on demand

  const text = (rr: () => number, chars: number) => {
    const out: string[] = [];
    let len = 0;
    while (len < chars) {
      const w = WORDS[Math.floor(rr() * WORDS.length)]!;
      out.push(w);
      len += w.length + 1;
    }
    return out.join(' ');
  };
  const mentionOf = (rr: () => number) => {
    const id = targets[Math.floor(rr() * targets.length)]!;
    return { mention: { resourceId: id, text: byId.get(id)!.subject ?? id } };
  };
  const para = (id: string, rr: () => number, chars: number, mentions: number) => {
    const content: unknown[] = [{ text: text(rr, chars * 0.4) }, { text: text(rr, 12), bold: true }];
    for (let m = 0; m < mentions; m++)
      content.push({ text: ' ' }, mentionOf(rr), { text: ` ${text(rr, 20)}` });
    if (rr() < 0.1)
      content.push({ text: ' see ' }, { text: 'the archive', link: 'https://example.org/archive' });
    content.push({ text: ` ${text(rr, chars * 0.5)}.` });
    return { id, kind: 'paragraph', content };
  };
  const blocksOf = (docId: string) => {
    const { plan, doc } = docById.get(docId)!;
    const rr = rng(seedOf(`${seed}:${docId}`));
    const out: unknown[] = [];
    let mentions = doc.mentions;
    let images = doc.images;
    const chars = () => Math.max(40, Math.round(meanChars * (0.3 + rr() * 1.4)));
    for (let b = 0; b < doc.blocks; b++) {
      const id = `${docId}-b${b}`;
      const left = doc.blocks - b;
      const m = mentions > 0 && rr() < mentions / left + 0.05 ? 1 : 0;
      mentions -= m;
      if (images > 0 && rr() < images / left + 0.02) {
        const n = doc.images - images;
        images--;
        out.push({
          id,
          kind: 'image',
          // The address the page's snapshot entry lists (W2b: the image pass follows those).
          url: `https://assets.example/${docId}-img${n}.png`,
          alt: `${plan.subject ?? 'An'} image`,
        });
        continue;
      }
      const roll = rr();
      if (roll < 0.08)
        out.push({ id, kind: 'heading', level: 2 + Math.floor(rr() * 2), content: [{ text: text(rr, 30) }] });
      else if (roll < 0.16)
        out.push({
          id,
          kind: 'bulletList',
          children: [
            { id: `${id}-1`, kind: 'listItem', children: [para(`${id}-1p`, rr, chars() / 3, m)] },
            {
              id: `${id}-2`,
              kind: 'listItem',
              children: [
                para(`${id}-2p`, rr, chars() / 3, 0),
                {
                  id: `${id}-n`,
                  kind: 'orderedList',
                  children: [
                    { id: `${id}-n1`, kind: 'listItem', children: [para(`${id}-n1p`, rr, chars() / 3, 0)] },
                  ],
                },
              ],
            },
          ],
        });
      else if (roll < 0.19)
        out.push({
          id,
          kind: 'table',
          children: [
            {
              id: `${id}-r0`,
              kind: 'tableRow',
              children: [0, 1, 2].map((c) => ({
                id: `${id}-h${c}`,
                kind: 'tableCell',
                header: true,
                children: [para(`${id}-h${c}p`, rr, 12, 0)],
              })),
            },
            {
              id: `${id}-r1`,
              kind: 'tableRow',
              children: [0, 1].map((c) => ({
                id: `${id}-c${c}`,
                kind: 'tableCell',
                ...(c === 1 ? { colspan: 2 } : {}),
                children: [para(`${id}-c${c}p`, rr, chars() / 4, c === 0 ? m : 0)],
              })),
            },
          ],
        });
      else if (roll < 0.22)
        out.push({ id, kind: 'callout', tone: 'info', children: [para(`${id}-p`, rr, chars(), m)] });
      else if (roll < 0.24)
        out.push({
          id,
          kind: 'layout',
          children: [
            { id: `${id}-l`, kind: 'layoutColumn', children: [para(`${id}-lp`, rr, chars() / 2, m)] },
            { id: `${id}-r`, kind: 'layoutColumn', children: [para(`${id}-rp`, rr, chars() / 2, 0)] },
          ],
        });
      else out.push(para(id, rr, chars(), m));
    }
    return out;
  };
  const eventsOf = (docId: string) => {
    const { doc } = docById.get(docId)!;
    const rr = rng(seedOf(`${seed}:${docId}`));
    const base = Number(docId.replace(/\D/g, '')) * 500;
    return Array.from({ length: doc.events }, (_, i) => {
      const y = 1 + Math.floor(rr() * 930);
      const undated = rr() < 0.05;
      const day = rr() < 0.3;
      const start = minutesOfYear(y) + (day ? Math.floor(rr() * 300) * 1440 : 0);
      return {
        id: `${docId}-e${i}`,
        laneId: 'lane1',
        name: `Event ${base + i}: ${text(rr, 18)}`,
        ...(undated ? {} : { start, detail: day ? 3 : 1 }),
        ...(rr() < 0.2 ? { uri: `lk://resources/${targets[Math.floor(rr() * targets.length)]!}` } : {}),
      };
    });
  };
  const ROLE: Partial<Record<Kind, string>> = {
    core: 'Character Core',
    bio: 'Character Biography',
    rel: 'Joint Character Relationship Reference',
    polity: 'Polity Reference',
    place: 'Place Reference',
    event: 'Conflict Reference',
    working: 'Character Personality & Lifestyle Reference',
  };
  const sidebarOf = (id: string) => {
    const p = byId.get(id)!;
    if (p.kind === 'chrono')
      return {
        properties: [
          {
            kind: 'keyValue',
            id: `${id}-props`,
            title: 'PROPERTIES',
            rows: [
              {
                id: `${id}-rt`,
                rank: 'a',
                key: 'Reference Type',
                content: [{ text: 'Chronology Reference' }],
              },
            ],
          },
        ],
      };
    const rr = rng(seedOf(`${seed}:sb:${id}`));
    const row = (key: string, ...content: unknown[]) => ({ id: `${id}-${key}`, rank: key, key, content });
    const subj =
      p.kind === 'rel'
        ? [
            { mention: { resourceId: p.index!, text: '' } },
            { text: ' & ' },
            { mention: { resourceId: p.partner!, text: '' } },
          ]
        : p.index
          ? [{ mention: { resourceId: p.index, text: p.subject! } }]
          : [{ text: p.subject! }];
    const rows: unknown[] = [
      row('Reference Type', { text: ROLE[p.kind]! }),
      row('Subject', ...subj),
      row('Status', { text: 'Authoritative' }),
      row('Scope', { text: text(rr, 30) }),
    ];
    const pool = [
      'Canonical Display Name',
      'Last Major Revision',
      'Race / Species',
      'Naming Culture',
      'Title(s)',
      'Aliases',
      'Continuity',
      'Mystery Field',
    ];
    for (let i = 4; i < p.rows - 2; i++) {
      const key = pool[(i - 4) % pool.length]!;
      rows.push(
        row(i - 4 < pool.length ? key : `${key} ${i}`, {
          text: key === 'Canonical Display Name' ? p.subject! : text(rr, 12),
        }),
      );
    }
    const links = (n: number) =>
      Array.from({ length: n }, (_, i) => [...(i ? [{ text: ', ' }] : []), mentionOf(rr)]).flat();
    const dep = Math.ceil(p.linked / 2);
    if (p.rows >= 2) {
      rows.push(row('Dependencies', ...links(dep)));
      rows.push(row('Related Sources', ...links(p.linked - dep)));
    }
    return { properties: [{ kind: 'keyValue', id: `${id}-props`, title: 'PROPERTIES', rows }] };
  };
  const govBlocks = (docId: string) => [
    {
      id: `${docId}-h`,
      kind: 'heading',
      level: 1,
      content: [{ text: docId === 'gov-sf' ? 'Page Names and Templates' : 'Tags' }],
    },
    {
      id: `${docId}-p`,
      kind: 'paragraph',
      content: [{ text: 'Name pages as ' }, { text: 'Subject - Role', code: true }, { text: '.' }],
    },
  ];

  const piece = (key: string): unknown => {
    const [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    if (kind === 'res') return { name: byId.get(id)!.name, tags: [] };
    if (kind === 'sb') return sidebarOf(id);
    const { doc } = docById.get(id)!;
    if (doc.type === 'time')
      return {
        settings: { name: doc.name, type: 'time', rank: id },
        lanes: [{ id: 'lane1', name: 'Main' }],
        events: eventsOf(id),
      };
    if (id.startsWith('gov-'))
      return { settings: { name: doc.name, type: 'page', rank: id }, blocks: govBlocks(id) };
    if (id === 'chrono-table')
      return {
        settings: { name: doc.name, type: 'page', rank: 'z' },
        blocks: [{ id: 'ct', kind: 'paragraph', content: [{ text: 'Generated.' }] }],
      };
    return { settings: { name: doc.name, type: 'page', rank: id }, blocks: blocksOf(id) };
  };

  // W2b: the library. With image bytes, its first assets are page images (the same asset), so the distinct images come
  // to ARKONA_DISTINCT_IMAGES × scale; the rest are library-only assets.
  const pageImages = plans.flatMap((p) =>
    p.docs.flatMap((d) =>
      Array.from({ length: d.images }, (_, i) => ({
        url: `https://assets.example/${d.id}-img${i}.png`,
        assetId: `as_${d.id}_${i}`,
      })),
    ),
  );
  const libraryCount = k(M.libraryAssets);
  const shared = imageDir
    ? Math.max(0, Math.min(pageImages.length, pageImages.length + libraryCount - k(ARKONA_DISTINCT_IMAGES)))
    : 0;
  const index: Record<string, string> =
    imageDir && existsSync(join(imageDir, 'index.json'))
      ? (JSON.parse(readFileSync(join(imageDir, 'index.json'), 'utf8')) as Record<string, string>)
      : {};
  const keyOfSha = new Map(Object.entries(index).map(([key, sha]) => [sha, key]));
  const shaOf = (key: string): string | null => (imageDir ? (index[key] ?? `img:${key}`) : null);
  const library = Array.from({ length: libraryCount }, (_, i) => {
    const page = i < shared ? pageImages[i]! : null;
    const assetId = page?.assetId ?? `as_lib${i}`;
    return {
      assetId,
      url: page?.url ?? `https://assets.example/lib${i}.png`,
      sha256: shaOf(assetId),
      size: 0,
    };
  });
  const imageKeys = imageDir
    ? [...new Set([...pageImages.map((x) => x.assetId), ...library.map((x) => x.assetId)])]
    : [];

  const takenAt = Date.UTC(2026, 11, 12);
  const manifest: Manifest = {
    format: 'lk-bridge-snapshot',
    version: 1,
    id: '20261212T000000Z-full-perf',
    project: { id: LK_PROJECT, name: 'perf' },
    kind: 'full',
    takenAt: new Date(takenAt).toISOString(),
    startedAt: new Date(takenAt).toISOString(),
    rootId: ROOT,
    complete: true,
    trigger: {},
    pages: plans.map((p): PageEntry => ({
      id: p.id,
      parentId: p.parentId,
      rank: p.id,
      name: p.name,
      kind: 'resource',
      resource: { sha256: `res:${p.id}`, size: 0 },
      ...(ROLE[p.kind] || p.kind === 'chrono' ? { sidebar: { sha256: `sb:${p.id}`, size: 0 } } : {}),
      documents: p.docs.map((d) => ({
        id: d.id,
        type: d.type,
        name: d.name,
        sha256: `doc:${d.id}`,
        size: 0,
      })),
      images: p.docs.flatMap((d) =>
        Array.from({ length: d.images }, () => null).map((_, i) => ({
          url: `https://assets.example/${d.id}-img${i}.png`,
          assetId: `as_${d.id}_${i}`,
          sha256: shaOf(`as_${d.id}_${i}`),
          size: 0,
        })),
      ),
    })),
    library: {
      piece: null,
      folders: 1,
      images: library,
    },
    counts: {
      pages: plans.length,
      pieces: 0,
      reads: 0,
      downloads: 0,
      newObjects: 0,
      newBytes: 0,
      logicalBytes: 0,
      missing: 0,
    },
  } as unknown as Manifest;

  const source: SnapshotSource = {
    fulls: () => [{ id: manifest.id, takenAt }],
    changesAfter: () => [],
    manifest: () => Promise.resolve(manifest),
    piece: (sha) => Promise.resolve(piece(sha)),
    // W2b: an image's bytes, read from disk as the snapshot store reads its objects.
    ...(imageDir
      ? {
          bytes: async (sha: string): Promise<Uint8Array | null> => {
            const key = keyOfSha.get(sha) ?? (sha.startsWith('img:') ? sha.slice(4) : null);
            if (key === null) return null;
            const b = await readFile(join(imageDir, key)).catch(() => null);
            return b ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : null;
          },
        }
      : {}),
  };

  const counts = {
    pages: plans.length,
    documents: plans.reduce((a, p) => a + p.docs.length, 0),
    blocks: pageDocs.reduce((a, d) => a + d.blocks, 0),
    mentions: pageDocs.reduce((a, d) => a + d.mentions, 0),
    pageImages: pageDocs.reduce((a, d) => a + d.images, 0),
    libraryAssets: libraryCount,
    distinctImages: imageKeys.length,
    infoboxRows: sources.reduce((a, p) => a + p.rows, 0),
    linkedItems: sources.reduce((a, p) => a + p.linked, 0),
    timelineEvents: events,
    characters: chars.length,
  };

  const seedBridge = (path: string) => {
    const db = openDatabase(path);
    runMigrations(db);
    const now = takenAt;
    db.prepare(
      'INSERT INTO projects (id, name, is_default, settings, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?)',
    ).run(LK_PROJECT, 'perf', JSON.stringify({ aiRepositoryRootId: ROOT }), now, now);
    db.prepare(
      'INSERT INTO packs (id, name, prefix, rules, version, governance, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)',
    ).run(
      'arkona',
      'Arkona',
      'arkona_',
      JSON.stringify({
        consistency: { present: '5A 931', approxMargin: 5 },
        referenceTypes: {
          categories: [
            {
              category: 'Character',
              types: [
                { name: 'Character Core', role: 'Character Core' },
                { name: 'Character Biography', role: 'Biography' },
                { name: 'Joint Character Relationship Reference', role: 'Relationship' },
                { name: 'Character Personality & Lifestyle Reference', role: 'Personality & Lifestyle' },
              ],
            },
            { category: 'Polity', types: [{ name: 'Polity Reference', role: 'Polity Reference' }] },
            { category: 'Place', types: [{ name: 'Place Reference', role: 'Place Reference' }] },
            {
              category: 'Event',
              types: [
                { name: 'Conflict Reference', role: 'Conflict Reference' },
                { name: 'Chronology Reference' },
              ],
            },
          ],
        },
      }),
      JSON.stringify([
        { key: 'source-formatting', resourceId: 'gov', documentId: 'gov-sf', name: 'Source Formatting' },
        // W2a.1 (ADR 0106): as on Arkona, a source on the root itself (an ancestor of every page): only its named tab
        // is governance, nothing inherits it.
        { key: 'root-tab', resourceId: ROOT, documentId: 'root-tab', name: 'A root tab' },
      ]),
      now,
      now,
    );
    db.prepare(
      "INSERT INTO pack_projects (pack_id, project_id, attached_at, attached_by) VALUES ('arkona', ?, ?, 'perf')",
    ).run(LK_PROJECT, now);
    db.prepare(
      `INSERT INTO registry_types (project_id, id, singular, plural, singular_key, plural_key, root_index_id, placement_kind, status, created_at, updated_at)
       VALUES (?, 'character', 'Character', 'Characters', 'character', 'characters', ?, 'character', 'ok', ?, ?)`,
    ).run(LK_PROJECT, navs.chars.id, now, now);
    db.prepare(
      'INSERT INTO chronology_calendars (project_id, calendar_id, name, definition, fetched_at) VALUES (?, ?, ?, ?, ?)',
    ).run(LK_PROJECT, 'cal1', 'Arkona', JSON.stringify(ARKONA_CALENDAR), now);
    // Life dates: a birth reading for every other character (on its Character Core), at year precision.
    const ins = db.prepare(
      `INSERT INTO consistency_facts (project_id, page_id, seq, kind, source, pattern, subject_key, subject_text, matched_as, value_text, start_min, end_min, precision, shape, excerpt)
       VALUES (?, ?, 1, 'birth', 'temporalScope', 'birth.scope', ?, ?, 'page', ?, ?, ?, 'year', 'year', ?)`,
    );
    db.transaction(() => {
      chars.forEach((c, i) => {
        if (i % 2) return;
        const y = 400 + (i % 500);
        const s = minutesOfYear(y);
        ins.run(
          LK_PROJECT,
          `${c.id}-core`,
          c.subject!.toLowerCase(),
          c.subject!,
          `5A ${y}`,
          s,
          minutesOfYear(y + 1) - 1,
          `Born 5A ${y}`,
        );
      });
    })();
    db.close();
  };

  return { source, counts, imageKeys, seedBridge };
}
