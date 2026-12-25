/* eslint-disable @typescript-eslint/no-unsafe-assignment -- asymmetric matchers (expect.stringMatching) */
/**
 * FB-146, part 2 (issue #272; the owner's decision of 22 December 2026): loose ends where the owner works. A revision
 * on Review counts its open loose ends (never among its open findings, nor in what needs the owner) and lists them:
 * each with its words, the old value, and links to the passage and the editor; then what is worth reading, worked out
 * when opened. “Fine as it is” closes one for good; “All fine” the whole list, confirmed with its count. The owner's own
 * edit says what still has the old date and never blocks the save. The nightly sweep looks first at a page with an open
 * loose end, and raises none. Names are invented.
 */
import { describe, expect, it } from 'vitest';
import { allFine, fineAsItIs, FINE_AS_IT_IS, reviewLooseEnds } from '../../src/wiki/loose-ends-review.js';
import { WIKI_GUIDE } from '../../src/mcp/tools/wiki-write.js';
import { saveFacts } from '../../src/wiki/owner-facts.js';
import { reviewList } from '../../src/wiki/review.js';
import type { WikiService } from '../../src/wiki/service.js';
import { Sweeps } from '../../src/wiki/sweep.js';
import { checkedWiki, WIKI } from './helpers.js';
import { AGENT, para, text, world, written } from './fb146-world.js';

function corrected(seed = 272) {
  const w = checkedWiki(seed);
  const x = world(w);
  const r = w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: x.refs.$date!, value: { date: x.NEW } }]);
  return { w, ...x, revision: r.revision };
}

const itemOf = (w: WikiService, revision: string) =>
  reviewList(w, WIKI, {}, { limit: 50 }).items.find((i) => i.revision === revision)!;

