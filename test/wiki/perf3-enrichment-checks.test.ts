/**
 * PERF-3: `wiki_enrichment checks` works out only the pairs it hands out, never each page's whole circle, and hands out
 * exactly what the whole-circle path did. The reference below is that path, as `checks` was before PERF-3, kept here
 * to compare against.
 */
import type { Statement } from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { connectedChange } from '../../src/wiki/enrichment-changes.js';
import { computePages, dueIndex } from '../../src/wiki/enrichment-due.js';
import { Enrichment } from '../../src/wiki/enrichment.js';
import type { WikiService } from '../../src/wiki/service.js';
import { SWEEP_HOLD_MS } from '../../src/wiki/sweep.js';
import { freshWiki, WIKI } from './helpers.js';
import { AGENT, OWNER } from './w5a-tools.js';

const GRANT = 'grant_1';
type Author = { author: string; workstream?: string; principalId?: string };
const make = (ref: string, name: string, type = 'place') => ({ op: 'create_entity', type, name, ref });
const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const mentioning = (text: string, entity: string, words: string) => ({
  type: 'paragraph',
  content: [
    { type: 'text', text },
    { type: 'mention', entity, words },
  ],
});
const write = (block: string, content: unknown) => ({ op: 'edit_block', block, content });

/** A small deterministic generator (mulberry32), so the mix below is the same on every run. */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every due page enriched, so that only later changes count. */
async function credit(q: Enrichment) {
  for (;;) {
    await dueIndex(q.svc).drain();
    let handed = 0;
    for (const type of ['place', 'polity', 'character', 'event']) {
      const { entities } = q.next({ type, limit: 20 });
      for (const h of entities) await q.record({ handout: h.handout, outcome: 'enriched' });
      handed += entities.length;
    }
    if (!handed) return;
  }
}

/** `checks` before PERF-3: each page's whole circle worked out, then the one check used. */
function wholeCircle(q: Enrichment, limit: number) {
  const { svc } = q;
  const { db } = svc;
  const wikiId = svc.wiki(WIKI).id;
  return db
    .transaction(() => {
      const now = svc.store.now();
      const expires = now + SWEEP_HOLD_MS;
      const rows = db
        .prepare<[number, null, null, number, number], { id: number; neighbour: number }>(
          `SELECT d.entity_id id,j.value ->> 'neighbour' neighbour
         FROM enrichment_due d,json_each(d.checks) j WHERE d.wiki_id=? AND d.check_count>0 AND (? IS NULL OR d.type_key=?)
         AND NOT EXISTS (SELECT 1 FROM enrichment_check_holds h WHERE h.entity_id=d.entity_id AND h.neighbour=j.value ->> 'neighbour' AND h.resolved_at IS NULL AND h.expires>?)
         ORDER BY j.value ->> 'oldest',d.uid,j.value ->> 'entity' LIMIT ?`,
        )
        .all(wikiId, null, null, now, Math.min(20, limit));
      const pages = new Map(
        computePages(
          svc,
          wikiId,
          rows.map((r) => r.id),
        ).map((p) => [p.id, p]),
      );
      const seq = db
        .prepare<[number], { seq: number }>('SELECT max(application_seq) seq FROM revisions WHERE wiki_id=?')
        .get(wikiId)!.seq;
      const checks = rows.flatMap(({ id, neighbour }) => {
        const page = pages.get(id);
        const c = page?.checks.find((x) => x.neighbour === neighbour);
        if (!page || !c) return [];
        const handout = svc.store.uid('en');
        db.prepare(
          'DELETE FROM enrichment_check_holds WHERE entity_id=? AND neighbour=? AND resolved_at IS NULL AND expires<=?',
        ).run(id, neighbour, now);
        db.prepare(
          'INSERT INTO enrichment_check_holds(token,entity_id,neighbour,author,principal_id,expires,application_seq) VALUES(?,?,?,?,?,?,?)',
        ).run(handout, id, neighbour, q.author, GRANT, expires, seq);
        return [
          {
            handout,
            entity: page.entity,
            name: page.name,
            type: page.type,
            neighbour: c.entity,
            change: connectedChange(svc, WIKI, id, c.entity, c.revisions, c.baseline),
          },
        ];
      });
      return { expires, checks, picked: rows };
    })
    .immediate();
}

