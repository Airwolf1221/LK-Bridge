import { expect, it } from 'vitest';
import { freshWiki, WIKI } from './helpers.js';
import { AGENT } from './w5a-tools.js';
import { onWikiChange, type WikiChange } from '../../src/wiki/events.js';
import { markReviewed } from '../../src/wiki/review.js';
import { resultLabels } from '../../src/wiki/reader.js';
it('sends event and review ids only after successful writes and reads result labels in one wiki', async () => {
  const w = freshWiki();
  const notifications: WikiChange[] = [];
  const off = onWikiChange((c) => notifications.push(c));
  try {
    const r = w.edit(WIKI, AGENT, [
      { op: 'create_entity', ref: '$e', type: 'event', name: 'The tide turns' },
    ]);
    const uid = r.refs.$e!;
    await Promise.resolve();
    expect(notifications[0]?.scope?.events).toEqual([uid]);
    expect(() => markReviewed(w, WIKI, [r.revision, 'r_missing'])).toThrow();
    expect(markReviewed(w, WIKI, [r.revision])).toBe(1);
    expect(markReviewed(w, WIKI, [r.revision])).toBe(0);
    await Promise.resolve();
    expect(notifications.slice(1)).toEqual([
      { wiki: WIKI, change: 'review', scope: { reviews: [r.revision] } },
    ]);
    expect(resultLabels(w, WIKI, [uid])).toMatchObject([{ uid, name: 'The tide turns', description: null }]);
    expect(() => resultLabels(w, WIKI, Array<string>(151).fill(uid))).toThrow();
    expect(() => resultLabels(w, WIKI, ['not an id'])).toThrow();
  } finally {
    off();
    w.close();
  }
});
