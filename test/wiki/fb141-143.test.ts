/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool JSON */
/**
 * Brief #268: three small fixes.
 *
 * - FB-141: a draft's new entity is found by its name (`[[Zephandrel]]`, a name's entity, a fact's `{entity}`), as by its
 *   `$ref`; an existing uid or address still wins; a name the wiki and the draft share, or two of the draft's, is
 *   refused as ambiguous.
 * - FB-142: “every year”, “every year in Azah”, “every month” and “every week” say a recurring date whose day is not
 *   known: kept, written back in the same words, never placed on a day.
 * - FB-143: the overlap warning names two dates in the calendar's words, never their stored JSON.
 */
import { describe, expect, it } from 'vitest';
import { overlapFindings } from '../../src/wiki/checks/overlaps.js';
import { occurrences, readRecurring, recurringWords } from '../../src/wiki/recurring.js';
import { readDate } from '../../src/wiki/reader.js';
import { typesGuide } from '../../src/wiki/schema-guide.js';
import { timelineView } from '../../src/wiki/timeline.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { WIKI_GUIDE } from '../../src/mcp/tools/wiki-write.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { typeCall } from './w4g2-helpers.js';
import { AGENT, call, calendarToolOf, OWNER, toolsOf } from './w5a-tools.js';

