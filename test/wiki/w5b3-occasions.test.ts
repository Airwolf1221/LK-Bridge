/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool JSON */
/**
 * W5b.3 (ADR 0144): one finding per occasion. The events of one day joined by participant-only matches (the same date,
 * a participant in common, names unalike) are one `same_event` finding, its occasion, kept while the occasion lasts:
 * an event joining updates it, a merge or a redate that takes events out updates it, and below two events it closes.
 * Resolving it as different events remembers every pair still to decide in it, so a later event raises only its own
 * pairs; the owner's Reopen forgets them. Pairs by similar names stay pairs. The once-only pass regroups the stored
 * pairs. Fixtures only.
 */
import { describe, expect, it } from 'vitest';
import { WIKI_GUIDE } from '../../src/mcp/tools/wiki-write.js';
import { SameEvents } from '../../src/wiki/checks/same-event.js';
import { Findings } from '../../src/wiki/checks/findings.js';
import type { DateSpec } from '../../src/wiki/dates.js';
import { textDate } from '../../src/wiki/written-dates.js';
import type { FindingView, WikiService } from '../../src/wiki/service.js';
import { runUpgrades, SAME_EVENT_OCCASIONS } from '../../src/wiki/upgrades.js';
import { checkedWiki, WIKI } from './helpers.js';
import { AGENT, call, toolsOf } from './w5a-tools.js';

/** Names with no two words of substance in common, so no two are similar. */
const NAMES = [
  'Fangyi is crowned',
  'The Lotus Guard swears fealty',
  'Envoys of Kurogane arrive',
  'A feast in the Jade Hall',
  'The amnesty proclaimed',
  'Lanterns lit over the river',
  'Tribute from the hill clans',
  'The high priestess blesses the regalia',
  'Horse races at the eastern gate',
  'Poets recite the founding saga',
  'The treasury opened to the poor',
  'Fireworks above the harbour',
  'Banners raised on the walls',
  'The old regent retires',
  'A comet seen at midnight',
];
const DAY = 'Kumikas 1st, 1A 1';

function dateOf(svc: WikiService, text: string): DateSpec {
  const r = textDate(svc.calendar(WIKI), text);
  if ('why' in r) throw new Error(`${text}: ${r.why}`);
  return r.date;
}

function world(seed = 7) {
  const svc = checkedWiki(seed);
  const r = svc.edit(WIKI, AGENT, [
    { op: 'create_entity', ref: '$f', type: 'character', name: 'Fangyi', firstLife: '$f1' },
    { op: 'create_entity', ref: '$r', type: 'character', name: 'Ryo', firstLife: '$r1' },
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mei', firstLife: '$m1' },
  ]);
  return { svc, fangyi: r.refs.$f1!, ryo: r.refs.$r1!, mei: r.refs.$m1!, tools: toolsOf(svc) };
}

function event(svc: WikiService, name: string, date: string, people: readonly string[] = []): string {
  const r = svc.edit(WIKI, AGENT, [
    { op: 'create_entity', ref: '$e', type: 'event', name, distinct: true },
    { op: 'set_fact', subject: '$e', property: 'date', value: { date: dateOf(svc, date) } },
    ...people.map((p) => ({ op: 'link' as const, from: '$e', property: 'participant', to: p })),
  ]);
  return r.refs.$e!;
}

const open = (svc: WikiService): FindingView[] =>
  svc.findings(WIKI, { kind: 'same_event', state: 'open', limit: 200 }).findings;
const occasions = (svc: WikiService) => open(svc).filter((f) => f.occasion);
const detailsOf = (svc: WikiService, uid: string) =>
  JSON.parse(
    svc.db.prepare<[string], { details: string }>('SELECT details FROM findings WHERE uid = ?').get(uid)!
      .details,
  ) as { occasion?: boolean; events: string[]; pairs?: [string, string][]; decided?: number };
const distinctRows = (svc: WikiService) =>
  svc.db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM same_event_distinct').get()!.n;

