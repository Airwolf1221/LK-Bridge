/**
 * TOOL-2 (issue 335, the December audit of the agents' tools, findings T-2 and T-6; the owner's decisions of
 * 24 December 2026): an event has one date, and a person's lives can't be put in an order their dates contradict. On
 * the reader's fixture world (test/wiki/reader-world.ts): the Coronation of Ashar is dated 5A 890; Mehrana's first life
 * is 5A 880 to 905, her second born 5A 906. Nothing here touches a live system.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { undatedOverlapText } from '../../src/wiki/checks/overlaps.js';
import type { DateSpec } from '../../src/wiki/dates.js';
import { textDate } from '../../src/wiki/written-dates.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { saveFacts } from '../../src/wiki/owner-facts.js';
import { WikiService } from '../../src/wiki/service.js';
import type { FactRow } from '../../src/wiki/store.js';
import { buildReaderWorld, type ReaderWorld } from './reader-world.js';
import { call, toolsOf } from './w5a-tools.js';

const W = 'arkona';
const AGENT = { author: 'mcp:Claude desktop/writer' };
const OWNER = { author: 'owner' };
let svc: WikiService;
let x: ReaderWorld;

beforeEach(() => {
  let t = Date.UTC(2026, 11, 24);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(335), liveChecks: true });
  x = buildReaderWorld(svc, W);
});

const d = (text: string): DateSpec => {
  const r = textDate(svc.calendar(W), text);
  if ('why' in r) throw new Error(r.why);
  return r.date;
};

/** An entity's live date facts, earliest made first. */
const dates = (entity: string): FactRow[] =>
  svc.db
    .prepare<[string], FactRow>(
      `SELECT f.* FROM facts f JOIN entities e ON e.id = f.subject_id
        WHERE e.uid = ? AND f.property = 'date' AND f.deleted = 0 ORDER BY f.id`,
    )
    .all(entity);

const SECOND =
  /already has a date: fact (f_\w+) \(5A 890\)\. A second date \(5A 910\) is refused\. An event has one date\. Retract the wrong one, or change it by its fact id\./;