describe('FB-146 loose ends on Review (part 2)', () => {
  it('FB-146 a revision on Review shows its open loose ends and they go as they are fixed', () => {
    const { w, refs, old, newWords, revision } = corrected();
    const item = itemOf(w, revision);
    expect(item.looseEnds).toBe(2);
    // Not among its open findings, nor in the number that needs the owner.
    expect(item.openFindings).toBe(0);
    expect(w.findings(WIKI, { state: 'open', notKind: 'loose_end', limit: 1 }).total).toBe(0);
    expect(w.findings(WIKI, { state: 'open', kind: 'loose_end', limit: 10 }).total).toBe(2);

    const list = reviewLooseEnds(w, WIKI, revision);
    expect(list.open.map((o) => o.item.uid)).toEqual([refs.$own, refs.$hers]);
    const own = list.open[0]!;
    expect(own).toMatchObject({
      finding: expect.stringMatching(/^fi_/),
      page: { uid: refs.$cor, name: 'The Coronation of Ilsa' },
      words: `It took place on ${old}.`,
      old,
    });
    // A link to the passage, and the same opened in the editor.
    expect(own.href).toMatch(new RegExp(`^/ui/w/[^#?]+/d_\\w+#${refs.$own}$`));
    expect(own.editHref).toMatch(new RegExp(`\\?edit=d_\\w+#${refs.$own}$`));
    // List B, worked out when opened: the place with a day-by-day role.
    expect(list.worthReading.map((e) => e.item.uid)).toContain(refs.$at);

    // Fixed in the words: it goes from the list by itself.
    w.edit(WIKI, AGENT, [
      { op: 'edit_block', block: refs.$own!, content: para(text(`It took place on ${newWords}.`)) },
    ]);
    expect(reviewLooseEnds(w, WIKI, revision).open.map((o) => o.item.uid)).toEqual([refs.$hers]);
    expect(itemOf(w, revision).looseEnds).toBe(1);
  });

  it('FB-146 a revision with none shows nothing', () => {
    const { w, refs } = corrected();
    const r = w.edit(WIKI, AGENT, [
      { op: 'edit_block', block: refs.$own!, content: para(text('It took place in the winter.')) },
    ]);
    expect(itemOf(w, r.revision).looseEnds).toBeUndefined();
    expect(reviewLooseEnds(w, WIKI, r.revision).open).toEqual([]);
  });

  it('FB-146 "Fine as it is" closes one for good', () => {
    const { w, refs, revision, NEW } = corrected();
    const own = reviewLooseEnds(w, WIKI, revision).open[0]!;
    const f = fineAsItIs(w, WIKI, own.finding, 'the account gives the day it was first planned');
    expect(f.state).toBe('resolved');
    expect(f.reason).toBe('the account gives the day it was first planned');
    expect(reviewLooseEnds(w, WIKI, revision).open.map((o) => o.item.uid)).toEqual([refs.$hers]);
    // With no reason, the owner's words for it.
    const hers = reviewLooseEnds(w, WIKI, revision).open[0]!;
    expect(fineAsItIs(w, WIKI, hers.finding).reason).toBe(FINE_AS_IT_IS);
    expect(itemOf(w, revision).looseEnds).toBeUndefined();
    // For good: the same words are not raised again by a later correction of the same value.
    const again = w.edit(WIKI, AGENT, [{ op: 'set_fact', fact: refs.$date!, value: { date: NEW } }]);
    expect(reviewLooseEnds(w, WIKI, again.revision).open).toEqual([]);
    // Closing it twice is refused, not done again.
    expect(() => fineAsItIs(w, WIKI, own.finding)).toThrow(/already resolved/);
  });

  it('FB-146 "All fine" closes the list once confirmed with its count, and is refused on another count', () => {
    const { w, revision } = corrected();
    expect(() => allFine(w, WIKI, revision, 3)).toThrow(/has 2 open loose ends now, not 3/);
    expect(reviewLooseEnds(w, WIKI, revision).open).toHaveLength(2);
    expect(allFine(w, WIKI, revision, 2)).toBe(2);
    expect(reviewLooseEnds(w, WIKI, revision).open).toEqual([]);
    expect(itemOf(w, revision).looseEnds).toBeUndefined();
  });

  it('FB-146 the owner\u2019s own edit says what still has the old date and never blocks the save', () => {
    const w = checkedWiki(272);
    const { refs, NEW, old } = world(w);
    const r = saveFacts(w, WIKI, {
      changes: [{ fact: refs.$date!, value: { date: { kind: 'point', text: written(w, NEW) } } }],
    });
    // Saved: the date moved, as one owner revision.
    expect(r.message).toMatch(/^Saved as r_/);
    expect(w.factView(w.store.fact(refs.$date!)).value).not.toContain(old);
    // The quiet note, with a link to the first passage; not counted among the checks' findings.
    expect(r.looseEnds).toEqual({
      note: `2 passages still say ${old}.`,
      href: expect.stringMatching(new RegExp(`#${refs.$own}$`)),
    });
    expect(r.findings.filter((f) => f.kind === 'loose_end')).toEqual([]);
    expect(r.message).not.toMatch(/things? to look at/);
    // A save that leaves none says nothing of it.
    const quiet = saveFacts(w, WIKI, {
      changes: [{ fact: refs.$date!, value: { date: { kind: 'point', text: written(w, NEW) } } }],
    });
    expect(quiet.looseEnds).toBeUndefined();
  });

  it('FB-146 the nightly sweep looks first at a page with an open loose end, and raises none', () => {
    const { w, refs } = corrected();
    const sweeps = new Sweeps(w, WIKI, 'mcp:night');
    const before = w.findings(WIKI, { state: 'all', limit: 1 }).total;
    const out = sweeps.next({ limit: 2, cap: 50 });
    // The two pages holding a loose end come first: the coronation's own and Ilsa's.
    expect(out.entities.map((e) => e.entity).sort()).toEqual([refs.$cor, refs.$ilsa].sort());
    const cor = out.entities.find((e) => e.entity === refs.$cor)!;
    expect(cor.why).toMatch(/^an open loose end to work through/);
    expect(cor.looseEnds).toEqual([
      expect.objectContaining({ words: expect.stringContaining('It took place on') }),
    ]);
    // The rest are the ordinary due pages, after them, without loose ends.
    const rest = sweeps.next({ run: out.run, limit: 5, cap: 50 });
    expect(rest.entities.every((e) => !('looseEnds' in e))).toBe(true);
    expect(w.findings(WIKI, { state: 'all', limit: 1 }).total).toBe(before);
    expect(WIKI_GUIDE.nightly).toMatch(/open loose ends first: raise none/);
    expect(WIKI_GUIDE.nightly!.length).toBeLessThan(1600);
  });

  it('FB-146 the nightly guide tells agents to resolve a loose end that is right as it is', () => {
    // FB-146c (#399): one left open would come first every night, so the topic and the handout both say resolve it.
    expect(WIKI_GUIDE.nightly).toMatch(/right as it is with wiki_findings resolve and a reason/);
    expect(WIKI_GUIDE.nightly!.length).toBeLessThan(1600);
    const { w, refs } = corrected();
    const out = new Sweeps(w, WIKI, 'mcp:night').next({ limit: 2, cap: 50 });
    const cor = out.entities.find((e) => e.entity === refs.$cor)!;
    expect(cor.why).toMatch(/right as it is \(wiki_findings resolve, with a reason\)/);
  });
});
