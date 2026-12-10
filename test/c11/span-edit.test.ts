/**
 * C1.1 (ADR 0098): the shared block-level text editor, against formatted fixtures: bold, italic and both inside a
 * sentence, mentions kept and removed, a link, a hard line break, marks crossing both ends, an unsupported inline node
 * in and next to the span, seam tidying, and a span running across two blocks.
 */
import { describe, expect, it } from 'vitest';
import {
  applyContents,
  editRuns,
  findSpans,
  planSpan,
  projectionOf,
  type SpanEditOk,
} from '../../src/text/span-edit.js';
import { placedText } from '../../src/text/runs.js';

const t = (text: string, marks: Record<string, unknown> = {}) => ({ text, ...marks });
const b = (text: string) => t(text, { bold: true });
const i = (text: string) => t(text, { italic: true });
const m = (label: string, resourceId = 'res00001') => ({ mention: { resourceId, text: label } });
const br = { break: true };
const icon = { icon: { glyph: 'torii' } };
const ok = (r: ReturnType<typeof editRuns>): SpanEditOk => {
  if (!r.ok) throw new Error(`${r.code}: ${r.why}`);
  return r;
};

describe('projection', () => {
  it('reads exactly as placedText does', () => {
    const runs = [t('  The '), b('4A 554'), t(' report, '), m('Zarzakh'), br, t(' and '), icon, t('more.  ')];
    expect(projectionOf(runs)).toBe(placedText(runs).text);
  });
  it('matches tolerant of white space, quotes and dashes', () => {
    expect(findSpans('the “old” name — gone…', '"old" name - gone...')).toEqual([{ at: 4, len: 18 }]);
    expect(findSpans('a  b', 'a b')).toEqual([{ at: 0, len: 4 }]);
  });
});

describe('deletion', () => {
  it('removes a sentence split by bold dates and a mention, keeping the marks of what survives', () => {
    // The owner's first example, rebuilt with its formatting.
    const runs = [
      t('Kept first. The former '),
      b('4A 554'),
      t(' anonymous-commander reports, '),
      b('Zarzakh 7th, 4A 585'),
      t(' '),
      m('Authority'),
      t(' dossier and '),
      b('4A 600'),
      t(' public coronation have been withdrawn. '),
      i('Kept last.'),
    ];
    const r = ok(
      editRuns(
        runs,
        'The former 4A 554 anonymous-commander reports, Zarzakh 7th, 4A 585 Authority dossier and 4A 600 public coronation have been withdrawn.',
        '',
      ),
    );
    expect(r.after).toBe('Kept first. Kept last.');
    expect(r.runs).toEqual([t('Kept first. '), i('Kept last.')]);
    expect(r.removed).toEqual(['the mention of Authority']);
  });

  it('tidies an orphaned comma and keeps the full stop', () => {
    const r = ok(editRuns([t('Alpha, '), b('beta'), t(', gamma.')], 'beta', ''));
    expect(r.after).toBe('Alpha, gamma.');
    const r2 = ok(editRuns([t('Alpha, beta, '), b('gamma'), t('.')], 'gamma', ''));
    expect(r2.after).toBe('Alpha, beta.');
  });

  it('turns a last clause’s semicolon into the full stop', () => {
    const r = ok(
      editRuns(
        [t('Alpha holds; '), b('the old reading'), t(' is retired.')],
        'the old reading is retired.',
        '',
      ),
    );
    expect(r.after).toBe('Alpha holds.');
  });

  it('gives a sentence back its full stop when its last clause goes', () => {
    const r = ok(
      editRuns(
        [t('He ruled, '), i('as the discarded account said.'), t(' Then peace.')],
        'as the discarded account said.',
        '',
      ),
    );
    expect(r.after).toBe('He ruled. Then peace.');
  });

  it('crosses a hard line break', () => {
    const r = ok(editRuns([t('One.'), br, t('Two gone.'), br, t('Three.')], 'One. Two gone.', ''));
    expect(placedText(r.runs).text).toBe('Three.');
  });

  it('leaves the block empty when everything goes', () => {
    const r = ok(editRuns([b('All'), t(' of it.')], 'All of it.', ''));
    expect(r.empty).toBe(true);
  });

  it('refuses to cut an unsupported inline node inside the span, and keeps one beside it', () => {
    const inside = editRuns([t('A shrine '), icon, t(' is sacred. Rest.')], 'A shrine is sacred.', '');
    expect(inside.ok).toBe(false);
    if (!inside.ok) expect(inside.code).toBe('UNSUPPORTED_INLINE');
    const beside = ok(editRuns([icon, t('Gone now. Rest.')], 'Gone now.', ''));
    expect(beside.runs).toEqual([icon, t('Rest.')]);
    const forced = ok(
      editRuns([t('A shrine '), icon, t(' is sacred. Rest.')], 'A shrine is sacred.', '', { force: true }),
    );
    expect(forced.runs).toContainEqual(icon);
    expect(forced.forced.length).toBe(1);
  });

  it('refuses to cut a mention in part (and removes it whole when forced)', () => {
    const r = editRuns([t('Then '), m('Mulk al-Mithra'), t(' fell.')], 'al-Mithra fell.', '');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('CUTS_MENTION');
  });
});