describe('TOOL-2: an event has one date', () => {
  it('TOOL-2 a second date on an event is refused, naming the first', async () => {
    const [first] = dates(x.coronation);
    // A raw operation.
    let refused: unknown;
    try {
      svc.edit(W, AGENT, [
        { op: 'set_fact', subject: x.coronation, property: 'date', value: { date: d('5A 910') } },
      ]);
    } catch (e) {
      refused = e;
    }
    expect(refused).toMatchObject({ code: 'ONE_DATE', details: { event: x.coronation } });
    expect((refused as Error).message).toMatch(SECOND);
    expect((refused as Error).message).toContain(first!.uid);
    expect(dates(x.coronation).map((f) => f.uid)).toEqual([first!.uid]);

    // Through wiki_set_facts, with no fact id.
    const r = await call(toolsOf(svc), 'wiki_set_facts', {
      entity: x.coronation,
      facts: [{ property: 'date', value: { date: '5A 910' } }],
    });
    expect(r.isError, r.text).toBe(true);
    expect(r.text).toMatch(SECOND);
    expect(r.text).toContain(first!.uid);

    // The dashboard's fact form.
    expect(() =>
      saveFacts(svc, W, {
        changes: [
          { subject: x.coronation, property: 'date', value: { date: { kind: 'point', text: '5A 910' } } },
        ],
      }),
    ).toThrow(SECOND);
    expect(dates(x.coronation).map((f) => f.uid)).toEqual([first!.uid]);

    // A change by its fact id is a change, not a second date.
    svc.edit(W, AGENT, [{ op: 'set_fact', fact: first!.uid, value: { date: d('5A 910') } }]);
    expect(dates(x.coronation)).toHaveLength(1);
  });

  it('TOOL-2 a draft can replace a date, in either order', () => {
    const [first] = dates(x.coronation);
    svc.edit(W, AGENT, [
      { op: 'set_fact', subject: x.coronation, property: 'date', value: { date: d('5A 910') } },
      { op: 'retract_fact', fact: first!.uid },
    ]);
    const [second] = dates(x.coronation);
    expect(second!.uid).not.toBe(first!.uid);
    svc.edit(W, AGENT, [
      { op: 'retract_fact', fact: second!.uid },
      { op: 'set_fact', subject: x.coronation, property: 'date', value: { date: d('5A 911') } },
    ]);
    expect(dates(x.coronation)).toHaveLength(1);
    expect(dates(x.coronation)[0]!.uid).not.toBe(second!.uid);
  });

  it('TOOL-2 an unresolved date, a contested date, a merge and a revert still go through', () => {
    const [first] = dates(x.coronation);
    // An unresolved date beside an established one.
    svc.edit(W, AGENT, [
      {
        op: 'record_point',
        ref: '$u',
        entity: x.coronation,
        text: 'Some chronicles put it twenty years later.',
      },
      {
        op: 'set_fact',
        subject: x.coronation,
        property: 'date',
        value: { date: d('5A 910') },
        status: 'unresolved',
        point: '$u',
      },
    ]);
    expect(dates(x.coronation)).toHaveLength(2);
    // Two sources that disagree: a contest, in the same revision as the second date.
    svc.edit(W, AGENT, [
      { op: 'set_fact', ref: '$b', subject: x.coronation, property: 'date', value: { date: d('5A 892') } },
      { op: 'open_contest', subject: x.coronation, property: 'date', facts: [first!.uid, '$b'] },
    ]);
    expect(dates(x.coronation)).toHaveLength(3);

    // A merge of two dated events (it opens a contest itself when the dates disagree).
    const other = svc.edit(W, AGENT, [
      { op: 'create_entity', ref: '$e', type: 'event', name: 'Crowning at Arka' },
      { op: 'set_fact', subject: '$e', property: 'date', value: { date: d('5A 905') } },
    ]).refs.$e!;
    expect(() => svc.edit(W, OWNER, [{ op: 'merge_entities', from: other, into: x.battle }])).not.toThrow();
    expect(dates(x.battle)).toHaveLength(2);

    // A revert of a replacement puts the old date back, and of the old date's retraction alone too.
    const event = svc.edit(W, AGENT, [
      { op: 'create_entity', ref: '$e', type: 'event', name: 'Sack of the Wells' },
      { op: 'set_fact', ref: '$d', subject: '$e', property: 'date', value: { date: d('5A 899') } },
    ]).refs;
    const retracted = svc.edit(W, AGENT, [{ op: 'retract_fact', fact: event.$d! }]);
    svc.edit(W, AGENT, [
      { op: 'set_fact', subject: event.$e!, property: 'date', value: { date: d('5A 900') } },
    ]);
    expect(() => svc.revert(W, retracted.revision, OWNER)).not.toThrow();
    expect(dates(event.$e!)).toHaveLength(2);
  });

  it('TOOL-2 an event that already has two dates can still be edited', () => {
    // As the live wiki's 14: two dates already, from a merge.
    const other = svc.edit(W, AGENT, [
      { op: 'create_entity', ref: '$e', type: 'event', name: 'Crowning at Arka' },
      { op: 'set_fact', subject: '$e', property: 'date', value: { date: d('5A 905') } },
    ]).refs.$e!;
    svc.edit(W, OWNER, [{ op: 'merge_entities', from: other, into: x.coronation }]);
    const two = dates(x.coronation);
    expect(two).toHaveLength(2);
    // Other edits go through, and so does replacing one of the two.
    svc.edit(W, AGENT, [
      { op: 'link', from: x.coronation, property: 'participant', to: x.tarek, role: 'guest' },
    ]);
    svc.edit(W, AGENT, [
      { op: 'retract_fact', fact: two[1]!.uid },
      { op: 'set_fact', subject: x.coronation, property: 'date', value: { date: d('5A 906') } },
    ]);
    expect(dates(x.coronation)).toHaveLength(2);
    // A third is refused.
    expect(() =>
      svc.edit(W, AGENT, [
        { op: 'set_fact', subject: x.coronation, property: 'date', value: { date: d('5A 910') } },
      ]),
    ).toThrow(/already has a date: fact f_\w+ \(5A 890\) and fact f_\w+ \(5A 906\)\. A second date/);
  });

  it('TOOL-2 the finding on an event’s date never advises an order, and order_names on it is refused', () => {
    const facts = svc.db
      .prepare<[], FactRow>("SELECT * FROM facts WHERE property = 'date' AND deleted = 0 ORDER BY id")
      .all();
    const coronation = facts.find((f) => f.subject_id === svc.store.entity(x.coronation).id)!;
    const battle = facts.find((f) => f.subject_id === svc.store.entity(x.battle).id)!;
    const text = undatedOverlapText('Coronation of Ashar', 'date', 'date', [coronation, battle], svc.store);
    expect(text).toContain('An event has one date. Retract the wrong one, or change it by its fact id.');
    expect(text).not.toMatch(/order_names|in order|period/);
    // Any other one-at-a-time field still has the advice to order.
    const species = svc.db
      .prepare<[], FactRow>(
        "SELECT * FROM facts WHERE property = 'species' AND deleted = 0 ORDER BY id LIMIT 2",
      )
      .all();
    expect(
      undatedOverlapText('Mehrana', 'species', 'species', [species[0]!, species[1]!], svc.store),
    ).toMatch(/order_names/);

    let refused: unknown;
    try {
      svc.edit(W, AGENT, [
        { op: 'order_names', entity: x.coronation, field: 'date', names: ['5A 890', '5A 910'] },
      ]);
    } catch (e) {
      refused = e;
    }
    expect(refused).toMatchObject({ code: 'ONE_DATE' });
    expect((refused as Error).message).toMatch(
      /dates are not put in an order\. An event has one date\. Retract the wrong one, or change it by its fact id\./,
    );
  });
});

