/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-explicit-any -- tool JSON */
/**
 * FB-144 (issue #270): an event's title carries no date. It is a catalogue title, given by whoever recorded it, not a
 * name anyone bore in the world (as an image's, FB-055): `rename_entity` and `wiki_rename` retitle an event in place,
 * undated, keeping the old title as an alias; a date given is refused, saying why; creating an event never dates its
 * title. The once-only start-up pass `event-titles-undated` puts right what is stored.
 */
import { describe, expect, it } from 'vitest';
import type { WikiService } from '../../src/wiki/service.js';
import { drain } from '../../src/observability/slices.js';
import {
  EVENT_TITLES_AUTHOR,
  eventTitlesLogLine,
  planEventTitles,
  runEventTitlesUndated,
} from '../../src/wiki/event-titles-undated.js';
import { EVENT_TITLE_UNDATED } from '../../src/wiki/revisions.js';
import { createWikiRuntime } from '../../src/wiki/runtime.js';
import { Enrichment } from '../../src/wiki/enrichment.js';
import { dueIndex } from '../../src/wiki/enrichment-due.js';
import { renameEntity } from '../../src/wiki/owner-facts.js';
import { day, importTypedWiki, WIKI, yearOf } from './helpers.js';
import { AGENT, call, IMPORT, OWNER, toolsOf } from './w5a-tools.js';

interface NameRow {
  uid: string;
  property: string;
  text: string;
  role: string | null;
  start: string | null;
  end: string | null;
  note: string | null;
  sources: string;
}

