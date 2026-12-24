/**
 * W3a (ADR 0113; design 5D): revisions for agents. A preview says in words what would change (facts as sentences,
 * prose as word-level changes) and what depends on it, and keeps nothing; the store decides housekeeping from what
 * changed (only formatting, whitespace, link targets and spelling); a conflict names the one block or fact and shows how
 * it stands now; authors are recorded.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import type { WikiService } from '../../src/wiki/service.js';
import { isHousekeepingEdit, wordDiff } from '../../src/wiki/wording.js';
import { freshWiki, WIKI } from './helpers.js';

const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const t = (text: string, extra: Partial<Extract<Inline, { type: 'text' }>> = {}): Inline => ({
  type: 'text',
  text,
  ...extra,
});
const para = (text: string) => p(t(text));

function seeded(): { w: WikiService; r: Record<string, string> } {
  const w = freshWiki();
  const res = w.edit(WIKI, { author: 'mcp:claude-desktop/writer' }, [
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Azraq', firstLife: '$m1' },
    { op: 'create_entity', ref: '$q', type: 'place', name: 'Al-Qudah' },
    { op: 'set_fact', ref: '$title', subject: '$m1', property: 'title', value: { text: 'Sultana' } },
    { op: 'create_document', ref: '$bio', entity: '$m', name: 'Biography' },
    {
      op: 'insert_block',
      ref: '$b1',
      document: '$bio',
      content: p(
        t('Mehrana was born in '),
        { type: 'mention', entity: '$q', words: 'Al-Qudah' },
        t(' in the year 870, in sprign.'),
      ),
    },
    { op: 'insert_block', ref: '$b2', document: '$bio', content: para('She rode north with Leyla.') },
  ]);
  return { w, r: { ...res.refs } };
}

describe('housekeeping, decided by the store', () => {
  const base = p(
    t('Mehrana was born in '),
    { type: 'mention', entity: 'e_1', words: 'Al-Qudah' },
    t(' in 870, in sprign.'),
  );
  it.each<[string, BlockContent]>([
    [
      'a spelling fix',
      p(
        t('Mehrana was born in '),
        { type: 'mention', entity: 'e_1', words: 'Al-Qudah' },
        t(' in 870, in spring.'),
      ),
    ],
    [
      'formatting',
      p(
        t('Mehrana', { marks: ['bold'] }),
        t(' was born in '),
        { type: 'mention', entity: 'e_1', words: 'Al-Qudah' },
        t(' in 870, in sprign.'),
      ),
    ],
    [
      'whitespace and punctuation',
      p(
        t('Mehrana  was born in '),
        { type: 'mention', entity: 'e_1', words: 'Al-Qudah' },
        t(' in 870; in sprign!'),
      ),
    ],
    [
      'a link target',
      p(
        t('Mehrana', { href: 'https://example.org' }),
        t(' was born in '),
        { type: 'mention', entity: 'e_1', words: 'Al-Qudah' },
        t(' in 870, in sprign.'),
      ),
    ],
    [
      'a heading level or block kind',
      { type: 'heading', level: 3, content: (base as { content: Inline[] }).content },
    ],
  ])('%s is housekeeping', (_n, after) => {
    expect(isHousekeepingEdit(base, after)).toBe(true);
  });
  it.each<[string, BlockContent]>([
    [
      'a changed name',
      p(
        t('Mehrin was born in '),
        { type: 'mention', entity: 'e_1', words: 'Al-Qudah' },
        t(' in 870, in sprign.'),
      ),
    ],
    [
      'a changed number (a date)',
      p(
        t('Mehrana was born in '),
        { type: 'mention', entity: 'e_1', words: 'Al-Qudah' },
        t(' in 871, in sprign.'),
      ),
    ],
    [
      'a mention’s entity',
      p(
        t('Mehrana was born in '),
        { type: 'mention', entity: 'e_2', words: 'Al-Qudah' },
        t(' in 870, in sprign.'),
      ),
    ],
    [
      'a mention’s words',
      p(
        t('Mehrana was born in '),
        { type: 'mention', entity: 'e_1', words: 'the city' },
        t(' in 870, in sprign.'),
      ),
    ],
    [
      'a fact reference',
      p(
        t('Mehrana was born in '),
        { type: 'mention', entity: 'e_1', words: 'Al-Qudah' },
        t(' in 870, in sprign. '),
        { type: 'fact', fact: 'f_1' },
      ),
    ],
    [
      'a new word',
      p(
        t('Mehrana was born in '),
        { type: 'mention', entity: 'e_1', words: 'Al-Qudah' },
        t(' in 870, in early sprign.'),
      ),
    ],
    [
      'a different word',
      p(
        t('Mehrana was born in '),
        { type: 'mention', entity: 'e_1', words: 'Al-Qudah' },
        t(' in 870, in autumn.'),
      ),
    ],
    ['a block put in a secret', { ...base, frames: [{ kind: 'secret', key: 'k' }] }],
  ])('%s is not housekeeping', (_n, after) => {
    expect(isHousekeepingEdit(base, after)).toBe(false);
  });

  it('marks an applied revision from what it changed, whatever its author claimed, and refuses a false claim', () => {
    const { w, r } = seeded();
    const fix = w.edit(WIKI, { author: 'mcp:claude-desktop/writer' }, [
      {
        op: 'edit_block',
        block: r.$b1,
        content: p(
          t('Mehrana was born in '),
          { type: 'mention', entity: r.$q!, words: 'Al-Qudah' },
          t(' in the year 870, in spring.'),
        ),
      },
    ]);
    expect(w.revisions.revision(fix.revision).housekeeping).toBe(1);
    const real = w.edit(WIKI, { author: 'owner' }, [
      { op: 'edit_block', block: r.$b2, content: para('She rode south with Leyla.') },
    ]);
    expect(w.revisions.revision(real.revision).housekeeping).toBe(0);
    const moved = w.edit(WIKI, { author: 'owner' }, [{ op: 'move_block', block: r.$b2, before: r.$b1 }]);
    expect(w.revisions.revision(moved.revision).housekeeping).toBe(0);
    const inserted = w.edit(WIKI, { author: 'owner' }, [
      { op: 'insert_block', document: r.$bio, content: para('More.') },
    ]);
    expect(w.revisions.revision(inserted.revision).housekeeping).toBe(0);
    expect(() =>
      w.edit(WIKI, { author: 'claude', housekeeping: true }, [
        { op: 'edit_block', block: r.$b2, content: para('She rode west with Leyla.') },
      ]),
    ).toThrow(expect.objectContaining({ code: 'NOT_HOUSEKEEPING' }));
    expect(w.document(r.$bio!).blocks.map((b) => b.text)).not.toContain('She rode west with Leyla.');
  });
});

describe('a preview in words', () => {
  it('says facts as sentences and prose as word-level changes, lists what depends, and keeps nothing', () => {
    const { w, r } = seeded();
    // Something depends on the title fact: a block refers to it.
    w.edit(WIKI, { author: 'owner' }, [
      {
        op: 'insert_block',
        document: r.$bio,
        content: p(t('Her title: '), { type: 'fact', fact: r.$title! }),
      },
    ]);
    const rev = w.openRevision(WIKI, { author: 'mcp:claude-desktop/writer', summary: 'Crowning' });
    w.addOperations(rev, [
      { op: 'set_fact', fact: r.$title, value: { text: 'Queen' }, start: { kind: 'year', year: 900 } },
      { op: 'edit_block', block: r.$b2, content: para('She rode north alone.') },
      { op: 'create_entity', type: 'place', name: 'Qasr al-Bahr' },
    ]);
    const v = w.previewInWords(rev);
    expect(v.changes).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Mehrana al-Azraq’s title: Sultana → Queen, from \S* ?900 \(f_/),
        expect.stringMatching(/in “Biography” \(b_\w+\): She rode north \[-with Leyla-\]\{\+alone\+\}\./),
        expect.stringMatching(/^creates place “Qasr al-Bahr”/),
      ]),
    );
    expect(v.changes).toHaveLength(3);
    expect(v.housekeeping).toBe(false);
    expect(v.impact).toEqual([expect.objectContaining({ item: r.$title, dependents: 1 })]);
    expect(w.revisions.revision(rev).state).toBe('draft');
    expect(w.document(r.$bio!).blocks[1]!.text).toBe('She rode north with Leyla.');
  });

  it('cuts long unchanged stretches in a word diff', () => {
    const long = Array.from({ length: 60 }, (_, i) => `w${i}`).join(' ');
    const d = wordDiff(`${long} end.`, `${long} finish.`);
    expect(d.startsWith('…')).toBe(true);
    expect(d).toContain('[-end-]{+finish+}');
    expect(d.length).toBeLessThan(200);
  });
});

describe('a conflict', () => {
  // WRITE-1 (ADR 0164): the block is shown with the mark of the moment, to send back with the redone edit.
  it('names the one block changed since it was read and shows how it reads now, with its new mark; nothing is applied', () => {
    const { w, r } = seeded();
    const rev = w.openRevision(WIKI, { author: 'mcp:claude-desktop/writer' });
    w.addOperations(rev, [
      { op: 'edit_block', block: r.$b2, content: para('She rode east.') },
      { op: 'set_fact', fact: r.$title, value: { text: 'Queen' } },
    ]);
    w.edit(WIKI, { author: 'owner' }, [
      { op: 'edit_block', block: r.$b2, content: para('She rode north at dawn.') },
    ]);
    let err: unknown;
    try {
      w.apply(rev);
    } catch (e) {
      err = e;
    }
    expect(err).toMatchObject({ code: 'CONFLICT' });
    const msg = (err as Error).message;
    expect(msg).toContain(`block ${r.$b2}`);
    expect(msg).not.toContain(`fact ${r.$title}`);
    expect(msg).toContain(`<!-- ${r.$b2} @${w.readMark()} -->\nShe rode north at dawn.`);
    expect(w.factView(w.store.fact(r.$title!)).value).toBe('Sultana');
  });

  it('shows a fact in words', () => {
    const { w, r } = seeded();
    const rev = w.openRevision(WIKI, { author: 'mcp:claude-desktop/writer' });
    w.addOperations(rev, [{ op: 'set_fact', fact: r.$title, value: { text: 'Queen' } }]);
    w.edit(WIKI, { author: 'owner' }, [
      { op: 'set_fact', fact: r.$title, value: { text: 'Sultana Regnant' } },
    ]);
    expect(() => w.apply(rev)).toThrow(/fact f_\w+ now reads:\nMehrana al-Azraq’s title: Sultana Regnant/);
  });
});

describe('authors', () => {
  it('are recorded on each revision and shown with it', () => {
    const { w, r } = seeded();
    const rev = w.edit(WIKI, { author: 'owner' }, [
      { op: 'edit_block', block: r.$b2, content: para('She rode.') },
    ]);
    expect(w.revisionInWords(rev.revision)).toMatchObject({ author: 'owner', state: 'applied' });
    const first = w.db
      .prepare<[], { author: string }>('SELECT author FROM revisions ORDER BY id LIMIT 1')
      .get()!;
    expect(first.author).toBe('mcp:claude-desktop/writer');
  });
});
