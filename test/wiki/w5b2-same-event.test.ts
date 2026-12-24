/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool JSON */
/**
 * W5b.2 (ADR 0141): likely duplicate events, as findings of kind `same_event`, never merged automatically. The owner's
 * three examples are raised; their near misses are not; a point on a span's first or last date with a similar name is
 * the span's likely start or end, and one in its middle is not; an event is never paired with itself. An agent resolves
 * a pair as “different events: …”: never raised again, until the owner reopens it. A merge closes a pair, as does a
 * redate or a rename that makes the two unalike. Fixtures only.
 */
import { describe, expect, it } from 'vitest';
import { WIKI_GUIDE } from '../../src/mcp/tools/wiki-write.js';
import type { DateSpec } from '../../src/wiki/dates.js';
import { textDate } from '../../src/wiki/written-dates.js';
import type { WikiService } from '../../src/wiki/service.js';
import { runUpgrades, STORED_SAME_EVENTS } from '../../src/wiki/upgrades.js';
import { checkedWiki, WIKI } from './helpers.js';
import { AGENT, call, OWNER, toolsOf } from './w5a-tools.js';

function dateOf(svc: WikiService, text: string): DateSpec {
  const r = textDate(svc.calendar(WIKI), text);
  if ('why' in r) throw new Error(`${text}: ${r.why}`);
  return r.date;
}

/** A checked wiki with two people; events are added by an agent's revisions, as the bridge runs. */
function world(seed = 7) {
  const svc = checkedWiki(seed);
  const r = svc.edit(WIKI, AGENT, [
    { op: 'create_entity', ref: '$k', type: 'character', name: 'Kawasaki Kumiko', firstLife: '$k1' },
    { op: 'create_entity', ref: '$v', type: 'character', name: 'Vokrac', firstLife: '$v1' },
  ]);
  const uid = (ref: string) => r.refs[ref]!;
  return { svc, kumiko: uid('$k1'), vokrac: uid('$v1'), tools: toolsOf(svc) };
}

/** Creates an event with a date and participants, as an agent; returns its uid. */
function event(svc: WikiService, name: string, date: string, people: readonly string[] = []): string {
  const r = svc.edit(WIKI, AGENT, [
    // distinct: a name may repeat (two battles of one field); this check, not the create's, is what is tested.
    { op: 'create_entity', ref: '$e', type: 'event', name, distinct: true },
    { op: 'set_fact', subject: '$e', property: 'date', value: { date: dateOf(svc, date) } },
    ...people.map((p) => ({ op: 'link' as const, from: '$e', property: 'participant', to: p })),
  ]);
  return r.refs.$e!;
}

const open = (svc: WikiService) =>
  svc.findings(WIKI, { kind: 'same_event', state: 'open', limit: 200 }).findings;
const pairs = (svc: WikiService) =>
  open(svc)
    .map((f) => {
      const d = svc.db
        .prepare<[string], { details: string }>('SELECT details FROM findings WHERE uid = ?')
        .get(f.finding)!;
      return (JSON.parse(d.details) as { names: string[] }).names.slice().sort().join(' | ');
    })
    .sort();