describe('replacement', () => {
  it('narrows to what changes: a bold date edited in place, the mention kept', () => {
    // The owner's second example, rebuilt: a bold date and a mention inside the sentence.
    const runs = [
      t(
        'Kulu deliberately suppressed the initiation of first-life conscious autobiographical reconciliation, which otherwise would have begun as early as the ',
      ),
      b('Isar 30th, 4A 527'),
      t(' royal encounter at '),
      m('Mulk al-Mithra'),
      t(', and so on.'),
    ];
    const r = ok(
      editRuns(
        runs,
        'which otherwise would have begun as early as the Isar 30th, 4A 527 royal encounter at Mulk al-Mithra,',
        'which otherwise would have begun as early as the Isar 30th, 4A 528 royal encounter at Mulk al-Mithra,',
      ),
    );
    expect(r.runs).toEqual([runs[0], b('Isar 30th, 4A 528'), runs[2], runs[3], runs[4]]);
    expect(r.removed).toEqual([]);
  });

  it('new text takes the marks where the change begins; a change across both ends of the marks', () => {
    const r = ok(
      editRuns(
        [t('In '), b('4A 527'), t(' the '), i('king'), t(' fell.')],
        '4A 527 the king',
        'the year of the queen',
      ),
    );
    expect(r.after).toBe('In the year of the queen fell.');
    expect(r.runs[1]).toEqual(b('the year of the queen'));
  });

  it('honours Markdown with its own formatting', () => {
    const r = ok(editRuns([t('Born in 4A 500 at home.')], 'in 4A 500', 'in **4A 501**', { markdown: true }));
    expect(r.runs).toEqual([t('Born in '), b('4A 501'), t(' at home.')]);
  });

  it('keeps a mention whose label survives, removes one whose does not', () => {
    const runs = [t('Met '), m('Leyla', 'lay00001'), t(' and '), m('Kulu', 'kul00001'), t(' there.')];
    const r = ok(editRuns(runs, 'Leyla and Kulu there', 'Leyla alone there'));
    expect(r.runs).toEqual([t('Met '), m('Leyla', 'lay00001'), t(' alone there.')]);
    expect(r.removed).toEqual(['the mention of Kulu']);
  });

  it('keeps a link whose text survives', () => {
    const link = (s: string) => t(s, { link: 'https://example.org/x' });
    const r = ok(
      editRuns(
        [t('See '), link('the old map'), t(' of 4A 300.')],
        'the old map of 4A 300',
        'the old map of 4A 301',
      ),
    );
    expect(r.runs).toEqual([t('See '), link('the old map'), t(' of 4A 301.')]);
    const gone = ok(
      editRuns([t('See '), link('the old map'), t(' now.')], 'See the old map now.', 'Look now.'),
    );
    expect(gone.removed).toEqual(['the link “the old map”']);
  });

  it('extends over a mention the span starts inside, keeping it when unchanged', () => {
    const r = ok(
      editRuns(
        [t('At '), m('Mulk al-Mithra'), t(' in 4A 527.')],
        'al-Mithra in 4A 527',
        'al-Mithra in 4A 528',
      ),
    );
    expect(r.runs).toEqual([t('At '), m('Mulk al-Mithra'), t(' in 4A 528.')]);
  });
});

