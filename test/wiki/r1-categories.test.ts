/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- tool JSON */
/**
 * R1.2 (ADR 0151, amendment 1): event categories, the event type's own `category` vocabulary.
 *
 * - The seed: once, as one revision by the bridge saying so, with the seven categories in order and their colours; run
 *   again it does nothing; a wiki whose event type already has the field is left.
 * - Every seeded colour stands out on a card in both themes, and its chip's text reads (3:1 and 4.5:1).
 * - The owner's change (a category added with its colour, recoloured, moved, removed) is a revision, and its revert
 *   puts the list back exactly; a colour that would not read is refused; a category in use cannot be removed.
 * - From a chat, `wiki_type` changes the list only with the owner's words.
 * - An event's category is one fact, one of the list; the timeline's marks and `wiki_timeline`'s items carry it.
 */
import { describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import {
  categoriesOf,
  checkColour,
  contrast,
  SEED_CATEGORIES,
  SURFACES,
  UNCATEGORISED,
} from '../../src/wiki/categories.js';
import type { WikiService } from '../../src/wiki/service.js';
import { timelineItems, timelineView } from '../../src/wiki/timeline.js';
import { readDate } from '../../src/wiki/reader.js';
import { CATEGORIES_SEED_AUTHOR, EVENT_CATEGORIES, runUpgrades } from '../../src/wiki/upgrades.js';
import { WikiError } from '../../src/wiki/store.js';
import { day, importTypedWiki, WIKI } from './helpers.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: 'p1', name: WIKI, isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: 'p1', name: WIKI }) },
} as unknown as ToolDeps;
const CTX = {
  principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' },
  toolsVersion: { version: { id: 'f00dcafe', tools: 40, build: '1.0.2+abc1234' }, listed: null },
} as never;

async function call(svc: WikiService, name: string, args: Record<string, unknown>) {
  const tool = new Map<string, McpToolProvider>(
    wikiWriteTools(deps, () => svc, { mode: 'primary', sweepCap: () => 50 }).map((x) => [x.name, x]),
  ).get(name)!;
  const r = await tool.handler(tool.inputSchema.parse(args), CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), text, isError: r.isError === true };
}

function seeded(): WikiService {
  const w = importTypedWiki(3, { liveChecks: false });
  runUpgrades(w, [EVENT_CATEGORIES]);
  return w;
}
const categories = (w: WikiService) => categoriesOf(w.store.typeDef(w.wiki(WIKI).id, 'event'));
const ownerChange = (w: WikiService, change: Record<string, unknown>) =>
  w.edit(WIKI, { author: 'owner', summary: 'Type change' }, [
    { op: 'change_field', type: 'event', field: 'category', ...change } as never,
  ]);

