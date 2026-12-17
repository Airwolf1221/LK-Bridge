/**
 * W2a (ADR 0105): an LK-shaped test world for the structural import. The bridge's database (in memory, migrated, with
 * the stores the import reads) and a snapshot source (manifests and pieces in memory, in the snapshot store's shapes).
 * No LegendKeeper and no live system.
 *
 * The tree:
 *
 *   AI REPOSITORY (root)
 *   ├─ [INDEX] Characters                      registry root of the Character type (navigation)
 *   │  ├─ [INDEX] Mehrana al-Khalid             a subject index
 *   │  │  ├─ [BSRC] Mehrana al-Khalid - Character Core        owner page: nested lists, table, layout, image, links…
 *   │  │  ├─ [BSRC] Mehrana al-Khalid - Biography             owner page
 *   │  │  └─ [BSRC] Mehrana al-Khalid & Tarek Voss - Relationship   a joint relationship page
 *   │  └─ [INDEX] Tarek Voss
 *   │     └─ [BSRC] Tarek Voss - Character Core
 *   ├─ [INDEX] Polities                         only indexes and one page under it: a subject? no — navigation
 *   │  └─ [BSRC] Kingdom of Ashar - Polity Reference   renamed from "Ashari Realm - Polity Reference"
 *   ├─ [INDEX] Events
 *   │  ├─ [BSRC] Battle of Red Ford - Conflict Reference    an event page
 *   │  └─ [BSRC] Fifth Age Chronology - Chronology Reference  generated; its timeline's events are imported
 *   ├─ [INDEX] Working
 *   │  └─ [BWRK] Mehrana al-Khalid - Personality & Lifestyle
 *   ├─ [INDEX] Archived
 *   │  └─ [BARC] Old Mehrana Notes
 *   ├─ [NAV] Guides
 *   │  └─ [BSRC] Reading Guide
 *   ├─ [INDEX] Legacy Canon Archive
 *   │  └─ [BSRC] The Old Canon
 *   ├─ Repository Governance (two tabs: Source Formatting, Tagging Standard)
 *   └─ [BSRC] Mysterious Thing                  no Reference Type: unclassified
 */
import { createHash } from 'node:crypto';
import type { SnapshotSource } from '../../../src/audits/reader.js';
import { createCalendar } from '../../../src/calendar/index.js';
import { runMigrations } from '../../../src/db/migrate.js';
import { openDatabase, type Db } from '../../../src/db/open.js';
import type { Manifest, PageEntry } from '../../../src/snapshots/manifest.js';
import { ARKONA_CALENDAR } from '../helpers.js';

export const PROJECT = 'prj_arkona';
const cal = createCalendar(ARKONA_CALENDAR);
export const minutesOf = (text: string) => cal.parser.parse(text).start;

type Obj = Record<string, unknown>;

export class FixtureWorld implements SnapshotSource {
  readonly pieces = new Map<string, unknown>();
  readonly manifests = new Map<string, Manifest>();
  readonly snapshots: { id: string; kind: 'full' | 'change'; takenAt: number }[] = [];
  /** W2b: image bytes the snapshot store holds, by their SHA-256. */
  readonly objects = new Map<string, Uint8Array>();
  /** W2b: the asset library of the next full snapshot (default: one asset whose bytes no snapshot holds). */
  library: { assetId: string; url: string; bytes?: Uint8Array; name?: string }[] = [
    { assetId: 'as_lib1', url: 'https://assets.example/lib1.png' },
  ];

  /** W2b: stores image bytes as the snapshot store would, returning their fingerprint. */
  putBytes(b: Uint8Array): { sha256: string; size: number } {
    const sha256 = createHash('sha256').update(b).digest('hex');
    this.objects.set(sha256, b);
    return { sha256, size: b.length };
  }
  bytes(sha: string): Promise<Uint8Array | null> {
    return Promise.resolve(this.objects.get(sha) ?? null);
  }

