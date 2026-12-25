/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool results are JSON */
/**
 * FB-152 (issue #310, the owner's words of 24 December 2026): a person is in an event once, whether the entry names the
 * person or one of the person's lives. On the reader's fixture world (test/wiki/reader-world.ts): Mehrana al-Khalid is
 * a person with two lives (the first 5A 880 to 905, the second born 5A 906); the Coronation of Ashar (5A 890) has her
 * first life as a witness; the Battle of Red Ford (Isar 5A 910) has her second life as commander. Nothing here touches
 * a live system.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { DateSpec } from '../../src/wiki/dates.js';
import { textDate } from '../../src/wiki/written-dates.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { saveFacts } from '../../src/wiki/owner-facts.js';
import { readDate } from '../../src/wiki/reader.js';
import { WikiService } from '../../src/wiki/service.js';
import type { FactRow } from '../../src/wiki/store.js';
import { timelineView, type Mark } from '../../src/wiki/timeline.js';
import { PARTICIPANT_REPEATS, runUpgrades, UPGRADES } from '../../src/wiki/upgrades.js';
import { buildReaderWorld, type ReaderWorld } from './reader-world.js';
import { call, toolsOf } from './w5a-tools.js';

const W = 'arkona';
const AGENT = { author: 'mcp:Claude desktop/writer' };
const OWNER = { author: 'owner' };
/** The import is never checked: it stands for what is already stored on the live wiki. */
const IMPORTER = { author: 'importer' };
let svc: WikiService;
let x: ReaderWorld;

beforeEach(() => {
  let t = Date.UTC(2026, 11, 25);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(310), liveChecks: true });
  x = buildReaderWorld(svc, W);
});

const d = (text: string): DateSpec => {
  const r = textDate(svc.calendar(W), text);
  if ('why' in r) throw new Error(r.why);
  return r.date;
};

/** An event's live participant entries, earliest first. */
const parts = (event: string): FactRow[] =>
  svc.db
    .prepare<[string], FactRow>(
      `SELECT f.* FROM facts f JOIN entities e ON e.id = f.subject_id
        WHERE e.uid = ? AND f.property = 'participant' AND f.deleted = 0 ORDER BY f.id`,
    )
    .all(event);

const entityId = (uid: string) => svc.store.entity(uid).id;

/** The open `overlap` findings on an event's participants. */
const repeatFindings = (event?: string) =>
  svc.db
    .prepare<[], { key: string; text: string; details: string; entity_id: number; state: string }>(
      "SELECT key, text, details, entity_id, state FROM findings WHERE kind = 'overlap' AND state = 'open' ORDER BY id",
    )
    .all()
    .filter((f) => (JSON.parse(f.details) as { property?: string }).property === 'participant')
    .filter((f) => event === undefined || f.entity_id === entityId(event));

function refusal(fn: () => unknown): { code: string; message: string; details: unknown } {
  try {
    fn();
  } catch (e) {
    return e as { code: string; message: string; details: unknown };
  }
  throw new Error('not refused');
}

/** A new event, dated 5A 895 unless undated, with the participants given (written by the import: never checked). */
function event(
  name: string,
  people: { to: string; role?: string }[],
  date: string | null = '5A 895',
): string {
  const r = svc.edit(W, IMPORTER, [
    { op: 'create_entity', ref: '$e', type: 'event', name },
    ...(date ? [{ op: 'set_fact', subject: '$e', property: 'date', value: { date: d(date) } }] : []),
    ...people.map((p) => ({
      op: 'link',
      from: '$e',
      property: 'participant',
      to: p.to,
      ...(p.role ? { role: p.role } : {}),
    })),
  ]);
  return r.refs.$e!;
}

