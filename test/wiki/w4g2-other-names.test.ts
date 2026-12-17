/**
 * W4g.2 (ADR 0138; the owner, 17 December 2026): the reader's “Also, at this date” lists each name once. The case:
 * Yue Bailu (e_w3zwka8sn643g8s6 on Arkona), a person with two lives, whose name Tamamo-no-Mae is held by the person,
 * by a life and by its life's own name, so the page listed it once per fact, with copies of the heading's own name.
 *
 * - Each distinct name once (case ignored); never the heading's name, nor the present name already shown.
 * - A name held by several facts keeps its strongest truth (true, then contested, unresolved, possibly) with its reason.
 * - The same at three as-of dates in turn: the line is computed afresh, never accumulated.
 */
import { describe, expect, it } from 'vitest';
import { seededRandom } from '../../src/wiki/ids.js';
import { entityPage, otherNamesOf, readDate } from '../../src/wiki/reader.js';
import { WikiService } from '../../src/wiki/service.js';
import { buildReaderWorld, buildYueBailu } from './reader-world.js';

const W = 'arkona';

const world = () => {
  let t = Date.UTC(2026, 11, 17);
  const svc = WikiService.open(':memory:', {
    now: () => (t += 1000),
    random: seededRandom(17),
    liveChecks: false,
  });
  buildReaderWorld(svc, W);
  return svc;
};

describe('“Also, at this date”: each name once', () => {
  it('otherNamesOf: distinct names, case ignored, the shown names left out, the strongest truth kept', () => {
    expect(
      otherNamesOf(
        [
          { name: 'Yue Bailu', truth: 'true' },
          { name: 'Tamamo-no-Mae', truth: 'possibly', reason: 'undated' },
          { name: 'tamamo-no-mae', truth: 'contested', reason: 'two sources disagree' },
          { name: 'Tamamo-no-Mae', truth: 'unresolved' },
          { name: 'YUE BAILU', truth: 'possibly' },
          { name: 'Lady Bailu', truth: 'possibly', reason: 'a guess' },
          { name: 'Lady Bailu', truth: 'possibly', reason: 'a later guess' },
        ],
        ['Yue Bailu', 'Yue Bailu'],
      ),
    ).toEqual([
      { name: 'tamamo-no-mae', truth: 'contested', reason: 'two sources disagree' },
      { name: 'Lady Bailu', truth: 'possibly', reason: 'a guess' },
    ]);
  });

  it('Yue Bailu: each name once, never the heading’s, at three dates in turn', () => {
    const svc = world();
    const uid = buildYueBailu(svc, W);
    // Before the fix, the person's and the lives' name facts were each listed: the heading's name among them. W5b.1
    // (ADR 0140, FB-057): the as-of answer itself now lists each name once, so the page has nothing to fold.
    const raw = svc.asOf(W, uid, readDate(svc, W, '5A 931').spec).names.filter((n) => n.truth !== 'false');
    expect(raw.filter((n) => n.name.toLowerCase() === 'tamamo-no-mae').length).toBe(1);

    for (const when of ['5A 931', '5A 650', 'Isar 5A 910', '5A 931']) {
      const page = entityPage(svc, W, uid, readDate(svc, W, when));
      const heading = page.name.name.toLowerCase();
      const others = page.otherNames.map((n) => n.name.toLowerCase());
      expect(new Set(others).size, when).toBe(others.length);
      expect(others, when).not.toContain(heading);
      if (page.presentName) expect(others, when).not.toContain(page.presentName.toLowerCase());
      expect(others.filter((n) => n === 'tamamo-no-mae').length, when).toBeLessThanOrEqual(1);
    }
    const now = entityPage(svc, W, uid, readDate(svc, W, '5A 931'));
    expect(now.name.name).toBe('Yue Bailu');
    // Her present name stands beside the heading already (“Known now as”), so the line has only the others, once each.
    expect(now.presentName).toBe('Tamamo-no-Mae');
    expect(now.otherNames.map((n) => n.name)).toEqual(['Lady Bailu']);
  });
});