describe('FB-141', () => {
  async function draft() {
    const w = importTypedWiki();
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$q', type: 'place', name: 'Qadir' },
      { op: 'create_document', ref: '$d', entity: '$q', name: 'Overview' },
      { op: 'create_entity', ref: '$o', type: 'place', name: 'Old Port' },
    ]).refs as Record<string, string>;
    const tools = toolsOf(w);
    const opened = await call(tools, 'wiki_revision', { action: 'open', summary: 'New cities' });
    expect(opened.isError, opened.text).toBe(false);
    const revision = opened.body.revision as string;
    const made = await call(tools, 'wiki_revision', {
      action: 'add',
      revision,
      operations: [{ op: 'create_entity', ref: '$city', type: 'place', name: 'Zephandrel' }],
    });
    expect(made.isError, made.text).toBe(false);
    return { w, tools, revision, doc: r.$d!, qadir: r.$q!, oldPort: r.$o! };
  }

  it('FB-141 a new entity is linked by its name later in the same draft', async () => {
    const { w, tools, revision, doc, qadir } = await draft();
    const linked = await call(tools, 'wiki_revision', {
      action: 'add',
      revision,
      markdown: [
        {
          document: doc,
          markdown: 'Caravans reach [[Zephandrel]] by spring, and [[zephandrel|the new city]] trades.',
        },
      ],
    });
    expect(linked.isError, linked.text).toBe(false);
    // The same for a fact's {entity} value and a name's entity, in the same draft.
    const fact = await call(tools, 'wiki_set_facts', {
      entity: qadir,
      revision,
      facts: [{ property: 'contained_in', value: { entity: 'Zephandrel' } }],
    });
    expect(fact.isError, fact.text).toBe(false);
    const ops = JSON.parse(w.revisions.revision(revision).ops) as { op: string; value?: unknown }[];
    expect(ops.find((o) => o.op === 'set_fact')!.value).toEqual({ entity: '$city' });
    const names = await call(tools, 'wiki_edit', {
      document: doc,
      revision,
      markdown: 'Pilgrims call it Zephandrel.',
      names: [{ name: 'Zephandrel', entity: 'Zephandrel' }],
    });
    expect(names.isError, names.text).toBe(false);
    const ops2 = JSON.parse(w.revisions.revision(revision).ops) as { op: string; entity?: string }[];
    expect(ops2.find((o) => o.op === 'resolve_name')!.entity).toBe('$city');

    const applied = await call(tools, 'wiki_revision', { action: 'apply', revision });
    expect(applied.isError, applied.text).toBe(false);
    const city = w.resolveMention(WIKI, 'Zephandrel');
    const mentions = JSON.stringify(w.document(doc).blocks);
    expect(mentions).toContain(`"entity":"${city}"`);
    expect(mentions).not.toContain('$city');
  });

  it('FB-141 a name the wiki and the draft share, or two of the draft’s, is refused naming each', async () => {
    const { w, tools, revision, doc, oldPort } = await draft();
    const twin = await call(tools, 'wiki_revision', {
      action: 'add',
      revision,
      operations: [
        { op: 'create_entity', ref: '$port', type: 'place', name: 'Old Port', distinct: true },
        { op: 'create_entity', ref: '$z2', type: 'place', name: 'ZEPHANDREL', distinct: true },
      ],
    });
    expect(twin.isError, twin.text).toBe(false);
    const shared = await call(tools, 'wiki_revision', {
      action: 'add',
      revision,
      markdown: [{ document: doc, markdown: 'Ships leave [[Old Port]].' }],
    });
    expect(shared.isError).toBe(true);
    expect(shared.text).toMatch(/“Old Port” names 2 entities/);
    expect(shared.text).toContain(`Old Port (${oldPort})`);
    expect(shared.text).toContain('Old Port ($port, made in this draft)');
    const two = await call(tools, 'wiki_revision', {
      action: 'add',
      revision,
      markdown: [{ document: doc, markdown: 'Ships reach [[Zephandrel]].' }],
    });
    expect(two.isError).toBe(true);
    expect(two.text).toMatch(/\$city, made in this draft.*\$z2, made in this draft/);
    // A fact's {entity} value is refused the same way.
    const fact = await call(tools, 'wiki_set_facts', {
      entity: w.resolveMention(WIKI, 'Qadir'),
      revision,
      facts: [{ property: 'contained_in', value: { entity: 'Old Port' } }],
    });
    expect(fact.isError).toBe(true);
    expect(fact.text).toMatch(/“Old Port” names 2 entities/);
    // Nothing matches: the message says where it looked.
    const none = await call(tools, 'wiki_revision', {
      action: 'add',
      revision,
      markdown: [{ document: doc, markdown: 'Ships reach [[Nowhere Harbour]].' }],
    });
    expect(none.isError).toBe(true);
    expect(none.text).toMatch(/No entity is or was called “Nowhere Harbour” in the wiki or in this draft/);
  });

  it('FB-141 an existing entity’s uid or address still wins over a draft’s name', async () => {
    const { w, tools, revision, doc, oldPort } = await draft();
    const slug = w.store.entity(oldPort).slug;
    const odd = await call(tools, 'wiki_revision', {
      action: 'add',
      revision,
      operations: [{ op: 'create_entity', ref: '$slugged', type: 'place', name: slug, distinct: true }],
    });
    expect(odd.isError, odd.text).toBe(false);
    for (const target of [slug, oldPort]) {
      expect(w.resolveInDraft(WIKI, target, new Map([['$slugged', slug]]))).toBe(oldPort);
      const ok = await call(tools, 'wiki_revision', {
        action: 'add',
        revision,
        markdown: [{ document: doc, markdown: `Ships leave [[${target}|the port]].` }],
      });
      expect(ok.isError, ok.text).toBe(false);
    }
  });
});