/**
 * A fixed-seed world with many open checks: a port with sixteen linked hamlets (so several checks on one page),
 * converted (legacy) checks, an answer carried out, and a ferry whose link to the port is removed after its check was
 * stored, so that its check no longer stands when it is handed out. Built the same, uid for uid, for the same seed.
 */
async function world(seed: number) {
  const svc = freshWiki(seed);
  const ops: Record<string, unknown>[] = [
    make('$port', 'Port'),
    { op: 'create_document', entity: '$port', name: 'Notes', ref: '$pd' },
    { op: 'insert_block', document: '$pd', ref: '$pb', content: paragraph('The quay is long.') },
    make('$ferry', 'Old Ferry'),
    { op: 'set_link', from: '$ferry', rel: 'related', to: '$port' },
    make('$k0', 'Kenji', 'character'),
    make('$k1', 'Lio', 'character'),
    make('$k2', 'Mara', 'character'),
    make('$ev', 'The Founding', 'event'),
    { op: 'link', from: '$ev', property: 'participant', to: '$k0' },
    { op: 'link', from: '$ev', property: 'participant', to: '$k1' },
    { op: 'link', from: '$ev', property: 'place', to: '$port' },
  ];
  const hamletNames = ['Ash', 'Birch', 'Cedar', 'Daisy', 'Elder', 'Fern', 'Gorse', 'Heath'];
  hamletNames.push(...['Iris', 'Juniper', 'Kale', 'Larch', 'Maple', 'Nettle', 'Oak', 'Poplar']);
  hamletNames.forEach((name, i) => {
    ops.push(
      make(`$h${i}`, name),
      { op: 'create_document', entity: `$h${i}`, name: 'Notes', ref: `$hd${i}` },
      { op: 'insert_block', document: `$hd${i}`, ref: `$hb${i}`, content: paragraph(`${name} lies inland.`) },
      { op: 'set_link', from: `$h${i}`, rel: 'related', to: '$port' },
    );
    if (i) ops.push({ op: 'set_link', from: `$h${i}`, rel: 'related', to: `$h${i - 1}` });
  });
  const { refs } = svc.edit(WIKI, OWNER, ops);
  const q = new Enrichment(svc, WIKI, AGENT.author, GRANT);
  await credit(q);
  const hamlets = hamletNames.map((_, i) => refs[`$h${i}`]!);
  const blocks = hamletNames.map((_, i) => refs[`$hb${i}`]!);
  const people = ['$k0', '$k1', '$k2'].map((r) => refs[r]!);
  const run: Author = { ...AGENT, workstream: svc.workstream(WIKI, 'Enrichment: Coast', AGENT.author) };
  const verified: Author = { ...AGENT, principalId: GRANT };
  const id = (uid: string) => svc.store.entity(uid).id;

  // Converted checks: an enrichment run's edits (which raise no check now) listed by the previous calculator for the
  // port, before the cut.
  const before = svc.db.prepare<[], { s: number }>('SELECT max(application_seq) s FROM revisions').get()!.s;
  const legacy = [0, 1, 2].map(
    (i) =>
      svc.edit(WIKI, run, [write(blocks[i]!, paragraph(`${hamletNames[i]} was rebuilt in stone.`))]).revision,
  );
  svc.db.exec('UPDATE enrichment_check_start SET seq=(SELECT max(application_seq) FROM revisions)');
  const convert = svc.db.prepare('INSERT INTO enrichment_previous_checks VALUES(?,?,?,?)');
  legacy.forEach((rev, i) => convert.run(id(refs.$port!), id(hamlets[i]!), JSON.stringify([rev]), before));

  // The ferry's change is the oldest after the cut.
  svc.edit(WIKI, OWNER, [
    { op: 'set_fact', subject: refs.$ferry!, property: 'name', value: { text: 'Ferry' } },
  ]);

  // An answer carried out inside the run.
  svc.db
    .prepare('INSERT INTO questions(uid,wiki_id,kind,text,created_at) VALUES(?,?,?,?,?)')
    .run(svc.store.uid('q'), svc.wiki(WIKI).id, 'open', 'What is Elder known for?', svc.store.now());
  const question = svc.db.prepare<[], { id: number }>('SELECT max(id) id FROM questions').get()!.id;
  const answer = svc.edit(WIKI, run, [
    { op: 'set_fact', subject: hamlets[4]!, property: 'name', value: { text: 'Elderwick' } },
  ]).revision;
  svc.db
    .prepare(
      'INSERT INTO answer_outcome_revisions(question_id,revision_id) SELECT ?,id FROM revisions WHERE uid=?',
    )
    .run(question, answer);

  // A fixed mix of authors and changes.
  const random = seeded(seed * 7919);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(random() * xs.length)]!;
  const authors: Author[] = [OWNER, AGENT, verified, run, { ...OWNER, workstream: run.workstream! }];
  for (let step = 0; step < 80; step++) {
    const author = pick(authors);
    const i = Math.floor(random() * hamlets.length);
    const other = pick([...hamlets.filter((_, j) => j !== i), ...people]);
    const edit = (() => {
      switch (Math.floor(random() * 5)) {
        case 0:
          return [write(blocks[i]!, paragraph(`Step ${step}: the river floods ${hamletNames[i]}.`))];
        case 1:
          return [write(blocks[i]!, mentioning(`Step ${step}: a road runs to `, other, 'there'))];
        case 2:
          return [
            { op: 'set_fact', subject: hamlets[i]!, property: 'name', value: { text: `Alias ${step}` } },
          ];
        case 3:
          return [
            { op: 'set_fact', subject: pick(people), property: 'name', value: { text: `Name ${step}` } },
          ];
        default:
          return [write(refs.$pb!, paragraph(`Step ${step}: ships come and go.`))];
      }
    })();
    svc.edit(WIKI, author, edit);
  }
  await dueIndex(svc).rebuild();
  await dueIndex(svc).drain();

  // The ferry leaves the port's circle; its stored check stays until the queue runs.
  svc.edit(WIKI, OWNER, [
    { op: 'set_link', from: refs.$ferry!, rel: 'related', to: refs.$port!, remove: true },
  ]);
  return { svc, q, legacy, answer, port: refs.$port!, ferry: refs.$ferry! };
}