  put(piece: unknown): { sha256: string; size: number } {
    const s = JSON.stringify(piece);
    const sha256 = createHash('sha256').update(s).digest('hex');
    this.pieces.set(sha256, JSON.parse(s));
    return { sha256, size: s.length };
  }

  fulls(): { id: string; takenAt: number }[] {
    return this.snapshots
      .filter((s) => s.kind === 'full')
      .sort((a, b) => b.takenAt - a.takenAt)
      .map(({ id, takenAt }) => ({ id, takenAt }));
  }
  changesAfter(_p: string, after: number): { id: string; takenAt: number }[] {
    return this.snapshots
      .filter((s) => s.kind === 'change' && s.takenAt > after)
      .sort((a, b) => a.takenAt - b.takenAt)
      .map(({ id, takenAt }) => ({ id, takenAt }));
  }
  manifest(id: string): Promise<Manifest | null> {
    return Promise.resolve(this.manifests.get(id) ?? null);
  }
  piece(sha: string): Promise<unknown> {
    return Promise.resolve(this.pieces.get(sha) ?? null);
  }

  addSnapshot(kind: 'full' | 'change', takenAt: number, pages: PageEntry[]): string {
    const id = `2026121${this.snapshots.length}T000000Z-${kind}-${String(this.snapshots.length).padStart(6, '0')}`;
    this.snapshots.push({ id, kind, takenAt });
    this.manifests.set(id, {
      format: 'lk-bridge-snapshot',
      version: 1,
      id,
      project: { id: PROJECT, name: 'arkona' },
      kind,
      takenAt: new Date(takenAt).toISOString(),
      startedAt: new Date(takenAt).toISOString(),
      rootId: 'root',
      complete: true,
      trigger: {},
      pages,
      library:
        kind === 'full'
          ? {
              piece: this.put({
                folders: [],
                assets: this.library.map((a) => ({
                  id: a.assetId,
                  name: a.name ?? null,
                  type: 'image',
                  folderId: null,
                  isHidden: false,
                  description: null,
                  url: a.url,
                  width: null,
                  height: null,
                  sha256: a.bytes ? createHash('sha256').update(a.bytes).digest('hex') : null,
                })),
              }),
              folders: 1,
              images: this.library.map((a) => ({
                assetId: a.assetId,
                url: a.url,
                ...(a.bytes ? this.putBytes(a.bytes) : { sha256: null, size: 0 }),
              })),
            }
          : null,
      counts: {
        pages: pages.length,
        pieces: 0,
        reads: 0,
        downloads: 0,
        newObjects: 0,
        newBytes: 0,
        logicalBytes: 0,
        missing: 0,
      },
    });
    return id;
  }
}

// ------------------------------------------------------------------------------------------------ pieces

const t = (text: string, marks: Obj = {}) => ({ text, ...marks });
const m = (resourceId: string, text?: string) => ({ mention: { resourceId, ...(text ? { text } : {}) } });
const p = (id: string, ...content: unknown[]) => ({ id, kind: 'paragraph', content });
const row = (id: string, key: string, ...content: unknown[]) => ({ id, rank: id, key, content });
const sidebar = (...rows: unknown[]) => ({
  properties: [{ kind: 'keyValue', id: 'props', title: 'PROPERTIES', rows }],
});

export interface PageSpec {
  id: string;
  parentId: string | null;
  name: string;
  rows?: unknown[];
  docs?: {
    id: string;
    name: string;
    type?: string;
    blocks?: unknown[];
    events?: unknown[];
    rank?: string;
    /** W2b: a map tab's base image (settings.mapImage). */
    mapImage?: {
      url: string;
      assetId: string;
      width: number;
      height: number;
      bounds?: [[number, number], [number, number]];
    };
    /** W5c.1: a map tab's features (LegendKeeper's shape: pins, labels, regions, paths and folders). */
    features?: unknown[];
  }[];
  /** Images the page names (W2b: with the bytes the snapshot holds, when given). */
  images?: { url: string; assetId: string | null; bytes?: Uint8Array }[];
  extraSidebar?: unknown[];
  /** W2a.2: the page's tags as the snapshot's copy of the page holds them. */
  tags?: string[];
}

