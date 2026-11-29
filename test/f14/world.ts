/**
 * The test world of v3 F14 (ADR 0084): F4b's world (the REAL server, runtime, MCP transport, policy, engine, snapshots,
 * appraisal index and audits against the mock LegendKeeper; the Arkona pack approved; the oracle's calendar kept) with a
 * synthetic CALENDAR MIGRATION of its Fourth Age table and the prose that still holds the old dates:
 *
 * - **before** (`BEFORE`) and **after** (`AFTER`) rows, joined by row id: a selectively compressed interval (m1, m2, m5,
 *   m6, m12 moved), a protected interval (m3, m4 unchanged), a deleted row (m7), an added row (m8), a split row (m9 into
 *   m9 and m9b), an Archon countdown row whose old year is above the calendar's range (m10, `AA 2,500,000`), and a
 *   KCY-only change (m11);
 * - **prose**: a Source page (`K14.prose`) with dates and KCYs in plain text, in bold, in a link, beside a mention, split
 *   across runs, in a quotation, in a non-current section, and its sidebar Temporal Scope; a second Source page on two
 *   documents (`K14.twoDocs`); a narrative chapter; a Working, an Archived, an AU and a Legacy Canon Archive page with
 *   the same old date; the chronology page itself holds the old dates too.
 *
 * `migrate()` takes a full snapshot of the "before" state, writes the "after" rows into the mock (an edit outside the
 * bridge, as the owner's migration was) and takes a second full snapshot.
 */
import { SidebarModel } from '../resources/world.js';
import { ROOT } from '../discover/world.js';
import { IDENTITY_KEYS } from '../packs/world.js';
import { ProjectStore } from '../../src/projects/store.js';
import { C, P, PROJECT, f4bWorld, ownerClient, type F4bWorld } from '../consistency/world.js';

export { C, P, PROJECT, ownerClient };

type Obj = Record<string, unknown>;
export const t = (text: string, extra: Obj = {}): Obj => ({ text, ...extra });
export const para = (id: string, ...runs: Obj[]): Obj => ({ id, kind: 'paragraph', content: runs });
export const heading = (id: string, text: string): Obj => ({
  id,
  kind: 'heading',
  level: 2,
  content: [{ text }],
});
/** A run's formatting as LegendKeeper writes it (the spec's Run: `bold`, `link`). */
export const BOLD = { bold: true };
export const LINK = { link: 'https://example.org/archive' };

export const K14 = {
  prose: 'prosepg1',
  twoDocs: 'prosepg2',
  narratives: 'narrtix1',
  chapter: 'chapter1',
  legacy: 'legcyix1',
  legacyPage: 'legcypg1',
  working: 'workpg01',
  archived: 'archpg01',
  au: 'aupage01',
} as const;

export type Row = readonly [id: string, event: string, date: string, kcy: string];

/** The Fourth Age table before the migration. */
export const BEFORE: readonly Row[] = [
  ['m1', 'The archive is founded', 'Camue 1st, 4A 100', '1250407'],
  ['m12', 'The bells ring', 'Camue 3rd, 4A 200', '1250507'],
  ['m2', 'The siege of the gate', 'Camue 3rd, 4A 400', '1250707'],
  ['m5', 'The first council', 'Isar 5th, 4A 600', '1250907'],
  ['m6', 'The second council', 'Selyros 2nd, 4A 600', '1250907'],
  ['m7', 'The lost embassy', 'Kumikas 9th, 4A 700', '1251007'],
  ['m9', 'The twin coronations', 'Highsun 4th, 4A 800', '1251107'],
  ['m3', 'The reading room opens', 'Azah 1st, 4A 900', '1251207'],
  ['m4', 'The tide charter is sealed', 'Azah 3rd, 4A 902', '1251209'],
  ['m11', 'The tide recedes', 'Azah 9th, 4A 905', '1300000'],
  ['m10', 'The Archon wakes', 'Kumikas 1st, AA 2,500,000', '-2,500,000'],
];

/** The same table after it (rows joined by id: moved, kept, deleted, added, split). */
export const AFTER: readonly Row[] = [
  ['m10', 'The Archon wakes', 'Kumikas 1st, AA 1,988,119', '-1,988,119'],
  ['m1', 'The archive is founded', 'Camue 1st, 4A 50', '1250357'],
  ['m12', 'The bells ring', 'Camue 3rd, 4A 150', '1250457'],
  ['m2', 'The siege of the gate', 'Camue 3rd, 4A 200', '1250507'],
  ['m5', 'The first council', 'Isar 5th, 4A 300', '1250607'],
  ['m6', 'The second council', 'Selyros 2nd, 4A 310', '1250617'],
  ['m8', 'The new embassy', 'Kumikas 9th, 4A 350', '1250657'],
  ['m9', 'The first coronation', 'Highsun 4th, 4A 360', '1250667'],
  ['m9b', 'The second coronation', 'Highsun 5th, 4A 360', '1250667'],
  ['m3', 'The reading room opens', 'Azah 1st, 4A 900', '1251207'],
  ['m4', 'The tide charter is sealed', 'Azah 3rd, 4A 902', '1251209'],
  ['m11', 'The tide recedes', 'Azah 9th, 4A 905', '1251212'],
];