it('PERF-3 a check handed out is the same as before', async () => {
  const a = await world(3);
  const b = await world(3);
  const stored = (svc: WikiService) =>
    svc.db.prepare<[], { n: number }>('SELECT coalesce(sum(check_count),0) n FROM enrichment_due').get()!.n;
  expect(stored(a.svc)).toBe(stored(b.svc));
  expect(stored(a.svc)).toBeGreaterThan(60);
  const storedFerry = (svc: WikiService, port: string) =>
    (
      JSON.parse(
        svc.db
          .prepare<[string], { checks: string }>('SELECT checks FROM enrichment_due WHERE uid=?')
          .get(port)!.checks,
      ) as { entity: string }[]
    ).some((c) => c.entity === a.ferry);
  expect(storedFerry(a.svc, a.port)).toBe(true);

  const handed: ReturnType<typeof wholeCircle>['checks'] = [];
  const holds = (svc: WikiService) =>
    svc.db.prepare('SELECT * FROM enrichment_check_holds ORDER BY token').all();
  let ferryPicked = false;
  let shared = false;
  const limits = [2, 3, 10, 4, 1, 6];
  for (let call = 0; handed.length < 50; call++) {
    const limit = limits[call % limits.length]!;
    const reference = wholeCircle(a.q, limit);
    const actual = b.q.checks({ limit });
    expect(actual, `call ${call}, limit ${limit}`).toEqual({
      expires: reference.expires,
      checks: reference.checks,
    });
    expect(holds(b.svc)).toEqual(holds(a.svc));
    const ferry = a.svc.store.entity(a.ferry).id;
    ferryPicked ||= reference.picked.some((r) => r.neighbour === ferry);
    const pages = reference.checks.map((c) => c.entity);
    shared ||= new Set(pages).size < pages.length;
    handed.push(...reference.checks);
    expect(call).toBeLessThan(60);
  }
  // What the comparison covered.
  expect(ferryPicked).toBe(true);
  expect(handed.some((c) => c.neighbour === a.ferry)).toBe(false);
  expect(shared).toBe(true);
  expect(handed.some((c) => a.legacy.some((rev) => c.change.revisions.includes(rev)))).toBe(true);
  expect(handed.some((c) => c.change.revisions.includes(a.answer))).toBe(true);
  expect(new Set(handed.map((c) => c.entity)).size).toBeGreaterThan(3);
  await dueIndex(a.svc).close();
  await dueIndex(b.svc).close();
});

