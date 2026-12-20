/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call -- tool JSON */
/**
 * W5a.1 part 0 (ADR 0133): the small fixes and the wiki feedback export's clear faults.
 *
 * - FB-001: a retrospective name is listed as retrospective with its in-use date, never “formerly” (wiki_entity, the
 *   reader's search, wiki_search).
 * - The revert's later work is found by the order revisions were applied, not by revision id.
 * - FB-002: a sentence about a name being taken, or a summary of several dates, is not a clear name-at-a-date claim.
 * - FB-005: “Menkheti” agrees with a stored “Ancient Menkheti”; “ancient Draconic” is never compared.
 * - FB-004: wiki_impact of an entity mentioned in a wiki-level document.
 * - FB-006 (its clear part): calendar_date reads the wiki's “between A and B”.
 * - FB-008: wiki_search lists the entities of a type, paged.
 * - FB-014: a mention may name an entity the draft creates by its `$ref`.
 */
import { describe, expect, it, vi } from 'vitest';
import { calendarDateAnswer } from '../../src/mcp/tools/calendar-date.js';
import { checkProse } from '../../src/wiki/checks/live.js';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { search } from '../../src/wiki/reader.js';
import { EVENT_CATEGORIES, PROSE_FEEDBACK_RULE, runUpgrades } from '../../src/wiki/upgrades.js';
import { day, freshWiki, importTypedWiki, WIKI } from './helpers.js';
import { AGENT, call, IMPORT, OWNER, toolsOf } from './w5a-tools.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });

describe('FB-001: a retrospective name is retrospective, never “formerly”', () => {
  function world() {
    const w = importTypedWiki();
    const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
    const r = w.edit(WIKI, IMPORT, [
      {
        op: 'create_entity',
        ref: '$m',
        type: 'character',
        name: 'Mehrana al-Khalid',
        firstLife: '$m1',
        nameStart: d('4A 200'),
      },
      {
        op: 'rename_entity',
        entity: '$m1',
        name: 'Mehrana I al-Khalid',
        start: d('Isar 1st, 4A 600'),
        retrospective: true,
      },
    ]).refs as Record<string, string>;
    return { w, r };
  }

  it('wiki_entity lists it with its in-use date and no “formerly”', async () => {
    const { w, r } = world();
    const e = await call(toolsOf(w), 'wiki_entity', { entity: r.$m1, asOf: '5A 931' });
    expect(e.isError, e.text).toBe(false);
    const name = (e.body.names as Record<string, unknown>[]).find((n) => n.name === 'Mehrana I al-Khalid')!;
    expect(name).toMatchObject({ retrospective: true, inUseFrom: expect.stringMatching(/4A 600/) });
    expect(name.formerly).toBeUndefined();
    expect(e.text).not.toMatch(/formerly “?Mehrana I al-Khalid/);
  });

  it('the reader’s search and wiki_search say “later known as”, with the date', async () => {
    const { w, r } = world();
    const hit = search(w, WIKI, 'Mehrana I al-Khalid').names.find((n) => n.uid === r.$m1);
    expect(hit).toMatchObject({
      retrospective: true,
      formerly: false,
      since: expect.stringMatching(/4A 600/),
    });
    const s = await call(toolsOf(w), 'wiki_search', { text: 'Mehrana I al-Khalid' });
    const fact = (s.body.facts as Record<string, unknown>[]).find((f) => f.value === 'Mehrana I al-Khalid');
    expect(fact).toMatchObject({ retrospective: true });
    expect(fact?.formerly).toBeUndefined();
  });
});