describe('FB-142', () => {
  it('FB-142 a yearly, monthly or weekly date with no day is kept, written back and never placed on a day', async () => {
    const w = importTypedWiki();
    const cal = w.calendar(WIKI);
    const azah = cal.definition.months.find((m) => m.name === 'Azah')!.id;
    for (const [input, words, spec] of [
      ['every year', 'every year', { every: 'year' }],
      ['yearly', 'every year', { every: 'year' }],
      ['annually', 'every year', { every: 'year' }],
      ['every year in Azah', 'every year in Azah', { every: 'year', month: azah }],
      ['every month', 'every month', { every: 'month' }],
      ['monthly', 'every month', { every: 'month' }],
      ['every week', 'every week', { every: 'week' }],
      [
        'weekly, 08:00–20:00',
        'every week, 08:00–20:00',
        { every: 'week', at: { hour: 8, minute: 0 }, until: { hour: 20, minute: 0 } },
      ],
      [
        'every year in Azah, 14:30',
        'every year in Azah, 14:30',
        { every: 'year', month: azah, at: { hour: 14, minute: 30 } },
      ],
    ] as const) {
      const read = readRecurring(cal, input);
      expect(read, input).toEqual(spec);
      expect(recurringWords(cal, read)).toBe(words);
      expect(readRecurring(cal, words)).toEqual(read);
      const lo = cal.yearRange(cal.calendar.parser.parse('3A 91').kcy.start).lo;
      expect(occurrences(cal, read, lo, lo + cal.perDay * 2000), input).toBeNull();
    }
    // Still refused: a day without its month for a year, a month or weekday the calendar lacks, a month for a week.
    for (const bad of [
      'every year on the 3rd',
      'every year in Smarch',
      'every week on Sunday',
      'every month in Azah',
    ])
      expect(() => readRecurring(cal, bad), bad).toThrow(/Not a recurring date/);
    for (const bad of [
      { every: 'year', day: 3 },
      { every: 'month', day: 99 },
      { every: 'week', weekday: 8 },
    ])
      expect(() => readRecurring(cal, recurringWords(cal, bad as never)), JSON.stringify(bad)).toThrow();
    expect(() => readRecurring(cal, 'every fortnight')).toThrow(
      /when the day is not known, “every year”, “every year in <month>”, “every month” or “every week”/,
    );

    // Stored on a fact, read back in its words; the timeline shows the words, with no ticks.
    const added = await typeCall(w, {
      change: {
        op: 'add_field',
        type: 'event',
        field: { key: 'observed', label: 'Observed', value: 'recurring', about: 'When it comes round.' },
      },
    });
    expect(added.isError).toBe(false);
    const f = (
      w.edit(WIKI, OWNER, [{ op: 'create_entity', ref: '$f', type: 'event', name: 'Intake' }]).refs as Record<
        string,
        string
      >
    ).$f!;
    const tools = toolsOf(w);
    tools.set('calendar_date', calendarToolOf(w));
    const dated = await call(tools, 'calendar_date', { date: 'every year in Azah' });
    expect(dated.body).toMatchObject({ form: 'recurring', text: 'every year in Azah' });
    const r = w.edit(WIKI, AGENT, [
      {
        op: 'set_fact',
        ref: '$x',
        subject: f,
        property: 'observed',
        value: { recurring: 'every week' } as never,
        start: cleanTextDate(cal, '3A 91')!,
      },
    ]);
    expect(w.factView(w.store.fact((r.refs as Record<string, string>).$x!)).value).toEqual({
      text: 'every week',
      recurring: { every: 'week' },
    });
    const lane = timelineView(w, WIKI, {
      lanes: [{ kind: 'entity', entity: f }],
      asOf: readDate(w, WIKI, '5A 931'),
      saved: { legacy: true, lanes: [{ kind: 'entity', entity: f }] },
    }).lanes[0]!;
    const shown = lane.rows.flatMap((x) => x.marks).find((m) => m.label === 'Observed: every week');
    expect(shown?.shape, JSON.stringify(lane.rows)).toMatchObject({
      kind: 'recurring',
      words: 'every week',
      ticks: null,
    });

    // The guide and the field's hint list the new forms.
    expect(WIKI_GUIDE.time).toMatch(/“every year”, “every year in Azah”, “every month”, “every week”/);
    expect(WIKI_GUIDE.time!.length).toBeLessThan(1600);
    const observed = typesGuide(w.store, w.wiki(WIKI).id)
      .find((t) => t.type === 'event')!
      .fields.find((x) => x.field === 'observed')!;
    expect(JSON.stringify(observed)).toMatch(
      /every year in Azah, every month or every week when the day is not known/,
    );
  });
});

