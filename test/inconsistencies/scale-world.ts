/**
 * I1.1: a large synthetic world for the inconsistency sweeps (never LegendKeeper, never the live bridge). A real migrated
 * database with the full-text index filled directly, and a stand-in for the consistency world:
 *
 * - **300 subjects**: current Main CANON characters, some sharing a given name (counted on their own pages only), each
 *   with an identity page and an own page; one non-character subject of a retired description;
 * - **the hero** ("Ayla Varesh"), named in about 1,600 passages over the lore pages, with long own pages;
 * - **1,200 lore pages** of four to eight paragraphs, each naming the hero and a few others, with pronouns, other names,
 *   sidebar facts and "Pre-Rewrite Notes" sections; some pages Archived, in the Legacy Canon Archive, the Design
 *   References, another continuity or a narrative (out of scope).
 *
 * Deterministic (a seeded generator): the same world every run, so its answers can be compared with recorded ones.
 *
 * I1.2 (ADR 0097): with `canonScans`, the world also has the pack, the calendar (./scaled-calendar.ts) and, on a third
 * of the lore pages, legacy era dates (claims beside a current date, and provenance) and design history (a "Design
 * history" section with a nested "Pre-rewrite notes", and phrases), for the legacy-date and clean-up scans. Added after
 * the generator has run (it draws nothing), so the recorded answers stand; off by default.
 */
import { createHash } from 'node:crypto';
import { openDatabase, type Db } from '../../src/db/open.js';
import { runMigrations } from '../../src/db/migrate.js';
import { ARKONA_PACK } from '../../src/packs/arkona.js';
import { compilePatterns } from '../../src/consistency/extract.js';
import { MAIN, nameValuePredicate, type World } from '../../src/consistency/service.js';
import { nameKeyOf, usableName, type CharacterRecord } from '../../src/packs/naming/namesakes.js';
import type { PageInfo } from '../../src/consistency/compare.js';
import { Inconsistencies, type InconsistencyDeps } from '../../src/inconsistencies/service.js';
import { DEFAULT_DATE_STYLE } from '../../src/calendar/parse.js';
import { SCALED } from './scaled-calendar.js';

export const PROJECT = 'pscale';

/** mulberry32: a small seeded generator. */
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

const GIVEN_A = [
  'Ay',
  'Ka',
  'Mi',
  'So',
  'Ta',
  'Ri',
  'Na',
  'Lo',
  'Ve',
  'Ha',
  'Ze',
  'Fa',
  'Qa',
  'Bel',
  'Dor',
  'Ish',
];
const GIVEN_B = ['la', 'ren', 'sha', 'mir', 'dan', 'vel', 'ria', 'tor', 'nis', 'kai', 'rud'];
const SUR_A = ['Var', 'Kel', 'Mor', 'Sel', 'Dra', 'Hal', 'Ost', 'Tir', 'Ulm', 'Bry', 'Cas', 'Fen', 'Gor'];
const SUR_B = ['esh', 'avan', 'ith', 'oren', 'ul', 'ane', 'ost', 'ric', 'mont', 'adi'];
const PLACES = ['the ford', 'the white keep', 'Nomad Frontier', 'the salt road', 'Qishen', 'the river gate'];
const ADJ = [
  'blonde',
  'copper-auburn',
  'tall',
  'grey-eyed',
  'quiet',
  'blue-violet-eyed',
  'restless',
  'scarred',
];

export interface ScaleUnit {
  readonly unit: 'text' | 'fact' | 'name' | 'heading';
  readonly text: string;
  readonly documentId: string | null;
  readonly blockId: string | null;
  readonly field: string | null;
  readonly section: string | null;
}

interface PageRow {
  readonly id: string;
  name: string;
  lifecycle: 'Authoritative' | 'Working' | 'Archived' | null;
  area: string | null;
  continuity: string;
  owner: string | null;
  narrative: boolean;
  units: ScaleUnit[];
  sha: string;
}

