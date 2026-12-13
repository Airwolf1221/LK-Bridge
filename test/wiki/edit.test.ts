/**
 * W3a (ADR 0112; design 5B): the edit planner. A kept anchor is an edit, a block without one an insert, an anchor missing
 * from a section sent whole a delete (only in a section edit), a new order a move. Mentions resolve by any name ever
 * held and are never guessed; fact references keep their fact whatever value is written.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent } from '../../src/wiki/content.js';
import { longestOrdered } from '../../src/wiki/edit.js';
import { blocksToMarkdown } from '../../src/wiki/markdown.js';
import type { WikiService } from '../../src/wiki/service.js';
import { freshWiki, WIKI } from './helpers.js';

const para = (text: string): BlockContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const heading = (text: string, level = 2): BlockContent => ({
  type: 'heading',
  level,
  content: [{ type: 'text', text }],
});
const author = { author: 'test' };

function seeded(): { w: WikiService; r: Record<string, string> } {
  const w = freshWiki();
  const res = w.edit(WIKI, author, [
    { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana al-Azraq', firstLife: '$m1' },
    { op: 'create_entity', ref: '$p', type: 'polity', name: 'Ayullid Caliphate' },
    { op: 'create_entity', ref: '$s1', type: 'place', name: 'Shenxia' },
    { op: 'create_entity', ref: '$s2', type: 'polity', name: 'Shenxia' },
    { op: 'set_fact', ref: '$title', subject: '$m1', property: 'title', value: { text: 'Sultana' } },
    { op: 'create_document', ref: '$bio', entity: '$m', name: 'Biography' },
    { op: 'insert_block', ref: '$h1', document: '$bio', content: heading('Early life') },
    { op: 'insert_block', ref: '$b1', document: '$bio', content: para('Born in Al-Qudah.') },
    { op: 'insert_block', ref: '$b2', document: '$bio', content: para('She rode north.') },
    { op: 'insert_block', ref: '$h2', document: '$bio', content: heading('Reign') },
    { op: 'insert_block', ref: '$b3', document: '$bio', content: para('She ruled long.') },
    {
      op: 'insert_block',
      ref: '$c1',
      document: '$bio',
      content: { ...para('A warning.'), frames: [{ kind: 'callout', key: 'k1', tone: 'warning' }] },
    },
  ]);
  w.edit(WIKI, author, [
    {
      op: 'rename_entity',
      entity: res.refs.$p!,
      name: 'Ayullid Sultanate',
      start: { kind: 'year', year: 900 },
    },
  ]);
  return { w, r: { ...res.refs } };
}

const md = (w: WikiService, doc: string) => blocksToMarkdown(w.document(doc).blocks, w.markdownContext());
const texts = (w: WikiService, doc: string) => w.document(doc).blocks.map((b) => b.text);

describe('planning an annotated Markdown edit', () => {
  it('reads a whole document back as no change at all (lossless)', () => {
    const { w, r } = seeded();
    const plan = w.planMarkdown(WIKI, { document: r.$bio!, markdown: md(w, r.$bio!), section: r.$bio! });
    expect(plan.ops).toEqual([]);
    expect(plan.unchanged).toBe(6);
  });

  it('edits only the block whose words changed, by its kept anchor', () => {
    const { w, r } = seeded();
    const plan = w.planMarkdown(WIKI, {
      document: r.$bio!,
      markdown: `<!-- ${r.$b1} -->\nBorn in **Al-Qudah**, in spring.\n\n<!-- ${r.$b2} -->\nShe rode north.`,
    });
    expect(plan.ops.map((o) => o.op)).toEqual(['edit_block']);
    expect(plan.edited).toEqual([r.$b1]);
    expect(plan.unchanged).toBe(1);
  });

  it('edits one block written without its anchor when the block is named', () => {
    const { w, r } = seeded();
    const plan = w.planMarkdown(WIKI, { document: r.$bio!, markdown: 'Born at sea.', block: r.$b1 });
    expect(plan.ops).toEqual([{ op: 'edit_block', block: r.$b1, content: para('Born at sea.') }]);
  });

  it('inserts a block written without an anchor where it stands, and applies in order', () => {
    const { w, r } = seeded();
    w.edit(
      WIKI,
      author,
      w.planMarkdown(WIKI, {
        document: r.$bio!,
        markdown: `<!-- ${r.$b1} -->\nBorn in Al-Qudah.\n\nA new paragraph.\n\nAnd another.\n\n<!-- ${r.$b2} -->\nShe rode north.`,
      }).ops,
    );
    expect(texts(w, r.$bio!).slice(0, 5)).toEqual([
      'Early life',
      'Born in Al-Qudah.',
      'A new paragraph.',
      'And another.',
      'She rode north.',
    ]);
  });

  it('deletes a block whose anchor is missing only in a section edit', () => {
    const { w, r } = seeded();
    const sent = `<!-- ${r.$h1} -->\n## Early life\n\n<!-- ${r.$b2} -->\nShe rode north.`;
    const run = w.planMarkdown(WIKI, { document: r.$bio!, markdown: sent });
    expect(run.deleted).toEqual([]);
    const section = w.planMarkdown(WIKI, { document: r.$bio!, markdown: sent, section: r.$h1 });
    expect(section.deleted).toEqual([r.$b1]);
    w.edit(WIKI, author, section.ops);
    expect(texts(w, r.$bio!)).toEqual([
      'Early life',
      'She rode north.',
      'Reign',
      'She ruled long.',
      'A warning.',
    ]);
  });

  it('moves blocks written in a new order, keeping the longest run already in order', () => {
    const { w, r } = seeded();
    const plan = w.planMarkdown(WIKI, {
      document: r.$bio!,
      markdown: `<!-- ${r.$b2} -->\nShe rode north.\n\n<!-- ${r.$b1} -->\nBorn in Al-Qudah.\n\n<!-- ${r.$h2} -->\n## Reign`,
    });
    expect(plan.moved).toHaveLength(1);
    expect(plan.edited).toEqual([]);
    w.edit(WIKI, author, plan.ops);
    expect(texts(w, r.$bio!).slice(1, 4)).toEqual(['She rode north.', 'Born in Al-Qudah.', 'Reign']);
    expect(longestOrdered([3, 1, 2, 5, 4])).toEqual([1, 2, 4]);
  });

  it('resolves a mention by a former name, refuses an ambiguous or unknown one naming the candidates', () => {
    const { w, r } = seeded();
    const plan = w.planMarkdown(WIKI, {
      document: r.$bio!,
      markdown: `<!-- ${r.$b1} -->\nBorn under the [[Ayullid Caliphate|caliphs]].`,
    });
    const c = (plan.ops[0] as { content: BlockContent }).content as { content: { entity?: string }[] };
    expect(c.content[1]!.entity).toBe(r.$p);
    const ambiguous = () =>
      w.planMarkdown(WIKI, { document: r.$bio!, markdown: `<!-- ${r.$b1} -->\nIn [[Shenxia]].` });
    expect(ambiguous).toThrow(/names 2 entities.*Shenxia \(e_.*\), Shenxia \(e_/);
    expect(() =>
      w.planMarkdown(WIKI, { document: r.$bio!, markdown: `<!-- ${r.$b1} -->\nIn [[Atlantis]].` }),
    ).toThrow(/No entity is or was called “Atlantis”/);
    // Written by uid, it is chosen.
    const byUid = w.planMarkdown(WIKI, {
      document: r.$bio!,
      markdown: `<!-- ${r.$b1} -->\nIn [[${r.$s2}|Shenxia]].`,
    });
    expect(JSON.stringify(byUid.ops)).toContain(r.$s2);
  });

  it('keeps a fact reference whatever value is written for it', () => {
    const { w, r } = seeded();
    const plan = w.planMarkdown(WIKI, {
      document: r.$bio!,
      markdown: `<!-- ${r.$b1} -->\nHer title: {{${r.$title}|Empress of Everything}}.`,
    });
    const c = (plan.ops[0] as { content: { content: unknown[] } }).content.content;
    expect(c[1]).toEqual({ type: 'fact', fact: r.$title });
  });

  it('puts a new block inside the callout it is written in, and a new callout where one is opened', () => {
    const { w, r } = seeded();
    const plan = w.planMarkdown(WIKI, {
      document: r.$bio!,
      markdown: `> [!WARNING]\n<!-- ${r.$c1} {"frames":[{"kind":"callout","key":"k1","tone":"warning"}]} -->\n> A warning.\n\n> More of the warning.\n\n> [!NOTE]\n> A note of its own.`,
    });
    const ins = plan.ops.filter((o) => o.op === 'insert_block') as { content: BlockContent }[];
    expect(ins[0]!.content.frames).toEqual([{ kind: 'callout', key: 'k1', tone: 'warning' }]);
    expect(ins[1]!.content.frames?.[0]).toMatchObject({ kind: 'callout', tone: 'note' });
    expect(ins[1]!.content.frames?.[0]!.key).not.toBe('k1');
  });

  it('refuses an anchor that is not a block of the document, and a part read by character', () => {
    const { w, r } = seeded();
    expect(() =>
      w.planMarkdown(WIKI, { document: r.$bio!, markdown: '<!-- b_0000000000000000 -->\nX' }),
    ).toThrow(/is not a block of/);
    expect(() =>
      w.planMarkdown(WIKI, {
        document: r.$bio!,
        markdown: `<!-- ${r.$b1} continued from character 10 of 99 -->\nX`,
      }),
    ).toThrow(/read in parts by character/);
  });

  it('edits a range of a large table’s rows in place', () => {
    const w = freshWiki();
    const cell = (t: string) => [{ type: 'text' as const, text: t }];
    const res = w.edit(WIKI, author, [
      { op: 'create_entity', ref: '$e', type: 'place', name: 'Al-Qudah' },
      { op: 'create_document', ref: '$d', entity: '$e', name: 'Notes' },
      {
        op: 'insert_block',
        ref: '$t',
        document: '$d',
        content: {
          type: 'table',
          headerRow: true,
          rows: [[cell('Year'), cell('Event')], ...[1, 2, 3, 4].map((n) => [cell(String(n)), cell(`e${n}`)])],
        },
      },
    ]);
    const t = res.refs.$t!;
    const plan = w.planMarkdown(WIKI, {
      document: res.refs.$d!,
      markdown: `<!-- ${t} rows 2–3 of 4 -->\n| Year | Event |\n| --- | --- |\n| 2 | second |\n| 3 | e3 |`,
    });
    const c = (plan.ops[0] as { content: { rows: { text: string }[][][] } }).content;
    expect(c.rows.map((row) => row.map((x) => x[0]?.text).join(':'))).toEqual([
      'Year:Event',
      '1:e1',
      '2:second',
      '3:e3',
      '4:e4',
    ]);
    expect(() =>
      w.planMarkdown(WIKI, {
        document: res.refs.$d!,
        markdown: `<!-- ${t} rows 2–3 of 9 -->\n| Year | Event |\n| --- | --- |\n| 2 | x |`,
      }),
    ).toThrow(/has 4 rows now, not 9/);
  });
});
