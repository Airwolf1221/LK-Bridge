/**
 * v3 F13 C5 (ADR 0083; the owner's live narrative-f4c run of 28 November 2026): the narrative check no longer holds the
 * event loop. Step N5 of that run (a snapshot of a throwaway story of about 109 KiB, then `arkona_chapter_check`, then
 * the audit's narrative findings) blocked the event loop twice for about 4 s ("event loop blocked", lagMs 3,978 and
 * 3,993). Here, on the mock: a story of that size (13 pages: its Story Map, an act with its Act Map, nine Chapter Plans,
 * two chapters of a few thousand words each naming a dozen characters), and the same three steps, each measured by a
 * probe that asks the loop for a turn every 5 ms; a request made meanwhile (the jobs list a dashboard GET reads) is
 * answered within the watchdog's threshold (EVENT_LOOP_LAG_WARN_MS), and no stretch passes R4 B12's 500 ms bound (1,000 ms in the
 * suite, ADR 0122).
 *
 * On the development machine with 800 characters in the tree and 106 KiB of chapters: before C5 the chapter check held
 * the loop for 1.35 s in one stretch (1.23 to 1.52 s over the runs: its pass over every character's names against the
 * chapter, the map of every character's owner, one registry walk each, and the character scan); after it, 0.21 to 0.27 s
 * at most. The snapshot (0.18 to 0.28 s) and the audit (0.19 to 0.31 s) were within the bound before and after. The live
 * watchdog's log is the owner's to check.
 */
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_WATCHDOG_SETTINGS } from '../../src/config/tools.js';
import { C } from '../packs/f4a-world.js';
import { narrativeWorld, PROJECT, type NarrativeWorld } from './world.js';

let w: NarrativeWorld;
const story = 'Glass Harbour';
const NAMES = ['Harun al-Saffar', 'Rashad al-Khalid', 'Kamigawa Haru'];
/**
 * The bound on the longest stretch. R4 B12's audit test has 500 ms, but a shared CI runner's own pauses stretched one
 * past it with no change to the code (762 ms, CI run 48983138341; W4c.1, ADR 0122): 1,000 ms in the suite, which the
 * chapter check before C5 (1.23 to 1.52 s in one stretch) still fails.
 */
const STRETCH_MAX_MS = 1_000;
let storyBytes = 0;
const OTHERS = [
  'Leila Darvish',
  'Seren Vale',
  'Tomas Reed',
  'Ilya Marr',
  'Odile Fen',
  'Brann Kesh',
  'Yusra Tal',
];

/** A chapter of about `words` words: paragraphs under headings, every sentence naming someone. */
function chapter(seed: number, words: number): string {
  const out: string[] = [];
  let n = 0;
  for (let s = 0; n < words; s++) {
    if (s % 40 === 0) out.push(`## Part ${s / 40 + 1}`, '');
    const who = s % 3 === 0 ? NAMES[s % NAMES.length]! : OTHERS[(s + seed) % OTHERS.length]!;
    const line = `${who} walked the harbour wall in 4A ${340 + (s % 20)} and watched the boats come in, as the old men said they always had.`;
    out.push(line, '');
    n += line.split(' ').length;
  }
  return out.join('\n');
}

/** Runs `fn` while a probe measures the longest gap between turns of the loop, and a GET's answer time. */
async function measure(fn: () => Promise<unknown>): Promise<{ stallMs: number; requestMs: number }> {
  let last = performance.now();
  let stallMs = 0;
  const probe = setInterval(() => {
    const now = performance.now();
    stallMs = Math.max(stallMs, now - last);
    last = now;
  }, 5);
  let requestMs = 0;
  let stop = false;
  const asker = (async () => {
    while (!stop) {
      const t0 = performance.now();
      w.stack.runtime.engine.queries.listJobs(PROJECT, { limit: 1 });
      await new Promise((res) => setImmediate(res));
      requestMs = Math.max(requestMs, performance.now() - t0);
      await new Promise((res) => setTimeout(res, 25));
    }
  })();
  try {
    await fn();
  } finally {
    stop = true;
    clearInterval(probe);
    await asker;
  }
  return { stallMs: Math.round(stallMs), requestMs: Math.round(requestMs) };
}

/** Arkona's scale: 778 characters (compact References in Humans, each a two-part name). */
const CHARACTERS = 800;

beforeAll(async () => {
  w = await narrativeWorld();
  for (let i = 0; i < CHARACTERS; i++) {
    const name = `Hero${i.toString(36)} Vantar${i % 37}`;
    w.repo.seed({
      id: `c5ch${i.toString(36).padStart(4, '0')}`,
      name: `[BSRC] ${name} - Character Reference`,
      parentId: C.humans,
      referenceType: 'Compact Character Reference',
      canonical: name,
      aliases: [`Hero${i.toString(36)} of Vantar`],
      tags: ['CANON', 'Character', 'Human'],
    });
  }
  w.rebuildTree();
  expect((await w.tool('arkona_story_create', { continuity: 'Main CANON', title: story })).status).toBe(
    'written',
  );
  for (let n = 1; n <= 9; n++)
    await w.tool('arkona_chapter_plan', { story, number: n, questionGate: 'closed' });
  for (const [n, words] of [
    [1, 11500],
    [2, 10000],
  ] as const) {
    const markdown = chapter(n, words);
    storyBytes += Buffer.byteLength(markdown);
    const r = await w.tool('arkona_chapter_save', {
      story,
      number: n,
      title: `Chapter ${n}`,
      inWorldDate: '4A 350',
      pov: NAMES[0],
      charactersPresent: NAMES,
      locations: [],
      draftStatus: 'Draft',
      markdown,
    });
    expect(r.status, JSON.stringify(r).slice(0, 500)).toBe('written');
  }
}, 600_000);
afterAll(async () => w?.close());

describe('the narrative check gives the event loop a turn (v3 F13 C5)', () => {
  it('a snapshot of the story, arkona_chapter_check and the audit: no stall past the watchdog threshold', async () => {
    const threshold = DEFAULT_WATCHDOG_SETTINGS.eventLoopLagWarnMs;
    const snapshot = await measure(() => w.snapshot());
    const check = await measure(async () => {
      const b = await w.tool('arkona_chapter_check', { story, number: 1 });
      expect(b.error, JSON.stringify(b).slice(0, 500)).toBeUndefined();
    });
    const audit = await measure(() => w.stack.runtime.audits.run(PROJECT, 'manual'));
    console.log(
      `C5: ${JSON.stringify({ snapshot, check, audit })} (the chapters ${Math.round(storyBytes / 1024)} KiB; threshold ${threshold} ms)`,
    );
    expect(storyBytes).toBeGreaterThan(100 * 1024);
    for (const m of [snapshot, check, audit]) {
      expect(m.stallMs).toBeLessThan(Math.min(threshold, STRETCH_MAX_MS));
      expect(m.requestMs).toBeLessThan(threshold);
    }
  }, 600_000);
});