describe('same_event occasions: one finding per occasion', () => {
  it('a day of 13 events sharing a participant is one finding listing all 13; a 14th updates it', () => {
    const { svc, fangyi } = world();
    const ids = NAMES.slice(0, 13).map((n) => event(svc, n, DAY, [fangyi]));
    expect(open(svc)).toHaveLength(1);
    const [f] = occasions(svc);
    expect(f!.occasion!.events.map((e) => e.uid)).toEqual(ids);
    expect(f!.occasion!.events[0]).toMatchObject({ name: NAMES[0], date: DAY, participants: ['Fangyi'] });
    expect(f!.occasion!.pairs).toBe(78);
    expect(f!.text).toMatch(/^An occasion: 13 events on Kumikas 1st, 1A 1 that share a participant/);
    expect(f!.text).toContain('“Banners raised on the walls” (with Fangyi)');
    expect(f!.text).toMatch(/resolve the rest at once with the reason “different events: …”/);
    expect(f!.entity).toBe(ids[0]);
    const key = svc.db
      .prepare<[string], { key: string }>('SELECT key FROM findings WHERE uid = ?')
      .get(f!.finding)!.key;
    expect(key).toMatch(/^same_event:occasion:fi_\w+$/);

    const fourteenth = event(svc, NAMES[13]!, DAY, [fangyi]);
    const after = occasions(svc);
    expect(after.map((x) => x.finding)).toEqual([f!.finding]);
    expect(after[0]!.occasion!.events.map((e) => e.uid)).toEqual([...ids, fourteenth]);
    expect(after[0]!.occasion!.pairs).toBe(91);
    // It was never raised twice: one same_event finding in all.
    expect(svc.findings(WIKI, { kind: 'same_event', state: 'all' }).total).toBe(1);
    expect(
      svc.db.prepare<[string], { key: string }>('SELECT key FROM findings WHERE uid = ?').get(f!.finding)!
        .key,
    ).toBe(key);
  });

  it('merging two of them updates it, to 12 events', async () => {
    const { svc, fangyi, tools } = world();
    const ids = NAMES.slice(0, 13).map((n) => event(svc, n, DAY, [fangyi]));
    const [f] = occasions(svc);
    // The first event, the one the occasion stands on, merged into another: it moves to the next.
    const m = await call(tools, 'wiki_merge', { from: ids[0], into: ids[5] });
    expect(m.isError).toBe(false);
    const after = occasions(svc);
    expect(after.map((x) => x.finding)).toEqual([f!.finding]);
    expect(after[0]!.occasion!.events).toHaveLength(12);
    // FB-074: the merge reply quotes the updated occasion too.
    expect(m.text).toContain(after[0]!.text);
    expect(after[0]!.occasion!.events.map((e) => e.uid)).not.toContain(ids[0]);
    expect(after[0]!.entity).toBe(ids[1]);
    expect(svc.findings(WIKI, { kind: 'same_event', state: 'all' }).total).toBe(1);
  });

  it('resolved as different events, every remaining pair is remembered; a later event raises only its own', async () => {
    const { svc, fangyi, tools } = world();
    NAMES.slice(0, 14).forEach((n) => event(svc, n, DAY, [fangyi]));
    const [f] = occasions(svc);
    const bad = await call(tools, 'wiki_findings', {
      action: 'resolve',
      finding: f!.finding,
      reason: 'fine',
    });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain(
      'The reason must begin “different events:” and explain how the events differ. You gave “fine”.',
    );
    expect(bad.text).toMatch(/is an occasion/);
    const r = await call(tools, 'wiki_findings', {
      action: 'resolve',
      finding: f!.finding,
      reason: 'different events: Fangyi’s coronation day, each reception and pledge a ceremony of its own',
    });
    expect(r.isError).toBe(false);
    expect(r.body.finding).toMatchObject({ state: 'resolved', different: { by: AGENT.author } });
    expect(r.body.note).toMatch(/91 pairs are remembered/);
    expect(distinctRows(svc)).toBe(91);
    expect(open(svc)).toEqual([]);
    // A 15th on that day: one new occasion, whose pairs to decide are its own 14.
    const fifteenth = event(svc, NAMES[14]!, DAY, [fangyi]);
    const [g] = occasions(svc);
    expect(g!.finding).not.toBe(f!.finding);
    expect(g!.occasion!.pairs).toBe(14);
    expect(detailsOf(svc, g!.finding).pairs!.every((p) => p.includes(fifteenth))).toBe(true);
    expect(g!.occasion!.events).toHaveLength(15);
    expect(g!.text).toMatch(/91 other pairs among them were already found to be different events/);
    expect(open(svc)).toHaveLength(1);
  });

  it('the owner reopens a resolved occasion: its pairs are forgotten, and it is open again', () => {
    const { svc, fangyi } = world();
    NAMES.slice(0, 4).forEach((n) => event(svc, n, DAY, [fangyi]));
    const [f] = occasions(svc);
    svc.resolveFinding(WIKI, f!.finding, 'different events: four ceremonies of one day', [], 'mcp:agent');
    expect(distinctRows(svc)).toBe(6);
    const listed = svc.findings(WIKI, { state: 'all', different: true }).findings;
    expect(listed.map((x) => x.finding)).toEqual([f!.finding]);
    expect(listed[0]!.occasion!.events).toHaveLength(4);
    const back = svc.reopenFinding(WIKI, f!.finding);
    expect(back.state).toBe('open');
    expect(back.different).toBeUndefined();
    expect(distinctRows(svc)).toBe(0);
    expect(occasions(svc).map((x) => x.finding)).toEqual([f!.finding]);
  });

  it('two occasions joined by a new event become one finding', () => {
    const { svc, fangyi, ryo } = world();
    event(svc, NAMES[0]!, DAY, [fangyi]);
    event(svc, NAMES[1]!, DAY, [fangyi]);
    event(svc, NAMES[2]!, DAY, [ryo]);
    event(svc, NAMES[3]!, DAY, [ryo]);
    const two = occasions(svc);
    expect(two).toHaveLength(2);
    const [older, newer] = [...two].sort(
      (x, y) => x.createdAt - y.createdAt || (x.finding < y.finding ? -1 : 1),
    );
    event(svc, NAMES[4]!, DAY, [fangyi, ryo]);
    const one = occasions(svc);
    expect(one).toHaveLength(1);
    expect(one[0]!.occasion!.events).toHaveLength(5);
    const ids = new Set([older!.finding, newer!.finding]);
    expect(ids.has(one[0]!.finding)).toBe(true);
    const closed = svc
      .findings(WIKI, { kind: 'same_event', state: 'resolved' })
      .findings.find((x) => ids.has(x.finding))!;
    expect(closed.reason).toBe(`joined into ${one[0]!.finding}`);
  });

  it('an occasion of two events, which closes on its own when it falls below two', () => {
    const { svc, fangyi } = world();
    event(svc, NAMES[0]!, DAY, [fangyi]);
    const b = event(svc, NAMES[1]!, DAY, [fangyi]);
    const [f] = occasions(svc);
    expect(f!.occasion!.events).toHaveLength(2);
    expect(f!.occasion!.pairs).toBe(1);
    expect(f!.text).toMatch(/^An occasion: 2 events/);
    const dateFact = svc.db
      .prepare<[string], { uid: string }>(
        "SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'date' AND f.deleted = 0",
      )
      .get(b)!.uid;
    svc.edit(WIKI, AGENT, [{ op: 'retract_fact', fact: dateFact }]);
    expect(open(svc)).toEqual([]);
    expect(svc.findings(WIKI, { kind: 'same_event', state: 'resolved' }).findings[0]!.finding).toBe(
      f!.finding,
    );
  });

  it('a pair with similar names inside an occasion is still raised as a pair, and the occasion names it', () => {
    const { svc, fangyi } = world();
    event(svc, 'The coronation feast', DAY, [fangyi]);
    event(svc, 'Coronation feast in the Jade Hall', DAY, [fangyi]);
    event(svc, 'The Lotus Guard swears fealty', DAY, [fangyi]);
    const all = open(svc);
    const pair = all.find((f) => !f.occasion)!;
    expect(pair.text).toMatch(/similar names/);
    const [o] = occasions(svc);
    expect(o!.occasion!.events).toHaveLength(3);
    expect(o!.occasion!.pairs).toBe(2);
    expect(o!.occasion!.similar).toHaveLength(1);
    expect(o!.text).toMatch(/Also raised as pairs, for similar names: “.*feast.*” and “.*feast.*”/);
    expect(all).toHaveLength(2);
    // Listed apart.
    expect(svc.findings(WIKI, { group: 'occasions' }).findings.map((f) => f.finding)).toEqual([o!.finding]);
    expect(svc.findings(WIKI, { group: 'pairs' }).findings.map((f) => f.finding)).toEqual([pair.finding]);
  });

  it('wiki_findings lists occasions and pairs apart, each occasion with its events', async () => {
    const { svc, fangyi, tools } = world();
    event(svc, 'The coronation feast', DAY, [fangyi]);
    event(svc, 'Coronation feast in the Jade Hall', DAY, [fangyi]);
    event(svc, 'The Lotus Guard swears fealty', DAY, [fangyi]);
    const r = await call(tools, 'wiki_findings', { kind: 'same_event', group: 'occasions' });
    expect(r.body.total).toBe(1);
    expect((r.body.findings[0].occasion.events as { name: string }[]).map((e) => e.name)).toEqual([
      'The coronation feast',
      'Coronation feast in the Jade Hall',
      'The Lotus Guard swears fealty',
    ]);
    const p = await call(tools, 'wiki_findings', { group: 'pairs' });
    expect(p.body.total).toBe(1);
    expect(p.body.findings[0].occasion).toBeUndefined();
  });

  it('the pass regroups stored pairs into occasions, respects pairs found different, and runs once', () => {
    const { svc, fangyi, ryo } = world();
    const day = NAMES.slice(0, 5).map((n) => event(svc, n, DAY, [fangyi]));
    const two = [
      event(svc, NAMES[5]!, 'Kumikas 2nd, 1A 1', [ryo]),
      event(svc, NAMES[6]!, 'Kumikas 2nd, 1A 1', [ryo]),
    ];
    event(svc, 'The coronation feast', 'Kumikas 3rd, 1A 1', [fangyi]);
    event(svc, 'Coronation feast in the Jade Hall', 'Kumikas 3rd, 1A 1', [fangyi]);
    // As a wiki stored after W5b.2 and before W5b.3: one finding per pair, participant-only ones included.
    svc.db
      .prepare(
        "DELETE FROM finding_revisions WHERE finding_id IN (SELECT id FROM findings WHERE kind = 'same_event')",
      )
      .run();
    svc.db.prepare("DELETE FROM findings WHERE kind = 'same_event'").run();
    const w = svc.wiki(WIKI).id;
    const findings = new Findings(svc.store);
    findings.reconcile(w, null, { kinds: [], items: new Set() }, new SameEvents(svc.store, w).allPairs());
    expect(open(svc)).toHaveLength(10 + 1 + 1);
    // An agent found one of the day's pairs different already.
    const resolved = open(svc).find((f) => {
      const d = detailsOf(svc, f.finding);
      return d.events.includes(day[0]!) && d.events.includes(day[1]!);
    })!;
    svc.resolveFinding(
      WIKI,
      resolved.finding,
      'different events: the crowning, and the guard’s oath',
      [],
      'mcp:a',
    );
    const pairsBefore = open(svc).filter((f) => !f.occasion);
    expect(pairsBefore).toHaveLength(11);

    const [r] = runUpgrades(svc, [SAME_EVENT_OCCASIONS]);
    expect(r).toMatchObject({
      name: 'w5b3-same-event-occasions',
      counts: {
        wikis: 1,
        closed: 10,
        unmatched: 0,
        occasions: 2,
        raised: 2,
        largest: 5,
        sizes: ['2 events: 1', '5 events: 1'],
      },
    });
    const occ = occasions(svc);
    expect(occ).toHaveLength(2);
    const big = occ.find((o) => o.occasion!.events.length === 5)!;
    expect(big.occasion!.pairs).toBe(9);
    expect(big.text).toMatch(/1 other pair among them was already found to be different events/);
    const small = occ.find((o) => o.occasion!.events.length === 2)!;
    expect(small.occasion!.events.map((e) => e.uid)).toEqual(two);
    // The names pair stays a pair; every participant-only pair closed, saying where it went, never dismissed.
    expect(
      open(svc)
        .filter((f) => !f.occasion)
        .map((f) => f.text),
    ).toEqual([expect.stringMatching(/similar names/)]);
    const closed = svc
      .findings(WIKI, { kind: 'same_event', state: 'resolved', limit: 200 })
      .findings.filter((f) => f.finding !== resolved.finding);
    expect(closed).toHaveLength(10);
    for (const c of closed) expect(c.reason).toMatch(/^regrouped into (fi_\w+)$/);
    expect(closed.filter((c) => c.reason === `regrouped into ${big.finding}`)).toHaveLength(9);
    expect(closed.filter((c) => c.reason === `regrouped into ${small.finding}`)).toHaveLength(1);
    expect(svc.findings(WIKI, { kind: 'same_event', state: 'dismissed' }).total).toBe(0);
    // The pair found different is still remembered, and still resolved.
    expect(svc.findings(WIKI, { state: 'all', different: true }).findings.map((f) => f.finding)).toEqual([
      resolved.finding,
    ]);

    // Run once only; and run again by hand, it changes nothing.
    expect(runUpgrades(svc, [SAME_EVENT_OCCASIONS])).toEqual([]);
    const snapshot = svc.db
      .prepare('SELECT uid, key, state, reason, text, details FROM findings ORDER BY id')
      .all();
    expect(SAME_EVENT_OCCASIONS.run(svc, {})).toMatchObject({ closed: 0, raised: 0, occasions: 2 });
    expect(
      svc.db.prepare('SELECT uid, key, state, reason, text, details FROM findings ORDER BY id').all(),
    ).toEqual(snapshot);
    // And the live check, on any of the day's events, keeps the occasion it raised.
    svc.edit(WIKI, AGENT, [{ op: 'link', from: day[2]!, property: 'participant', to: ryo }]);
    expect(
      occasions(svc)
        .map((o) => o.finding)
        .sort(),
    ).toEqual([big.finding, small.finding].sort());
  });

  it('the agents’ guide explains an occasion, within the limit', () => {
    const t = WIKI_GUIDE['same-event']!;
    expect(t.length).toBeLessThan(1600);
    expect(t).toMatch(/occasion/);
    expect(t).toMatch(/different events: /);
    expect(WIKI_GUIDE.findings!).toMatch(/occasion/);
    expect(WIKI_GUIDE.findings!.length).toBeLessThan(1600);
  });
});