export function entryOf(w: FixtureWorld, s: PageSpec): PageEntry {
  const docs = (s.docs ?? []).map((d) => {
    const piece =
      d.type === 'time'
        ? {
            settings: { name: d.name, type: 'time', rank: d.rank ?? 'a' },
            lanes: [{ id: 'lane1', name: 'Main' }],
            events: d.events ?? [],
          }
        : d.type === 'map'
          ? {
              settings: {
                name: d.name,
                type: 'map',
                rank: d.rank ?? 'a',
                ...(d.mapImage ? { mapImage: d.mapImage } : {}),
              },
              pins: [],
              ...(d.features ? { features: d.features } : {}),
            }
          : {
              settings: { name: d.name, type: d.type ?? 'page', rank: d.rank ?? 'a' },
              blocks: d.blocks ?? [],
            };
    return { id: d.id, type: d.type ?? 'page', name: d.name, ...w.put(piece) };
  });
  const sb =
    s.rows || s.extraSidebar
      ? { properties: [...(s.rows ? sidebar(...s.rows).properties : []), ...(s.extraSidebar ?? [])] }
      : null;
  return {
    id: s.id,
    parentId: s.parentId,
    rank: s.id,
    name: s.name,
    kind: 'resource',
    resource: w.put({ name: s.name, tags: s.tags ?? [] }),
    ...(sb ? { sidebar: w.put(sb) } : {}),
    documents: docs,
    images: (s.images ?? []).map((i) => ({
      url: i.url,
      assetId: i.assetId,
      ...(i.bytes ? w.putBytes(i.bytes) : { sha256: null, size: 0 }),
    })),
  };
}

