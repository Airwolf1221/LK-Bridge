/**
 * DASH-11 (7): a corrected spelling isn't a former name. After `wiki_rename`'s correction the old words are kept as
 * neither a former name nor an alias (FB-133), so the old address says “This page’s address has changed”, never “You
 * followed a former name … was formerly …”. A real former name still says formerly.
 */
import { describe, expect, it } from 'vitest';
import { ADDRESS_CHANGED, resolve } from '../../src/wiki/reader.js';
import { day, importTypedWiki, WIKI } from './helpers.js';

const AGENT = { author: 'mcp:claude-desktop/writer' };

describe('DASH-11 an old address after a corrected spelling', () => {
  it('DASH-11 says the address has changed, not that it was a former name', () => {
    const w = importTypedWiki(1, { liveChecks: false });
    w.setPresent(WIKI, day(5410, 'jan', 1));
    const uid = w.edit(WIKI, AGENT, [{ op: 'create_entity', ref: '$e', type: 'place', name: 'Zedd Cairn' }])
      .refs.$e!;
    const old = w.entity(WIKI, uid).address;
    w.edit(WIKI, AGENT, [{ op: 'rename_entity', entity: uid, name: 'Zed Cairn', correction: true }]);
    const now = w.entity(WIKI, uid).address;
    expect(now).not.toBe(old);
    const r = resolve(w, WIKI, old);
    expect(r.uid).toBe(uid);
    expect(r.via).toEqual({ kind: 'address', words: ADDRESS_CHANGED, from: old });
    expect(JSON.stringify(r)).not.toMatch(/formerly/);
    expect(resolve(w, WIKI, now)).toEqual({ uid });
    w.close();
  });

  it('DASH-11 a real former name still says formerly', () => {
    const w = importTypedWiki(1, { liveChecks: false });
    w.setPresent(WIKI, day(5410, 'jan', 1));
    const uid = w.edit(WIKI, AGENT, [{ op: 'create_entity', ref: '$e', type: 'place', name: 'Old Cairn' }])
      .refs.$e!;
    const old = w.entity(WIKI, uid).address;
    w.edit(WIKI, AGENT, [
      { op: 'rename_entity', entity: uid, name: 'New Cairn', start: day(5400, 'jan', 1) },
    ]);
    expect(resolve(w, WIKI, old).via).toMatchObject({ kind: 'former', formerly: 'Old Cairn' });
    w.close();
  });
});
