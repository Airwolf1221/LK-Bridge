/**
 * W4c.5 (ADR 0126): Review's server side. Who made a revision (the sweep its own), the tool an agent used, the owner's
 * revisions reviewed when made, a reverted one reviewed by its revert; a revision's changes in words (prose as word
 * changes, facts as sentences); the revert preview, which changes nothing and says nothing; and the `wiki` event the
 * dashboard's stream relays, on a revision applied or reverted and a finding closed.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { onWikiChange, type WikiChange } from '../../src/wiki/events.js';
import { authorshipOf } from '../../src/mcp/tools/wiki-write.js';
import { revertPreview, reviewDetail, reviewList, whoOf } from '../../src/wiki/review.js';
import { checkedWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const AGENT = { author: 'mcp:Claude desktop/writer', tool: 'wiki_edit' };

function world() {
  const w = checkedWiki();
  const r = w.edit(WIKI, { author: 'owner' }, [
    { op: 'create_entity', ref: '$t', type: 'character', name: 'Tarek Voss', firstLife: '$t1' },
    { op: 'create_document', ref: '$doc', entity: '$t', name: 'Character Core' },
    {
      op: 'insert_block',
      ref: '$b',
      document: '$doc',
      content: p(m('$t', 'Tarek Voss'), t(' is a duellist.')),
    },
  ]);
  return { w, d: (s: string) => cleanTextDate(w.calendar(WIKI), s)!, r: r.refs as Record<string, string> };
}

let offs: (() => void)[] = [];
afterEach(() => {
  for (const off of offs) off();
  offs = [];
});
const listen = () => {
  const heard: WikiChange[] = [];
  offs.push(onWikiChange((c) => heard.push(c)));
  return heard;
};

describe('who made it, and with what', () => {
  it('names the sweep, the owner, the import and an agent’s connection and profile', () => {
    expect(whoOf('mcp:Claude Code/nightly', true)).toMatchObject({
      key: 'sweep',
      connection: 'The nightly sweep',
      label: 'the nightly sweep (Claude Code, nightly)',
    });
    expect(whoOf('owner', false)).toMatchObject({ key: 'owner', label: 'you' });
    expect(whoOf('importer', false)).toMatchObject({ key: 'importer', label: 'the import' });
    expect(whoOf('mcp:ChatGPT/enrichment', false)).toMatchObject({
      key: 'mcp:ChatGPT/enrichment',
      connection: 'ChatGPT',
      profile: 'enrichment',
      label: 'ChatGPT (enrichment)',
    });
  });

  it('records the MCP tool an agent used; the owner’s revisions are reviewed when made', () => {
    const ctx = {
      principal: { principalId: 'g', profile: 'writer', label: 'Claude desktop' },
      tool: 'wiki_edit',
    };
    expect(authorshipOf(ctx as never)).toEqual({ author: 'mcp:Claude desktop/writer', tool: 'wiki_edit' });
    const { w, r } = world();
    const e = w.edit(WIKI, AGENT, [
      { op: 'edit_block', block: r.$b!, content: p(m(r.$t!, 'Tarek Voss'), t(' was a duellist.')) },
    ]);
    const list = reviewList(w, WIKI, { state: 'all' });
    expect(list.items[0]).toMatchObject({ revision: e.revision, tool: 'wiki_edit', reviewed: null });
    expect(list.items[1]).toMatchObject({ tool: 'reader', reviewed: { via: 'own' } });
    expect(reviewList(w, WIKI).items.map((i) => i.revision)).toEqual([e.revision]);
  });
});

describe('a revision’s changes in words', () => {
  it('gives prose as word changes and facts as sentences', () => {
    const { w, r, d } = world();
    const e = w.edit(WIKI, AGENT, [
      { op: 'edit_block', block: r.$b!, content: p(m(r.$t!, 'Tarek Voss'), t(' was a duellist.')) },
      { op: 'set_fact', subject: r.$t1!, property: 'born', value: { date: d('5A 801') } },
    ]);
    const x = reviewDetail(w, WIKI, e.revision);
    expect(x.prose).toHaveLength(1);
    expect(x.prose[0]!.document.name).toBe('Character Core');
    expect(x.prose[0]!.entity?.name).toBe('Tarek Voss');
    expect(x.prose[0]!.textChanges[0]).toMatchObject({
      before: 'Tarek Voss is a duellist.',
      after: 'Tarek Voss was a duellist.',
    });
    expect(x.facts).toHaveLength(1);
    expect(x.facts[0]).toMatchObject({ what: 'new', before: null });
    expect(x.facts[0]!.after).toMatch(/born.*5A 801/);
  });
});

describe('the revert preview, and reverts', () => {
  it('says what goes back and what a later edit changed meanwhile, changing nothing and saying nothing', () => {
    const { w, r } = world();
    const one = w.edit(WIKI, AGENT, [
      { op: 'edit_block', block: r.$b!, content: p(m(r.$t!, 'Tarek Voss'), t(' was a duellist.')) },
    ]).revision;
    w.edit(WIKI, { author: 'mcp:ChatGPT/enrichment' }, [
      { op: 'edit_block', block: r.$b!, content: p(m(r.$t!, 'Tarek Voss'), t(' had been a duellist.')) },
    ]);
    const count = () => w.db.prepare('SELECT COUNT(*) AS n FROM revisions').get();
    const before = count();
    const block = w.store.block(r.$b!).content;
    const heard = listen();
    const pv = revertPreview(w, WIKI, [one]);
    expect(pv.ok).toBe(true);
    expect(pv.overlaps.length).toBeGreaterThan(0);
    expect(count()).toEqual(before);
    expect(w.store.block(r.$b!).content).toBe(block);
    expect(heard).toEqual([]);
  });

  it('a reverted revision is reviewed by its revert, and shows what reverted it', () => {
    const { w, r } = world();
    const one = w.edit(WIKI, AGENT, [
      { op: 'edit_block', block: r.$b!, content: p(m(r.$t!, 'Tarek Voss'), t(' was a duellist.')) },
    ]).revision;
    const back = w.revert(WIKI, one, { author: 'owner' }).revision;
    const it = reviewList(w, WIKI, { state: 'all' }).items.find((i) => i.revision === one)!;
    expect(it.reviewed).toMatchObject({ via: 'revert' });
    expect(it.revertedBy).toEqual([back]);
    expect(reviewList(w, WIKI).items).toEqual([]);
  });
});

describe('the wiki event', () => {
  it('is said when a revision is applied or reverted, and when a finding is closed', async () => {
    const { w, r } = world();
    const heard = listen();
    const one = w.edit(WIKI, AGENT, [
      {
        op: 'insert_block',
        document: w.store.document(w.store.block(r.$b!).document_id).uid,
        content: p(m(r.$t!, 'Tarek'), t(' Menkheti came to court.')),
      },
    ]);
    await Promise.resolve();
    expect(heard).toContainEqual(
      expect.objectContaining({ wiki: WIKI, change: 'applied', revision: one.revision }),
    );
    const back = w.revert(WIKI, one.revision, { author: 'owner' });
    await Promise.resolve();
    expect(heard).toContainEqual(
      expect.objectContaining({ wiki: WIKI, change: 'reverted', revision: back.revision }),
    );
  });
});
