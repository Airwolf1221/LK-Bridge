/**
 * FB-147 (the owner's decision of 22 December 2026): a character's Life tab, their life told in chapters, one for each
 * name they bore (src/wiki/life-tab.ts), and the same chapters for agents through wiki_entity's `life`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { CHAPTER_LINES, lifeTab, lifeText, type LifeChapter } from '../../src/wiki/life-tab.js';
import { entityPage, readDate } from '../../src/wiki/reader.js';
import { WikiService } from '../../src/wiki/service.js';
import { textDate } from '../../src/wiki/written-dates.js';
import { addLifeTabWorld } from './life-tab-world.js';
import { buildReaderWorld } from './reader-world.js';

const W = 'arkona';
let svc: WikiService;
let x: ReturnType<typeof addLifeTabWorld>;
beforeEach(() => {
  svc = WikiService.open(':memory:', { liveChecks: false });
  buildReaderWorld(svc, W);
  x = addLifeTabWorld(svc, W);
});
afterEach(() => svc.close());

const d = (text: string) => {
  const r = textDate(svc.calendar(W), text);
  if ('why' in r) throw new Error(r.why);
  return r.date;
};
const tab = (when?: string, ref = x.aria) => lifeTab(svc, W, ref, readDate(svc, W, when));
const chapter = (name: string, when?: string): LifeChapter =>
  tab(when)
    .lives.flatMap((l) => l.chapters)
    .find((c) => c.name === name)!;
const lineWords = (c: LifeChapter) => c.parts.flatMap((p) => p.lines.map((l) => l.words));
const owner = { author: 'owner' };

describe('FB-147 the Life tab', () => {
  it('FB-147 a life is told in chapters by the names borne in it', () => {
    const first = tab('5A 850').lives[0]!;
    // Four names in one life: the surname changes, then the given name, then the surname again.
    expect(first.chapters.map((c) => [c.name, c.dates])).toEqual([
      ['Aria Vell', '5A 800 to 5A 815'],
      ['Aria Solenne', '5A 815 to 5A 830'],
      ['Kira Solenne', '5A 830 to 5A 845'],
      ['Kira Tal', '5A 845 to 5A 860'],
    ]);
    expect(lineWords(first.chapters[0]!)).toEqual(['Joined Guild of Lanterns']);
    expect(lineWords(first.chapters[1]!)).toEqual([
      // The phase's first words, up to its first comma.
      'Adopted by Mira Solenne',
      'Settled in Lantern Harbour',
      'Left Guild of Lanterns',
    ]);
    // A relationship is named by the other person (a life's person), with its phase's first words.
    expect(lineWords(first.chapters[3]!)).toContain('Oren Tal: Married');
    expect(lineWords(first.chapters[3]!)).toContain('Parted from Oren Tal');
    const married = first.chapters[3]!.parts[0]!.lines.find((l) => l.words === 'Oren Tal: Married')!;
    expect(married.link?.name).toBe('Oren Tal');
    expect(married.facts).toContain(x.wed);
    // Each line keeps its date as recorded and the fact behind it.
    const joined = first.chapters[0]!.parts[0]!.lines[0]!;
    expect([joined.date, joined.facts, joined.icon]).toEqual(['5A 812', [x.member], 'member']);
    // The chapter holding the reader's date is marked so, and only it.
    expect(first.chapters.map((c) => c.now ?? null)).toEqual([null, null, null, 'At 5A 850']);
  });

  it('FB-147 two lives stay apart, and the one at the reader’s date is open', () => {
    const then = tab('5A 850');
    expect(then.lives.map((l) => [l.heading, l.born, l.died, l.open])).toEqual([
      ['First life', '5A 800', '5A 860', true],
      ['Second life', '5A 900', null, false],
    ]);
    const second = then.lives[1]!;
    expect(second.chapters.map((c) => [c.name, c.dates])).toEqual([['Seren', 'From 5A 900']]);
    // The person's divinity falls in the second life by its date; the first life's lines stay in the first.
    expect(lineWords(second.chapters[0]!)).toEqual([
      'Joined Guild of Lanterns',
      'Divinity: Goddess of lanterns',
    ]);
    expect(then.lives[0]!.chapters.flatMap(lineWords)).not.toContain('Divinity: Goddess of lanterns');
    const now = tab();
    expect(now.lives.map((l) => l.open)).toEqual([false, true]);
    expect(now.lives[1]!.chapters[0]!.now).toBe('Now, 5A 931');
    expect(now.lives[0]!.chapters.every((c) => !c.now)).toBe(true);
    // A life read on its own tells its person's life.
    expect(lifeTab(svc, W, x.two, readDate(svc, W, undefined)).uid).toBe(x.aria);
    // A person with one life has no life heading.
    const mira = svc.edit(W, owner, [
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Talin Mor', firstLife: '$ml' },
      { op: 'link', from: '$ml', property: 'residence', to: x.empress, start: d('5A 900') },
    ]).refs.$m!;
    expect(tab(undefined, mira).lives.map((l) => [l.heading, l.chapters.map((c) => c.name)])).toEqual([
      [null, ['Talin Mor']],
    ]);
  });

  it('FB-147 an office held across a change of name is not repeated', () => {
    const kira = chapter('Kira Solenne', '5A 850');
    // An office and a title of the same words from the same day are one line.
    expect(lineWords(kira)).toEqual(['Became Empress of Tianluo']);
    expect(kira.parts[0]!.lines[0]!.facts).toEqual([x.office, x.title]);
    const tal = chapter('Kira Tal', '5A 850');
    expect(tal.still.map((s) => s.name)).toEqual(['Empress of Tianluo']);
    expect(lineWords(tal)).not.toContain('Became Empress of Tianluo');
    expect(lineWords(tal)).toContain('No longer Empress of Tianluo');
    // The home taken in an earlier chapter is not repeated either.
    expect(lineWords(tal).filter((w) => w.includes('Lantern Harbour'))).toEqual([]);
  });

  it('FB-147 an uncertain date is said as it is recorded, and an undated name with a known order keeps its place', () => {
    svc.edit(W, owner, [
      {
        op: 'link',
        from: x.one,
        property: 'residence',
        to: x.empress,
        start: { kind: 'bounded', from: d('5A 833'), to: d('5A 836') },
      },
    ]);
    const kira = chapter('Kira Solenne', '5A 850');
    const moved = kira.parts[0]!.lines.find((l) => l.words === 'Settled in Empress of Tianluo')!;
    expect(moved.date).toBe('between 5A 833 and 5A 836');
    // The second life's names: one placed after Seren by the order alone, one with neither a date nor a place, and a
    // retrospective one.
    svc.edit(W, owner, [
      { op: 'set_fact', subject: x.two, property: 'name', value: { text: 'Seren the Lamp' } },
      { op: 'set_fact', subject: x.two, property: 'name', value: { text: 'Lamp-bearer' } },
    ]);
    svc.edit(W, owner, [{ op: 'order_names', entity: x.two, names: ['Seren', 'Seren the Lamp'] }]);
    svc.edit(W, owner, [
      { op: 'rename_entity', entity: x.two, name: 'The First Lamp', start: d('5A 925'), retrospective: true },
    ]);
    const second = tab().lives[1]!;
    expect(second.chapters.map((c) => [c.name, c.dates])).toEqual([
      ['Seren', 'From 5A 900'],
      ['Seren the Lamp', 'Dates not known'],
    ]);
    expect(second.alsoKnownAs.map((a) => a.name)).toEqual(['Lamp-bearer']);
  });

  it('FB-147 an event on the day of a change joins its line, and the rest are counted', () => {
    const aria = chapter('Aria Solenne', '5A 850');
    const adopted = aria.parts[0]!.lines.find((l) => l.facts.includes(x.adopted))!;
    expect(adopted.events.map((e) => [e.uid, e.name])).toEqual([[x.rite, 'The adoption rite']]);
    expect(aria.events.map((e) => e.name)).toEqual([
      'The lantern fire',
      'The long winter',
      'The harbour treaty',
    ]);
    expect(chapter('Kira Tal', '5A 850').events).toEqual([]);
  });

  it('FB-147 an open point about a fact in a chapter shows there, in its own words', () => {
    const text = 'Whether she was ever crowned, or only acclaimed by the lantern guilds, '.repeat(3).trim();
    svc.edit(W, owner, [{ op: 'record_point', entity: x.one, text, items: [x.office] }]);
    const kira = chapter('Kira Solenne', '5A 850');
    expect(kira.unknowns.map((u) => u.text)).toEqual([text]);
    expect(chapter('Aria Vell', '5A 850').unknowns).toEqual([]);
    // For agents, cut to about 120 characters at a word.
    const said = lifeText(tab('5A 850'))
      .text.split('\n')
      .find((l) => l.startsWith('- Not known: '))!;
    expect(said).toMatch(/^- Not known: Whether she was ever crowned, .*… · u_/);
    expect(said.split(' · ')[0]!.length).toBeLessThanOrEqual('- Not known: '.length + 121);
  });

  it('FB-147 the portrait beside a chapter is shown only where it differs from the one before', () => {
    const sha = '7b'.repeat(32);
    const { $img: img } = svc.edit(W, owner, [
      { op: 'create_entity', ref: '$img', type: 'image', name: 'Aria at the harbour' },
      { op: 'link', from: '$img', property: 'depicts', to: x.one },
      { op: 'set_fact', subject: '$img', property: 'authority', value: { enum: 'approved_reference' } },
    ]).refs;
    svc.db
      .prepare(
        "INSERT INTO image_files (sha256, bytes, width, height, mode, created_at) VALUES (?, 100, 64, 64, 'converted', 0)",
      )
      .run(sha);
    svc.db
      .prepare('INSERT INTO images (entity_id, wiki_id, file_sha256) VALUES (?, ?, ?)')
      .run(svc.store.entity(img!).id, svc.wiki(W).id, sha);
    const first = tab('5A 850').lives[0]!;
    expect(first.chapters.map((c) => c.portrait?.uid ?? null)).toEqual([img, null, null, null]);
    // No placeholder where there is none.
    expect(tab('5A 850').lives[1]!.chapters.every((c) => c.portrait === undefined)).toBe(true);
  });

  it('FB-147 a chapter of more than twelve lines is divided by Age, then by century', () => {
    const years = [
      ...Array.from({ length: 7 }, (_, i) => `4A ${150 + i}`),
      ...Array.from({ length: 7 }, (_, i) => `5A ${801 + i}`),
      ...Array.from({ length: 7 }, (_, i) => `5A ${901 + i}`),
    ];
    const { $p: person } = svc.edit(W, owner, [
      { op: 'create_entity', ref: '$p', type: 'character', name: 'Old Lamp', firstLife: '$pl' },
      { op: 'set_fact', subject: '$pl', property: 'born', value: { date: d('4A 140') } },
      ...years.map((y, i) => ({
        op: 'set_fact',
        subject: '$pl',
        property: 'title',
        value: { text: `Keeper of lamp ${i + 1}` },
        start: d(y),
      })),
    ]).refs;
    const only = tab(undefined, person).lives[0]!.chapters[0]!;
    expect(only.parts.map((p) => [p.age, p.century, p.lines.length])).toEqual([
      ['Fourth Arkonan Age', null, 7],
      ['Fifth Arkonan Age', '5A 800s', 7],
      ['Fifth Arkonan Age', '5A 900s', 7],
    ]);
    expect(years.length).toBeGreaterThan(CHAPTER_LINES);
    // Twelve lines or fewer stay one part.
    expect(chapter('Aria Solenne', '5A 850').parts.map((p) => [p.age, p.century])).toEqual([[null, null]]);
  });

  it('FB-147 shows as the first generated tab only with two dated lines, never the tab a page opens on', () => {
    const page = entityPage(svc, W, x.aria, readDate(svc, W, undefined));
    expect(page.generated[0]).toEqual({ key: 'life', label: 'Life' });
    const one = svc.edit(W, owner, [
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Talin Mor', firstLife: '$ml' },
      { op: 'link', from: '$ml', property: 'residence', to: x.empress, start: d('5A 900') },
      { op: 'create_entity', ref: '$place', type: 'place', name: 'Lamp Quay' },
      { op: 'create_entity', ref: '$town', type: 'place', name: 'Lamp Town' },
      {
        op: 'link',
        from: '$place',
        property: 'contained_in',
        to: '$town',
        start: d('5A 900'),
        end: d('5A 910'),
      },
    ]).refs;
    const keys = (ref: string) =>
      entityPage(svc, W, ref, readDate(svc, W, undefined)).generated.map((g) => g.key);
    expect(keys(one.$m!)).not.toContain('life');
    expect(keys(one.$place!)).not.toContain('life');
    svc.edit(W, owner, [
      { op: 'link', from: one.$ml!, property: 'member_of', to: x.empress, start: d('5A 910') },
    ]);
    expect(keys(one.$m!)).toContain('life');
  });

  it('FB-147 agents read the same chapters', async () => {
    const deps = {
      selector: { select: () => ({ ok: true, project: { id: 'p', name: W, isDefault: true } }) },
      projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p', name: W }) },
    } as unknown as ToolDeps;
    const tools = new Map<string, McpToolProvider>(wikiTools(deps, () => svc).map((t) => [t.name, t]));
    const t = tools.get('wiki_entity')!;
    expect(t.description).toMatch(/life: true, not many wiki_as_of calls/);
    const call = async (args: Record<string, unknown>) => {
      const r = await t.handler(t.inputSchema.parse({ project: W, ...args }), {} as never);
      return JSON.parse((r.content[0] as { text: string }).text.split('\n')[0]!) as {
        entity: string;
        life: string;
        lifeFrom?: number;
      };
    };
    const r = await call({ entity: 'Aria Vell', life: true, asOf: '5A 850' });
    expect(r.entity).toBe(x.aria);
    const told = r.life;
    expect(told).toBe(lifeText(tab('5A 850')).text);
    for (const c of tab('5A 850').lives.flatMap((l) => l.chapters))
      expect(told).toContain(`### ${c.name} (${c.dates})`);
    expect(told).toContain('- 5A 812: Joined Guild of Lanterns · ' + x.member);
    expect(told).toContain('and 3 more events');
    expect(told).toContain('Still Empress of Tianluo');
    expect(told).not.toContain('lifeFrom');
    expect(r.lifeFrom).toBeUndefined();
    // Too long for one answer: it stops at a chapter, and lifeFrom continues it.
    const parts: string[] = [];
    let from = 0;
    for (let n = 0; n < 10; n++) {
      const p = lifeText(tab('5A 850'), from, 300);
      parts.push(p.text);
      if (p.lifeFrom === null) break;
      expect(p.lifeFrom).toBeGreaterThan(from);
      from = p.lifeFrom;
    }
    expect(parts.length).toBeGreaterThan(1);
    for (const c of tab('5A 850').lives.flatMap((l) => l.chapters))
      expect(parts.filter((p) => p.includes(`### ${c.name} (`))).toHaveLength(1);
    const next = await call({ entity: x.aria, life: true, asOf: '5A 850', lifeFrom: 4 });
    expect(next.life).toMatch(/^## Second life: Seren/);
  });
});