describe('the seed', () => {
  it('is one revision by the bridge, with the seven categories and their colours; once only', () => {
    const w = importTypedWiki(3, { liveChecks: false });
    const [report] = runUpgrades(w, [EVENT_CATEGORIES]);
    expect(report!.counts).toMatchObject({ wikis: 1, seeded: 1, had: 0, noEventType: 0 });
    expect(categories(w)).toEqual(SEED_CATEGORIES.map((c) => ({ name: c.name, colour: c.colour })));
    expect(categories(w).map((c) => c.name)).toEqual([
      'Historical',
      'Political',
      'Military',
      'Personal',
      'Religious & Divine',
      'Magical',
      'Relationships',
    ]);
    const rev = w.db
      .prepare<[], { author: string; summary: string; uid: string }>(
        'SELECT author, summary, uid FROM revisions ORDER BY id DESC LIMIT 1',
      )
      .get()!;
    expect(rev.author).toBe(CATEGORIES_SEED_AUTHOR);
    expect(rev.summary).toMatch(/^Event categories seeded by the bridge/);
    expect((report!.counts.revisions as string[])[0]).toBe(rev.uid);
    const field = w.store.typeDef(w.wiki(WIKI).id, 'event')!.fields.find((f) => f.key === 'category')!;
    expect(field).toMatchObject({ value: 'enum', single: true, label: 'Category' });
    // Once only: recorded, so a second run does nothing.
    expect(runUpgrades(w, [EVENT_CATEGORIES])).toEqual([]);
  });

  it('leaves a wiki whose event type already has a category', () => {
    const w = seeded();
    w.db.prepare("DELETE FROM wiki_upgrades WHERE name = 'r1-event-categories'").run();
    const [again] = runUpgrades(w, [EVENT_CATEGORIES]);
    expect(again!.counts).toMatchObject({ seeded: 0, had: 1 });
  });

  it('gives every colour 3:1 on a card in both themes and 4.5:1 for its chip’s text', () => {
    for (const c of [...SEED_CATEGORIES, UNCATEGORISED]) {
      const k = checkColour(c.colour);
      expect(k.ok, `${c.name}: ${k.why}`).toBe(true);
      expect(contrast(c.colour, SURFACES.light)).toBeGreaterThanOrEqual(3);
      expect(contrast(c.colour, SURFACES.dark)).toBeGreaterThanOrEqual(3);
      expect(contrast(c.colour, k.text)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('the owner’s changes', () => {
  it('adds, recolours and moves categories as one revision each, and a revert puts the list back exactly', () => {
    const w = seeded();
    const before = categories(w);
    const r1 = ownerChange(w, { addValues: ['Natural'], colours: { Natural: '#3d7a8a' } });
    expect(categories(w).at(-1)).toEqual({ name: 'Natural', colour: '#3d7a8a' });
    const r2 = ownerChange(w, { colours: { Military: '#c23f2c' } });
    expect(categories(w).find((c) => c.name === 'Military')!.colour).toBe('#c23f2c');
    const order = ['Natural', ...before.map((c) => c.name)];
    const r3 = ownerChange(w, { order });
    expect(categories(w).map((c) => c.name)).toEqual(order);
    // Newest first.
    for (const r of [r3, r2, r1]) w.revert(WIKI, r.revision, { author: 'owner' });
    expect(categories(w)).toEqual(before);
  });

  it('refuses a colour that would not read, an order that leaves one out, and removing a category in use', () => {
    const w = seeded();
    expect(() => ownerChange(w, { colours: { Military: '#f0f0f0' } })).toThrow(/too light against a light card/);
    expect(() => ownerChange(w, { colours: { Military: '#202020' } })).toThrow(/too dark against a dark card/);
    expect(() => ownerChange(w, { colours: { Nowhere: '#3d7a8a' } })).toThrow(/not a value of category/);
    expect(() => ownerChange(w, { order: ['Military', 'Political'] })).toThrow(/names every value/);
    w.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', ref: '$e', type: 'event', name: 'Battle of Red Ford' },
      { op: 'set_fact', subject: '$e', property: 'category', value: { enum: 'Military' } },
    ]);
    expect(() => ownerChange(w, { removeValues: ['Military'] })).toThrow(WikiError);
    expect(() => ownerChange(w, { removeValues: ['Military'] })).toThrow(/still uses it.*Military/);
    // One not used goes, its colour with it.
    ownerChange(w, { removeValues: ['Magical'] });
    const field = w.store.typeDef(w.wiki(WIKI).id, 'event')!.fields.find((f) => f.key === 'category')!;
    expect(field.values).not.toContain('Magical');
    expect(field.colours).not.toHaveProperty('Magical');
  });

  it('takes an event’s category from the list only', () => {
    const w = seeded();
    expect(() =>
      w.edit(WIKI, { author: 'owner' }, [
        { op: 'create_entity', ref: '$e', type: 'event', name: 'A storm' },
        { op: 'set_fact', subject: '$e', property: 'category', value: { enum: 'Weather' } },
      ]),
    ).toThrow(/“category” is one of Historical, Political/);
  });
});

describe('from a chat', () => {
  it('changes the list only with the owner’s words', async () => {
    const w = seeded();
    const before = categories(w);
    const change = { op: 'change_field', type: 'event', field: 'category', colours: { Military: '#c23f2c' } };
    const refused = await call(w, 'wiki_type', { change });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/OWNER_WORDS_REQUIRED|the owner’s to decide/);
    expect(categories(w)).toEqual(before);
    const ok = await call(w, 'wiki_type', { change, ownerWords: 'Make Military a darker red, please.' });
    expect(ok.isError).toBe(false);
    expect(categories(w).find((c) => c.name === 'Military')!.colour).toBe('#c23f2c');
  });
});

describe('on the timeline', () => {
  it('marks and items carry an event’s category; an uncategorised event has none', () => {
    const w = seeded();
    w.setPresent(WIKI, day(5931, 'jan', 1));
    const refs = w.edit(WIKI, { author: 'owner' }, [
      { op: 'create_entity', ref: '$p', type: 'character', name: 'Tarek Voss', firstLife: '$l' },
      { op: 'create_entity', ref: '$b', type: 'event', name: 'Battle of Red Ford' },
      { op: 'set_fact', subject: '$b', property: 'date', value: { date: day(5900, 'feb', 3) } },
      { op: 'set_fact', subject: '$b', property: 'category', value: { enum: 'Military' } },
      { op: 'link', from: '$b', property: 'participant', to: '$l', role: 'duellist' },
      { op: 'create_entity', ref: '$f', type: 'event', name: 'A feast' },
      { op: 'set_fact', subject: '$f', property: 'date', value: { date: day(5901, 'feb', 3) } },
      { op: 'link', from: '$f', property: 'participant', to: '$l', role: 'guest' },
    ]).refs;
    const asOf = readDate(w, WIKI, undefined);
    const v = timelineView(w, WIKI, { lanes: [{ kind: 'entity', entity: refs.$p! }], asOf, list: true });
    const marks = v.lanes[0]!.rows.flatMap((r) => r.marks).filter((m) => m.kind === 'event');
    expect(marks.map((m) => [m.label, m.category ?? null])).toEqual([
      ['Battle of Red Ford', 'Military'],
      ['A feast', null],
    ]);
    const items = timelineItems(v).items.filter((i) => i.name === 'Battle of Red Ford');
    expect(items[0]).toMatchObject({ category: 'Military' });
    const all = timelineView(w, WIKI, { lanes: [{ kind: 'all' }], asOf });
    expect(all.lanes[0]!.rows[0]!.marks.find((m) => m.label === 'Battle of Red Ford')!.category).toBe('Military');
  });
});
