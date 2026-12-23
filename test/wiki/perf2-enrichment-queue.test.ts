/**
 * PERF-2 (ADR 0160, amendment of 23 December 2026): an enrichment run's edit queues only what it can change. Its
 * revision, the first time through the queue, recomputes its own page and the ends of the edges it changed, never the
 * whole circle; a revision reclassified afterwards (cited as a fix, its workstream become a run, named by a sweep,
 * carrying out an answer) takes the whole circle again, so the checks it raised go. Every test ends where a full
 * rebuild does.
 */
import { expect, it, vi } from 'vitest';
import { dueIndex } from '../../src/wiki/enrichment-due.js';
import { Enrichment } from '../../src/wiki/enrichment.js';
import type { WikiService } from '../../src/wiki/service.js';
import { Sweeps } from '../../src/wiki/sweep.js';
import { freshWiki, WIKI } from './helpers.js';
import { AGENT, OWNER } from './w5a-tools.js';

const verifiedAgent = { ...AGENT, principalId: 'grant_1' };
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

/** Every page's stored row, as the queue left it, against a full rebuild's. */
async function matchesRebuild(svc: WikiService) {
  await dueIndex(svc).drain();
  const rows = () =>
    svc.db
      .prepare(
        `SELECT entity_id,type_key,state,reasons,mask,priority,last_attempt,name,uid,checks,check_count
         FROM enrichment_due ORDER BY entity_id`,
      )
      .all();
  const stored = rows();
  await dueIndex(svc).rebuild();
  expect(rows()).toEqual(stored);
}

/** The pages an action queues: those the triggers mark, then those the queue's own walk of each revision marks. */
async function queued(svc: WikiService, act: () => unknown) {
  const index = dueIndex(svc);
  await index.drain();
  expect(svc.db.prepare('SELECT 1 FROM enrichment_dirty').get()).toBeUndefined();
  act();
  const ids = new Set(
    svc.db
      .prepare<[], { id: number }>('SELECT entity_id id FROM enrichment_dirty')
      .all()
      .map((r) => r.id),
  );
  const mark = vi.spyOn(index as unknown as { mark(ids: number[]): void }, 'mark');
  try {
    await index.drain();
    for (const [marked] of mark.mock.calls) for (const id of marked) ids.add(id);
  } finally {
    mark.mockRestore();
  }
  return [...ids].sort((a, b) => a - b);
}