describe('FB-152: writes', () => {
  it('FB-152 a second entry for the same person is refused, naming the first', async () => {
    const [witness] = parts(x.coronation);
    // The same record, with another role.
    let r = refusal(() =>
      svc.edit(W, AGENT, [
        { op: 'link', from: x.coronation, property: 'participant', to: x.life1, role: 'guest' },
      ]),
    );
    expect(r.code).toBe('PARTICIPANT_TWICE');
    expect(r.message).toContain(
      `Coronation of Ashar (${x.coronation}) would have Mehrana the Twice-Born in it twice`,
    );
    expect(r.message).toContain(`fact ${witness!.uid} (role “witness”)`);
    expect(r.message).toContain('Put both roles on fact');
    expect(r.message).toContain('(role “witness / guest”)');
    expect(r.message).toContain('leave out the new entry');
    expect(r.message).toMatch(/Nothing was changed\.$/);
    expect(parts(x.coronation)).toHaveLength(1);

    // The person, where her life is already there: the life's entry is the one to keep.
    r = refusal(() =>
      svc.edit(W, AGENT, [
        { op: 'link', from: x.coronation, property: 'participant', to: x.mehrana, role: 'host' },
      ]),
    );
    expect(r.code).toBe('PARTICIPANT_TWICE');
    expect(r.message).toMatch(
      /as the person \(fact f_\w+, role “host”\) and as .* \(fact f_\w+, role “witness”\)/,
    );
    expect(r.message).toContain(`Put both roles on fact ${witness!.uid} (role “witness / host”)`);
    expect(r.details).toMatchObject({ event: x.coronation, keep: { fact: witness!.uid } });

    // The life, where the person is already there: still the life's to keep (the new entry), the person's to retract.
    const feast = event('Feast of Lamps', [{ to: x.mehrana, role: 'host' }]);
    const [host] = parts(feast);
    r = refusal(() =>
      svc.edit(W, AGENT, [{ op: 'link', from: feast, property: 'participant', to: x.life1, role: 'guest' }]),
    );
    expect(r.code).toBe('PARTICIPANT_TWICE');
    expect(r.message).toContain('Put both roles on the new entry (role “guest / host”)');
    expect(r.message).toContain(`retract fact ${host!.uid}`);
    expect(parts(feast)).toHaveLength(1);

    // Through wiki_set_facts.
    const tools = toolsOf(svc);
    const set = await call(tools, 'wiki_set_facts', {
      entity: x.coronation,
      facts: [{ property: 'participant', value: { entity: x.mehrana }, role: 'host' }],
    });
    expect(set.isError, set.text).toBe(true);
    expect(set.text).toContain('would have Mehrana the Twice-Born in it twice');

    // Through a draft: added freely, refused at its preview and its apply.
    const opened = await call(tools, 'wiki_revision', {
      action: 'open',
      summary: 'Mehrana at the coronation',
    });
    const revision = opened.body.revision as string;
    const added = await call(tools, 'wiki_revision', {
      action: 'add',
      revision,
      operations: [{ op: 'link', from: x.coronation, property: 'participant', to: x.mehrana, role: 'host' }],
    });
    expect(added.isError, added.text).toBe(false);
    for (const action of ['preview', 'apply']) {
      const out = await call(tools, 'wiki_revision', { action, revision });
      expect(out.isError, `${action}: ${out.text}`).toBe(true);
      expect(out.text).toContain('would have Mehrana the Twice-Born in it twice');
    }

    // The dashboard's fact form gives the same message.
    expect(() =>
      saveFacts(svc, W, {
        changes: [
          { subject: x.coronation, property: 'participant', value: { entity: x.mehrana }, role: 'host' },
        ],
      }),
    ).toThrow(/would have Mehrana the Twice-Born in it twice: as the person/);
    expect(parts(x.coronation)).toHaveLength(1);
  });

  it('FB-152 a joined role longer than 60 characters is accepted by wiki_set_facts', async () => {
    const [witness] = parts(x.coronation);
    const role = 'witness / bearer of the crown of the Salahad / reader of the oath of the Wells';
    expect(role.length).toBeGreaterThan(60);
    const r = await call(toolsOf(svc), 'wiki_set_facts', {
      entity: x.coronation,
      facts: [{ fact: witness!.uid, role }],
    });
    expect(r.isError, r.text).toBe(false);
    expect(parts(x.coronation)[0]!.role).toBe(role);
  });

  it('FB-152 different sides, different dates and different lives are allowed', () => {
    // Two different lives of one person.
    expect(() =>
      svc.edit(W, AGENT, [
        { op: 'link', from: x.battle, property: 'participant', to: x.life1, role: 'ghost' },
      ]),
    ).not.toThrow();
    // Another side: someone who changed sides.
    expect(() =>
      svc.edit(W, AGENT, [
        {
          op: 'set_fact',
          subject: x.coronation,
          property: 'participant',
          value: { entity: x.life1 },
          role: 'defender',
          side: { text: 'the rebels' },
        },
      ]),
    ).not.toThrow();
    // Dates of its own: a second spell.
    expect(() =>
      svc.edit(W, AGENT, [
        {
          op: 'link',
          from: x.coronation,
          property: 'participant',
          to: x.mehrana,
          role: 'envoy',
          start: d('5A 890'),
        },
      ]),
    ).not.toThrow();
    expect(parts(x.coronation)).toHaveLength(3);
    expect(parts(x.battle)).toHaveLength(3);
  });

  it('FB-152 a draft can swap one entry for the other', () => {
    const [witness] = parts(x.coronation);
    // The person's entry added and the life's retracted, in either order.
    svc.edit(W, AGENT, [
      { op: 'link', from: x.coronation, property: 'participant', to: x.mehrana, role: 'witness' },
      { op: 'retract_fact', fact: witness!.uid },
    ]);
    const [person] = parts(x.coronation);
    expect(person!.value_entity).toBe(entityId(x.mehrana));
    svc.edit(W, AGENT, [
      { op: 'retract_fact', fact: person!.uid },
      { op: 'link', from: x.coronation, property: 'participant', to: x.life1, role: 'witness / host' },
    ]);
    expect(parts(x.coronation).map((f) => [f.value_entity, f.role])).toEqual([
      [entityId(x.life1), 'witness / host'],
    ]);
    // An entry changed to name the life, the other retracted.
    const feast = event('Feast of Lamps', [
      { to: x.mehrana, role: 'host' },
      { to: x.tarek, role: 'guest' },
    ]);
    const [host] = parts(feast);
    svc.edit(W, AGENT, [
      { op: 'set_fact', fact: host!.uid, value: { entity: x.life1 }, role: 'host' },
      { op: 'link', from: feast, property: 'participant', to: x.life2, role: 'cupbearer' },
    ]);
    expect(parts(feast)).toHaveLength(3);
  });

  it('FB-152 an event that already has a repeat can still be edited, and a Revert that brings one back goes through', () => {
    const feast = event('Feast of Lamps', [
      { to: x.mehrana, role: 'host' },
      { to: x.life1, role: 'guest' },
    ]);
    const [host, guest] = parts(feast);
    // Other edits to it go through, even one to either entry of the repeat.
    expect(() =>
      svc.edit(W, AGENT, [
        { op: 'link', from: feast, property: 'participant', to: x.tarek, role: 'cook' },
        { op: 'set_fact', fact: guest!.uid, role: 'guest of honour' },
      ]),
    ).not.toThrow();
    // A new repeat on it is still refused.
    expect(
      refusal(() =>
        svc.edit(W, AGENT, [
          { op: 'link', from: feast, property: 'participant', to: x.tarek, role: 'baker' },
        ]),
      ).code,
    ).toBe('PARTICIPANT_TWICE');
    // A Revert of the retraction that ended a repeat brings it back.
    const retracted = svc.edit(W, AGENT, [{ op: 'retract_fact', fact: host!.uid }]);
    expect(parts(feast)).toHaveLength(2);
    expect(() => svc.revert(W, retracted.revision, OWNER)).not.toThrow();
    expect(parts(feast)).toHaveLength(3);
  });
});