describe('TOOL-2: lives in an order their dates allow', () => {
  it('TOOL-2 lives whose dates contradict the order are refused; uncertain dates are not', () => {
    let refused: unknown;
    try {
      svc.edit(W, AGENT, [{ op: 'order_lives', person: x.mehrana, lives: [x.life2, x.life1] }]);
    } catch (e) {
      refused = e;
    }
    expect(refused).toMatchObject({ code: 'ORDER_CONTRADICTS' });
    const message = (refused as Error).message;
    expect(message).toMatch(/is put after .*, but died 5A 905, before .* was born 5A 906/);
    expect(message).toContain(x.life1);
    expect(message).toContain(x.life2);

    // An uncertain death: unresolved, it refuses nothing.
    const died = svc.db
      .prepare<[string], { uid: string }>(
        "SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'died' AND f.deleted = 0",
      )
      .get(x.life1)!.uid;
    svc.edit(W, OWNER, [
      { op: 'record_point', ref: '$u', entity: x.life1, text: 'When she died is not established.' },
      { op: 'set_fact', fact: died, status: 'unresolved', point: '$u' },
    ]);
    expect(() =>
      svc.edit(W, AGENT, [{ op: 'order_lives', person: x.mehrana, lives: [x.life2, x.life1] }]),
    ).not.toThrow();
  });

  it('TOOL-2 overlapping lives are not refused: the dates do not certainly contradict the order', () => {
    const died = svc.db
      .prepare<[string], { uid: string }>(
        "SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'died' AND f.deleted = 0",
      )
      .get(x.life1)!.uid;
    svc.edit(W, OWNER, [{ op: 'set_fact', fact: died, value: { date: d('5A 906') } }]);
    expect(() =>
      svc.edit(W, AGENT, [{ op: 'order_lives', person: x.mehrana, lives: [x.life2, x.life1] }]),
    ).not.toThrow();
  });
});