export const CORE_BLOCKS: unknown[] = [
  { id: 'h1', kind: 'heading', level: 2, content: [t('Overview')] },
  p(
    'p1',
    t('Mehrana '),
    t('al-Khalid', { bold: true }),
    t(' studied at the '),
    t('Archive of Tides', { link: 'https://example.org/tides' }),
    t('; see her '),
    m('bio', 'biography'),
    t(' and '),
    t('the kingdom', { link: 'lk://resources/ashar' }),
    t('.'),
  ),
  p(
    'p2',
    t('Coloured words', { color: '#ff0000' }),
    t(' and a mention of '),
    m('oldnotes', 'old notes'),
    t('.'),
  ),
  {
    id: 'l1',
    kind: 'bulletList',
    children: [
      { id: 'li1', kind: 'listItem', children: [p('li1p', t('First point'))] },
      {
        id: 'li2',
        kind: 'listItem',
        children: [
          p('li2p', t('Second point')),
          {
            id: 'l2',
            kind: 'orderedList',
            start: 3,
            children: [
              { id: 'li3', kind: 'listItem', children: [p('li3p', t('Nested '), m('tarek', 'Tarek'))] },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'tb1',
    kind: 'table',
    children: [
      {
        id: 'tr1',
        kind: 'tableRow',
        children: [
          { id: 'tc1', kind: 'tableCell', header: true, children: [p('tc1p', t('Year'))] },
          { id: 'tc2', kind: 'tableCell', header: true, children: [p('tc2p', t('Event'))] },
        ],
      },
      {
        id: 'tr2',
        kind: 'tableRow',
        children: [
          { id: 'tc3', kind: 'tableCell', children: [p('tc3p', t('4A 100'))] },
          {
            id: 'tc4',
            kind: 'tableCell',
            colspan: 2,
            children: [p('tc4p', t('Born')), p('tc4q', t('in Ashar'))],
          },
        ],
      },
    ],
  },
  {
    id: 'lay1',
    kind: 'layout',
    children: [
      { id: 'col1', kind: 'layoutColumn', children: [p('cp1', t('Left column'))] },
      {
        id: 'col2',
        kind: 'layoutColumn',
        children: [
          {
            id: 'im1',
            kind: 'image',
            url: 'https://assets.example/mehrana.png',
            alt: 'Mehrana in court dress',
          },
        ],
      },
    ],
  },
  { id: 'q1', kind: 'callout', tone: 'warning', children: [p('qp1', t('A warning inside a callout'))] },
  { id: 'emb1', kind: 'embed', url: 'https://video.example/x' },
  { id: 'uns1', kind: 'unsupported', raw: { type: 'mysteryNode' } },
  { id: 'cd1', kind: 'code', language: 'json', text: '{"a":1}' },
  { id: 'r1', kind: 'rule' },
  // A repeated id: its position keys it instead.
  p('dup', t('One')),
  p('dup', t('Two')),
];

export interface Built {
  readonly db: Db;
  readonly world: FixtureWorld;
  readonly full: string;
  readonly specs: Map<string, PageSpec>;
}

export function pageSpecs(): PageSpec[] {
  return [
    { id: 'root', parentId: null, name: 'AI REPOSITORY' },
    { id: 'chars', parentId: 'root', name: '[INDEX] Characters' },
    {
      id: 'mehrana',
      parentId: 'chars',
      name: '[INDEX] Mehrana al-Khalid',
      docs: [{ id: 'd-mehrana-idx', name: 'Main', blocks: [p('ix1', t('Mehrana’s pages.'))] }],
    },
    {
      id: 'core',
      parentId: 'mehrana',
      name: '[BSRC] Mehrana al-Khalid - Character Core',
      rows: [
        row('a', 'Status', t('Authoritative')),
        row('b', 'Reference Type', t('Character Core')),
        row('c', 'Scope', t('Identity and life')),
        row('d', 'Subject', m('mehrana', 'Mehrana al-Khalid')),
        row('e', 'Canonical Display Name', t('Mehrana al-Khalid')),
        row('f', 'Race / Species', t('Human')),
        row('g', 'Naming Culture', t('Khalidi')),
        row('h', 'Temporal Scope', t('Born Camue 1st, 4A 100; alive in 5A 931')),
        row('i', 'Last Major Revision', t('2026-11-01')),
        row('j', 'Mystery Field', t('Something odd')),
        row('k', 'Affiliations', m('ashar', 'Kingdom of Ashar')),
        row('l', 'Dependencies', m('tarek', 'Tarek Voss')),
        row('m', 'Related Sources', m('battle', 'Battle of Red Ford')),
        row('n', 'Personal / Given Name', t('Unestablished')),
      ],
      docs: [{ id: 'd-core', name: 'Main', blocks: CORE_BLOCKS }],
      images: [{ url: 'https://assets.example/mehrana.png', assetId: 'as_mehrana' }],
      extraSidebar: [
        {
          kind: 'image',
          id: 'sbi',
          title: 'Portrait',
          image: { url: 'https://assets.example/portrait.png' },
        },
      ],
    },
    {
      id: 'bio',
      parentId: 'mehrana',
      name: '[BSRC] Mehrana al-Khalid - Biography',
      rows: [
        row('a', 'Reference Type', t('Character Biography')),
        row('b', 'Subject', t('Mehrana al-Khalid')),
        row('c', 'Scope', t('Life story')),
      ],
      docs: [{ id: 'd-bio', name: 'Main', blocks: [p('b1', t('Mehrana was born in Ashar.'))] }],
    },
    {
      id: 'rel',
      parentId: 'mehrana',
      name: '[BSRC] Mehrana al-Khalid & Tarek Voss - Relationship',
      rows: [
        row('a', 'Reference Type', t('Joint Character Relationship Reference')),
        row('b', 'Subject', m('mehrana', 'Mehrana al-Khalid'), t(' & '), m('tarek', 'Tarek Voss')),
      ],
      docs: [{ id: 'd-rel', name: 'Main', blocks: [p('r1', t('They met at court.'))] }],
    },
    { id: 'tarek', parentId: 'chars', name: '[INDEX] Tarek Voss' },
    {
      id: 'tarek-core',
      parentId: 'tarek',
      name: '[BSRC] Tarek Voss - Character Core',
      rows: [
        row('a', 'Reference Type', t('Character Core')),
        row('b', 'Subject', t('Tarek Voss')),
        row('c', 'Race / Species', t('Elf')),
      ],
      docs: [{ id: 'd-tarek', name: 'Main', blocks: [p('t1', t('Tarek is a duellist.'))] }],
    },
    { id: 'pols', parentId: 'root', name: '[INDEX] Polities' },
    {
      id: 'ashar',
      parentId: 'pols',
      name: '[BSRC] Kingdom of Ashar - Polity Reference',
      rows: [row('a', 'Reference Type', t('Polity Reference')), row('b', 'Subject', t('Kingdom of Ashar'))],
      docs: [{ id: 'd-ashar', name: 'Main', blocks: [p('k1', t('A river kingdom.'))] }],
    },
    { id: 'events', parentId: 'root', name: '[INDEX] Events' },
    {
      id: 'battle',
      parentId: 'events',
      name: '[BSRC] Battle of Red Ford - Conflict Reference',
      rows: [
        row('a', 'Reference Type', t('Conflict Reference')),
        row('b', 'Subject', t('Battle of Red Ford')),
      ],
      docs: [{ id: 'd-battle', name: 'Main', blocks: [p('bf1', t('Fought at the ford.'))] }],
    },
    {
      id: 'chrono',
      parentId: 'events',
      name: '[BSRC] Fifth Age Chronology - Chronology Reference',
      rows: [row('a', 'Reference Type', t('Chronology Reference'))],
      docs: [
        { id: 'd-chrono-table', name: 'Table', blocks: [p('c1', t('Generated table'))] },
        {
          id: 'd-time',
          name: 'Timeline',
          type: 'time',
          rank: 'b',
          events: [
            {
              id: 'ev1',
              laneId: 'lane1',
              name: 'Coronation of Ashar',
              start: minutesOf('5A 900'),
              detail: 1,
              uri: 'lk://resources/ashar',
            },
            {
              id: 'ev2',
              laneId: 'lane1',
              name: 'The Red Ford',
              start: minutesOf('Isar 3rd, 5A 910'),
              end: minutesOf('Isar 5th, 5A 910'),
              detail: 3,
            },
            { id: 'ev3', laneId: 'lane1', name: 'An undated rumour' },
          ],
        },
      ],
    },
    { id: 'working', parentId: 'root', name: '[INDEX] Working' },
    {
      id: 'wrk',
      parentId: 'working',
      name: '[BWRK] Mehrana al-Khalid - Personality & Lifestyle',
      rows: [
        row('a', 'Reference Type', t('Character Personality & Lifestyle Reference')),
        row('b', 'Subject', m('mehrana', 'Mehrana al-Khalid')),
      ],
      docs: [{ id: 'd-wrk', name: 'Main', blocks: [p('w1', t('Draft: she hums when thinking.'))] }],
    },
    { id: 'archived', parentId: 'root', name: '[INDEX] Archived' },
    {
      id: 'oldnotes',
      parentId: 'archived',
      name: '[BARC] Old Mehrana Notes',
      docs: [{ id: 'd-old', name: 'Main', blocks: [p('o1', t('Old notes.'))] }],
    },
    { id: 'guides', parentId: 'root', name: '[NAV] Guides' },
    {
      id: 'guide',
      parentId: 'guides',
      name: '[BSRC] Reading Guide',
      rows: [row('a', 'Reference Type', t('Map Reference'))],
      docs: [{ id: 'd-guide', name: 'Main', blocks: [p('g1', t('How to read.'))] }],
    },
    { id: 'legacy', parentId: 'root', name: '[INDEX] Legacy Canon Archive' },
    {
      id: 'oldcanon',
      parentId: 'legacy',
      name: '[BSRC] The Old Canon',
      docs: [{ id: 'd-oc', name: 'Main', blocks: [p('oc1', t('In 2E 40 the river moved.'))] }],
    },
    {
      id: 'gov',
      parentId: 'root',
      name: 'Repository Governance',
      docs: [
        {
          id: 'd-sf',
          name: 'Source Formatting',
          rank: 'a',
          blocks: [
            { id: 'sf1', kind: 'heading', level: 1, content: [t('Page Names and Templates')] },
            p('sf2', t('Name pages as '), t('Subject - Role', { code: true }), t('.')),
          ],
        },
        { id: 'd-ts', name: 'Tagging Standard', rank: 'b', blocks: [p('ts1', t('Tags are closed.'))] },
      ],
    },
    {
      id: 'mystery',
      parentId: 'root',
      name: '[BSRC] Mysterious Thing',
      docs: [{ id: 'd-myst', name: 'Main', blocks: [p('my1', t('Nobody knows.'))] }],
    },
  ];
}

/** The bridge's database with the stores the import reads, and one full snapshot of the tree above. */
export function buildFixture(
  o: {
    specs?: PageSpec[];
    path?: string;
    /** W2a.1: the pack's governance list (default: the Repository Governance page's Source Formatting). */
    governance?: unknown[];
    /** W2a.1: more project settings (the confirmed chronology, say). */
    settings?: Record<string, unknown>;
    /** W2a.1: more rows in the bridge's stores, after the default ones. */
    more?: (db: Db) => void;
    /** W2a.2: pack rules laid over the default ones (each top-level key replaced). */
    rules?: Record<string, unknown>;
  } = {},
): Built {
  const db = openDatabase(o.path ?? ':memory:');
  runMigrations(db);
  const now = Date.UTC(2026, 11, 12);
  db.prepare(
    'INSERT INTO projects (id, name, is_default, settings, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?)',
  ).run(PROJECT, 'arkona', JSON.stringify({ aiRepositoryRootId: 'root', ...o.settings }), now, now);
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
              { name: 'Character Art', role: 'Character Art' },
            ],
          },
          { category: 'Polity', types: [{ name: 'Polity Reference', role: 'Polity Reference' }] },
          {
            category: 'Event',
            types: [
              { name: 'Conflict Reference', role: 'Conflict Reference' },
              { name: 'Chronology Reference' },
            ],
          },
          { category: 'Place', types: [{ name: 'Map Reference' }] },
        ],
      },
      ...o.rules,
    }),
    JSON.stringify(
      o.governance ?? [
        { key: 'source-formatting', resourceId: 'gov', documentId: 'd-sf', name: 'Source Formatting' },
      ],
    ),
    now,
    now,
  );
  db.prepare(
    "INSERT INTO pack_projects (pack_id, project_id, attached_at, attached_by) VALUES ('arkona', ?, ?, 'test')",
  ).run(PROJECT, now);
  db.prepare(
    `INSERT INTO registry_types (project_id, id, singular, plural, singular_key, plural_key, root_index_id, placement_kind, status, created_at, updated_at)
     VALUES (?, 'character', 'Character', 'Characters', 'character', 'characters', 'chars', 'character', 'ok', ?, ?)`,
  ).run(PROJECT, now, now);
  db.prepare(
    'INSERT INTO chronology_calendars (project_id, calendar_id, name, definition, fetched_at) VALUES (?, ?, ?, ?, ?)',
  ).run(PROJECT, 'cal1', 'Arkona', JSON.stringify(ARKONA_CALENDAR), now);
  // A rename the tree log recorded (real-world time only).
  db.prepare(
    "INSERT INTO tree_log (project_id, at, source, node_id, node_name, change, field, old_value, new_value) VALUES (?, ?, 'write', 'ashar', ?, 'updated', 'name', ?, ?)",
  ).run(
    PROJECT,
    now - 86_400_000,
    '[BSRC] Kingdom of Ashar - Polity Reference',
    JSON.stringify('[BSRC] Ashari Realm - Polity Reference'),
    JSON.stringify('[BSRC] Kingdom of Ashar - Polity Reference'),
  );
  // The consistency check's reading of Mehrana's birth.
  const born = minutesOf('Camue 1st, 4A 100');
  db.prepare(
    `INSERT INTO consistency_facts (project_id, page_id, seq, kind, source, pattern, subject_key, subject_text, matched_as, value_text, start_min, end_min, precision, shape, excerpt)
     VALUES (?, 'core', 1, 'birth', 'temporalScope', 'birth.scope', 'mehrana al-khalid', 'Mehrana al-Khalid', 'page', 'Camue 1st, 4A 100', ?, ?, 'day', 'day', 'Born Camue 1st, 4A 100')`,
  ).run(PROJECT, born, born);
  // A legacy era date the check could not read (converted by the import through LEGACY_ERA_MAP: 3E = 4A).
  db.prepare(
    `INSERT INTO consistency_facts (project_id, page_id, seq, kind, source, pattern, subject_key, subject_text, matched_as, value_text, unreadable, excerpt)
     VALUES (?, 'tarek-core', 1, 'birth', 'temporalScope', 'birth.scope', 'tarek voss', 'Tarek Voss', 'page', '3E 200', 'a legacy era date', 'Born 3E 200')`,
  ).run(PROJECT);
  db.prepare(
    `INSERT INTO consistency_facts (project_id, page_id, seq, kind, field, source, pattern, subject_key, subject_text, matched_as, value_text, excerpt)
     VALUES (?, 'core', 2, 'identity', 'Race / Species', 'sidebar', 'identity', 'mehrana al-khalid', 'Mehrana al-Khalid', 'page', 'Human', 'Human')`,
  ).run(PROJECT);
  // The owner's answer and decision.
  db.prepare(
    `INSERT INTO inconsistency_reports (id, project_id, subject, subject_key, aspect, conflict, reasoning, authority_page_id, passages, dedupe_key, state, principal_id, principal_label, run, created_at, kind, question, answer)
     VALUES ('ir_1', ?, 'Mehrana al-Khalid', 'mehrana al-khalid', 'birthplace', 'Ashar or Tidegate', '', 'core', '[]', 'k1', 'intentional', 'p', 'owner', 'r', ?, 'question', 'Where was she born?', ?)`,
  ).run(
    PROJECT,
    now,
    JSON.stringify({
      kind: 'answer',
      side: 'authority',
      note: 'She was born in Ashar; Tidegate is where she grew up.',
      by: 'owner',
      at: now,
    }),
  );
  db.prepare(
    `INSERT INTO inconsistency_decisions (project_id, item_key, source, decision, subject, subject_key, summary, note, decided_at, decided_by)
     VALUES (?, 'ir:k2', 'rule', 'intentional', 'Tarek Voss', 'tarek voss', 'two ages given', 'Deliberate: he lies about his age.', ?, 'owner')`,
  ).run(PROJECT, now);
  db.prepare(
    `INSERT INTO retired_descriptions (id, project_id, subject, identity_page_id, authority_page_ids, terms, replacement, note, created_at, created_by, updated_at, updated_by)
     VALUES ('rd_1', ?, 'Mehrana al-Khalid', 'core', '["core"]', '["silver-haired"]', 'dark-haired', '', ?, 'owner', ?, 'owner')`,
  ).run(PROJECT, now, now);
  o.more?.(db);
  const world = new FixtureWorld();
  const specs = o.specs ?? pageSpecs();
  const full = world.addSnapshot(
    'full',
    now,
    specs.map((s) => entryOf(world, s)),
  );
  return { db, world, full, specs: new Map(specs.map((s) => [s.id, s])) };
}