describe('same_event: likely duplicate events', () => {
  it('raises the owner’s three examples, each keyed by its pair', () => {
    const { svc, kumiko, vokrac } = world();
    event(svc, 'Vokrac Dromvakh invents Manasteel', 'Azaakh 24th, 1A 34238', [vokrac]);
    event(svc, 'Vokrac Shatterback invents Manasteel', 'Azaakh 24th, 1A 34238');
    event(svc, 'Kumiko loses the ability to create new divinities', '1A 25', [kumiko]);
    event(svc, 'Kumiko loses the ability to create divinities', 'Highsun 4th, 1A 25');
    event(svc, 'Kawasaki Kumiko ascends as the First Goddess', 'Kumikas 1st, 1A 1', [kumiko]);
    const last = svc.edit(WIKI, AGENT, [
      {
        op: 'create_entity',
        ref: '$e',
        type: 'event',
        name: 'Kawasaki Kumiko resurrects and becomes the First Goddess',
      },
      { op: 'set_fact', subject: '$e', property: 'date', value: { date: dateOf(svc, 'Kumikas 1st, 1A 1') } },
    ]);
    expect(pairs(svc)).toEqual([
      'Kawasaki Kumiko ascends as the First Goddess | Kawasaki Kumiko resurrects and becomes the First Goddess',
      'Kumiko loses the ability to create divinities | Kumiko loses the ability to create new divinities',
      'Vokrac Dromvakh invents Manasteel | Vokrac Shatterback invents Manasteel',
    ]);
    // Raised by the revision that made the pair, which then waits on it (applied, not verified).
    const f = open(svc).find((x) => x.text.includes('First Goddess'))!;
    expect(f.raisedBy).toBe(last.revision);
    expect(f.text).toMatch(/Kumikas 1st, 1A 1/);
    expect(f.text).toMatch(
      /merge them \(wiki_merge\); if not, resolve this with the reason “different events: …”/,
    );
    const key = svc.db
      .prepare<[string], { key: string }>('SELECT key FROM findings WHERE uid = ?')
      .get(f.finding)!.key;
    expect(key).toMatch(/^same_event:e_\w+:e_\w+$/);
    const [a, b] = key.split(':').slice(1);
    expect(a! < b!).toBe(true);
  });

  it('raises a shared participant only with the same date, and never on names or dates alone', () => {
    const { svc, kumiko, vokrac } = world();
    // The same day and a participant in common, names unalike: likely one.
    event(svc, 'The Night of Lanterns', 'Kumikas 1st, 1A 1', [kumiko]);
    event(svc, 'Kumiko’s first sermon', 'Kumikas 1st, 1A 1', [kumiko]);
    // A participant in common, dates that merely overlap (a year and a day in it): not raised.
    event(svc, 'The founding of the first temple', '1A 1', [kumiko]);
    // The same day, no participant in common, names unalike: not raised.
    event(svc, 'The storm over the Shattered Coast', 'Kumikas 1st, 1A 1', [vokrac]);
    // Similar names, dates that cannot coincide: not raised.
    event(svc, 'Battle of the Red Ford', '1A 10');
    event(svc, 'Battle of the Red Ford', '1A 12');
    // A participant in common and the same year, names unalike: a person's year holds many events, so not raised.
    event(svc, 'Kumiko names the rivers', '1A 5', [kumiko]);
    event(svc, 'Kumiko walks the coast', '1A 5', [kumiko]);
    // One word in common is not enough.
    event(svc, 'Manasteel forged', 'Azaakh 24th, 1A 34238');
    event(svc, 'Manasteel lost', 'Azaakh 24th, 1A 34238');
    expect(pairs(svc)).toEqual(['Kumiko’s first sermon | The Night of Lanterns']);
    // W5b.3 (ADR 0144): a participant-only match is an occasion, here of two events.
    const f = open(svc)[0]!;
    expect(f.text).toMatch(/^An occasion: 2 events on Kumikas 1st, 1A 1 that share a participant/);
  });

  it('names a point on a span’s first or last date its likely start or end; one in its middle is not', () => {
    const { svc } = world();
    const siege = event(svc, 'The Siege of Ashar', '1A 100 - 1A 105');
    event(svc, 'The Siege of Ashar begins', '1A 100');
    event(svc, 'End of the Siege of Ashar', '1A 105');
    event(svc, 'The Siege of Ashar’s great sally', '1A 102');
    expect(pairs(svc)).toEqual([
      'End of the Siege of Ashar | The Siege of Ashar',
      'The Siege of Ashar | The Siege of Ashar begins',
    ]);
    const texts = open(svc).map((f) => f.text);
    expect(texts.some((t) => /is likely the start of “The Siege of Ashar”/.test(t))).toBe(true);
    expect(texts.some((t) => /is likely the end of “The Siege of Ashar”/.test(t))).toBe(true);
    const d = svc.db
      .prepare<[], { details: string }>("SELECT details FROM findings WHERE kind = 'same_event' ORDER BY id")
      .all()
      .map((r) => JSON.parse(r.details) as { span?: string; edge?: string });
    expect(d.map((x) => x.span)).toEqual([siege, siege]);
  });

  it('never pairs an event with itself, nor raises one twice when it is edited again', () => {
    const { svc, kumiko } = world();
    const e = event(svc, 'Kumiko walks the Glass Road', 'Kumikas 1st, 1A 1', [kumiko]);
    // TOOL-2: an event has one date, so its second is a source that disagrees: a contest.
    const first = svc.db
      .prepare<[string], { uid: string }>(
        "SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'date' AND f.deleted = 0",
      )
      .get(e)!.uid;
    svc.edit(WIKI, AGENT, [
      {
        op: 'set_fact',
        ref: '$b',
        subject: e,
        property: 'date',
        value: { date: dateOf(svc, 'Kumikas 2nd, 1A 1') },
      },
      { op: 'open_contest', subject: e, property: 'date', facts: [first, '$b'] },
    ]);
    expect(open(svc)).toEqual([]);
    const twin = event(svc, 'Kumiko walks the Glass Road again', 'Kumikas 2nd, 1A 1');
    expect(open(svc)).toHaveLength(1);
    svc.edit(WIKI, AGENT, [{ op: 'link', from: twin, property: 'participant', to: kumiko }]);
    expect(open(svc)).toHaveLength(1);
    expect(svc.findings(WIKI, { kind: 'same_event', state: 'all' }).total).toBe(1);
  });

  it('a pair resolved as different events is never raised again, until the owner reopens it', async () => {
    const { svc, kumiko, tools } = world();
    event(svc, 'Kumiko loses the ability to create new divinities', '1A 25', [kumiko]);
    const b = event(svc, 'Kumiko loses the ability to create divinities', 'Highsun 4th, 1A 25');
    const f = open(svc)[0]!;
    // A reason that does not say “different events” is refused, saying what to do.
    const bad = await call(tools, 'wiki_findings', {
      action: 'resolve',
      finding: f.finding,
      reason: 'not sure',
    });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain(
      'The reason must begin “different events:” and explain how the events differ. You gave “not sure”.',
    );

    const r = await call(tools, 'wiki_findings', {
      action: 'resolve',
      finding: f.finding,
      reason: 'different events: the first is the curse, the second the treaty that confirmed it',
    });
    expect(r.isError).toBe(false);
    expect(r.body.finding).toMatchObject({
      state: 'resolved',
      reason: 'different events: the first is the curse, the second the treaty that confirmed it',
      different: { by: AGENT.author },
    });
    expect(r.body.note).toMatch(/never raised again, unless the owner reopens it/);
    // Edited again (a participant added): the pair still holds, and is not raised.
    svc.edit(WIKI, AGENT, [{ op: 'link', from: b, property: 'participant', to: kumiko }]);
    expect(open(svc)).toEqual([]);
    // Review lists it among the different events.
    const listed = svc.findings(WIKI, { state: 'all', different: true }).findings;
    expect(listed.map((x) => x.finding)).toEqual([f.finding]);
    // The owner reopens it: checked again at once, and still alike, so open.
    const back = svc.reopenFinding(WIKI, f.finding);
    expect(back.state).toBe('open');
    expect(back.different).toBeUndefined();
    expect(svc.findings(WIKI, { state: 'all', different: true }).total).toBe(0);
    expect(open(svc).map((x) => x.finding)).toEqual([f.finding]);
    // Only such a pair can be reopened.
    expect(() => svc.reopenFinding(WIKI, f.finding)).toThrow(/only such a pair can be reopened/);
  });

  it('a reopened pair no longer alike resolves on its own', async () => {
    const { svc, tools } = world();
    event(svc, 'Battle of the Glass Fields', '1A 30');
    const b = event(svc, 'Battle of the Glass Fields', '1A 30');
    const f = open(svc)[0]!;
    await call(tools, 'wiki_findings', {
      action: 'resolve',
      finding: f.finding,
      reason: 'different events: two battles on one field',
    });
    // Renamed, still alike: remembered, so not raised.
    svc.edit(WIKI, AGENT, [
      {
        op: 'rename_entity',
        entity: b,
        name: 'Second Battle of the Glass Fields',
        start: dateOf(svc, '1A 200'),
      },
    ]);
    expect(open(svc)).toEqual([]);
    // Renamed again, no longer alike; reopening checks again at once, and it resolves.
    svc.edit(WIKI, AGENT, [
      { op: 'rename_entity', entity: b, name: 'The Siege of Ashar', start: dateOf(svc, '1A 200') },
    ]);
    const back = svc.reopenFinding(WIKI, f.finding);
    expect(back.state).toBe('resolved');
    expect(back.different).toBeUndefined();
    expect(open(svc)).toEqual([]);
  });

  it('closes when one is merged into the other (wiki_merge), and the merge’s revert raises it again', async () => {
    const { svc, vokrac, tools } = world();
    const a = event(svc, 'Vokrac Dromvakh invents Manasteel', 'Azaakh 24th, 1A 34238', [vokrac]);
    const b = event(svc, 'Vokrac Shatterback invents Manasteel', 'Azaakh 24th, 1A 34238');
    const f = open(svc)[0]!;
    const m = await call(tools, 'wiki_merge', { from: b, into: a });
    expect(m.isError).toBe(false);
    const after = svc.findings(WIKI, { kind: 'same_event', state: 'all' }).findings;
    expect(after.find((x) => x.finding === f.finding)).toMatchObject({ state: 'resolved' });
    expect(open(svc)).toEqual([]);
    svc.revert(WIKI, String(m.body.revision), OWNER);
    expect(open(svc)).toHaveLength(1);
  });

  it('closes when an event is redated or renamed so the two are no longer alike', () => {
    const { svc } = world();
    event(svc, 'Kawasaki Kumiko ascends as the First Goddess', 'Kumikas 1st, 1A 1');
    const b = event(svc, 'Kawasaki Kumiko resurrects and becomes the First Goddess', 'Kumikas 1st, 1A 1');
    const c = event(svc, 'Kawasaki Kumiko ascends as the First Goddess of the Isles', 'Kumikas 1st, 1A 1');
    expect(open(svc)).toHaveLength(3);
    const dateFact = svc.db
      .prepare<[string], { uid: string }>(
        "SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'date' AND f.deleted = 0",
      )
      .get(b)!.uid;
    svc.edit(WIKI, AGENT, [{ op: 'retract_fact', fact: dateFact }]);
    svc.edit(WIKI, AGENT, [
      { op: 'set_fact', subject: b, property: 'date', value: { date: dateOf(svc, '1A 40') } },
    ]);
    expect(pairs(svc)).toEqual([
      'Kawasaki Kumiko ascends as the First Goddess | Kawasaki Kumiko ascends as the First Goddess of the Isles',
    ]);
    svc.edit(WIKI, AGENT, [
      { op: 'rename_entity', entity: c, name: 'The drowning of the Isles', start: dateOf(svc, '1A 200') },
    ]);
    expect(open(svc)).toEqual([]);
  });

  it('the once-only pass finds the pairs already stored, logs its counts, and runs once', () => {
    const { svc, kumiko } = world();
    event(svc, 'Kumiko loses the ability to create new divinities', '1A 25', [kumiko]);
    event(svc, 'Kumiko loses the ability to create divinities', 'Highsun 4th, 1A 25');
    const siege = event(svc, 'The Siege of Ashar', '1A 100 - 1A 105');
    event(svc, 'The Siege of Ashar begins', '1A 100');
    event(svc, 'An undated rumour of Ashar', '1A 100');
    expect(siege).toMatch(/^e_/);
    // As a wiki stored before W5b.2: no same_event findings yet.
    svc.db
      .prepare(
        "DELETE FROM finding_revisions WHERE finding_id IN (SELECT id FROM findings WHERE kind = 'same_event')",
      )
      .run();
    svc.db.prepare("DELETE FROM findings WHERE kind = 'same_event'").run();
    const [r] = runUpgrades(svc, [STORED_SAME_EVENTS]);
    expect(r).toMatchObject({
      name: 'w5b2-same-event-pairs',
      counts: { wikis: 1, events: 5, pairs: 2, names: 2, participant: 0, edges: 1, raised: 2 },
    });
    expect(open(svc)).toHaveLength(2);
    expect(runUpgrades(svc, [STORED_SAME_EVENTS])).toEqual([]);
  });

  it('the pass finds exactly what the live check finds, pair for pair', () => {
    const { svc, kumiko, vokrac } = world(11);
    event(svc, 'Vokrac Dromvakh invents Manasteel', 'Azaakh 24th, 1A 34238', [vokrac]);
    event(svc, 'Vokrac Shatterback invents Manasteel', 'Azaakh 24th, 1A 34238');
    event(svc, 'The Night of Lanterns', 'Kumikas 1st, 1A 1', [kumiko]);
    event(svc, 'Kumiko’s first sermon', 'Kumikas 1st, 1A 1', [kumiko]);
    event(svc, 'Kawasaki Kumiko ascends as the First Goddess', 'Kumikas 1st, 1A 1', [kumiko]);
    event(svc, 'The Siege of Ashar', '1A 100 - 1A 105');
    event(svc, 'End of the Siege of Ashar', '1A 105');
    event(svc, 'Coronation', '1A 3');
    event(svc, 'Coronation', '1A 3');
    event(svc, 'Kumiko names the rivers', '1A 5', [kumiko]);
    event(svc, 'Kumiko walks the coast', '1A 5', [kumiko]);
    // W5b.3 (ADR 0144): an occasion's key is its own, so the two are compared by what they hold.
    const held = () =>
      svc.db
        .prepare<[], { key: string; details: string }>(
          "SELECT key, details FROM findings WHERE kind = 'same_event' AND state = 'open'",
        )
        .all()
        .map((r) => {
          const d = JSON.parse(r.details) as { occasion?: boolean; events: string[] };
          return d.occasion ? `occasion:${[...d.events].sort().join(':')}` : r.key;
        })
        .sort();
    const live = held();
    // Vokrac's two; the occasion of three on Kumikas 1st, sharing Kumiko and the day; the siege's end; the coronations.
    expect(live.length).toBe(4);
    expect(live.filter((k) => k.startsWith('occasion:'))).toHaveLength(1);
    svc.db
      .prepare(
        "DELETE FROM finding_revisions WHERE finding_id IN (SELECT id FROM findings WHERE kind = 'same_event')",
      )
      .run();
    svc.db.prepare("DELETE FROM findings WHERE kind = 'same_event'").run();
    runUpgrades(svc, [STORED_SAME_EVENTS]);
    expect(held()).toEqual(live);
  });

  it('the agents’ guide has the sweep’s topic, within the limit', () => {
    const t = WIKI_GUIDE['same-event']!;
    expect(t.length).toBeLessThan(1600);
    expect(t).toMatch(/different events: /);
    expect(t).toMatch(/wiki_merge/);
  });
});