describe('FB-152: merges', () => {
  it('FB-152 merging two events joins the person’s entry into the life’s, with both roles', () => {
    const a = event('Feast of Lamps', [{ to: x.mehrana, role: 'host' }]);
    const b = event('Lamp Feast', [{ to: x.life1, role: 'guest' }]);
    const [host] = parts(a);
    svc.edit(W, IMPORTER, [{ op: 'set_fact', fact: host!.uid, note: 'She paid for the lamps.' }]);
    svc.edit(W, OWNER, [{ op: 'merge_entities', from: b, into: a }]);
    const left = parts(a);
    expect(left).toHaveLength(1);
    expect(left[0]!.value_entity).toBe(entityId(x.life1));
    expect(left[0]!.role).toBe('guest / host');
    expect(left[0]!.note).toBe('She paid for the lamps.');
    expect(repeatFindings(a)).toEqual([]);
  });

  it('FB-152 a person’s entry that could belong to either of two lives is left, and the finding raised', () => {
    const a = event('Feast of Lamps', [
      { to: x.mehrana, role: 'host' },
      { to: x.life2, role: 'dancer' },
    ]);
    const b = event('Lamp Feast', [{ to: x.life1, role: 'guest' }]);
    svc.edit(W, OWNER, [{ op: 'merge_entities', from: b, into: a }]);
    expect(parts(a)).toHaveLength(3);
    expect(repeatFindings(a)).toHaveLength(2);
  });

  it('FB-152 an unresolved entry and an established one are not joined by a merge, and the finding says so', () => {
    const a = event('Feast of Lamps', [{ to: x.mehrana, role: 'host' }]);
    const b = svc.edit(W, IMPORTER, [
      { op: 'create_entity', ref: '$e', type: 'event', name: 'Lamp Feast' },
      { op: 'set_fact', subject: '$e', property: 'date', value: { date: d('5A 895') } },
      {
        op: 'record_point',
        ref: '$u',
        entity: '$e',
        text: 'Whether she came in her first life is not known.',
      },
      {
        op: 'set_fact',
        subject: '$e',
        property: 'participant',
        value: { entity: x.life1 },
        role: 'guest',
        status: 'unresolved',
        point: '$u',
      },
    ]).refs.$e!;
    svc.edit(W, OWNER, [{ op: 'merge_entities', from: b, into: a }]);
    expect(parts(a)).toHaveLength(2);
    const [f] = repeatFindings(a);
    expect(f!.text).toMatch(/is unresolved and the other is not: keeping only it would turn a settled part/);
    expect(JSON.parse(f!.details)).toMatchObject({ unresolved: true, repeat: 'life' });
  });
});