/** Port, with `n` hamlets linked to it and a far isle linked to nothing; every page enriched. */
async function hub(n: number) {
  const svc = freshWiki();
  const ops: Record<string, unknown>[] = [
    make('$p', 'Port'),
    { op: 'create_document', entity: '$p', name: 'Notes', ref: '$pd' },
    { op: 'insert_block', document: '$pd', ref: '$pb', content: paragraph('The quay is long.') },
    make('$x', 'Far Isle'),
    { op: 'create_document', entity: '$x', name: 'Notes', ref: '$xd' },
    { op: 'insert_block', document: '$xd', ref: '$xb', content: paragraph('Gulls nest here.') },
  ];
  for (let i = 0; i < n; i++)
    ops.push(make(`$n${i}`, `Hamlet ${String.fromCharCode(65 + (i % 26))}${Math.floor(i / 26)}`), {
      op: 'set_link',
      from: `$n${i}`,
      rel: 'related',
      to: '$p',
    });
  const { refs } = svc.edit(WIKI, OWNER, ops);
  const q = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
  await credit(q);
  const id = (uid: string) => svc.store.entity(uid).id;
  const hamlets = Array.from({ length: n }, (_, i) => refs[`$n${i}`]!);
  return { svc, q, id, p: refs.$p!, pb: refs.$pb!, x: refs.$x!, xb: refs.$xb!, hamlets };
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

const checksOn = (q: Enrichment, page: string) => q.detail(page).checks;
const cites = (q: Enrichment, page: string, revision: string) =>
  checksOn(q, page).some((c) => c.revisions.includes(revision));

it('PERF-2 an enrichment edit queues only its own page', async () => {
  const { svc, id, p, pb, hamlets } = await hub(30);
  const run = svc.workstream(WIKI, 'Enrichment: Ports', AGENT.author);
  const narrow = await queued(svc, () =>
    svc.edit(WIKI, { ...AGENT, workstream: run }, [write(pb, paragraph('Fishing boats crowd the harbour.'))]),
  );
  expect(narrow).toEqual([id(p)]);
  // The same edit from an ordinary chat queues the whole circle.
  const wide = await queued(svc, () =>
    svc.edit(WIKI, AGENT, [write(pb, paragraph('A customs house guards the pier.'))]),
  );
  expect(wide).toEqual([p, ...hamlets].map(id).sort((a, b) => a - b));
  await matchesRebuild(svc);
});

it('PERF-2 an enrichment edit that adds or removes a mention queues that page too', async () => {
  const { svc, id, p, pb, x, xb } = await hub(30);
  const run = { ...AGENT, workstream: svc.workstream(WIKI, 'Enrichment: Ports', AGENT.author) };
  const both = [id(p), id(x)].sort((a, b) => a - b);
  const factOf = (subject: string, property: string) =>
    svc.db
      .prepare<[number, string], { uid: string }>(
        'SELECT uid FROM facts WHERE subject_id=? AND property=? AND deleted=0',
      )
      .get(id(subject), property)!.uid;
  const cases: [string, Record<string, unknown>[], () => Record<string, unknown>[]][] = [
    [
      'a mention of the isle from Port',
      [write(pb, mentioning('The quay faces ', x, 'Far Isle'))],
      () => [write(pb, paragraph('The quay is long.'))],
    ],
    [
      'a mention of Port from the isle',
      [write(xb, mentioning('Gulls fly to ', p, 'Port'))],
      () => [write(xb, paragraph('Gulls nest here.'))],
    ],
    [
      'a fact of Port naming the isle',
      [{ op: 'link', from: p, property: 'claimed_by', to: x }],
      () => [{ op: 'retract_fact', fact: factOf(p, 'claimed_by') }],
    ],
    [
      'a fact of the isle naming Port',
      [{ op: 'link', from: x, property: 'claimed_by', to: p }],
      () => [{ op: 'retract_fact', fact: factOf(x, 'claimed_by') }],
    ],
    [
      'a typed link from Port to the isle',
      [{ op: 'set_link', from: p, rel: 'related', to: x }],
      () => [{ op: 'set_link', from: p, rel: 'related', to: x, remove: true }],
    ],
    [
      'a typed link from the isle to Port',
      [{ op: 'set_link', from: x, rel: 'depends_on', to: p }],
      () => [{ op: 'set_link', from: x, rel: 'depends_on', to: p, remove: true }],
    ],
  ];
  for (const [label, add, remove] of cases) {
    expect(await queued(svc, () => svc.edit(WIKI, run, add)), `${label}, added`).toEqual(both);
    expect(await queued(svc, () => svc.edit(WIKI, run, remove())), `${label}, removed`).toEqual(both);
    await matchesRebuild(svc);
  }
});

it('PERF-2 an enrichment edit to a shared event queues its other participants', async () => {
  const svc = freshWiki();
  const { refs } = svc.edit(WIKI, OWNER, [
    make('$a', 'Aya', 'character'),
    make('$b', 'Bo', 'character'),
    make('$c', 'Cai', 'character'),
    make('$e', 'The Landing', 'event'),
    { op: 'link', from: '$e', property: 'participant', to: '$a' },
    { op: 'link', from: '$e', property: 'participant', to: '$b' },
  ]);
  const q = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
  await credit(q);
  const id = (uid: string) => svc.store.entity(uid).id;
  const run = { ...AGENT, workstream: svc.workstream(WIKI, 'Enrichment: People', AGENT.author) };
  const all = ['$a', '$b', '$c', '$e'].map((r) => id(refs[r]!)).sort((a, b) => a - b);
  expect(
    await queued(svc, () =>
      svc.edit(WIKI, run, [{ op: 'link', from: refs.$e!, property: 'participant', to: refs.$c! }]),
    ),
  ).toEqual(all);
  await matchesRebuild(svc);
  // An ordinary chat's edit to Bo now raises a check on Cai, through the event.
  const chat = svc.edit(WIKI, AGENT, [
    { op: 'set_fact', subject: refs.$b!, property: 'name', value: { text: 'Bo the Pilot' } },
  ]);
  await matchesRebuild(svc);
  expect(cites(q, refs.$c!, chat.revision)).toBe(true);
});

it('PERF-2 a change cited as a fix clears the checks it raised', async () => {
  const { svc, p, pb, hamlets } = await hub(3);
  const [n0, n1, n2] = hamlets as [string, string, string];
  const mine = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
  // The owner's edit to a hamlet gives Port a check, which this connection holds.
  svc.edit(WIKI, OWNER, [{ op: 'set_fact', subject: n0, property: 'name', value: { text: 'Old Hamlet' } }]);
  await matchesRebuild(svc);
  const held = mine.checks({ limit: 1 }).checks[0]!;
  expect(held).toMatchObject({ entity: p });
  // The fix, an ordinary chat's edit to Port, raises checks on Port's other neighbours.
  const fix = svc.edit(WIKI, verifiedAgent, [
    write(pb, paragraph('The old hamlet trades at the quay.')),
  ]).revision;
  await matchesRebuild(svc);
  for (const n of [n1, n2]) expect(cites(mine, n, fix)).toBe(true);
  await mine.resolve({ handout: held.handout, revisions: [fix] });
  await matchesRebuild(svc);
  for (const n of [n0, n1, n2]) expect(cites(mine, n, fix)).toBe(false);
});

it('PERF-2 a workstream that becomes a run afterwards clears the checks its edits raised', async () => {
  const { svc, q, pb, hamlets } = await hub(3);
  const coast = svc.workstream(WIKI, 'Coast', AGENT.author);
  const edit = svc.edit(WIKI, { ...AGENT, workstream: coast }, [
    write(pb, paragraph('The quay was rebuilt.')),
  ]);
  await matchesRebuild(svc);
  for (const n of hamlets) expect(cites(q, n, edit.revision)).toBe(true);
  // Handing out pages in it makes the workstream an enrichment run (and so Port no longer due for it).
  q.next({ type: 'place', workstream: coast });
  await matchesRebuild(svc);
  for (const n of hamlets) expect(cites(q, n, edit.revision)).toBe(false);
});

it('PERF-2 a revision a sweep names clears the checks it raised, even while it still waits in the queue', async () => {
  for (const waiting of [false, true]) {
    const { svc, q, p, pb, hamlets } = await hub(3);
    const sweep = new Sweeps(svc, WIKI, AGENT.author);
    const { run } = sweep.next({ cap: 10 });
    const fix = svc.edit(WIKI, AGENT, [write(pb, paragraph(`A sweep fix (${waiting}).`))]).revision;
    if (!waiting) {
      await matchesRebuild(svc);
      for (const n of hamlets) expect(cites(q, n, fix)).toBe(true);
    }
    sweep.record({ run, entity: p, outcome: 'fixed', revisions: [fix] });
    if (waiting)
      // Its first pass and its reclassification both wait; the whole circle wins.
      expect(
        svc.db
          .prepare<[string], { n: number }>(
            'SELECT count(*) n FROM enrichment_pending WHERE abs(revision_id)=(SELECT id FROM revisions WHERE uid=?)',
          )
          .get(fix)!.n,
      ).toBe(2);
    await matchesRebuild(svc);
    for (const n of hamlets) expect(cites(q, n, fix)).toBe(false);
  }
});

it('PERF-2 an answer carried out inside an enrichment run still raises its checks, and the owner’s edit likewise', async () => {
  const { svc, q, id, p, pb, hamlets } = await hub(3);
  const run = svc.workstream(WIKI, 'Enrichment: Ports', AGENT.author);
  const circle = [p, ...hamlets].map(id).sort((a, b) => a - b);
  svc.db
    .prepare('INSERT INTO questions(uid,wiki_id,kind,text,created_at) VALUES(?,?,?,?,?)')
    .run(svc.store.uid('q'), svc.wiki(WIKI).id, 'open', 'How long is the quay?', svc.store.now());
  const question = svc.db.prepare<[], { id: number }>('SELECT max(id) id FROM questions').get()!.id;
  let answer = '';
  expect(
    await queued(svc, () =>
      svc.db.transaction(() => {
        answer = svc.edit(WIKI, { ...AGENT, workstream: run }, [
          write(pb, paragraph('The quay is two hundred paces long.')),
        ]).revision;
        svc.db
          .prepare(
            'INSERT INTO answer_outcome_revisions(question_id,revision_id) SELECT ?,id FROM revisions WHERE uid=?',
          )
          .run(question, answer);
      })(),
    ),
  ).toEqual(circle);
  await matchesRebuild(svc);
  for (const n of hamlets) expect(cites(q, n, answer)).toBe(true);
  let owner = '';
  expect(
    await queued(svc, () => {
      owner = svc.edit(WIKI, { ...OWNER, workstream: run }, [
        write(pb, paragraph('The quay is three hundred paces long.')),
      ]).revision;
    }),
  ).toEqual(circle);
  await matchesRebuild(svc);
  for (const n of hamlets) expect(cites(q, n, owner)).toBe(true);
});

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

it('PERF-2 the queue ends where a full rebuild does', async () => {
  const svc = freshWiki(7);
  const names = ['Arch', 'Bay', 'Cape', 'Dune', 'Elm', 'Ford', 'Glen', 'Holt'];
  const ops: Record<string, unknown>[] = [];
  names.forEach((name, i) => {
    ops.push(
      make(`$p${i}`, name),
      { op: 'create_document', entity: `$p${i}`, name: 'Notes', ref: `$d${i}` },
      {
        op: 'insert_block',
        document: `$d${i}`,
        ref: `$b${i}`,
        content: paragraph(`${name} lies by the sea.`),
      },
    );
    if (i) ops.push({ op: 'set_link', from: `$p${i}`, rel: 'related', to: `$p${i - 1}` });
  });
  ops.push(
    make('$k0', 'Kenji', 'character'),
    make('$k1', 'Lio', 'character'),
    make('$k2', 'Mara', 'character'),
    make('$e', 'The Founding', 'event'),
    { op: 'link', from: '$e', property: 'participant', to: '$k0' },
    { op: 'link', from: '$e', property: 'participant', to: '$k1' },
    { op: 'link', from: '$e', property: 'place', to: '$p0' },
  );
  const { refs } = svc.edit(WIKI, OWNER, ops);
  const q = new Enrichment(svc, WIKI, AGENT.author, 'grant_1');
  await credit(q);
  const mine = new Enrichment(svc, WIKI, AGENT.author, 'grant_1', undefined, 20);
  const random = seeded(20261223);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(random() * xs.length)]!;
  let places = names.map((_, i) => refs[`$p${i}`]!);
  const blocks = new Map(names.map((_, i) => [refs[`$p${i}`]!, refs[`$b${i}`]!]));
  const people = ['$k0', '$k1', '$k2'].map((r) => refs[r]!);
  const run = { ...AGENT, workstream: svc.workstream(WIKI, 'Enrichment: Coast', AGENT.author) };
  const authors: Author[] = [OWNER, AGENT, verifiedAgent, run, run, { ...OWNER, workstream: run.workstream }];
  const applied: string[] = [];
  const kinds = new Set<string>();
  const attempt = (kind: string, author: Author, edit: Record<string, unknown>[]) => {
    try {
      applied.push(svc.edit(WIKI, author, edit).revision);
      kinds.add(kind);
      return true;
    } catch {
      return false;
    }
  };
  const live = (uid: string) => svc.db.prepare('SELECT 1 FROM facts WHERE uid=? AND deleted=0').get(uid);
  const facts: string[] = [];
  for (let step = 0; applied.length < 64 && step < 400; step++) {
    const author = pick(authors);
    const page = pick(places);
    const other = pick(places.filter((x) => x !== page));
    const block = blocks.get(page)!;
    if (step === 18) {
      // A merge: Holt into Glen. Its pages, document and links go with it.
      const [from, into] = [refs.$p7!, refs.$p6!];
      if (attempt('merge', OWNER, [{ op: 'merge_entities', from, into }])) {
        places = places.filter((x) => x !== from);
        blocks.delete(from);
      }
    } else if (step >= 23 && step <= 25) {
      // Kenji at the founding; Mara's own change; then a run that changes Mara's place in it: Kenji's circle gains
      // or loses her, which no reference or link trigger marks.
      const [kenji, mara] = [refs.$k0!, refs.$k1!];
      const participation = (who: string) =>
        svc.db
          .prepare<[number, number], { uid: string }>(
            "SELECT uid FROM facts WHERE subject_id=? AND property='participant' AND value_entity=? AND deleted=0",
          )
          .get(svc.store.entity(refs.$e!).id, svc.store.entity(who).id);
      if (step === 23) {
        if (!participation(kenji))
          attempt('participant added', OWNER, [
            { op: 'link', from: refs.$e!, property: 'participant', to: kenji },
          ]);
      } else if (step === 24)
        attempt('person', AGENT, [
          { op: 'set_fact', subject: mara, property: 'name', value: { text: 'Mara Tide' } },
        ]);
      else {
        const existing = participation(mara);
        attempt(
          existing ? 'participant removed' : 'participant added',
          run,
          existing
            ? [{ op: 'retract_fact', fact: existing.uid }]
            : [{ op: 'link', from: refs.$e!, property: 'participant', to: mara }],
        );
      }
    } else if (step === 30) attempt('retype', run, [{ op: 'retype', entity: refs.$p2!, type: 'polity' }]);
    else if (step === 40) {
      if (attempt('move', AGENT, [{ op: 'rehome_document', document: refs.$d4!, to: refs.$p5! }]))
        blocks.delete(refs.$p4!);
    } else if (step === 50 && applied.length)
      try {
        applied.push(svc.revert(WIKI, applied.at(-1)!, OWNER).revision);
        kinds.add('revert');
      } catch {
        // A revert the later history refuses; the mix goes on.
      }
    else if (step % 12 === 6) {
      // A cited fix: hold a check, change its page, and cite the change.
      await dueIndex(svc).drain();
      const held = mine.checks({ limit: 1 }).checks[0];
      const target = held && blocks.get(held.entity);
      if (
        held &&
        target &&
        attempt('fix', verifiedAgent, [write(target, paragraph(`Fixed at step ${step}.`))])
      ) {
        // Counted first as an ordinary chat's edit (its checks stored), then cited, half the time.
        if (random() < 0.5) await matchesRebuild(svc);
        await mine.resolve({ handout: held.handout, revisions: [applied.at(-1)!] });
      } else if (held) mine.release(held.handout, 'Nothing to change.');
    } else if (!block) continue;
    else
      switch (Math.floor(random() * 8)) {
        case 0:
          attempt('prose', author, [write(block, paragraph(`Step ${step}: the tide turns.`))]);
          break;
        case 1:
          attempt('mention added', author, [
            write(block, mentioning(`Step ${step}: a road to `, other, 'there')),
          ]);
          break;
        case 2:
          attempt('mention of a person', author, [
            write(block, mentioning(`Step ${step}: home of `, pick(people), 'them')),
          ]);
          break;
        case 3:
          if (attempt('fact', author, [{ op: 'link', from: page, property: 'claimed_by', to: other }]))
            facts.push(
              svc.db
                .prepare<[number], { uid: string }>(
                  "SELECT uid FROM facts WHERE subject_id=? AND property='claimed_by' AND deleted=0 ORDER BY id DESC",
                )
                .get(svc.store.entity(page).id)!.uid,
            );
          else
            attempt('alias', author, [
              { op: 'set_fact', subject: page, property: 'alias', value: { text: `Port ${step}` } },
            ]);
          break;
        case 4: {
          const fact = facts.filter((f) => live(f));
          if (fact.length) attempt('fact retracted', author, [{ op: 'retract_fact', fact: pick(fact) }]);
          break;
        }
        case 5:
          attempt('link', author, [
            {
              op: 'set_link',
              from: page,
              rel: 'related',
              to: other,
              ...(random() < 0.4 ? { remove: true } : {}),
            },
          ]);
          break;
        case 6:
          // A person's own change, so that a co-participant's circle has something to show.
          attempt('person', author, [
            { op: 'set_fact', subject: pick(people), property: 'name', value: { text: `Name ${step}` } },
          ]);
          break;
        default: {
          const who = pick(people);
          const existing = svc.db
            .prepare<[number, number], { uid: string }>(
              "SELECT uid FROM facts WHERE subject_id=? AND property='participant' AND value_entity=? AND deleted=0",
            )
            .get(svc.store.entity(refs.$e!).id, svc.store.entity(who).id);
          attempt(
            existing ? 'participant removed' : 'participant added',
            author,
            existing
              ? [{ op: 'retract_fact', fact: existing.uid }]
              : [{ op: 'link', from: refs.$e!, property: 'participant', to: who }],
          );
        }
      }
    if (step % 3 === 2) await matchesRebuild(svc);
  }
  await matchesRebuild(svc);
  expect(applied.length).toBeGreaterThanOrEqual(60);
  expect([...kinds].sort()).toEqual(
    expect.arrayContaining([
      'fact',
      'fix',
      'link',
      'mention added',
      'merge',
      'move',
      'participant added',
      'participant removed',
      'person',
      'prose',
      'retype',
      'revert',
    ]),
  );
});