/** An entity's names and aliases, as stored. */
const namesOf = (w: WikiService, uid: string) =>
  w.db
    .prepare<[string], NameRow>(
      `SELECT f.uid, f.property, f.value_text AS text, f.role, f.start_date AS start, f.end_date AS end, f.note,
              f.sources FROM facts f JOIN entities e ON e.id = f.subject_id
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
const openFindings = (w: WikiService) =>
  w.db
    .prepare<[], { key: string; kind: string }>(
      "SELECT key, kind FROM findings WHERE state = 'open' ORDER BY key",
    )
    .all();

function setup() {
  const w = importTypedWiki();
  w.setPresent(WIKI, day(5410, 'jan', 1));
  return { w, tools: toolsOf(w) };
}

describe('FB-144: renaming and creating an event', () => {
  it('FB-144 an event’s title keeps no date when the event moves', async () => {
    const { w, tools } = setup();
    const made = await call(tools, 'wiki_create', {
      type: 'event',
      name: 'Siege of Harrowmere',
      facts: [{ property: 'date', value: { date: '5A 900' } }],
    });
    expect(made.isError, made.text).toBe(false);
    const ev = Object.values(made.body.created as Record<string, string>)[0]!;
    const r = await call(tools, 'wiki_rename', { entity: ev, name: 'Fall of Harrowmere' });
    expect(r.isError, r.text).toBe(false);
    // Moved earlier: the title still holds at every date, the new one as at the old one.
    const date = w.db
      .prepare<[string], { uid: string }>(
        "SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'date' AND f.deleted = 0",
      )
      .get(ev)!.uid;
    const moved = await call(tools, 'wiki_set_facts', {
      entity: ev,
      facts: [{ fact: date, value: { date: '5A 850' } }],
    });
    expect(moved.isError, moved.text).toBe(false);
    expect(brief(w, ev)).toEqual([
      { property: 'name', text: 'Fall of Harrowmere', dated: false },
      { property: 'alias', text: 'Siege of Harrowmere', dated: false },
    ]);
    for (const at of ['5A 800', '5A 850', '5A 900', '5A 931']) {
      const e = await call(tools, 'wiki_entity', { entity: ev, asOf: at });
      expect(e.isError, e.text).toBe(false);
      expect(e.body.nameAsOf ?? e.body.name, at).toBe('Fall of Harrowmere');
      const a = await call(tools, 'wiki_as_of', { entity: ev, date: at });
      expect(a.isError, a.text).toBe(false);
      expect(a.body.facts.find((f: any) => f.property === 'name').value, at).toBe('Fall of Harrowmere');
    }
    // The reader heads the page with the title at an earlier date too.
    expect(w.asOf(WIKI, ev, yearOf(840)).names.map((n) => n.name)).toEqual(['Fall of Harrowmere']);
  });

  it('FB-144 renaming an event keeps the old title as an alias and takes no date', async () => {
    const { w, tools } = setup();
    const ev = w.edit(WIKI, AGENT, [{ op: 'create_entity', ref: '$e', type: 'event', name: 'Red Night' }])
      .refs.$e!;
    const before = namesOf(w, ev);

    // A date given is refused, saying why, by the tool and by the operation.
    const dated = await call(tools, 'wiki_rename', { entity: ev, name: 'Night of Lanterns', from: '5A 931' });
    expect(dated.isError).toBe(true);
    expect(dated.text).toContain('An event’s title is a catalogue title');
    expect(dated.text).toContain('a dated alias');
    expect(() =>
      w.edit(WIKI, AGENT, [
        { op: 'rename_entity', entity: ev, name: 'Night of Lanterns', start: yearOf(931) },
      ]),
    ).toThrow(EVENT_TITLE_UNDATED);
    expect(() =>
      w.edit(WIKI, AGENT, [
        { op: 'rename_entity', entity: ev, name: 'Night of Lanterns', nameKind: 'title' },
      ]),
    ).toThrow(/no nameKind/);
    expect(namesOf(w, ev)).toEqual(before);

    const r = await call(tools, 'wiki_rename', { entity: ev, name: 'Night of Lanterns' });
    expect(r.isError, r.text).toBe(false);
    // The same fact takes the new title; the old one is an alias, undated; the old title still finds it.
    const after = namesOf(w, ev);
    expect(after[0]).toMatchObject({
      uid: before[0]!.uid,
      text: 'Night of Lanterns',
      start: null,
      end: null,
    });
    expect(brief(w, ev)).toEqual([
      { property: 'name', text: 'Night of Lanterns', dated: false },
      { property: 'alias', text: 'Red Night', dated: false },
    ]);
    expect(w.store.entity(ev).display_name).toBe('Night of Lanterns');
    const found = await call(tools, 'wiki_entity', { entity: 'Red Night' });
    expect(found.isError, found.text).toBe(false);
    expect(JSON.stringify(found.body)).toContain(ev);

    // Again: the alias is not repeated, and the title before last stays one.
    await call(tools, 'wiki_rename', { entity: ev, name: 'Red Night' });
    expect(brief(w, ev)).toEqual([
      { property: 'name', text: 'Red Night', dated: false },
      { property: 'alias', text: 'Red Night', dated: false },
      { property: 'alias', text: 'Night of Lanterns', dated: false },
    ]);

    // Revert puts the title back.
    w.revert(WIKI, r.body.revision as string, OWNER);
    expect(w.store.entity(ev).display_name).not.toBe('Night of Lanterns');

    // A retrospective name is still dated: it is not a title.
    const retro = await call(tools, 'wiki_rename', {
      entity: ev,
      name: 'The Lantern Massacre',
      from: '5A 920',
      retrospective: true,
    });
    expect(retro.isError, retro.text).toBe(false);
    expect(namesOf(w, ev).find((n) => n.text === 'The Lantern Massacre')).toMatchObject({
      role: 'retrospective',
      start: expect.any(String),
    });
  });

  it('FB-144 creating an event never dates its title; the owner retitles one without a date', () => {
    const { w } = setup();
    expect(() =>
      w.edit(WIKI, AGENT, [
        { op: 'create_entity', ref: '$e', type: 'event', name: 'Long Winter', nameStart: yearOf(900) },
      ]),
    ).toThrow(EVENT_TITLE_UNDATED);
    // Another type still takes a dated first name.
    expect(
      w.edit(WIKI, AGENT, [
        { op: 'create_entity', ref: '$p', type: 'place', name: 'Ashgrove', nameStart: yearOf(900) },
      ]).revision,
    ).toMatch(/^r_/);

    const ev = w.edit(WIKI, OWNER, [{ op: 'create_entity', ref: '$e', type: 'event', name: 'Long Winter' }])
      .refs.$e!;
    expect(() =>
      renameEntity(w, WIKI, { entity: ev, name: 'The Great Cold', from: { kind: 'point', text: '5A 900' } }),
    ).toThrow(EVENT_TITLE_UNDATED);
    const r = renameEntity(w, WIKI, { entity: ev, name: 'The Great Cold' });
    expect(r.revision).toMatch(/^r_/);
    expect(brief(w, ev)).toEqual([
      { property: 'name', text: 'The Great Cold', dated: false },
      { property: 'alias', text: 'Long Winter', dated: false },
    ]);
  });
});

/** A wiki as builds before FB-144 left it: events with dated titles (written by the import, which may date them). */
function stored() {
  const w = importTypedWiki();
  w.setPresent(WIKI, day(5410, 'jan', 1));
  const r = w.edit(WIKI, IMPORT, [
    // One name, dated (as `wiki_rename` demanded): the title, undated.
    {
      op: 'create_entity',
      ref: '$one',
      type: 'event',
      name: 'Battle of Kestrel Ford',
      nameStart: yearOf(900),
    },
    { op: 'set_fact', subject: '$one', property: 'date', value: { date: yearOf(900) } },
    // Several dated names, the last the title.
    { op: 'create_entity', ref: '$many', type: 'event', name: 'Kestrel Rising', nameStart: yearOf(800) },
    { op: 'set_fact', subject: '$many', property: 'date', value: { date: yearOf(800) } },
    // An alias already there, and a name that repeats it; a retrospective name.
    { op: 'create_entity', ref: '$dup', type: 'event', name: 'Ashfall', nameStart: yearOf(700) },
    { op: 'set_fact', subject: '$dup', property: 'alias', value: { text: 'Grey Rain' } },
    // Already undated, one name.
    { op: 'create_entity', ref: '$fine', type: 'event', name: 'Quiet Accord' },
    // Another type keeps its dated names.
    { op: 'create_entity', ref: '$place', type: 'place', name: 'Kestrel Ford', nameStart: yearOf(600) },
  ]).refs as Record<string, string>;
  const nameOf = (ref: string) =>
    w.db
      .prepare<[string], { uid: string }>(
        `SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id
          WHERE e.uid = ? AND f.property = 'name' AND f.deleted = 0 ORDER BY f.id`,
      )
      .all(r[ref]!)
      .map((x) => x.uid);
  const [first] = nameOf('$many');
  const [ash] = nameOf('$dup');
  w.edit(WIKI, IMPORT, [
    { op: 'set_fact', fact: first!, end: yearOf(809), note: 'The rebels’ name.' },
    {
      op: 'set_fact',
      subject: r.$many!,
      property: 'name',
      value: { text: 'Kestrel Revolt' },
      start: yearOf(810),
      end: yearOf(819),
    },
    {
      op: 'set_fact',
      subject: r.$many!,
      property: 'name',
      value: { text: 'Kestrel Rising' },
      start: yearOf(820),
      end: yearOf(829),
    },
    {
      op: 'set_fact',
      subject: r.$many!,
      property: 'name',
      value: { text: 'War of the Ford' },
      start: yearOf(830),
    },
    { op: 'set_fact', fact: ash!, end: yearOf(709) },
    {
      op: 'set_fact',
      subject: r.$dup!,
      property: 'name',
      value: { text: 'Grey Rain' },
      start: yearOf(710),
      end: yearOf(719),
    },
    {
      op: 'set_fact',
      subject: r.$dup!,
      property: 'name',
      value: { text: 'The Ashfall' },
      start: yearOf(720),
    },
    {
      op: 'set_fact',
      subject: r.$dup!,
      property: 'name',
      role: 'retrospective',
      value: { text: 'Year Without Sun' },
      start: yearOf(900),
    },
  ]);
  return { w, r };
}

describe('FB-144: the start-up pass event-titles-undated', () => {
  it('FB-144 undates each event’s title, makes its other names aliases once each, keeps retrospective names, and logs its counts', async () => {
    const { w, r } = stored();
    const many = namesOf(w, r.$many!);
    const findings = openFindings(w);
    const place = namesOf(w, r.$place!);
    const c = (await runEventTitlesUndated(w))!;
    expect(c).toMatchObject({
      examined: 4,
      titlesUndated: 3,
      formerTitlesAliased: 3,
      repeatsRetracted: 2,
      left: { noName: 0, alreadyUndated: 1, noAliasField: 0 },
      changedSince: 0,
    });
    expect(c.revisions).toHaveLength(1);
    expect(w.revisions.revision(c.revisions[0]!).author).toBe(EVENT_TITLES_AUTHOR);
    expect(eventTitlesLogLine(c)).toBe(
      'wiki upgrade event-titles-undated: 4 event(s) examined, 3 title(s) undated, 3 former title(s) made aliases, 2 repeated name(s) retracted; left alone: 0 with no lived name, 1 already undated, 0 with former names but no alias field; 1 revision(s)',
    );

    expect(brief(w, r.$one!)).toEqual([{ property: 'name', text: 'Battle of Kestrel Ford', dated: false }]);
    // The title keeps its fact; the former names become aliases in place, keeping their notes.
    expect(brief(w, r.$many!)).toEqual([
      { property: 'alias', text: 'Kestrel Rising', dated: false },
      { property: 'alias', text: 'Kestrel Revolt', dated: false },
      { property: 'name', text: 'War of the Ford', dated: false },
    ]);
    const after = namesOf(w, r.$many!);
    expect(after.map((n) => n.uid)).toEqual([many[0]!.uid, many[1]!.uid, many[3]!.uid]);
    expect(after[0]).toMatchObject({ note: 'The rebels’ name.' });
    expect(w.store.entity(r.$many!).display_name).toBe('War of the Ford');
    // The alias already there is not repeated; the retrospective name keeps its date.
    expect(brief(w, r.$dup!)).toEqual([
      { property: 'alias', text: 'Ashfall', dated: false },
      { property: 'alias', text: 'Grey Rain', dated: false },
      { property: 'name', text: 'The Ashfall', dated: false },
      { property: 'name', text: 'Year Without Sun', dated: true, role: 'retrospective' },
    ]);
    expect(brief(w, r.$fine!)).toEqual([{ property: 'name', text: 'Quiet Accord', dated: false }]);
    // Other types are untouched, and no finding is raised (no overlap, no sequence).
    expect(namesOf(w, r.$place!)).toEqual(place);
    expect(openFindings(w)).toEqual(findings);
    // As of a date before its first name's: the present title (intended).
    expect(w.asOf(WIKI, r.$many!, yearOf(790)).names.map((n) => n.name)).toEqual(['War of the Ford']);
  });

  it('FB-144 running twice changes nothing, and Revert puts every name back', async () => {
    const { w, r } = stored();
    const refs = Object.values(r);
    const before = refs.map((u) => namesOf(w, u));
    const c = (await runEventTitlesUndated(w))!;
    const after = refs.map((u) => namesOf(w, u));
    expect(await runEventTitlesUndated(w)).toBeNull();
    expect(drain(planEventTitles(w, w.wiki(WIKI).id)).events).toEqual([]);
    expect(refs.map((u) => namesOf(w, u))).toEqual(after);
    w.revert(WIKI, c.revisions[0]!, OWNER);
    expect(refs.map((u) => namesOf(w, u))).toEqual(before);
    expect(w.store.entity(r.$many!).display_name).toBe('War of the Ford');
  });

  it('FB-144 makes no page due for enrichment', async () => {
    const { w } = stored();
    const q = new Enrichment(w, WIKI, AGENT.author, 'grant_1');
    await dueIndex(w).drain();
    for (const h of q.next({ type: 'event', limit: 20 }).entities)
      await q.record({ handout: h.handout, outcome: 'enriched' });
    const events = w.db
      .prepare<[], { uid: string }>("SELECT uid FROM entities WHERE type_key = 'event' AND deleted = 0")
      .all()
      .map((e) => e.uid);
    await dueIndex(w).drain();
    expect(events.map((e) => q.detail(e).reasons)).toEqual(events.map(() => []));
    await runEventTitlesUndated(w);
    await dueIndex(w).drain();
    expect(events.map((e) => q.detail(e).reasons)).toEqual(events.map(() => []));
  });

  it('FB-144 runs once when the bridge attaches the wiki, after start, and logs its one line', async () => {
    const { w, r } = stored();
    const logged: { o: object; m: string }[] = [];
    const rt = createWikiRuntime({
      mode: 'primary',
      log: { info: (o, m) => logged.push({ o, m }), warn: (o, m) => logged.push({ o, m }) },
    });
    rt.attach(w);
    for (let i = 0; i < 50 && !logged.some((l) => /event-titles-undated/u.test(l.m)); i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    const line = logged.find((l) => /event-titles-undated/u.test(l.m))!;
    expect(line.m).toMatch(/4 event\(s\) examined, 3 title\(s\) undated, 3 former title\(s\) made aliases/u);
    expect(line.o).toMatchObject({ upgrade: 'event-titles-undated', titlesUndated: 3 });
    expect(brief(w, r.$one!)).toEqual([{ property: 'name', text: 'Battle of Kestrel Ford', dated: false }]);
    rt.attach(null);
  });
});