describe('FB-152: timelines', () => {
  const at = () => readDate(svc, W, null);
  const eventsOf = (entity: string) => {
    const lane = timelineView(svc, W, { lanes: [{ kind: 'entity', entity }], asOf: at() }).lanes[0]!;
    const row = lane.rows.find((r) => r.key === 'events')!;
    return { marks: row.marks, undated: row.undated };
  };

  it('FB-152 a timeline shows such an event once, with both roles', async () => {
    // As stored on the live wiki: the person and her first life, both at the coronation.
    svc.edit(W, IMPORTER, [
      { op: 'link', from: x.coronation, property: 'participant', to: x.mehrana, role: 'host' },
    ]);
    // Two lives in one event: one mark naming both.
    svc.edit(W, AGENT, [{ op: 'link', from: x.battle, property: 'participant', to: x.life1, role: 'ghost' }]);
    // An undated event with the person and a life.
    const undatedEvent = event(
      'A Night Unremembered',
      [
        { to: x.mehrana, role: 'dreamer' },
        { to: x.life2, role: 'sleeper' },
      ],
      null,
    );

    const { marks, undated } = eventsOf(x.mehrana);
    const coronation = marks.filter((m: Mark) => m.label === 'Coronation of Ashar');
    expect(coronation).toHaveLength(1);
    expect(coronation[0]!.role!.split(' / ').sort()).toEqual(['host', 'witness']);
    const battle = marks.filter((m: Mark) => m.label === 'Battle of Red Ford');
    expect(battle).toHaveLength(1);
    expect(battle[0]!.role!.split(' / ').sort()).toEqual(['commander', 'ghost']);
    expect(battle[0]!.life).toMatch(/ and /);
    const night = undated.filter((u) => u.entity === undatedEvent);
    expect(night).toHaveLength(1);

    // wiki_timeline says the same.
    const r = await call(toolsOf(svc), 'wiki_timeline', { action: 'read', entities: [x.mehrana] });
    expect(r.isError, r.text).toBe(false);
    const found = (r.body.marks as { name: string; role?: string }[]).filter(
      (m) => m.name === 'Coronation of Ashar',
    );
    expect(found).toHaveLength(1);
    expect(found[0]!.role!.split(' / ').sort()).toEqual(['host', 'witness']);
    const lane = r.body.lanes[0] as { rows: { row: string; undated?: string[] }[] };
    expect(
      lane.rows.find((x) => x.row === 'Events')!.undated!.filter((u) => u.startsWith('A Night Unremembered')),
    ).toHaveLength(1);
  });
});