export function tableBlocks(rows: readonly Row[]): Obj[] {
  const cell = (id: string, text: string): Obj => ({
    id,
    kind: 'tableCell',
    children: [para(`${id}p`, t(text))],
  });
  return [
    heading('fa1', 'Purpose'),
    para('fa2', t('The Fourth Age chronology.')),
    {
      id: 'fatab',
      kind: 'table',
      children: [
        {
          id: 'farow0',
          kind: 'tableRow',
          children: ['Historical Event', 'Date', 'KCY'].map((x, i) => cell(`fah${i}`, x)),
        },
        ...rows.map(([id, ev, date, kcy]) => ({
          id,
          kind: 'tableRow',
          children: [cell(`${id}e`, ev), cell(`${id}d`, date), cell(`${id}k`, kcy)],
        })),
      ],
    },
  ];
}

/** The prose page's blocks (each case its own block, so a test can name it). */
export const PROSE_BLOCKS: readonly Obj[] = [
  heading('ph1', 'Purpose'),
  // B (day), with its KCY (A, the date in the sentence moved: the KCY follows the new date).
  para('pb1', t('The archive was founded on Camue 1st, 4A 100 (1,250,407 KCY), by the river.')),
  // B in bold, beside a mention; the run's marks must survive.
  para(
    'pb2',
    { mention: { resourceId: 'yasmcor1', text: 'Yasmin al-Naim' } },
    t(' arrived on '),
    t('Camue 3rd, 4A 400', BOLD),
    t(' with the envoys.'),
  ),
  // A with a readable date: the KCY is wrong, the date is current (inside a link).
  para('pb3', t('The reading room opened on '), t('Azah 1st, 4A 900 (1,251,000 KCY)', LINK), t('.')),
  // Not a finding: a right KCY, and the protected interval's dates (never converted by arithmetic).
  para(
    'pb4',
    t('The charter was sealed on Azah 3rd, 4A 902 (1,251,209 KCY); scribes met on Azah 2nd, 4A 901.'),
  ),
  // A without a date: values outside the KCY range, mapped (single) and not (review).
  para('pb5', t('The Archon’s reckoning began at KCY -2,500,000. The tide had stood at 1,300,000 KCY.')),
  para('pb6', t('An older reckoning names KCY 3,000,000.')),
  // B at year precision; B for the Archon countdown (outside the calendar's range).
  para('pb7', t('In 4A 400 the walls were raised again. The Archon woke on Kumikas 1st, AA 2,500,000.')),
  // Review: several new years; held by an old and a current row; interpolated; outside the calendar; a deleted row.
  para('pb8', t('The councils met in 4A 600.')),
  para('pb9', t('The bells rang on Camue 3rd, 4A 200.')),
  para('pb10', t('A fair was held on Isar 5th, 4A 250.')),
  para('pb11', t('Before the Archon, Kumikas 1st, AA 2,600,000 was already remembered.')),
  para('pb12', t('An embassy was lost on Kumikas 9th, 4A 700.')),
  // B for a split row (its old row id kept).
  para('pb13', t('The coronation fell on Highsun 4th, 4A 800.')),
  // Review: a quotation; a duration above the threshold.
  para('pb14', t('“On Camue 3rd, 4A 400 the gate fell,” the herald said.')),
  para('pb15', t('Their reign lasted 2,000 years, and the city is 1,500 years old.')),
  // Unreadable: split across runs; date-shaped junk.
  para('pb16', t('The walls fell on Camue 3rd, 4A '), t('400', BOLD), t(' at dusk.')),
  para('pb17', t('A stone reads 4A 1,23 in old letters.')),
  // A non-current section: left out.
  heading('ph2', 'History (Pre-Rewrite)'),
  para('pb18', t('The archive was founded on Camue 1st, 4A 100 in the old telling.')),
];

export interface F14World extends F4bWorld {
  /** A full snapshot (and the audit and appraisal index after it). */
  snapshot(): Promise<void>;
  /** A change snapshot of these pages only (cheap: the readers lay it over the newest full snapshot). */
  snapPages(ids: readonly string[]): Promise<void>;
  /** The "before" snapshot, the migration (the after rows written into the mock), the "after" snapshot. */
  migrate(): Promise<{ readonly before: string; readonly after: string }>;
  mockCalls(): number;
  /** The second document of `K14.twoDocs`. */
  readonly secondDoc: string;
}

