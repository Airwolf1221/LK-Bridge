/**
 * PERF-5 (issue #398): the parts of the fix that the ordinary shards can check.
 *
 * - The same-event check gives the same pairs whether it asks the date index for each event (the first
 *   {@link DATES_ASKED}) or reads the wiki's event dates once and looks them up by word, name and date (past that).
 * - A pass that writes after the bridge is listening writes in several revisions ({@link writeInSlices}): every
 *   operation once, in order, each revision the pass's own, the loop given a turn between them, and it stops between
 *   revisions when the wiki is detached.
 */
import { describe, expect, it } from 'vitest';
import { DATES_ASKED, SameEvents } from '../../src/wiki/checks/same-event.js';
import { writeInSlices } from '../../src/wiki/sliced-write.js';
import type { WikiService } from '../../src/wiki/service.js';
import { freshWiki, WIKI } from './helpers.js';

const AUTHOR = 'bridge (perf-5-test)';
const NAMES = ['Siege of Harrowmere', 'Second Siege of Harrowmere', 'Harrowmere Siege', 'Fall of Brackwater'];
const NOUNS = ['Council', 'Siege', 'Flood', 'Wedding', 'Treaty', 'Fire'];
const PLACES = ['Harrowmere', 'Brackwater', 'Ostrel', 'Vael'];

/** Events, many sharing names, words or days: `n` of them, created unchecked. */
function eventsWorld(n: number): { w: WikiService; ids: number[] } {
  const w = freshWiki();
  const ops: unknown[] = [];
  for (let i = 0; i < n; i++) {
    const ref = `$e${i}`;
    const name =
      i % 5 === 0
        ? NAMES[i % NAMES.length]!
        : `${NOUNS[i % NOUNS.length]} of ${PLACES[(i >> 1) % PLACES.length]} ${i % 7 === 0 ? 'the Elder' : ''}`.trim();
    const date =
      i % 9 === 0
        ? { kind: 'span', from: { kind: 'year', year: 880 }, to: { kind: 'year', year: 920 } }
        : { kind: 'exact', year: 880 + (i % 30), month: 'jan', day: 1 + (i % 3) };
    ops.push(
      { op: 'create_entity', ref, type: 'event', name, distinct: true },
      { op: 'set_fact', subject: ref, property: 'date', value: { date } },
    );
  }
  w.edit(WIKI, { author: 'importer', summary: 'events' }, ops);
  const ids = w.db
    .prepare<[], { id: number }>(
      "SELECT id FROM entities WHERE type_key = 'event' AND deleted = 0 ORDER BY id",
    )
    .all()
    .map((r) => r.id);
  return { w, ids };
}

describe('PERF-5: the same-event check over many events', () => {
  it('PERF-5 the same pairs whether each event asks the date index or the dates are read once', () => {
    const { w, ids } = eventsWorld(120);
    expect(ids.length).toBeGreaterThan(DATES_ASKED * 4);
    const wiki = w.wiki(WIKI).id;
    const keys = (s: SameEvents, id: number) =>
      s
        .matchesOf(id)
        .pairs.map((p) => p.key)
        .sort();
    // Each event read by a check of its own: always the date index.
    const alone = ids.map((id) => keys(new SameEvents(w.store, wiki), id));
    // One check reading them all: the index for the first few, then the dates read once.
    const one = new SameEvents(w.store, wiki);
    const together = ids.map((id) => keys(one, id));
    expect(together).toEqual(alone);
    // Pairs were found, so the comparison means something.
    expect(alone.flat().length).toBeGreaterThan(20);
    w.close();
  });
});

describe('PERF-5: writing after start-up in slices', () => {
  const tagOps = (w: WikiService, n: number) => {
    const ops: unknown[] = [];
    for (let i = 0; i < n; i++)
      ops.push({ op: 'create_entity', type: 'place', name: `Waystone ${i}`, distinct: true });
    w.edit(WIKI, { author: 'importer', summary: 'places' }, ops);
    return w.db
      .prepare<[], { uid: string }>("SELECT uid FROM entities WHERE type_key = 'place' ORDER BY id")
      .all()
      .map((r) => ({ op: 'add_tag', entity: r.uid, tag: 'perf-5' }));
  };

  it('PERF-5 every operation once, in order, in several revisions of the pass, the loop given turns', async () => {
    const w = freshWiki();
    const ops = tagOps(w, 200);
    let turns = 0;
    const ticker = setInterval(() => turns++, 0);
    const r = await writeInSlices(w, WIKI, AUTHOR, (part) => `Tags (part ${part})`, ops, {
      first: 10,
      targetMs: 1,
    });
    clearInterval(ticker);
    expect(r).toMatchObject({ written: 200, stopped: false });
    expect(r.revisions.length).toBeGreaterThan(2);
    const revs = w.db
      .prepare<[], { uid: string; author: string; summary: string; state: string }>(
        `SELECT uid, author, summary, state FROM revisions WHERE author = '${AUTHOR}' ORDER BY id`,
      )
      .all();
    expect(revs.map((x) => x.uid)).toEqual(r.revisions);
    expect(revs.map((x) => x.summary)).toEqual(r.revisions.map((_, i) => `Tags (part ${i + 1})`));
    expect(new Set(revs.map((x) => x.state))).not.toContain('draft');
    // Each place tagged once.
    expect(
      w.db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM tags WHERE tag = 'perf-5'").get()!.n,
    ).toBe(200);
    // The first revision holds the first slice; none holds more than twice the one before it.
    const sizes = w.db
      .prepare<[], { ops: string }>(`SELECT ops FROM revisions WHERE author = '${AUTHOR}' ORDER BY id`)
      .all()
      .map((x) => (JSON.parse(x.ops) as unknown[]).length);
    expect(sizes[0]).toBe(10);
    for (let i = 1; i < sizes.length; i++) expect(sizes[i]).toBeLessThanOrEqual(sizes[i - 1]! * 2);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(200);
    expect(turns).toBeGreaterThan(0);
    w.close();
  });

  it('PERF-5 a write stops between revisions once the wiki is detached, keeping what it applied', async () => {
    const w = freshWiki();
    const ops = tagOps(w, 100);
    let left = 2;
    const r = await writeInSlices(w, WIKI, AUTHOR, (part) => `Tags (part ${part})`, ops, {
      first: 10,
      targetMs: 0.001,
      alive: () => left-- > 0,
    });
    expect(r.stopped).toBe(true);
    expect(r.revisions.length).toBe(3);
    expect(r.written).toBeLessThan(100);
    expect(
      w.db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM tags WHERE tag = 'perf-5'").get()!.n,
    ).toBe(r.written);
    w.close();
  });
});