describe('the revert compares by the order revisions were applied', () => {
  it('a draft opened before the reverted revision and applied after it is later work', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, OWNER, [{ op: 'create_entity', ref: '$e', type: 'place', name: 'Qadir' }])
      .refs as Record<string, string>;
    // The draft is opened first (a lower revision id) …
    const draft = w.openRevision(WIKI, AGENT);
    // … the target creates a document after it …
    const target = w.edit(WIKI, OWNER, [
      { op: 'create_document', ref: '$d', entity: r.$e!, name: 'Harbour' },
    ]);
    const doc = target.refs.$d!;
    // … and the draft, applied later, writes in that document.
    w.addOperations(draft, [{ op: 'insert_block', document: doc, content: p(t('Salt boats at dawn.')) }]);
    w.apply(draft);
    const revert = w.revert(WIKI, target.revision, OWNER);
    // The document is not removed from under the later block: the revert asks instead.
    expect(w.store.document(doc).deleted).toBe(0);
    expect(revert.revert?.questions?.length ?? 0).toBeGreaterThan(0);
  });
});

describe('FB-002 and FB-005: the prose check flags only clear claims', () => {
  function world() {
    const w = importTypedWiki();
    const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
    const r = w.edit(WIKI, IMPORT, [
      {
        op: 'create_entity',
        ref: '$b',
        type: 'character',
        name: 'Alvina Keating',
        firstLife: '$b1',
        nameStart: d('3A 40'),
      },
      { op: 'rename_entity', entity: '$b', name: 'Bailu', start: d('Pahan 21st, 3A 67') },
      { op: 'set_fact', subject: '$b1', property: 'born', value: { date: d('3A 40') } },
      { op: 'set_fact', subject: '$b1', property: 'culture', value: { text: 'Ancient Menkheti' } },
      { op: 'create_entity', ref: '$c', type: 'character', name: 'Corvane', firstLife: '$c1' },
      { op: 'set_fact', subject: '$c1', property: 'culture', value: { text: 'Canthan' } },
      { op: 'create_entity', ref: '$x', type: 'character', name: 'Xerath', firstLife: '$x1' },
      { op: 'set_fact', subject: '$x1', property: 'culture', value: { text: 'Draconic' } },
      { op: 'create_document', ref: '$doc', entity: '$b', name: 'Biography' },
    ]).refs as Record<string, string>;
    const check = (...content: Inline[]) => {
      const blk = w.edit(WIKI, IMPORT, [
        { op: 'insert_block', ref: '$y', document: r.$doc!, content: p(...content) },
      ]).refs.$y!;
      return checkProse(w.store, w.wiki(WIKI).id, [w.store.block(blk).id]).found.map((f) => f.text);
    };
    return { w, r, check };
  }

  it('a name being taken, a birth and a summary of several dates are not flagged (FB-002)', () => {
    const { r, check } = world();
    expect(check(t('On Pahan 21st, 3A 67, '), m(r.$b!, 'Bailu'), t(' became her name.'))).toEqual([]);
    expect(check(m(r.$b!, 'Bailu'), t(' was born in 3A 40.'))).toEqual([]);
    expect(check(t('In 3A 50 '), m(r.$b!, 'Bailu'), t(' adopted the name in secret.'))).toEqual([]);
    expect(
      check(
        t('Between 3A 50 and 3A 60 '),
        m(r.$b!, 'Bailu'),
        t(' crossed the salt flats, and in 3A 62 returned.'),
      ),
    ).toEqual([]);
  });

  it('a clear claim of a name not held then is still found', () => {
    const { r, check } = world();
    expect(check(t('In 3A 50 she was named '), m(r.$b!, 'Bailu'), t('.'))).toEqual([
      expect.stringMatching(/says Bailu was called “Bailu” in 3A 50, a name not held then/),
    ]);
  });

  it('“Menkheti” agrees with a stored “Ancient Menkheti” (FB-005)', () => {
    const { r, check } = world();
    expect(check(m(r.$b!, 'Bailu'), t(' was Menkheti.'))).toEqual([]);
  });

  it('“ancient Draconic” is another form of a culture, never compared (FB-005)', () => {
    const { r, check } = world();
    expect(check(m(r.$c!, 'Corvane'), t(' was ancient Draconic.'))).toEqual([]);
    // The plain claim is still compared.
    expect(check(m(r.$c!, 'Corvane'), t(' was Draconic.'))).toEqual([
      expect.stringMatching(/calls Corvane Draconic, but Corvane’s naming culture is Canthan/),
    ]);
  });

  it('the pass at start resolves the open findings the rule no longer finds, once', () => {
    const { w, r } = world();
    // As the old check left them: an open finding on a sentence about a name being taken.
    const blk = w.edit(WIKI, IMPORT, [
      {
        op: 'insert_block',
        ref: '$z',
        document: r.$doc!,
        content: p(t('On Pahan 21st, 3A 67, '), m(r.$b!, 'Bailu'), t(' became her name.')),
      },
    ]).refs.$z!;
    const b = w.store.block(blk);
    w.db
      .prepare(
        `INSERT INTO findings (uid, wiki_id, kind, key, entity_id, item_kind, item_id, text, details, state, created_at)
         VALUES ('fd_w5aold', ?, 'prose', ?, ?, 'block', ?, 'old', '{}', 'open', 1)`,
      )
      .run(
        w.wiki(WIKI).id,
        `prose:${b.uid}:${r.$b}:name:bailu:Pahan 21st, 3A 67`,
        w.store.entity(r.$b!).id,
        b.id,
      );
    const [report] = runUpgrades(w, [PROSE_FEEDBACK_RULE]);
    expect(report).toMatchObject({ name: 'w5a-prose-feedback-rule' });
    expect(
      w.db
        .prepare<[], { state: string }>("SELECT state FROM findings WHERE kind = 'prose' AND text = 'old'")
        .get()?.state,
    ).toBe('resolved');
    expect(runUpgrades(w, [PROSE_FEEDBACK_RULE])).toEqual([]);
  });
});