export async function f14World(
  o: {
    readonly toolModes?: 'propose' | 'seed';
    /** More pages for the world (the cost test's 150), seeded with the rest. */
    readonly seed?: NonNullable<Parameters<typeof f4bWorld>[0]>['seed'];
    /** v3 F14.1: another migration of the table (the Arkona-shaped one: only AA, 1A and 2A compressed). */
    readonly rows?: { readonly before: readonly Row[]; readonly after: readonly Row[] };
  } = {},
): Promise<F14World> {
  const w = await f4bWorld({
    toolModes: o.toolModes ?? 'seed',
    seed: (world) => {
      const r = world.repo;
      const src = (id: string, name: string, parentId: string, tags: string[] = ['CANON']) =>
        r.seed({ id, name, parentId, referenceType: 'General Source', tags });
      src(K14.prose, '[BSRC] Gate Archive Chronicle', C.humans);
      src(K14.twoDocs, '[BSRC] River Quarter Annals', C.humans);
      r.seed({ id: K14.narratives, name: '[INDEX] Narratives', parentId: ROOT });
      r.seed({
        id: K14.chapter,
        name: '[BSRC] Chapter 1 - The Gate',
        parentId: K14.narratives,
        tags: ['Narrative'],
      });
      r.seed({ id: K14.legacy, name: '[INDEX] Legacy Canon Archive', parentId: ROOT });
      src(K14.legacyPage, '[BSRC] Old Gate Charter', K14.legacy);
      r.seed({ id: K14.working, name: '[BWRK] Gate Archive Draft', parentId: C.humans, tags: ['Working'] });
      r.seed({
        id: K14.archived,
        name: '[BARC] Gate Archive Old Notes',
        parentId: C.humans,
        tags: ['Archived'],
      });
      src(K14.au, '[BSRC] Gate Archive Moonfall', C.humans, ['AU']);
      o.seed?.(world);
    },
  });
  const r = w.repo;
  const sb = w.sidebars;
  const second = r.outside.addDocument(K14.twoDocs, 'Notes');
  w.setBody(K14.prose, [...PROSE_BLOCKS]);
  w.setBody(K14.twoDocs, [
    heading('td1', 'Purpose'),
    para('td2', t('The river quarter was walled on Camue 3rd, 4A 400.')),
  ]);
  r.blocks.set(second.id, {
    version: 1,
    blocks: [para('td3', t('Its first market met on Camue 1st, 4A 100.'))],
  });
  w.setBody(K14.chapter, [para('ch1', t('On Camue 1st, 4A 100 the gate closed behind them.'))]);
  for (const id of [K14.legacyPage, K14.working, K14.archived, K14.au])
    w.setBody(id, [para(`${id}x`, t('Founded on Camue 1st, 4A 100.'))]);
  const kv = (id: string, scope: string) => {
    const v: Record<string, string> = {
      Status: 'Authoritative',
      'Continuity Type': 'CANON',
      Continuity: 'Main',
      'Reference Type': 'General Source',
      'Temporal Scope': scope,
    };
    sb.page(id, [
      SidebarModel.kv(
        `kv${id}`.slice(0, 8),
        'PROPERTIES',
        IDENTITY_KEYS.map((k) => [k, v[k] ?? ''] as [string, string]),
      ),
      SidebarModel.links(`dp${id}`.slice(0, 8), 'Dependencies', []),
    ]);
  };
  kv(K14.prose, 'Founded Camue 1st, 4A 100; still standing');
  kv(K14.twoDocs, 'Walled Camue 3rd, 4A 400');
  sb.page(K14.au, [
    SidebarModel.kv('kvaupg01', 'PROPERTIES', [
      ['Continuity Type', 'AU'],
      ['Continuity', 'Moonfall'],
    ]),
  ]);
  // The chronology table: the "before" rows; the chronology confirmed.
  w.setBody(P.fourthAge, tableBlocks(o.rows?.before ?? BEFORE));
  const store = new ProjectStore(w.stack.db);
  const prev = (store.byId(PROJECT)?.settings as Record<string, unknown> | undefined)?.chronology as Obj;
  store.setSetting(PROJECT, 'chronology', { ...prev, confirmed: true, confirmedAt: Date.now() });
  w.rebuildTree();
  const snapshot = async () => {
    await w.stack.runtime.snapshots.full(PROJECT, 'manual');
    await w.stack.runtime.audits.settled();
    await w.stack.runtime.appraisal.index.settled();
  };
  return Object.assign(w, {
    snapshot,
    async snapPages(ids: readonly string[]) {
      const r = await w.stack.runtime.snapshots.capturePages(PROJECT, ids, { trigger: { test: 'f14' } });
      if (!r.snapshotId) throw new Error(`no change snapshot: ${r.summary}`);
      await w.stack.runtime.appraisal.index.settled();
    },
    secondDoc: second.id,
    mockCalls: () => w.stack.mock.calls.length,
    async migrate() {
      await snapshot();
      const before = w.stack.runtime.snapshots.index.snapshots(PROJECT, { kind: 'full', limit: 1 })[0]!.id;
      // Two snapshots in the same millisecond would tie: the "after" one is a moment later.
      await new Promise((res) => setTimeout(res, 5));
      w.setBody(P.fourthAge, tableBlocks(o.rows?.after ?? AFTER));
      await snapshot();
      const after = w.stack.runtime.snapshots.index.snapshots(PROJECT, { kind: 'full', limit: 1 })[0]!.id;
      return { before, after };
    },
  });
}
