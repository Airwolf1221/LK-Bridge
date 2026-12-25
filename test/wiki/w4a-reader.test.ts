/* eslint-disable @typescript-eslint/no-unsafe-assignment -- expect's asymmetric matchers */
/**
 * W4a (ADR 0119): the reading view's data (src/wiki/reader.ts), on the reader world (reader-world.ts).
 *
 * - The date: read in the world's calendar, said back as understood, a clear message for one it cannot read.
 * - Addresses: by address, uid, a name it has had, a former address (“formerly X”); a merged uid lands on its target
 *   saying so; an ambiguous name lists its choices.
 * - The entity page as of a date: its name then, earlier names with dates, identity facts with their truth (a deduction
 *   marked, a mononym shown as such), lives with the one the date falls in first, a portrait, tabs, the sidebar.
 * - A stub; the generated tabs (relationships with phases, the lived timeline with precision, open questions, mentioned
 *   in); search (exact names first, formerly labelled, passages and facts, a type filter); browse with filters and
 *   hide-stubs; the geography tree.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  Ambiguous,
  browse,
  entityPage,
  geography,
  mentionsTab,
  questionsTab,
  readDate,
  relationshipsTab,
  resolve,
  search,
  timelineTab,
} from '../../src/wiki/reader.js';
import { WikiService } from '../../src/wiki/service.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { buildReaderWorld, type ReaderWorld } from './reader-world.js';

const W = 'arkona';
let svc: WikiService;
let x: ReaderWorld;

beforeAll(() => {
  let t = Date.UTC(2026, 11, 14);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(7), liveChecks: false });
  x = buildReaderWorld(svc, W);
});

const at = (text?: string) => readDate(svc, W, text);

describe('the date', () => {
  it('defaults to the world’s present and says back what it understood', () => {
    expect(at()).toMatchObject({ text: '5A 931', present: true, presentText: '5A 931' });
    expect(at('Isar 5A 910')).toMatchObject({ text: 'Isar 5A 910', present: false });
    expect(at('  5A 910 ').text).toBe('5A 910');
  });

  it('gives a clear message for a date it cannot read', () => {
    expect(() => at('the day after tomorrow')).toThrow(
      /^I can’t read “the day after tomorrow” as a date\. Try a year such as “5A 910”, a month such as “Isar 5A 910”, or a day such as “Isar 3rd, 5A 910”\./,
    );
  });
});

describe('addresses', () => {
  it('finds an entity by its address, its uid and a name it has had', () => {
    const m = svc.entity(W, x.mehrana);
    expect(resolve(svc, W, m.address)).toEqual({ uid: x.mehrana });
    expect(resolve(svc, W, x.mehrana)).toEqual({ uid: x.mehrana });
    expect(resolve(svc, W, 'Mehrana the Twice-Born')).toEqual({ uid: x.mehrana });
  });

  it('redirects a former name and a former address, saying “formerly”', () => {
    expect(resolve(svc, W, 'Mehrana al-Khalid')).toEqual({
      uid: x.mehrana,
      via: {
        kind: 'former',
        formerly: 'Mehrana al-Khalid',
        words: 'Mehrana the Twice-Born was formerly Mehrana al-Khalid.',
      },
    });
    const old = svc.entity(W, x.mehrana).formerAddresses;
    expect(old).toContain('mehrana-al-khalid');
    expect(resolve(svc, W, 'mehrana-al-khalid')).toMatchObject({
      uid: x.mehrana,
      via: { kind: 'former', formerly: 'Mehrana al-Khalid' },
    });
  });

  it('lands a merged uid on its target, saying what happened', () => {
    const r = resolve(svc, W, x.wastes);
    expect(r.uid).toBe(x.desert);
    expect(r.via).toMatchObject({ kind: 'merged', from: 'Salahad Wastes' });
    expect(r.via!.words).toMatch(/^Salahad Wastes \(e_\w+\) was merged into Salahad Desert by r_\w+/);
    // Its address leads there too.
    expect(resolve(svc, W, 'salahad-wastes').uid).toBe(x.desert);
  });

  it('lists the choices when a name means several, and says plainly when nothing has the name', () => {
    svc.edit(W, { author: 'owner' }, [{ op: 'create_entity', type: 'place', name: 'Twin Rock' }]);
    svc.edit(W, { author: 'owner' }, [
      { op: 'create_entity', type: 'polity', name: 'Twin Rock', distinct: true },
    ]);
    expect(() => resolve(svc, W, 'Twin Rock')).toThrow(Ambiguous);
    try {
      resolve(svc, W, 'Twin Rock');
    } catch (e) {
      expect((e as Ambiguous).choices.map((c) => c.type).sort()).toEqual(['place', 'polity']);
    }
    expect(() => resolve(svc, W, 'Nobody At All')).toThrow(/No entity is or was called “Nobody At All”/);
  });
});

describe('the entity page as of a date', () => {
  it('shows the name then, earlier names with their dates, the type, and the life the date falls in first', () => {
    const now = entityPage(svc, W, x.mehrana, at());
    expect(now.name).toEqual({ name: 'Mehrana the Twice-Born', truth: 'true' });
    expect(now.typeLabel).toBe('Character');
    expect(now.names.map((n) => [n.name, n.current])).toEqual([
      ['Mehrana al-Khalid', false],
      ['Mehrana the Twice-Born', true],
    ]);
    expect(now.names[0]!.end).toBe('5A 920');
    expect(now.lives.map((l) => [l.name, l.current])).toEqual([
      ['Mehrana', true],
      ['Mehrana al-Khalid', false],
    ]);

    const then = entityPage(svc, W, x.mehrana, at('5A 890'));
    expect(then.name.name).toBe('Mehrana al-Khalid');
    expect(then.lives[0]).toMatchObject({ name: 'Mehrana al-Khalid', current: true });
  });

  it('shows identity facts with their truth: a deduction marked, a mononym as such, nothing rounded', () => {
    const page = entityPage(svc, W, x.mehrana, at('5A 925'));
    const id = Object.fromEntries(page.identity.map((f) => [f.property, f]));
    expect(id.species).toMatchObject({ label: 'Race', value: 'Djinn', status: 'deduction', truth: 'true' });
    expect(id.surname).toMatchObject({
      label: 'Surname',
      value: 'no surname (mononym)',
      note: 'Known by one name (imported)',
    });
    expect(id.culture).toMatchObject({ label: 'Cultural belonging', value: 'Mehrani' });
    expect(id.born?.value).toBe('5A 906');
    // Order: given name, surname, race, culture, …, born, died.
    const order = page.identity.map((f) => f.property);
    expect(order.indexOf('surname')).toBeLessThan(order.indexOf('species'));
    expect(order.indexOf('species')).toBeLessThan(order.indexOf('born'));

    const first = entityPage(svc, W, x.mehrana, at('5A 890'));
    const f1 = Object.fromEntries(first.identity.map((f) => [f.property, f]));
    expect(f1.species).toMatchObject({ value: 'Human' });
    expect(f1.species?.status).toBeUndefined();
    expect(f1.surname?.value).toBe('al-Khalid');
    expect(f1.died?.value).toBe('5A 905');
  });

  it('shows memberships as of the date, what a place is within, links, tags, the portrait and the tabs', () => {
    expect(entityPage(svc, W, x.mehrana, at('5A 910')).sidebar.belongs).toEqual([]);
    const page = entityPage(svc, W, x.mehrana, at('5A 925'));
    expect(page.sidebar.belongs).toEqual([
      expect.objectContaining({ label: 'Member of', value: 'Kingdom of Ashar', start: '5A 912' }),
    ]);
    expect(page.sidebar.belongs[0]!.entity).toMatchObject({ uid: x.ashar, href: '/ui/w/kingdom-of-ashar' });
    expect(page.sidebar.tags).toEqual(['reincarnation']);
    expect(page.sidebar.links).toEqual([
      expect.objectContaining({ rel: 'Related', name: 'Kingdom of Ashar', direction: 'outgoing' }),
    ]);
    expect(page.portrait).toMatchObject({
      uid: x.portrait,
      src: expect.stringMatching(/^\/wiki-images\/5e\/5e\/(5e){32}\.webp$/),
    });
    expect(page.documents.map((d) => [d.name, d.slug, d.scope])).toEqual([
      ['Biography', 'biography', ['Both lives']],
      ['Personality', 'personality', ['Second life']],
    ]);
    // R2.2 (ADR 0152, part 7): only the generated tabs that hold something (no passage elsewhere mentions Mehrana).
    expect(page.generated.map((g) => g.label)).toEqual([
      'Gallery',
      'Relationships',
      'Lived timeline',
      'Unresolved',
    ]);
    expect(page.stub).toBe(false);

    const city = entityPage(svc, W, x.city, at());
    expect(city.sidebar.containedIn.map((c) => c.name)).toEqual(['Salahad Desert', 'Arka']);
  });

  it('marks a stub and fills its page from its facts and the passages that mention it', () => {
    const tarek = entityPage(svc, W, 'Tarek Voss', at());
    expect(tarek.stub).toBe(true);
    expect(tarek.documents).toEqual([]);
    expect(tarek.identity.map((f) => [f.label, f.value])).toEqual([['Race', 'Human']]);
    const m = mentionsTab(svc, W, x.tarek);
    expect(m.total).toBe(1);
    expect(m.mentions[0]).toMatchObject({
      block: x.mentionBlock,
      documentName: 'Biography',
      entityName: 'Mehrana the Twice-Born',
      words: ['Tarek'],
    });
    expect(m.mentions[0]!.href).toBe(`/ui/w/mehrana-the-twice-born/${x.biography}#${x.mentionBlock}`);
    expect(m.mentions[0]!.passage).toContain('to duel Tarek.');
  });
});

describe('the generated tabs', () => {
  it('relationships: participants and phases as of the date', () => {
    const early = relationshipsTab(svc, W, x.mehrana, at('5A 905'));
    expect(early.relationships).toHaveLength(1);
    const r = early.relationships[0]!;
    expect(r.name).toBe('Mehrana al-Khalid & Tarek Voss');
    expect(r.participants.map((p) => [p.name, p.role])).toEqual([
      ['Mehrana the Twice-Born', 'rival'],
      ['Tarek Voss', 'rival'],
    ]);
    expect(r.phases.map((p) => [p.phase, p.start, p.end])).toEqual([['Rivals', '5A 900', '5A 915']]);
    const late = relationshipsTab(svc, W, x.mehrana, at('5A 925')).relationships[0]!;
    expect(late.phases.map((p) => p.phase)).toEqual(['Allies']);
  });

  it('the lived timeline: every event of it or its lives, in calendar order, with its precision', () => {
    const tl = timelineTab(svc, W, x.mehrana);
    expect(tl.events.map((e) => [e.name, e.date, e.precision, e.role, e.life])).toEqual([
      ['Coronation of Ashar', '5A 890', 'year', 'witness', 'Mehrana al-Khalid'],
      ['Battle of Red Ford', 'Isar 5A 910', 'month', 'commander', 'Mehrana'],
    ]);
  });

  it('open questions, read only', () => {
    expect(questionsTab(svc, W, x.mehrana).questions).toEqual([
      { question: x.question, kind: 'open', text: 'Was Mehrana’s second life a djinn from birth?' },
    ]);
    expect(questionsTab(svc, W, x.tarek).questions).toEqual([]);
  });

  it('mentioned in: passages elsewhere, with the words written (a merged entity’s too)', () => {
    const d = mentionsTab(svc, W, x.desert);
    expect(d.mentions.map((m) => m.words)).toEqual([['Salahad Wastes']]);
    // Its own documents are not “elsewhere”.
    expect(mentionsTab(svc, W, x.mehrana).total).toBe(0);
  });
});

describe('finding things', () => {
  it('search: every name it has had, exact first, earlier ones labelled formerly; passages; facts; a type filter', () => {
    const r = search(svc, W, 'Mehrana al-Khalid');
    expect(r.names[0]).toMatchObject({ uid: x.mehrana, name: 'Mehrana the Twice-Born', formerly: true });
    expect(search(svc, W, 'Mehrana the Twice-Born').names[0]).toMatchObject({
      uid: x.mehrana,
      formerly: false,
    });
    const passages = search(svc, W, 'duel').passages;
    expect(passages[0]).toMatchObject({ block: x.mentionBlock, documentName: 'Biography' });
    expect(passages[0]!.href).toContain(`#${x.mentionBlock}`);
    expect(search(svc, W, 'Djinn').facts[0]).toMatchObject({
      property: 'species',
      value: 'Djinn',
      status: 'deduction',
    });
    expect(search(svc, W, 'Ashar', { type: 'place' }).names.map((n) => n.name)).toEqual(['Ashar City']);
    expect(search(svc, W, 'Ashar', { type: 'polity' }).names.map((n) => n.name)).toEqual([
      'Kingdom of Ashar',
    ]);
  });

  // DASH-10 renamed it and changed one count on purpose: Mehrana's first life was human, but at the present her page
  // shows her second, a djinn, so Human counts Tarek alone (it counted both).
  it('browse by type, with filters on identity facts as her page shows them at the date, and hide stubs', () => {
    const all = browse(svc, W, at(), { type: 'character' });
    expect(all.entities.map((e) => [e.name, e.stub])).toEqual([
      ['Mehrana the Twice-Born', false],
      ['Tarek Voss', true],
    ]);
    expect(browse(svc, W, at(), { type: 'character', hideStubs: true }).entities.map((e) => e.name)).toEqual([
      'Mehrana the Twice-Born',
    ]);
    expect(browse(svc, W, at(), { type: 'character', species: 'djinn' }).entities.map((e) => e.name)).toEqual(
      ['Mehrana the Twice-Born'],
    );
    // Membership holds from 5A 912: before it, nobody.
    expect(browse(svc, W, at('5A 910'), { memberOf: x.ashar }).total).toBe(0);
    expect(browse(svc, W, at('5A 925'), { memberOf: x.ashar }).entities.map((e) => e.name)).toEqual([
      'Mehrana the Twice-Born',
    ]);
    expect(all.facets.species).toEqual(
      expect.arrayContaining([
        { value: 'Human', n: 1 },
        { value: 'Djinn', n: 1 },
      ]),
    );
    expect(all.facets.memberOf).toEqual([{ uid: x.ashar, name: 'Kingdom of Ashar', n: 1 }]);
    expect(all.types.find((t) => t.type === 'character')).toMatchObject({ n: 2, label: 'Character' });
  });

  it('the geography tree from contained_in facts', () => {
    const roots = geography(svc, W, at());
    expect(roots.places.map((p) => [p.name, p.children])).toEqual([['Arka', 1]]);
    const arka = geography(svc, W, at(), x.arka);
    expect(arka.places.map((p) => [p.name, p.children])).toEqual([['Salahad Desert', 1]]);
    expect(geography(svc, W, at(), x.desert).places.map((p) => p.name)).toEqual(['Ashar City']);
  });
});