describe('FB-143', () => {
  it('FB-143 an overlap between two dates names them in the calendar’s words', async () => {
    const w = importTypedWiki();
    const cal = w.calendar(WIKI);
    const d = (text: string) => cleanTextDate(cal, text)!;
    // TOOL-2: an event's own date is never two (a second is refused), so a one-at-a-time date field of its own.
    const added = await typeCall(w, {
      change: {
        op: 'add_field',
        type: 'event',
        field: {
          key: 'proclaimed',
          label: 'Proclaimed',
          value: 'date',
          single: true,
          about: 'When it was proclaimed.',
        },
      },
    });
    expect(added.isError, added.text).toBe(false);
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$e', type: 'event', name: 'The Siege of Qadir' },
      {
        op: 'set_fact',
        ref: '$a',
        subject: '$e',
        property: 'proclaimed',
        value: { date: d('Jehet 24th, 4A 435') },
      },
    ]).refs as Record<string, string>;
    const second = w.edit(WIKI, AGENT, [
      {
        op: 'set_fact',
        ref: '$b',
        subject: r.$e!,
        property: 'proclaimed',
        value: { date: d('Jehet 26th, 4A 435') },
      },
    ]);
    const all = JSON.stringify(second);
    const finding = w.db
      .prepare<[], { text: string }>("SELECT text FROM findings WHERE kind = 'overlap' AND state = 'open'")
      .get();
    expect(finding, all).toBeDefined();
    for (const text of [finding!.text, all]) {
      expect(text).not.toMatch(/\{\\?"kind\\?"/);
    }
    expect(finding!.text).toContain('(Jehet 24th, 4A 435)');
    expect(finding!.text).toContain('(Jehet 26th, 4A 435)');

    // An open finding with the old wording is reworded when it is next examined.
    const id = w.db.prepare<[], { id: number }>("SELECT id FROM findings WHERE kind = 'overlap'").get()!.id;
    w.db.prepare('UPDATE findings SET text = ? WHERE id = ?').run('fact … ({"kind":"exact"}) …', id);
    const facts = [r.$a!, (second.refs as Record<string, string>).$b!].map((u) => w.store.fact(u).id);
    const again = overlapFindings(w.store, w.wiki(WIKI).id, facts).found;
    expect(again[0]!.text).toContain('(Jehet 24th, 4A 435)');
    w.edit(WIKI, AGENT, [
      {
        op: 'set_fact',
        fact: (second.refs as Record<string, string>).$b!,
        note: 'a second account',
      },
    ]);
    expect(
      w.db.prepare<[number], { text: string }>('SELECT text FROM findings WHERE id = ?').get(id)!.text,
    ).toContain('(Jehet 24th, 4A 435)');
  });

  it('FB-143 an overlap between two recurring dates names them in words too', async () => {
    const w = importTypedWiki();
    const added = await typeCall(w, {
      change: {
        op: 'add_field',
        type: 'event',
        field: {
          key: 'observed',
          label: 'Observed',
          value: 'recurring',
          single: true,
          about: 'When it comes round.',
        },
      },
    });
    expect(added.isError, added.text).toBe(false);
    w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$f', type: 'event', name: 'Feast of Azah' },
      {
        op: 'set_fact',
        subject: '$f',
        property: 'observed',
        value: { recurring: 'every year on Azah 16th' } as never,
      },
      {
        op: 'set_fact',
        subject: '$f',
        property: 'observed',
        value: { recurring: 'every year in Azah' } as never,
      },
    ]);
    const finding = w.db
      .prepare<[], { text: string }>("SELECT text FROM findings WHERE kind = 'overlap' AND state = 'open'")
      .get();
    expect(finding).toBeDefined();
    expect(finding!.text).toContain('(every year on Azah 16th)');
    expect(finding!.text).toContain('(every year in Azah)');
  });
});
