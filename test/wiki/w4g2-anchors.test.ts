/**
 * W4g.2 (ADR 0138, FB-051): a block anchor written anywhere but on its own line is refused, never stored as words; the
 * once-only pass takes anchor text already stored in prose out, in one housekeeping revision that reverts exactly.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent } from '../../src/wiki/content.js';
import { ANCHOR_TEXT_REMOVED, runUpgrades } from '../../src/wiki/upgrades.js';
import type { WikiService } from '../../src/wiki/service.js';
import { freshWiki, WIKI } from './helpers.js';

const AGENT = { author: 'mcp:claude-desktop/writer' };
const OWNER = { author: 'owner' };
const para = (text: string): BlockContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const heading = (text: string): BlockContent => ({
  type: 'heading',
  level: 2,
  content: [{ type: 'text', text }],
});

function seeded(): { w: WikiService; r: Record<string, string> } {
  const w = freshWiki();
  const res = w.edit(WIKI, AGENT, [
    { op: 'create_entity', ref: '$m', type: 'place', name: 'Shenxia' },
    { op: 'create_document', ref: '$doc', entity: '$m', name: 'History' },
    { op: 'insert_block', ref: '$h', document: '$doc', content: heading('Early days') },
    { op: 'insert_block', ref: '$p', document: '$doc', content: para('The city rose by the river.') },
  ]);
  return { w, r: { ...res.refs } };
}

const textOf = (w: WikiService, uid: string) =>
  w.db.prepare<[string], { text: string }>('SELECT text FROM blocks WHERE uid = ?').get(uid)!.text;

describe('FB-051: an anchor is never words', () => {
  it('refuses an anchor at a heading’s end or inside a sentence, by Markdown or by operation', () => {
    const { w, r } = seeded();
    const plan = w.planMarkdown(WIKI, {
      document: r.$doc!,
      markdown: `<!-- ${r.$h} -->\n## Early days <!-- b_1wm8g8ahbh5gsg7w -->\n\n<!-- ${r.$p} -->\nThe city rose by the river.`,
    });
    expect(() => w.edit(WIKI, AGENT, plan.ops)).toThrow(
      /block anchor inside the words.*on a line of its own/,
    );
    expect(() =>
      w.edit(WIKI, AGENT, [
        { op: 'edit_block', block: r.$p!, content: para('The city <!-- b_2bmcjy2bz2fpbz1t --> rose.') },
      ]),
    ).toThrow(/b_2bmcjy2bz2fpbz1t/);
    expect(textOf(w, r.$h!)).toBe('Early days');
    // On its own line it is an anchor, as ever.
    const ok = w.planMarkdown(WIKI, {
      document: r.$doc!,
      markdown: `<!-- ${r.$h} -->\n## Early days\n\n<!-- ${r.$p} -->\nThe city rose by the great river.`,
    });
    w.edit(WIKI, AGENT, ok.ops);
    expect(textOf(w, r.$p!)).toBe('The city rose by the great river.');
  });

  it('the pass takes stored anchor text out in one revision, reverts exactly, and runs once', () => {
    const { w, r } = seeded();
    // Stored before FB-051: written straight into the rows, as the old path did.
    const stale = (uid: string, c: BlockContent, text: string) =>
      w.db.prepare('UPDATE blocks SET content = ?, text = ? WHERE uid = ?').run(JSON.stringify(c), text, uid);
    const h = heading('Early days <!-- b_1wm8g8ahbh5gsg7w -->');
    const p = para('The city <!-- b_n0kr8es20xwt21h3 --> rose by the river.<!-- b_sbkmv6pvzb3k6gm3 -->');
    stale(r.$h!, h, 'Early days <!-- b_1wm8g8ahbh5gsg7w -->');
    stale(r.$p!, p, 'The city <!-- b_n0kr8es20xwt21h3 --> rose by the river.<!-- b_sbkmv6pvzb3k6gm3 -->');
    w.db.prepare('DELETE FROM wiki_upgrades WHERE name = ?').run(ANCHOR_TEXT_REMOVED.name);
    const [first] = runUpgrades(w, [ANCHOR_TEXT_REMOVED]);
    expect(first!.counts).toEqual({ wikis: 1, blocks: 2, revisions: 1 });
    expect(textOf(w, r.$h!)).toBe('Early days');
    expect(textOf(w, r.$p!)).toBe('The city rose by the river.');
    // Once only: recorded, and a second run finds nothing to do.
    expect(runUpgrades(w, [ANCHOR_TEXT_REMOVED])).toEqual([]);
    w.db.prepare('DELETE FROM wiki_upgrades WHERE name = ?').run(ANCHOR_TEXT_REMOVED.name);
    expect(runUpgrades(w, [ANCHOR_TEXT_REMOVED])[0]!.counts).toEqual({ wikis: 1, blocks: 0, revisions: 0 });
    // The revision is on Review as housekeeping-sized prose and reverts to the stored words exactly.
    const rev = w.db
      .prepare<[], { uid: string; summary: string; housekeeping: number }>(
        "SELECT uid, summary, housekeeping FROM revisions WHERE summary LIKE 'Anchor text taken out%'",
      )
      .get()!;
    expect(rev.summary).toMatch(/2 blocks/);
    expect(rev.housekeeping).toBe(1);
    w.revert(WIKI, rev.uid, OWNER);
    expect(
      JSON.parse(
        w.db.prepare<[string], { content: string }>('SELECT content FROM blocks WHERE uid = ?').get(r.$h!)!
          .content,
      ),
    ).toEqual(h);
    expect(textOf(w, r.$p!)).toContain('<!-- b_n0kr8es20xwt21h3 -->');
  });
});