describe('FB-004: wiki_impact of an entity mentioned in a wiki-level document', () => {
  it('lists the mention under the document, without “No entity null”', async () => {
    const w = freshWiki();
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Khalid' },
      { op: 'create_document', ref: '$g', kind: 'guide', name: 'Court Etiquette' },
      { op: 'insert_block', document: '$g', content: p(t('Bow to '), m('$m', 'Mehrana'), t('.')) },
    ]).refs as Record<string, string>;
    const i = await call(toolsOf(w), 'wiki_impact', { item: r.$m });
    expect(i.isError, i.text).toBe(false);
    expect(i.text).not.toMatch(/No entity null/);
    expect(i.text).toMatch(/Court Etiquette/);
  });
});

describe('FB-006: calendar_date reads “between A and B”', () => {
  it('FB-037: a bounded moment with days at both ends, across years', () => {
    const p = calendarDateAnswer(freshWiki(), WIKI, {
      date: 'between Zahras 3rd, 4A 431 and Jehet 18th, 4A 433',
    });
    expect(p).toMatchObject({ bounded: true, shape: 'date-range' });
    expect(p.end).toBeGreaterThan(Number(p.start));
  });
});

describe('FB-008: wiki_search lists a type', () => {
  it('counts and pages only events without a current category', async () => {
    const w = importTypedWiki(3, { liveChecks: false });
    runUpgrades(w, [EVENT_CATEGORIES]);
    w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$a', type: 'event', name: 'Armistice' },
      { op: 'set_fact', subject: '$a', property: 'category', value: { enum: 'Military' } },
      { op: 'create_entity', type: 'event', name: 'Treaty' },
      { op: 'create_entity', type: 'event', name: 'Coronation' },
    ]);
    const tools = toolsOf(w);
    const query = { type: 'event', missing: 'category', limit: 1 };
    const one = await call(tools, 'wiki_search', query);
    expect(one.isError, one.text).toBe(false);
    expect(one.body).toMatchObject({ total: 2, entities: [{ name: 'Coronation' }] });
    expect(one.body.next).toBe(one.body.entities[0].uid);
    const two = await call(tools, 'wiki_search', { ...query, after: one.body.next });
    expect(two.body).toMatchObject({ total: 2, entities: [{ name: 'Treaty' }], next: null });
  });

  it('P-05 lists a character once if any life lacks a current culture', async () => {
    const w = freshWiki();
    const refs = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$p', type: 'character', name: 'Leyla', firstLife: '$first' },
      { op: 'set_fact', subject: '$first', property: 'culture', value: { text: 'Mehrani' } },
      { op: 'create_entity', type: 'incarnation', name: 'Leyla Reborn', person: '$p' },
      { op: 'create_entity', ref: '$last', type: 'incarnation', name: 'Leyla Returned', person: '$p' },
      {
        op: 'set_fact',
        subject: '$last',
        property: 'culture',
        value: { text: 'Mehrani' },
        end: day(5900, 'jan', 1),
      },
      { op: 'create_entity', type: 'character', name: 'Qasim', firstLife: '$q' },
      { op: 'set_fact', subject: '$q', property: 'culture', value: { text: 'Mehrani' } },
    ]).refs;
    const result = await call(toolsOf(w), 'wiki_search', { type: 'character', missing: 'culture' });
    expect(result.body).toMatchObject({ total: 1, entities: [{ uid: refs.$p }] });
    expect(result.body.entities[0].gaps).toBeUndefined();
    const shown = await call(toolsOf(w), 'wiki_search', {
      type: 'character',
      missing: 'culture',
      showGaps: true,
    });
    expect(shown.body.gapTest).toContain('no unretracted entry without an end date');
    expect(shown.body.entities[0].gaps).toMatchObject([
      { ordinal: 2, name: 'Leyla Reborn' },
      { ordinal: 3, uid: refs.$last },
    ]);
    expect(w.listOfType(WIKI, 'incarnation', { missing: 'culture' }).total).toBe(2);
  });

  it('names the available fields and refuses missing in a text search', async () => {
    const tools = toolsOf(freshWiki());
    const bad = await call(tools, 'wiki_search', { type: 'event', missing: 'culture' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/culture.*event.*name.*main_portrait.*date.*participant.*place/);
    expect((await call(tools, 'wiki_search', { text: 'ford', missing: 'category' })).isError).toBe(true);
  });

  it('every entity of the type, by name, paged', async () => {
    const w = freshWiki();
    w.edit(
      WIKI,
      OWNER,
      ['Qadir', 'Amberlea', 'Mirefall'].map((name) => ({ op: 'create_entity', type: 'place', name })),
    );
    const tools = toolsOf(w);
    const one = await call(tools, 'wiki_search', { type: 'place', limit: 2 });
    expect(one.isError, one.text).toBe(false);
    expect(one.body.entities.map((e: { name: string }) => e.name)).toEqual(['Amberlea', 'Mirefall']);
    expect(one.body.total).toBe(3);
    const two = await call(tools, 'wiki_search', { type: 'place', limit: 2, after: one.body.next });
    expect(two.body.entities.map((e: { name: string }) => e.name)).toEqual(['Qadir']);
    expect(two.body.next).toBeNull();
    expect((await call(tools, 'wiki_search', { type: 'starship' })).isError).toBe(true);
  });
});

