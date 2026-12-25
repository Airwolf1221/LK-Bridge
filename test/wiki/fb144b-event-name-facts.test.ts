/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- tool JSON */
/**
 * FB-144b (issue #391): the gap left after #270. An event's title is a catalogue title and carries no date, so setting
 * facts can no more date it than a rename can: `set_fact` refuses a dated lived `name` on an event, refuses a second
 * lived name (a former or other name is an alias), and changing the title's words through it behaves as a rename (the
 * old words become an alias). A retrospective name keeps its date, and other types are unchanged.
 */
import { describe, expect, it } from 'vitest';
import type { WikiService } from '../../src/wiki/service.js';
import { EVENT_TITLE_UNDATED } from '../../src/wiki/revisions.js';
import { day, importTypedWiki, WIKI, yearOf } from './helpers.js';
import { AGENT, call, toolsOf } from './w5a-tools.js';

interface NameRow {
  uid: string;
  property: string;
  text: string;
  role: string | null;
  start: string | null;
  end: string | null;
}

const namesOf = (w: WikiService, uid: string) =>
  w.db
    .prepare<[string], NameRow>(
      `SELECT f.uid, f.property, f.value_text AS text, f.role, f.start_date AS start, f.end_date AS end
         FROM facts f JOIN entities e ON e.id = f.subject_id
        WHERE e.uid = ? AND f.property IN ('name', 'alias') AND f.deleted = 0 ORDER BY f.id`,
    )
    .all(uid);
const brief = (w: WikiService, uid: string) =>
  namesOf(w, uid).map((n) => ({
    property: n.property,
    text: n.text,
    dated: n.start !== null || n.end !== null,
    ...(n.role ? { role: n.role } : {}),
  }));

function setup() {
  const w = importTypedWiki();
  w.setPresent(WIKI, day(5410, 'jan', 1));
  const ev = w.edit(WIKI, AGENT, [{ op: 'create_entity', ref: '$e', type: 'event', name: 'Red Night' }]).refs
    .$e!;
  const title = namesOf(w, ev)[0]!.uid;
  return { w, tools: toolsOf(w), ev, title };
}

describe('FB-144b: setting facts on an event’s names', () => {
  it('FB-144 setting a dated name on an event is refused', async () => {
    const { w, tools, ev, title } = setup();
    const before = namesOf(w, ev);

    // Dating the title by its fact id, through the tool and through the operation.
    const dated = await call(tools, 'wiki_set_facts', {
      entity: ev,
      facts: [{ fact: title, start: '5A 900' }],
    });
    expect(dated.isError).toBe(true);
    expect(dated.text).toContain('An event’s title is a catalogue title');
    expect(() => w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: title, end: yearOf(931) }])).toThrow(
      EVENT_TITLE_UNDATED,
    );
    // The same words as a new dated name (which would date the title in place), and other words dated.
    expect(() =>
      w.edit(WIKI, AGENT, [
        { op: 'set_fact', subject: ev, property: 'name', value: { text: 'Red Night' }, start: yearOf(900) },
      ]),
    ).toThrow(EVENT_TITLE_UNDATED);
    const other = await call(tools, 'wiki_set_facts', {
      entity: ev,
      facts: [{ property: 'name', value: 'Night of Lanterns', start: '5A 931' }],
    });
    expect(other.isError).toBe(true);
    expect(other.text).toContain('An event’s title is a catalogue title');
    // A retrospective name made a lived one keeps its date: refused too.
    const retro = w.edit(WIKI, AGENT, [
      {
        op: 'set_fact',
        ref: '$r',
        subject: ev,
        property: 'name',
        role: 'retrospective',
        value: { text: 'The Lantern Massacre' },
        start: yearOf(920),
      },
    ]).refs.$r!;
    expect(() => w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: retro, role: null }])).toThrow(
      EVENT_TITLE_UNDATED,
    );
    expect(namesOf(w, ev).filter((n) => n.role !== 'retrospective')).toEqual(before);
  });

  it('FB-144 a second lived name on an event is refused, and an alias is accepted', async () => {
    const { w, tools, ev } = setup();
    const second = await call(tools, 'wiki_set_facts', {
      entity: ev,
      facts: [{ property: 'name', value: 'Night of Lanterns' }],
    });
    expect(second.isError).toBe(true);
    expect(second.text).toContain('one title');
    expect(second.text).toContain('alias');
    expect(brief(w, ev)).toEqual([{ property: 'name', text: 'Red Night', dated: false }]);

    // An alias, dated for when the event was known by it, is the way.
    const alias = await call(tools, 'wiki_set_facts', {
      entity: ev,
      facts: [{ property: 'alias', value: 'Night of Lanterns', start: '5A 900', end: '5A 931' }],
    });
    expect(alias.isError, alias.text).toBe(false);
    expect(brief(w, ev)).toEqual([
      { property: 'name', text: 'Red Night', dated: false },
      { property: 'alias', text: 'Night of Lanterns', dated: true },
    ]);
    // Nor may an alias be made a second lived name.
    const aliasUid = namesOf(w, ev)[1]!.uid;
    expect(() =>
      w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: aliasUid, property: 'name', start: null, end: null }]),
    ).toThrow(/one title/);
  });

  it('FB-144 changing an event’s title words through set_fact behaves as a rename', async () => {
    const { w, tools, ev, title } = setup();
    const r = await call(tools, 'wiki_set_facts', {
      entity: ev,
      facts: [{ fact: title, value: 'Night of Lanterns' }],
    });
    expect(r.isError, r.text).toBe(false);
    expect(namesOf(w, ev)[0]).toMatchObject({
      uid: title,
      text: 'Night of Lanterns',
      start: null,
      end: null,
    });
    expect(brief(w, ev)).toEqual([
      { property: 'name', text: 'Night of Lanterns', dated: false },
      { property: 'alias', text: 'Red Night', dated: false },
    ]);
    expect(w.store.entity(ev).display_name).toBe('Night of Lanterns');
    // Back again: the old title is aliased once, not repeated.
    w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: title, value: { text: 'Red Night' } }]);
    expect(brief(w, ev)).toEqual([
      { property: 'name', text: 'Red Night', dated: false },
      { property: 'alias', text: 'Red Night', dated: false },
      { property: 'alias', text: 'Night of Lanterns', dated: false },
    ]);
    // Revert puts the title back.
    w.revert(WIKI, r.body.revision as string, AGENT);
    expect(w.store.entity(ev).display_name).not.toBe('Night of Lanterns');
  });

  it('FB-144 a retrospective dated name on an event, and a dated name on another type, are still accepted', async () => {
    const { w, tools, ev } = setup();
    const retro = await call(tools, 'wiki_set_facts', {
      entity: ev,
      facts: [{ property: 'name', role: 'retrospective', value: 'The Lantern Massacre', start: '5A 920' }],
    });
    expect(retro.isError, retro.text).toBe(false);
    expect(namesOf(w, ev).find((n) => n.text === 'The Lantern Massacre')).toMatchObject({
      role: 'retrospective',
      start: expect.any(String),
    });

    const place = w.edit(WIKI, AGENT, [
      { op: 'create_entity', ref: '$p', type: 'place', name: 'Ashgrove', nameStart: yearOf(600) },
    ]).refs.$p!;
    const renamed = await call(tools, 'wiki_set_facts', {
      entity: place,
      facts: [{ property: 'name', value: 'Ashenford', start: '5A 900' }],
    });
    expect(renamed.isError, renamed.text).toBe(false);
    expect(namesOf(w, place).filter((n) => n.property === 'name' && n.start !== null)).toHaveLength(2);
  });
});