/** Port with `n` hamlets linked to it, every page enriched, then each hamlet renamed by the owner: n checks on Port. */
async function hub(n: number) {
  const svc = freshWiki();
  const ops: Record<string, unknown>[] = [make('$p', 'Port')];
  for (let i = 0; i < n; i++)
    ops.push(make(`$n${i}`, `Hamlet ${String.fromCharCode(65 + (i % 26))}${Math.floor(i / 26)}`), {
      op: 'set_link',
      from: `$n${i}`,
      rel: 'related',
      to: '$p',
    });
  const { refs } = svc.edit(WIKI, OWNER, ops);
  const q = new Enrichment(svc, WIKI, AGENT.author, GRANT);
  await credit(q);
  const hamlets = Array.from({ length: n }, (_, i) => refs[`$n${i}`]!);
  const renames = hamlets.map(
    (h, i) =>
      svc.edit(WIKI, OWNER, [{ op: 'set_fact', subject: h, property: 'name', value: { text: `Alias ${i}` } }])
        .revision,
  );
  await dueIndex(svc).drain();
  return { svc, q, p: refs.$p!, hamlets, renames };
}

/** The candidate revisions `changesSince` reads (its candidate query's rows), during `act`. */
function candidatesRead(svc: WikiService, act: () => void) {
  const read: { rev: number; person: number }[] = [];
  const prepare = svc.db.prepare.bind(svc.db);
  const spy = vi.spyOn(svc.db, 'prepare').mockImplementation((sql: string) => {
    const statement = prepare(sql) as Statement<unknown[], { rev: number; person: number }>;
    if (!sql.includes('found AS MATERIALIZED')) return statement;
    const all = statement.all.bind(statement);
    return new Proxy(statement, {
      get: (target, key) =>
        key === 'all'
          ? (...args: unknown[]) => {
              const rows = all(...args);
              read.push(...rows);
              return rows;
            }
          : (Reflect.get(target, key) as unknown),
    });
  });
  try {
    act();
  } finally {
    spy.mockRestore();
  }
  return read;
}

it('PERF-3 handing out a check works out only that pair', async () => {
  const { svc, q, p, hamlets, renames } = await hub(30);
  expect(q.detail(p).checks).toHaveLength(30);
  const revisionId = (uid: string) =>
    svc.db.prepare<[string], { id: number }>('SELECT id FROM revisions WHERE uid=?').get(uid)!.id;

  let one: ReturnType<Enrichment['checks']> | undefined;
  const read = candidatesRead(svc, () => (one = q.checks({ limit: 1 })));
  expect(one!.checks).toMatchObject([
    { entity: p, neighbour: hamlets[0], change: { revisions: [renames[0]] } },
  ]);
  expect([...new Set(read.map((r) => r.rev))]).toEqual([revisionId(renames[0]!)]);
  expect([...new Set(read.map((r) => r.person))]).toEqual([svc.store.entity(hamlets[0]!).id]);

  // Two checks of one page in one call: one pass, reading only their two revisions.
  let two: ReturnType<Enrichment['checks']> | undefined;
  const both = candidatesRead(svc, () => (two = q.checks({ limit: 2 })));
  expect(two!.checks.map((c) => c.neighbour)).toEqual([hamlets[1], hamlets[2]]);
  expect([...new Set(both.map((r) => r.rev))].sort((x, y) => x - y)).toEqual(
    [renames[1]!, renames[2]!].map(revisionId).sort((x, y) => x - y),
  );
  await dueIndex(svc).close();
});