describe('FB-152: the finding', () => {
  it('FB-152 the finding is raised and resolves', () => {
    // As the import stored it (never checked): no finding yet.
    const feast = event('Feast of Lamps', [
      { to: x.mehrana, role: 'host' },
      { to: x.life1, role: 'guest' },
    ]);
    expect(repeatFindings(feast)).toEqual([]);
    const [host, guest] = parts(feast);
    // An agent's change to the event's participants: the live check raises it.
    svc.edit(W, AGENT, [{ op: 'set_fact', fact: host!.uid, note: 'She hosted it.' }]);
    const [f] = repeatFindings(feast);
    expect(f).toBeDefined();
    expect(f!.text).toBe(
      `Mehrana the Twice-Born is in this event twice: as the person (fact ${host!.uid}, role “host”) and as life 1, Mehrana al-Khalid (fact ${guest!.uid}, role “guest”). Keep the life’s entry (fact ${guest!.uid}) with both roles (“guest / host”), and retract the other (fact ${host!.uid}).`,
    );
    expect(JSON.parse(f!.details)).toMatchObject({
      property: 'participant',
      facts: [host!.uid, guest!.uid],
      keep: guest!.uid,
      retract: host!.uid,
      role: 'guest / host',
    });
    // It resolves itself when one goes.
    svc.edit(W, AGENT, [
      { op: 'set_fact', fact: guest!.uid, role: 'guest / host' },
      { op: 'retract_fact', fact: host!.uid },
    ]);
    expect(repeatFindings(feast)).toEqual([]);
  });

  it('FB-152 the pass raises it once, for existing events only', () => {
    expect(UPGRADES).toContain(PARTICIPANT_REPEATS);
    const feast = event('Feast of Lamps', [
      { to: x.mehrana, role: 'host' },
      { to: x.life1, role: 'guest' },
    ]);
    event('Lamp Feast', [
      { to: x.life1, role: 'guest' },
      { to: x.life2, role: 'ghost' },
    ]);
    svc.edit(W, IMPORTER, [
      { op: 'link', from: x.coronation, property: 'participant', to: x.life1, role: 'guest' },
    ]);
    expect(repeatFindings()).toEqual([]);
    const revisions = () => (svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get() as { n: number }).n;
    const before = revisions();
    const [report] = runUpgrades(svc, [PARTICIPANT_REPEATS]);
    expect(report!.counts).toEqual({ events: 2, repeats: 2, raised: 2 });
    expect(repeatFindings(feast)).toHaveLength(1);
    expect(repeatFindings(x.coronation)).toHaveLength(1);
    // No canon changed: no revision.
    expect(revisions()).toBe(before);
    // Once.
    expect(runUpgrades(svc, [PARTICIPANT_REPEATS])).toEqual([]);
  });
});