export interface ScaleWorld {
  readonly db: Db;
  readonly inc: Inconsistencies;
  readonly deps: InconsistencyDeps;
  readonly hero: { readonly key: string; readonly id: string; readonly name: string };
  readonly subjectCount: number;
  /** How many times the consistency world was built. */
  readonly worlds: () => number;
  /** A page's text replaced (its full-text rows and content hash), as a change snapshot lays it over. */
  editPage(pageId: string, units: ScaleUnit[]): void;
  /** A page's units as they stand. */
  unitsOf(pageId: string): ScaleUnit[];
  /** The lore pages' ids. */
  readonly lore: readonly string[];
  close(): void;
}

const sha = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 16);

export function scaleWorld(
  o: {
    readonly subjects?: number;
    readonly lorePages?: number;
    readonly seed?: number;
    /** I1.2: the pack, the calendar, legacy era dates and design history (see the module's note). */
    readonly canonScans?: boolean;
  } = {},
): ScaleWorld {
  const n = o.subjects ?? 300;
  const lorePages = o.lorePages ?? 1200;
  const r = rng(o.seed ?? 20261208);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const db = openDatabase(':memory:');
  runMigrations(db);
  db.prepare(
    "INSERT INTO projects (id, name, display_name, is_default, is_sandbox, read_only, settings, created_at, updated_at) VALUES (?, 'scale', 'Scale', 0, 0, 0, '{}', 0, 0)",
  ).run(PROJECT);

  // ------------------------------------------------------------------------------------------------ the characters
  const chars: {
    id: string;
    own: string;
    given: string;
    surname: string;
    full: string;
    alias: string | null;
  }[] = [];
  const usedFull = new Set<string>();
  for (let i = 0; chars.length < n; i++) {
    const given = i === 0 ? 'Ayla' : `${pick(GIVEN_A)}${pick(GIVEN_B)}`;
    const surname = i === 0 ? 'Varesh' : `${pick(SUR_A)}${pick(SUR_B)}`;
    const full = `${given} ${surname}`;
    if (usedFull.has(full)) continue;
    usedFull.add(full);
    const k = chars.length;
    chars.push({
      id: `cid${String(k).padStart(5, '0')}`,
      own: `cow${String(k).padStart(5, '0')}`,
      given,
      surname,
      full,
      alias: r() < 0.2 ? `${given} of ${pick(['Ost', 'Fen', 'Halmont'])}` : null,
    });
  }
  const hero = chars[0]!;

  // ------------------------------------------------------------------------------------------------ the pages
  const pages = new Map<string, PageRow>();
  const addPage = (p: Omit<PageRow, 'sha'>) => pages.set(p.id, { ...p, sha: sha(JSON.stringify(p.units)) });
  const sentence = (subjectText: string) => {
    const t = Math.floor(r() * 6);
    if (t === 0) return `${subjectText} is ${pick(ADJ)}, the herders say.`;
    if (t === 1) return `${subjectText} rode to ${pick(PLACES)} in the spring.`;
    if (t === 2) return `${subjectText}’s hair is ${pick(ADJ)}, not ${pick(ADJ)}.`;
    if (t === 3) return `The ${pick(ADJ)} ${subjectText} kept the watch at ${pick(PLACES)}.`;
    if (t === 4) return `${subjectText} met a ${pick(ADJ)} rider at ${pick(PLACES)}.`;
    return `In c. 4A 360 ${subjectText} was ${pick(ADJ)}.`;
  };
  const filler = () =>
    pick([
      'She was quiet that winter.',
      'The salt road runs north of the river gate.',
      'He is blonde in every telling.',
      'The Ulkun keep the white mane in their songs.',
      'Nobody remembers the first ford.',
    ]);
  const nameOf = (c: (typeof chars)[number]) =>
    r() < 0.6 ? c.full : r() < 0.5 ? c.given : (c.alias ?? `${c.surname} ${c.given}`);

  for (const c of chars) {
    const big = c === hero;
    const body: ScaleUnit[] = [
      {
        unit: 'name',
        text: `[BSRC] ${c.full} - Character Core`,
        documentId: null,
        blockId: null,
        field: null,
        section: null,
      },
      {
        unit: 'fact',
        text: c.full,
        documentId: null,
        blockId: null,
        field: 'Subject',
        section: 'PROPERTIES',
      },
      {
        unit: 'fact',
        text: pick(ADJ),
        documentId: null,
        blockId: null,
        field: 'Hair',
        section: 'PROPERTIES',
      },
    ];
    const paras = big ? 40 : 3;
    for (let p = 0; p < paras; p++) {
      const ss: string[] = [];
      for (let s = 0; s < (big ? 6 : 3); s++) ss.push(r() < 0.5 ? sentence(c.given) : filler());
      body.push({
        unit: 'text',
        text: ss.join(' '),
        documentId: `d${c.id}`,
        blockId: `b${p}`,
        field: null,
        section: p % 7 === 6 ? 'Pre-Rewrite Notes' : 'Biography',
      });
    }
    addPage({
      id: c.id,
      name: `[BSRC] ${c.full} - Character Core`,
      lifecycle: 'Authoritative',
      area: null,
      continuity: MAIN,
      owner: c.id,
      narrative: false,
      units: body,
    });
    addPage({
      id: c.own,
      name: `[BSRC] ${c.full} - Personality`,
      lifecycle: 'Authoritative',
      area: null,
      continuity: MAIN,
      owner: c.id,
      narrative: false,
      units: [
        {
          unit: 'text',
          text: `${c.given} is ${pick(ADJ)}. ${filler()} ${sentence(c.full)}`,
          documentId: `d${c.own}`,
          blockId: 'p1',
          field: null,
          section: 'Personality',
        },
      ],
    });
  }
  const lore: string[] = [];
  for (let i = 0; i < lorePages; i++) {
    const id = `lor${String(i).padStart(5, '0')}`;
    lore.push(id);
    const units: ScaleUnit[] = [
      { unit: 'name', text: `[BSRC] Lore ${i}`, documentId: null, blockId: null, field: null, section: null },
      {
        unit: 'fact',
        text: `Lore ${i}`,
        documentId: null,
        blockId: null,
        field: 'Subject',
        section: 'PROPERTIES',
      },
    ];
    const paras = 4 + Math.floor(r() * 5);
    for (let p = 0; p < paras; p++) {
      const ss: string[] = [];
      const k = 3 + Math.floor(r() * 4);
      for (let s = 0; s < k; s++) {
        const x = r();
        ss.push(x < 0.07 ? sentence(nameOf(hero)) : x < 0.45 ? sentence(nameOf(pick(chars))) : filler());
      }
      units.push({
        unit: 'text',
        text: ss.join(' '),
        documentId: `d${id}`,
        blockId: `b${p}`,
        field: null,
        section: p === paras - 1 && i % 9 === 0 ? 'Pre-Rewrite Notes' : `Chapter ${p}`,
      });
    }
    const roll = i % 50;
    addPage({
      id,
      name: `[BSRC] Lore ${i}`,
      lifecycle: roll === 1 ? 'Archived' : roll === 2 ? 'Working' : 'Authoritative',
      area: roll === 3 ? 'legacy' : roll === 4 ? 'design' : null,
      continuity: roll === 5 ? 'Moonfall' : MAIN,
      owner: null,
      narrative: roll === 6,
      units,
    });
  }

  // ---------------------------------------------------------------------- I1.2: legacy dates and design history
  if (o.canonScans)
    lore.forEach((id, i) => {
      if (i % 3 !== 0) return;
      const p = pages.get(id)!;
      const doc = `d${id}`;
      const unit = (blockId: string, text: string, section: string, kind: ScaleUnit['unit'] = 'text') => ({
        unit: kind,
        text,
        documentId: doc,
        blockId,
        field: null,
        section,
      });
      const units: ScaleUnit[] = [
        ...p.units,
        unit('lh1', 'The founding', 'The founding', 'heading'),
        unit(
          'lg1',
          `The river clans raised the first wall in 1E ${160 + (i % 300)}; it stood by 2A ${(74_000 + (i % 900)).toLocaleString('en-GB')}. ` +
            `The old chronology dated the gate to 3E ${48 + (i % 500)}. In 2E ${12 + (i % 40)} the ford was crossed. ` +
            `The keep held until 4E ${231 + (i % 20)}–${252 + (i % 20)}, by Camue 44th, 4A 360.`,
          'The founding',
        ),
        unit('lh2', 'Design history', 'Design history', 'heading'),
        unit('lg2', `Originally Lore ${i} was set at the Ashen Ford in 3A 12.`, 'Design history'),
        unit('lh3', 'Pre-rewrite notes', 'Design history > Pre-rewrite notes', 'heading'),
        unit('lg3', 'The Ashen Ford draft named Qasim as the victor.', 'Design history > Pre-rewrite notes'),
        unit('lh4', 'Aftermath', 'Aftermath', 'heading'),
        unit(
          'lg4',
          'The tribes kept the field; the former date 3A 14 was not adopted by the court. (Earlier drafts named the ford.)',
          'Aftermath',
        ),
      ];
      pages.set(id, { ...p, units, sha: sha(JSON.stringify(units)) });
    });

  // ------------------------------------------------------------------------------------------------ the index
  const insFts = db.prepare(
    'INSERT INTO appraisal_fts (text, project_id, page_id, document_id, block_id, unit, field, section) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const insRow = db.prepare(
    'INSERT INTO appraisal_fts_rows (project_id, page_id, fts_rowid, source_parts) VALUES (?, ?, ?, NULL)',
  );
  const index = (p: PageRow) => {
    for (const u of p.units) {
      const res = insFts.run(u.text, PROJECT, p.id, u.documentId, u.blockId, u.unit, u.field, u.section);
      insRow.run(PROJECT, p.id, res.lastInsertRowid);
    }
  };
  db.transaction(() => {
    for (const p of pages.values()) index(p);
  })();
  const state = { builtAt: 1, newest: 1 };
  let overlay = new Map<string, unknown>();
  const rebuildOverlay = () => {
    overlay = new Map(
      [...pages.values()]
        .filter((p) => !p.narrative)
        .map((p) => [p.id, { id: p.id, resourceSha: p.sha, sidebarSha: null, documents: [] }]),
    );
  };
  rebuildOverlay();

  // ------------------------------------------------------------------------------------------------ the world
  const rules = ARKONA_PACK.rules.consistency!;
  const compiled = compilePatterns(rules);
  let built = 0;
  const makeWorld = (): World => {
    built++;
    const records: CharacterRecord[] = chars.map((c) => ({
      identity: { id: c.id, name: `[BSRC] ${c.full} - Character Core`, role: 'core' },
      subject: c.full,
      index: null,
      path: '',
      lifecycle: 'Authoritative',
      au: false,
      names: { full: [c.full], given: c.given, surname: c.surname, aliases: c.alias ? [c.alias] : [] },
      namingCulture: null,
      lifeState: null,
      factsReadAt: null,
    })) as unknown as CharacterRecord[];
    const names = new Map<string, Set<string>>();
    const given = new Map<string, Set<string>>();
    const add = (m: Map<string, Set<string>>, t: string | null, id: string) => {
      if (!t) return;
      const k = nameKeyOf(t);
      if (k !== '') m.set(k, (m.get(k) ?? new Set()).add(id));
    };
    for (const c of records) {
      for (const x of [...c.names.full, ...c.names.aliases]) add(names, x, c.identity.id);
      add(names, `${c.names.given} ${c.names.surname}`, c.identity.id);
      add(names, `${c.names.surname} ${c.names.given}`, c.identity.id);
      add(given, c.names.given, c.identity.id);
    }
    const info = (id: string): PageInfo => {
      const p = pages.get(id);
      return {
        id,
        name: p?.name ?? id,
        path: '',
        lifecycle: p?.lifecycle ?? null,
        area: p?.area ?? null,
      };
    };
    return {
      projectId: PROJECT,
      rules,
      compiled,
      characters: records,
      byIdentity: new Map(records.map((c) => [c.identity.id, c])),
      names,
      given,
      // I1.2 (ADR 0097, part 1): the names every subject is built through, as the real world has them.
      nameValue: nameValuePredicate(usableName(ARKONA_PACK.rules), compiled.unestablished),
      titleLike: (k: string) => compiled.words.titles.has(k),
      page: info,
      continuityOf: (id: string) => pages.get(id)?.continuity ?? MAIN,
      ownerOf: (id: string) => pages.get(id)?.owner ?? null,
      live: new Map(),
      ...(o.canonScans ? { pack: ARKONA_PACK, cal: SCALED, style: DEFAULT_DATE_STYLE } : {}),
    } as unknown as World;
  };
  const stamp = () => `scale:${state.builtAt}:${state.newest}`;
  const deps: InconsistencyDeps = {
    db,
    consistency: {
      world: async () => {
        await new Promise((res) => setImmediate(res));
        return makeWorld();
      },
      worldStamp: () => Promise.resolve(stamp()),
      d: {
        appraisal: {
          index: {
            pages: () => overlay,
            state: () => ({ builtAt: state.builtAt }),
          },
        },
      },
    },
    reportsPerRunMax: () => 20,
    now: () => Date.UTC(2026, 11, 8),
  };
  const inc = new Inconsistencies(deps);
  inc.store.addDeclaration(
    PROJECT,
    {
      subject: hero.full,
      identityPageId: hero.id,
      authorityPageIds: [hero.own],
      terms: ['blonde', 'blue-violet'],
      replacementTerm: 'copper-auburn',
      aliases: [],
    },
    'owner',
  );
  inc.store.addDeclaration(
    PROJECT,
    {
      subject: 'The White Mane',
      identityPageId: null,
      authorityPageIds: [lore[10]!],
      terms: ['white'],
      replacementTerm: 'silver',
      aliases: ['White Mane'],
    },
    'owner',
  );
  const unitsOf = (id: string) => pages.get(id)!.units;
  return {
    db,
    inc,
    deps,
    hero: { key: `page:${hero.id}`, id: hero.id, name: hero.full },
    subjectCount: chars.length + 1,
    worlds: () => built,
    lore,
    unitsOf,
    editPage(pageId, units) {
      const p = pages.get(pageId)!;
      p.units = units;
      p.sha = sha(JSON.stringify(units));
      db.transaction(() => {
        db.prepare(
          'DELETE FROM appraisal_fts WHERE rowid IN (SELECT fts_rowid FROM appraisal_fts_rows WHERE project_id = ? AND page_id = ?)',
        ).run(PROJECT, pageId);
        db.prepare('DELETE FROM appraisal_fts_rows WHERE project_id = ? AND page_id = ?').run(
          PROJECT,
          pageId,
        );
        index(p);
      })();
      state.newest++;
      rebuildOverlay();
    },
    close: () => db.close(),
  };
}

/**
 * The longest stretch the event loop was held while `fn` ran: a ticker asks for a turn after every one. `maxMs` is the
 * wall time between two turns; `maxCpuMs` the process's CPU time between them (what the code itself spent, not time the
 * machine gave to other processes: a test asserts on it, so a busy machine cannot fail it).
 */
export async function longestStretch<T>(
  fn: () => Promise<T>,
): Promise<{ value: T; maxMs: number; maxCpuMs: number; ms: number }> {
  const cpu = () => {
    const u = process.cpuUsage();
    return (u.user + u.system) / 1000;
  };
  let last = performance.now();
  let lastCpu = cpu();
  let max = 0;
  let maxCpu = 0;
  let running = true;
  const mark = () => {
    const now = performance.now();
    const c = cpu();
    max = Math.max(max, now - last);
    maxCpu = Math.max(maxCpu, c - lastCpu);
    last = now;
    lastCpu = c;
  };
  const tick = () => {
    mark();
    if (running) setImmediate(tick);
  };
  setImmediate(tick);
  const t0 = performance.now();
  const value = await fn();
  const ms = performance.now() - t0;
  running = false;
  mark();
  return { value, maxMs: max, maxCpuMs: maxCpu, ms };
}
