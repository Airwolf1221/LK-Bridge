/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument -- tool JSON */
/**
 * W4b.1 (ADR 0120): fiction in the wiki. The narrative tools rebuilt on the wiki: a story with its acts, chapter plans
 * with their Question Gate (the plan's own open questions), the Drafting Gate, chapter save with its dateline and
 * read-back, insert and move renumbering in one revision without touching prose, context and check as of the chapter's
 * date, and promotion only at the owner's request. Every write is a revision Revert undoes. Fixtures only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { McpToolProvider } from '../../src/mcp/server.js';
import type { ToolDeps } from '../../src/mcp/tools/shape.js';
import { wikiTools } from '../../src/mcp/tools/wiki.js';
import { wikiWriteTools } from '../../src/mcp/tools/wiki-write.js';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { narrativeDoc } from '../../src/wiki/narrative.js';
import { WikiService } from '../../src/wiki/service.js';
import { buildFixture, PROJECT } from './import/fixture.js';

const deps = {
  selector: { select: () => ({ ok: true, project: { id: PROJECT, name: 'arkona', isDefault: true } }) },
  projects: { anyClient: () => undefined, agentDefault: () => ({ id: PROJECT, name: 'arkona' }) },
} as unknown as ToolDeps;
const CTX = { principal: { principalId: 'grant_1', profile: 'writer', label: 'Claude desktop' } } as never;
const WIKI = 'arkona';

let svc: WikiService;
let tools: Map<string, McpToolProvider>;
let shadow: Map<string, McpToolProvider>;

beforeAll(async () => {
  const f = buildFixture();
  svc = WikiService.open(':memory:');
  await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI, guard: false });
  // Primary: the writes go to this wiki (in shadow they would go to the trial).
  tools = new Map(
    [
      ...wikiTools(
        deps,
        () => svc,
        () => null,
      ),
      ...wikiWriteTools(
        deps,
        () => svc,
        () => null,
        { mode: 'primary' },
      ),
    ].map((t) => [t.name, t]),
  );
  shadow = new Map(
    wikiWriteTools(
      deps,
      () => svc,
      () => null,
    ).map((t) => [t.name, t]),
  );
});

afterAll(() => svc.close());

async function call(
  name: string,
  args: Record<string, unknown>,
  from = tools,
): Promise<{ body: any; isError: boolean }> {
  const t = from.get(name)!;
  const r = await t.handler(t.inputSchema.parse(args), CTX);
  const text = (r.content[0] as { text: string }).text;
  return { body: JSON.parse(text.split('\n')[0]!), isError: r.isError === true };
}

const blocks = (doc: string) => svc.document(doc).blocks.map((b) => b.text);

let story: string;
let planUid: string;
let chapterUid: string;

describe('a story', () => {
  it('is made with its map and acts in one revision, and read as acts and chapters', async () => {
    const r = await call('wiki_story_create', {
      continuity: 'Main CANON',
      title: 'The River Years',
      acts: ['Ashar', 'Tidegate'],
    });
    expect(r.body.error).toBeUndefined();
    expect(r.body.applied).toBe(true);
    expect(r.body.acts).toHaveLength(2);
    story = r.body.story;
    const doc = narrativeDoc(svc.db, story)!;
    expect(doc.name).toBe('Story Map');
    expect(doc.folder).toBe('Main CANON › The River Years');
    const v = await call('wiki_story', { story: 'The River Years' });
    expect(v.body.story).toMatchObject({ title: 'The River Years', continuity: 'Main CANON' });
    expect(v.body.acts.map((a: any) => [a.act, a.title, a.name])).toEqual([
      [1, 'Ashar', 'Act 1 Map'],
      [2, 'Tidegate', 'Act 2 Map'],
    ]);
    const list = await call('wiki_story', {});
    expect(list.body.stories.map((s: any) => s.title)).toContain('The River Years');
  });

  it('refuses a new continuity unless the owner said so, and a second story of the same title', async () => {
    const r = await call('wiki_story_create', { continuity: 'Shattered Crown AU', title: 'X' });
    expect(r.isError).toBe(true);
    expect(r.body.error.message).toMatch(/newContinuity/);
    const again = await call('wiki_story_create', { continuity: 'Main CANON', title: 'The River Years' });
    expect(again.isError).toBe(true);
  });

  it('in shadow is written to the trial, never the live wiki', async () => {
    const r = await call('wiki_story_create', { continuity: 'Main CANON', title: 'Y', wiki: 'live' }, shadow);
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('WIKI_SHADOW');
  });
});

describe('the Question Gate and the Drafting Gate', () => {
  it('a new plan opens with its gate open, and its questions hold it open', async () => {
    const r = await call('wiki_chapter_plan', {
      story: 'The River Years',
      number: 1,
      act: 1,
      title: 'The Ford',
      plannedDate: '4A 120',
      pov: 'Mehrana al-Khalid',
      questions: [{ question: 'Does Tarek arrive before the flood?', sides: ['Before', 'After'] }],
    });
    expect(r.body.error).toBeUndefined();
    expect(r.body.new).toBe(true);
    planUid = r.body.plan;
    expect(narrativeDoc(svc.db, planUid)!.name).toBe('Chapter 1 Plan');
    const v = await call('wiki_story', { story: 'The River Years' });
    expect(v.body.chapters[0]).toMatchObject({
      number: 1,
      act: 1,
      title: 'The Ford',
      plan: { gate: 'open' },
    });
  });

  it('refuses the chapter while the gate is open (nothing saved), and records an override with its reason', async () => {
    const args = {
      story: 'The River Years',
      number: 1,
      title: 'The Ford',
      inWorldDate: 'Camue 1st, 4A 120',
      place: 'Ashar',
      pov: 'Mehrana al-Khalid',
      charactersPresent: ['Mehrana al-Khalid'],
      markdown: 'The river rose at dawn.\n\n[[Mehrana al-Khalid|Mehrana]] watched it from the wall.',
    };
    const refused = await call('wiki_chapter_save', args);
    expect(refused.isError).toBe(true);
    expect(refused.body.error.code).toBe('GATE_OPEN');
    expect(refused.body.error.message).toMatch(/Drafting Gate/);
    expect((await call('wiki_story', { story: 'The River Years' })).body.chapters[0].chapter).toBeUndefined();

    const saved = await call('wiki_chapter_save', {
      ...args,
      overrideGate: { reason: 'The owner wants a draft now.' },
    });
    expect(saved.body.error).toBeUndefined();
    expect(saved.body.new).toBe(true);
    chapterUid = saved.body.chapter;
    expect(saved.body.readBack).toMatch(/verified/);
    expect(narrativeDoc(svc.db, chapterUid)!.narrative.override).toBe('The owner wants a draft now.');
    const rev = svc.revisionInWords(saved.body.revision);
    expect(JSON.stringify(rev)).toMatch(/The owner wants a draft now/);
    // Linked both ways.
    expect(narrativeDoc(svc.db, chapterUid)!.narrative.plan).toBe(planUid);
    expect(narrativeDoc(svc.db, planUid)!.narrative.chapter).toBe(chapterUid);
  });

  it('opens once the owner answers the plan’s questions', async () => {
    const q = svc
      .questions(WIKI, { state: 'open', limit: 500 })
      .questions.find((x) => x.text.includes('Tarek arrive'))!;
    svc.edit(WIKI, { author: 'owner' }, [{ op: 'answer_question', question: q.question, answer: 'Before.' }]);
    const v = await call('wiki_story', { story: 'The River Years' });
    expect(v.body.chapters[0].plan.gate).toBe('closed');
  });
});

describe('a chapter saved', () => {
  it('has its dateline written as the first block, from the in-world date and the place', () => {
    const b = blocks(chapterUid);
    expect(b[0]).toMatch(/4A 120/);
    expect(b[0]).toMatch(/· Ashar$/);
    expect(b.slice(1)).toEqual(['The river rose at dawn.', 'Mehrana watched it from the wall.']);
  });

  it('is revised in place only when named, and the agent’s own dateline is replaced', async () => {
    const base = {
      story: 'The River Years',
      number: 1,
      inWorldDate: 'Camue 2nd, 4A 120',
      place: 'Ashar',
      markdown: '*Camue 2nd, 4A 120 · Ashar*\n\nThe river fell by noon.',
    };
    const taken = await call('wiki_chapter_save', base);
    expect(taken.isError).toBe(true);
    expect(taken.body.error.message).toMatch(/pass chapter/);
    const r = await call('wiki_chapter_save', { ...base, chapter: chapterUid });
    expect(r.body.error).toBeUndefined();
    expect(r.body.new).toBe(false);
    expect(r.body.chapter).toBe(chapterUid);
    expect(r.body.readBack).toMatch(/verified/);
    const b = blocks(chapterUid);
    expect(b).toHaveLength(2);
    expect(b[0]).toMatch(/4A 120 · Ashar/);
    expect(b[1]).toBe('The river fell by noon.');
    // The gate is closed now: the override is no longer recorded.
    expect(narrativeDoc(svc.db, chapterUid)!.narrative.override).toBeUndefined();
  });
});

describe('insert and move', () => {
  it('insert renumbers every later chapter and plan in one revision, never touching prose; revert undoes it', async () => {
    const before = blocks(chapterUid);
    const r = await call('wiki_chapter_insert', {
      story: 'The River Years',
      at: 1,
      title: 'Before the Ford',
    });
    expect(r.body.error).toBeUndefined();
    expect(narrativeDoc(svc.db, chapterUid)!).toMatchObject({ name: 'Chapter 2 - The Ford' });
    expect(narrativeDoc(svc.db, chapterUid)!.narrative.number).toBe(2);
    expect(narrativeDoc(svc.db, planUid)!.name).toBe('Chapter 2 Plan');
    expect(narrativeDoc(svc.db, r.body.plan)!.name).toBe('Chapter 1 Plan');
    expect(blocks(chapterUid)).toEqual(before);
    const v = await call('wiki_story', { story: 'The River Years' });
    expect(v.body.chapters.map((c: any) => c.number)).toEqual([1, 2]);

    const back = await call('wiki_revert', { revision: r.body.revision });
    expect(back.body.error).toBeUndefined();
    expect(narrativeDoc(svc.db, chapterUid)!.name).toBe('Chapter 1 - The Ford');
    expect(narrativeDoc(svc.db, planUid)!.name).toBe('Chapter 1 Plan');
    expect(blocks(chapterUid)).toEqual(before);
  });

  it('move renumbers between and can cross into another act', async () => {
    await call('wiki_chapter_plan', { story: 'The River Years', number: 2, act: 2, title: 'Tidegate' });
    const r = await call('wiki_chapter_move', { story: 'The River Years', from: 1, to: 2 });
    expect(r.body.error).toBeUndefined();
    expect(narrativeDoc(svc.db, chapterUid)!.narrative).toMatchObject({ number: 2, act: 2 });
    expect(narrativeDoc(svc.db, planUid)!.narrative).toMatchObject({ number: 2, act: 2 });
    const v = await call('wiki_story', { story: 'The River Years' });
    expect(v.body.chapters.map((c: any) => [c.number, c.act, c.title])).toEqual([
      // The chapters it passes keep their acts; the moved one takes the act of its new place.
      [1, 2, 'Tidegate'],
      [2, 2, 'The Ford'],
    ]);
    await call('wiki_revert', { revision: r.body.revision });
    expect(narrativeDoc(svc.db, chapterUid)!.narrative).toMatchObject({ number: 1, act: 1 });
  });
});

describe('context and check', () => {
  it('context reads canon as of the chapter’s date, and labels narrative as never canon evidence', async () => {
    const r = await call('wiki_chapter_context', { story: 'The River Years', number: 1 });
    expect(r.body.error).toBeUndefined();
    expect(r.body.asOf).toMatch(/4A 120/);
    expect(r.body.canon.people[0].name).toBe('Mehrana al-Khalid');
    expect(r.body.plan.evidence).toMatch(/never canon evidence/);
  });

  it('check finds a character not yet born at the date, and names that are not in canon', async () => {
    const save = await call('wiki_chapter_save', {
      story: 'The River Years',
      number: 2,
      title: 'Before Her Time',
      inWorldDate: '4A 90',
      charactersPresent: ['Mehrana al-Khalid'],
      markdown: '[[Mehrana al-Khalid|Mehrana]] met Zorbanath Quell at the gate.',
      overrideGate: { reason: 'testing' },
    });
    expect(save.body.error).toBeUndefined();
    const r = await call('wiki_chapter_check', { story: 'The River Years', number: 2 });
    expect(r.body.error).toBeUndefined();
    expect(r.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Contradicts canon', what: 'Mehrana al-Khalid' }),
        expect.objectContaining({ label: 'Not in canon (candidate)', what: 'Zorbanath Quell' }),
      ]),
    );
    expect(r.body.rule).toMatch(/Read-only/);
  });
});

describe('promotion', () => {
  it('needs the owner’s words, and makes canon in one revision citing the chapter', async () => {
    expect(() =>
      tools.get('wiki_promote_from_chapter')!.inputSchema.parse({
        story: 'The River Years',
        number: 2,
        items: [{ candidate: 'Zorbanath Quell', as: 'entity', type: 'character', name: 'Zorbanath Quell' }],
      }),
    ).toThrow();
    const r = await call('wiki_promote_from_chapter', {
      story: 'The River Years',
      number: 2,
      ownerAsked: 'Yes, make Zorbanath canon.',
      items: [
        {
          candidate: 'Zorbanath Quell',
          as: 'entity',
          type: 'character',
          name: 'Zorbanath Quell',
          facts: [{ property: 'soul', value: 'An old gate-spirit' }],
        },
      ],
    });
    expect(r.body.error).toBeUndefined();
    expect(r.body.cite).toBe('introduced in Chapter 2 of “The River Years”');
    const e = svc.entity(WIKI, 'Zorbanath Quell');
    expect(e.name).toBe('Zorbanath Quell');
  });
});
