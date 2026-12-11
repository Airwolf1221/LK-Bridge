/**
 * A1 (ADR 0101): a story-level narrative finding is re-checked over its whole story, read live. A chapter dated
 * earlier than the one before it involves the story's acts, chapters, Story Map, Act Maps and plans (well over five
 * pages); the re-check reads them all, finds it still there, and once the chapter is tagged Flashback live (nothing
 * else changes, and no snapshot is taken) finds it gone.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { narrativeWorld, PROJECT, type NarrativeWorld } from '../narrative/world.js';

vi.setConfig({ testTimeout: 180_000 });

let w: NarrativeWorld;
beforeAll(async () => {
  w = await narrativeWorld();
}, 180_000);
afterAll(async () => {
  await w?.close();
});

const save = (n: number, date: string) =>
  w.tool('arkona_chapter_save', {
    story: 'Tide Tables',
    number: n,
    title: `Tide ${n}`,
    inWorldDate: date,
    pov: 'Leila Darvish',
    charactersPresent: ['Leila Darvish'],
    locations: [],
    draftStatus: 'Draft',
    markdown: 'The tide turned.',
  });

describe('A1: a story-level narrative finding re-checks the whole story live', () => {
  it('a chapter dated backwards: still present, then gone once it is tagged Flashback live', async () => {
    expect(
      (
        await w.tool('arkona_story_create', {
          continuity: 'Main CANON',
          title: 'Tide Tables',
          acts: ['Ebb', 'Flood'],
        })
      ).status,
    ).not.toMatch(/error|refused|rejected/);
    for (const [n, act] of [
      [1, 1],
      [2, 1],
      [3, 2],
    ] as const)
      expect(
        (
          await w.tool('arkona_chapter_plan', {
            story: 'Tide Tables',
            number: n,
            act,
            questionGate: 'closed',
          })
        ).status,
      ).not.toMatch(/error|refused|rejected/);
    for (const [n, d] of [
      [1, 'Camue 9th, 4A 400'],
      [2, 'Camue 3rd, 4A 400'],
      [3, 'Camue 12th, 4A 400'],
    ] as const)
      expect((await save(n, d)).status).not.toMatch(/error|refused|rejected/);
    await w.snapshot();

    const a = w.stack.runtime.audits;
    const find = () =>
      a
        .list(PROJECT, { limit: 500, category: ['narrative'] })
        .findings.find((f) => f.code === 'narrative_date_backwards');
    const f = find()!;
    expect(f).toBeDefined();
    expect(f.pageName).toMatch(/^Chapter 2/);
    const view = a.recheckOf(PROJECT, f);
    expect(view.mode).toBe('pages');
    // The story, its two acts, three chapters, the Story Map, two Act Maps and three plans.
    expect(view.pages).toBeGreaterThanOrEqual(5);

    const first = await a.recheck('owner', PROJECT, f.id);
    expect(first).toMatchObject({ status: 'still_present', mode: 'pages', pages: view.pages });
    expect(first.reads).toBeGreaterThanOrEqual(view.pages!);

    // Live only: tag Chapter 2 Flashback in the mock (no snapshot is taken).
    w.repo.live(f.pageId!)!.tags.push('Flashback');
    const second = await a.recheck('owner', PROJECT, f.id);
    expect(second).toMatchObject({ status: 'gone', mode: 'pages' });
    expect(find()).toBeUndefined();
  });
});