describe('FB-014: a `$ref` inside a mention', () => {
  it('names an entity the draft creates; a ref it does not create is refused in words', async () => {
    const w = freshWiki();
    const doc = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$q', type: 'place', name: 'Qadir' },
      { op: 'create_document', ref: '$d', entity: '$q', name: 'Overview' },
    ]).refs.$d!;
    const tools = toolsOf(w);
    const opened = await call(tools, 'wiki_revision', { action: 'open', summary: 'A harbour' });
    expect(opened.isError, opened.text).toBe(false);
    const revision = opened.body.revision as string;
    const added = await call(tools, 'wiki_revision', {
      action: 'add',
      revision,
      operations: [{ op: 'create_entity', ref: '$h', type: 'place', name: 'Salt Harbour' }],
      markdown: [{ document: doc, markdown: 'Boats leave for [[$h|the harbour]].' }],
    });
    expect(added.isError, added.text).toBe(false);
    const wrong = await call(tools, 'wiki_revision', {
      action: 'add',
      revision,
      markdown: [{ document: doc, markdown: 'Boats leave for [[$nowhere|the harbour]].' }],
    });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toMatch(/\$nowhere is not an entity this draft creates/);
  });
});

describe('the second export (FB-015 to FB-023)', () => {
  it('FB-015: wiki_rename takes a change known only to fall between two dates', async () => {
    const w = importTypedWiki();
    const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
    const e = w.edit(WIKI, OWNER, [
      {
        op: 'create_entity',
        ref: '$f',
        type: 'polity',
        name: 'Erzherzogtum Falkenau',
        nameStart: d('4A 100'),
      },
    ]).refs.$f!;
    const tools = toolsOf(w);
    const r = await call(tools, 'wiki_rename', {
      entity: e,
      name: 'Erzherzogtum Falkenau-Varadyn',
      from: 'between 4A 157 and 4A 207',
    });
    expect(r.isError, r.text).toBe(false);
    const at = async (date: string): Promise<{ nameAsOf: string }> =>
      (await call(tools, 'wiki_entity', { entity: e, asOf: date })).body as { nameAsOf: string };
    expect((await at('4A 150')).nameAsOf).toBe('Erzherzogtum Falkenau');
    expect((await at('4A 300')).nameAsOf).toBe('Erzherzogtum Falkenau-Varadyn');
  });

  it('FB-023: a lifecycle stage written as a field says how to record it', async () => {
    const w = freshWiki();
    const e = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$p', type: 'polity', name: 'Sultanate of Menkhet' },
    ]).refs.$p!;
    const r = await call(toolsOf(w), 'wiki_set_facts', {
      entity: e,
      facts: [{ property: 'founded', value: 'today' }],
    });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/lifecycle stage of the type “polity”, not a field: record it as an event/);
    expect(r.text).toMatch(/role “founded”/);
  });

  it('FB-018: raw set_fact takes text, numbers and dates in words', async () => {
    const w = importTypedWiki();
    const tools = toolsOf(w);
    const opened = await call(tools, 'wiki_revision', { action: 'open', summary: 'A diagnosis' });
    const revision = opened.body.revision as string;
    const added = await call(tools, 'wiki_revision', {
      action: 'add',
      revision,
      operations: [
        { op: 'create_entity', ref: '$d', type: 'event', name: 'The diagnosis' },
        { op: 'set_fact', subject: '$d', property: 'date', value: { date: 'Jehet 3rd, 3A 91' } },
        { op: 'set_fact', subject: '$d', property: 'alias', value: 'The finding', start: '3A 91' },
      ],
    });
    expect(added.isError, added.text).toBe(false);
    const bad = await call(tools, 'wiki_revision', {
      action: 'add',
      revision,
      operations: [{ op: 'set_fact', subject: '$d', property: 'date', value: { when: 'soon' } }],
    });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/a value is \{text:.*\{date:/);
  });

  it('FB-022: a finished workstream is closed with a hand-off, takes no new work, and reopens on purpose', async () => {
    const w = freshWiki();
    const tools = toolsOf(w);
    const ws = (await call(tools, 'wiki_workstream', { action: 'open', title: 'Navy links' })).body
      .workstream as string;
    const closed = await call(tools, 'wiki_workstream', {
      action: 'close',
      workstream: ws,
      summary: 'Linked the navy; vehicles wait for a type.',
    });
    expect(closed.isError, closed.text).toBe(false);
    expect(closed.body).toMatchObject({ state: 'closed' });
    expect(closed.body.summary).toBe('Linked the navy; vehicles wait for a type.');
    expect(closed.body.decisions).toBeUndefined();
    const refused = await call(tools, 'wiki_revision', { action: 'open', workstream: ws });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/is closed: reopen it/);
    const again = await call(tools, 'wiki_workstream', { action: 'reopen', workstream: ws });
    expect(again.body).toMatchObject({ state: 'active' });
    expect((await call(tools, 'wiki_revision', { action: 'open', workstream: ws })).isError).toBe(false);
  });
});