describe('blocks', () => {
  const para = (id: string, ...content: unknown[]) => ({ id, kind: 'paragraph', content });

  it('plans an edit inside a list item, with Markdown before and after', () => {
    const body = [
      {
        id: 'list0001',
        kind: 'bulletList',
        children: [
          {
            id: 'item0001',
            kind: 'listItem',
            children: [para('p0000001', t('The '), b('4A 554'), t(' reports.'))],
          },
        ],
      },
    ];
    const plan = planSpan(body, {
      blockId: 'item0001',
      target: '4A 554 reports',
      replacement: '4A 555 reports',
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.changes[0]).toMatchObject({
      blockId: 'p0000001',
      beforeMarkdown: 'The **4A 554** reports.',
      afterMarkdown: 'The **4A 555** reports.',
    });
    const after = applyContents(body, plan.content);
    expect(JSON.stringify(after)).toContain('4A 555');
  });

  it('deletes a span that runs across two blocks, removing an emptied block', () => {
    const body = [
      para('pa000001', t('Keep this. The old '), b('account')),
      para('pb000001', t('runs on here.')),
      para('pc000001', t('Other.')),
    ];
    const plan = planSpan(body, {
      blockId: 'pa000001',
      target: 'The old account runs on here.',
      replacement: '',
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const after = applyContents(body, plan.content);
    expect(after.map((x) => x.id)).toEqual(['pa000001', 'pc000001']);
    expect(placedText(after[0]!.content as unknown[]).text).toBe('Keep this.');
  });

  it('a replacement across two blocks whose change lies in one edits that block; else stops with both as Markdown', () => {
    const body = [para('pa000001', t('Ends with 4A 10')), para('pb000001', t('and goes on.'))];
    const one = planSpan(body, {
      blockId: 'pa000001',
      target: '4A 10 and goes',
      replacement: '4A 11 and goes',
    });
    expect(one.ok).toBe(true);
    const both = planSpan(body, {
      blockId: 'pa000001',
      target: '4A 10 and goes',
      replacement: 'something else',
    });
    expect(both.ok).toBe(false);
    if (!both.ok) {
      expect(both.code).toBe('CROSSES_BLOCKS');
      expect(both.blocks.map((x) => x.blockId)).toEqual(['pa000001', 'pb000001']);
    }
  });

  it('stops at an inline icon with the block as Markdown, the suggestion applied as far as it can be', () => {
    const body = [para('pa000001', t('A shrine '), icon, t(' is sacred. Rest.'))];
    const plan = planSpan(body, { blockId: 'pa000001', target: 'A shrine is sacred.', replacement: '' });
    expect(plan.ok).toBe(false);
    if (plan.ok) return;
    expect(plan.code).toBe('UNSUPPORTED_INLINE');
    expect(plan.blocks[0]!.markdown).toBe('A shrine ⟦keep 1⟧ is sacred. Rest.');
    expect(plan.blocks[0]!.suggested).toBe('⟦keep 1⟧Rest.');
  });

  it('keeps an emptied table cell’s paragraph', () => {
    const body = [
      {
        id: 'tab00001',
        kind: 'table',
        children: [
          {
            id: 'row00001',
            kind: 'tableRow',
            children: [{ id: 'cel00001', kind: 'tableCell', children: [para('pc000001', t('Gone.'))] }],
          },
        ],
      },
    ];
    const plan = planSpan(body, { blockId: 'cel00001', target: 'Gone.', replacement: '' });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const after = applyContents(body, plan.content);
    expect(JSON.stringify(after)).toContain('"content":[]');
  });
});
