/**
 * W4a (ADR 0119), the trial's loose ends L3 to L5 (L1 and L2 are in import/w3b2-placeholder-names.test.ts):
 *
 * - L3. A revert of several revisions together is ONE revision: all or none, shown once on Review, reverted back as a
 *   unit.
 * - L4. “Also unlinked in this block” names the entity a name already finds (“Salahad Desert (e_…, place)”).
 * - L5. A document's rename is in a revision's list of changes, also when the same revision moves the document.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { alsoUnlinkedWords } from '../../src/wiki/revisions.js';
import { checkedWiki, freshWiki, WIKI } from './helpers.js';

const t = (text: string): Inline => ({ type: 'text', text });
const m = (entity: string, words: string): Inline => ({ type: 'mention', entity, words });
const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const owner = { author: 'owner' };
const agent = { author: 'mcp:claude-desktop/writer' };

describe('L3: reverting together makes one revision', () => {
  it('one revision, all or none, on Review once, and reverted back as a unit', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$e', type: 'place', name: 'Qadir' },
      { op: 'create_document', ref: '$d', entity: '$e', name: 'Overview' },
      { op: 'insert_block', ref: '$b', document: '$d', content: p(t('Walls of clay.')) },
    ]).refs;
    const one = w.edit(WIKI, agent, [{ op: 'edit_block', block: r.$b, content: p(t('Walls of stone.')) }]);
    const two = w.edit(WIKI, agent, [{ op: 'edit_block', block: r.$b, content: p(t('Walls of bronze.')) }]);
    const before = w.reviewPage(WIKI).total;
    const back = w.revertTogether(WIKI, [one.revision, two.revision], owner);
    expect(w.reviewPage(WIKI).total).toBe(before + 1);
    expect(back.revert?.together).toEqual([two.revision, one.revision]);
    expect(w.document(r.$d!).blocks[0]!.text).toBe('Walls of clay.');
    const page = w.reviewPage(WIKI).revisions;
    const shown = page.find((x) => x.revision === back.revision)!;
    expect(shown.revertsTogether).toEqual([two.revision, one.revision]);
    expect(shown.summary).toBe(`Revert ${two.revision} and ${one.revision} together`);
    for (const x of [one.revision, two.revision])
      expect(page.find((y) => y.revision === x)!.revertedBy).toEqual([back.revision]);
    // Reverted back as a unit: both edits stand again.
    w.revert(WIKI, back.revision, owner);
    expect(w.document(r.$d!).blocks[0]!.text).toBe('Walls of bronze.');
  });

  it('all or none: a revision that cannot be reverted refuses them all, and nothing is written', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$e', type: 'place', name: 'Qadir' },
      { op: 'create_document', ref: '$d', entity: '$e', name: 'Overview' },
      { op: 'insert_block', ref: '$b', document: '$d', content: p(t('Walls of clay.')) },
    ]).refs;
    const one = w.edit(WIKI, owner, [{ op: 'edit_block', block: r.$b, content: p(t('Walls of stone.')) }]);
    const draft = w.openRevision(WIKI, agent);
    const total = w.reviewPage(WIKI).total;
    expect(() => w.revertTogether(WIKI, [one.revision, draft], owner)).toThrow(/only an applied revision/);
    expect(w.reviewPage(WIKI).total).toBe(total);
    expect(w.document(r.$d!).blocks[0]!.text).toBe('Walls of stone.');
  });
});

describe('L4: also unlinked names the entity a name finds', () => {
  it('lists the entity, and says it in words', () => {
    const w = checkedWiki();
    const r = w.edit(WIKI, { author: 'importer' }, [
      { op: 'create_entity', ref: '$s', type: 'place', name: 'Salahad Desert' },
      { op: 'create_entity', ref: '$q', type: 'character', name: 'Qasim' },
      { op: 'create_document', ref: '$doc', entity: '$q', name: 'Biography' },
      { op: 'insert_block', ref: '$b', document: '$doc', content: p(t('Qasim crossed the Salahad Desert.')) },
    ]).refs;
    const e = w.edit(WIKI, agent, [
      {
        op: 'edit_block',
        block: r.$b,
        content: p(m(r.$q!, 'Qasim'), t(' crossed the Salahad Desert.')),
      },
    ]);
    expect(e.alsoUnlinked).toEqual([
      {
        block: r.$b,
        names: ['Salahad Desert'],
        entities: [{ name: 'Salahad Desert', uid: r.$s, type: 'place' }],
      },
    ]);
    expect(alsoUnlinkedWords(e.alsoUnlinked!)).toBe(
      `also unlinked in ${r.$b}: “Salahad Desert” (${r.$s}, place)`,
    );
  });
});

describe('L5: a document rename is in the list of changes', () => {
  it('a rename alone, and a rename with a move in the same revision', () => {
    const w = freshWiki();
    const r = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$emp', type: 'polity', name: 'Salahad Empire' },
      { op: 'create_document', ref: '$d', entity: '$emp', name: 'Desert' },
      { op: 'insert_block', document: '$d', content: p(t('Sand.')) },
    ]).refs;
    const renamed = w.edit(WIKI, owner, [{ op: 'update_document', document: r.$d, name: 'Sands' }]);
    expect(w.revisionInWords(renamed.revision).changes).toEqual([
      `renames document “Desert” of Salahad Empire to “Sands” (${r.$d})`,
    ]);
    const moved = w.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$des', type: 'place', name: 'Salahad Desert' },
      { op: 'rehome_document', document: r.$d, to: '$des' },
      { op: 'update_document', document: r.$d, name: 'Region' },
    ]);
    expect(w.revisionInWords(moved.revision).changes).toContain(
      `moves document “Sands” from Salahad Empire to Salahad Desert and renames it “Region” (${r.$d})`,
    );
  });
});