describe('FB-039: an end known only to come before a date', () => {
  it('is read as an end between the start and that date: possibly true within, false after', async () => {
    const w = freshWiki();
    const r = w.edit(WIKI, OWNER, [
      { op: 'create_entity', ref: '$s', type: 'character', name: 'Shirin-Banu II' },
    ]).refs as Record<string, string>;
    const life = w.db
      .prepare<[number], { uid: string }>('SELECT uid FROM entities WHERE person_id = ?')
      .get(w.store.entity(r.$s!).id)!.uid;
    const tools = toolsOf(w);
    const set = await call(tools, 'wiki_set_facts', {
      entity: life,
      facts: [{ property: 'title', value: 'Basilissa', start: '4A 168', end: 'before 4A 303' }],
    });
    expect(set.isError, set.text).toBe(false);
    const title = async (date: string): Promise<{ truth: string } | undefined> => {
      const facts = (await call(tools, 'wiki_as_of', { entity: life, date })).body.facts as {
        property: string;
        truth: string;
      }[];
      return facts.find((f) => f.property === 'title');
    };
    expect((await title('4A 250'))?.truth).toBe('possibly');
    expect(await title('4A 310')).toBeUndefined();
    const refused = await call(tools, 'wiki_set_facts', {
      entity: life,
      facts: [{ property: 'title', value: 'Regent', end: 'before 4A 303' }],
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/needs the start/);
  });
});

it('E-03 / P-04 continues after a newly dated event and breaks ties by uid', () => {
  const w = freshWiki();
  w.edit(
    WIKI,
    OWNER,
    ['aaa', 'aab', 'aac', 'aad'].map((name) => ({ op: 'create_entity', type: 'event', name })),
  );
  const opts = { missing: 'date', limit: 2 };
  const first = w.listOfType(WIKI, 'event', opts);
  w.edit(WIKI, OWNER, [
    { op: 'set_fact', subject: first.next!, property: 'date', value: { date: day(5900, 'jan', 1) } },
  ]);
  for (const cursor of [{ after: first.next! }, { continuation: first.continuation! }]) {
    expect(w.listOfType(WIKI, 'event', { ...opts, ...cursor })).toMatchObject({
      total: 3,
      entities: [{ name: 'aac' }, { name: 'aad' }],
    });
  }
  expect(() => w.listOfType(WIKI, 'event', { after: 'gone' })).toThrow(/Restart/);
  expect(() => w.listOfType(WIKI, 'event', { continuation: first.continuation! })).toThrow(/Restart/);
  w.db.prepare("UPDATE entities SET display_name='AAA' WHERE type_key='event'").run();
  const a = w.listOfType(WIKI, 'event', { limit: 2 });
  const b = w.listOfType(WIKI, 'event', { limit: 2, after: a.next! });
  expect(new Set([...a.entities, ...b.entities].map((e) => e.uid)).size).toBe(4);
});
it('E-15 projects stubs only for the page and filters before counting', () => {
  const w = freshWiki();
  w.edit(WIKI, OWNER, [
    ...Array.from({ length: 65 }, (_, i) => ({
      op: 'create_entity',
      type: 'event',
      name: 'Event ' + i,
      ref: '$e' + i,
    })),
    { op: 'create_document', entity: '$e9', name: 'Story', ref: '$d' },
    { op: 'insert_block', document: '$d', content: p(t('A battle.')) },
  ]);
  const stub = vi.spyOn(w, 'isStub');
  expect(w.listOfType(WIKI, 'event').total).toBe(65);
  expect(stub).toHaveBeenCalledTimes(50);
  expect(w.listOfType(WIKI, 'event', { stubs: false, limit: 1 })).toMatchObject({
    total: 1,
    entities: [{ name: 'Event 9' }],
  });
  expect(stub).toHaveBeenCalledTimes(50);
});
