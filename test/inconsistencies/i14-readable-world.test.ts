/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- parsed JSON */
/**
 * I1.4 (ADR 0103, parts 10, 11 and 12) against the REAL stack on the mock LegendKeeper (never the live bridge, never
 * LegendKeeper), on the live cases of the owner's review (11 Dec):
 *
 * - part 11: a clean-up proposal is structured (a one-sentence summary, a question, a context) and short: over-long
 *   text is refused with how to shorten it, nothing recorded; what goes is kept as blocks (the heading, the paragraph,
 *   the list with its items, the cut as before and after), never one run of text.
 * - part 12: a question is one sentence of at most 200 characters, its context at most 300; each side's passage is
 *   stored and shown as its block.
 * - part 10: on a page in Yue Bailu's set, a removal whose only sign of design history is "rewrite" is refused.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { IDENTITY_KEYS } from '../packs/world.js';
import { SidebarModel } from '../resources/world.js';
import { C, f4bWorld, K, ownerClient, PROJECT, type F4bWorld } from '../consistency/world.js';

vi.setConfig({ testTimeout: 180_000 });

const X = { oratrice: 'oratr001', bailu: 'bailu001', court: 'qcourt01' } as const;
const t = (text: string) => ({ text });
const para = (id: string, text: string) => ({ id, kind: 'paragraph', content: [t(text)] });
const heading = (id: string, text: string) => ({ id, kind: 'heading', level: 2, content: [t(text)] });
const list = (id: string, ...items: string[]) => ({
  id,
  kind: 'bulletList',
  children: items.map((x, n) => ({
    id: `${id}i${n}`,
    kind: 'listItem',
    children: [para(`${id}p${n}`, x)],
  })),
});
const canon = {
  Status: 'Authoritative',
  'Continuity Type': 'CANON',
  Continuity: 'Main',
  Inheritance: 'None',
};
const CUT = 'The Oratrice was originally designed as a temple choir, per the earlier drafts.';
const SPARK = 'Before the rewrite, the Spark set the river in its bed.';
const CALIPH = 'In 4A 300 Harun al-Saffar ruled as Caliph of the Sands.';
const SULTAN = 'Sultan Harun al-Saffar received the envoys in 4A 300.';

let w: F4bWorld;
let owner: ReturnType<typeof ownerClient>;
const svc = () => w.stack.runtime.inconsistencies;

beforeAll(async () => {
  w = await f4bWorld({
    toolModes: 'seed',
    seed: (world) => {
      const source = (id: string, name: string) =>
        world.repo.seed({ id, name, parentId: C.humans, referenceType: 'General Source', tags: ['CANON'] });
      source(X.oratrice, '[BSRC] Saray Oratrice');
      source(X.bailu, '[BSRC] Yue Bailu - Spark Annals');
      source(X.court, '[BSRC] Court Rolls of the Sands');
    },
  });
  const props = (id: string, subject: string) =>
    w.sidebars.page(id, [
      SidebarModel.kv(
        `kv${id}`.slice(0, 8),
        'PROPERTIES',
        IDENTITY_KEYS.map(
          (k) =>
            [k, ({ ...canon, Subject: subject, 'Reference Type': 'General Source' } as any)[k] ?? ''] as [
              string,
              string,
            ],
        ),
      ),
      SidebarModel.links(`dp${id}`.slice(0, 8), 'Dependencies', []),
      SidebarModel.links(`rl${id}`.slice(0, 8), 'Related Sources', []),
      { id: `tg${id}`.slice(0, 8), kind: 'unsupported' as const, title: 'TAGS' },
    ]);
  props(X.oratrice, 'Saray Oratrice');
  props(X.bailu, 'Yue Bailu');
  props(X.court, 'Court Rolls of the Sands');
  w.setBody(X.oratrice, [
    heading('or1', 'Offices'),
    para('or2', `The Oratrice-Mother leads twelve Voices. ${CUT}`),
    heading('or3', 'Author-facing notes'),
    para('or4', 'The school was a guild of reciters in the drafts.'),
    list('or5', 'a temple', 'a library'),
  ]);
  w.setBody(X.bailu, [para('yb1', SPARK), para('yb2', 'The river has kept its bed since.')]);
  w.setBody(X.court, [para('qc1', CALIPH), para('qc2', SULTAN)]);
  w.rebuildTree();
  await w.snapshot();
  owner = ownerClient(w);
  await w.stack.runtime.cleanup.scan(PROJECT);
}, 240_000);
afterAll(async () => {
  await w?.close();
});

const proposals = async (pageId: string): Promise<any[]> =>
  ((await owner.get(`/cleanup/proposals?project=${PROJECT}&state=all`)).json.proposals as any[]).filter(
    (x) => x.page.id === pageId,
  );

describe('I1.4 part 11: a clean-up proposal, structured and readable', () => {
  let section: any;
  const propose = (extra: Record<string, unknown>) =>
    w.call('cleanup_propose', {
      project: PROJECT,
      page: X.oratrice,
      findings: [section.key],
      cuts: [{ blockId: 'or2', text: CUT }],
      accounting: [{ item: 'Oratrice', as: 'present' }],
      run: 'i14-read',
      ...extra,
    });

  beforeAll(async () => {
    const ctx = await w.callRead('cleanup_context', { project: PROJECT, page: X.oratrice });
    expect(ctx.isError, ctx.text).toBe(false);
    section = (ctx.body.findings as any[]).find((f) => f.heading === 'Author-facing notes');
    expect(section, JSON.stringify(ctx.body.findings)).toBeTruthy();
  });

  it('refuses over-long text with how to shorten it; nothing is recorded', async () => {
    // The live case: a "reason" of 1,400 characters that quoted everything it removed.
    const long = `The section repeats the drafts. ${'It lists every earlier draft of the school. '.repeat(30)}`;
    const cases: [Record<string, unknown>, string, RegExp][] = [
      [{ summary: long }, 'SUMMARY_TOO_LONG', /one sentence of at most 200 characters/u],
      [
        { summary: 'Removes the notes. It also cuts a sentence.' },
        'SUMMARY_TOO_LONG',
        /2 sentences: say what the removal does in one sentence/u,
      ],
      [
        { summary: 'Removes the notes.', question: 'Keep the list? Or move it to Design References?' },
        'QUESTION_TOO_LONG',
        /2 sentences/u,
      ],
      [{ summary: 'Removes the notes.', context: long }, 'CONTEXT_TOO_LONG', /at most 300/u],
      [{ reason: long }, 'REASON_TOO_LONG', /Put a one-sentence summary in summary/u],
    ];
    for (const [extra, code, msg] of cases) {
      const r = await propose(extra);
      expect(r.isError, `${code}: ${r.text}`).toBe(true);
      expect(r.body.error.code).toBe(code);
      expect(r.body.error.message).toMatch(msg);
      expect(r.body.error.message).toMatch(/Nothing was proposed\.$/u);
      expect(r.body.error.hint).toBeTruthy();
    }
    expect(await proposals(X.oratrice)).toEqual([]);
  });

  it('records the summary, question and context, and what goes as blocks', async () => {
    const r = await propose({
      summary: 'Removes the author-facing notes on the Saray Oratrice.',
      question: 'Should the list of drafts go to Design References instead?',
      context: 'Nothing in it stands elsewhere in current canon.',
    });
    expect(r.isError, r.text).toBe(false);
    expect(r.body.proposed.summary).toBe('Removes the author-facing notes on the Saray Oratrice.');
    const [p] = await proposals(X.oratrice);
    expect(p.summary).toBe('Removes the author-facing notes on the Saray Oratrice.');
    expect(p.question).toBe('Should the list of drafts go to Design References instead?');
    expect(p.context).toBe('Nothing in it stands elsewhere in current canon.');
    expect(p.removedBlocks, JSON.stringify(p.removedBlocks)).toEqual([
      { kind: 'heading', level: 2, text: 'Author-facing notes', blockId: 'or3' },
      { kind: 'paragraph', text: 'The school was a guild of reciters in the drafts.', blockId: 'or4' },
      {
        kind: 'list',
        ordered: false,
        blockId: 'or5',
        items: [
          { blocks: [{ kind: 'paragraph', text: 'a temple', blockId: 'or5p0' }] },
          { blocks: [{ kind: 'paragraph', text: 'a library', blockId: 'or5p1' }] },
        ],
      },
      {
        kind: 'cut',
        blockId: 'or2',
        before: `The Oratrice-Mother leads twelve Voices. ${CUT}`,
        removed: CUT,
        after: 'The Oratrice-Mother leads twelve Voices.',
      },
    ]);
  });

  it('a proposal made before I1.4 (a reason, no blocks) still reads: its headings and text, paragraph by paragraph', () => {
    const [p] = w.stack.db.prepare(`SELECT id FROM cleanup_proposals WHERE page_id = ?`).all(X.oratrice) as {
      id: string;
    }[];
    w.stack.db
      .prepare(
        `UPDATE cleanup_proposals SET removed_blocks = NULL, summary = '', reason = 'Design history.' WHERE id = ?`,
      )
      .run(p!.id);
    const view: any = w.stack.runtime.cleanup.proposals(PROJECT, { pageId: X.oratrice })[0];
    expect(view.removedBlocks).toBeNull();
    return proposals(X.oratrice).then(([q]) => {
      expect(q.summary).toBeUndefined();
      expect(q.reason).toBe('Design history.');
      expect(q.removedBlocks[0]).toEqual({ kind: 'heading', level: 2, text: 'Author-facing notes' });
      expect(q.removedBlocks.every((b: any) => b.kind === 'heading' || b.kind === 'paragraph')).toBe(true);
    });
  });
});

describe('I1.4 part 10: the Bailu rule counts the page', () => {
  it('“rewrite” on a page of Yue Bailu’s set is the Spark’s: the removal is refused (IN_WORLD_CONTEXT)', async () => {
    const r = await w.call('cleanup_propose', {
      project: PROJECT,
      page: X.bailu,
      cuts: [{ blockId: 'yb1', text: SPARK }],
      accounting: [],
      summary: 'Removes the pre-rewrite note.',
      run: 'i14-bailu',
    });
    expect(r.isError, r.text).toBe(true);
    expect(r.body.error.code).toBe('IN_WORLD_CONTEXT');
    expect(r.body.error.message).toMatch(/Spark’s in-world rewriting of history/u);
    expect(r.body.error.hint).toMatch(/Leave it/u);
    expect(await proposals(X.bailu)).toEqual([]);
    // The page is untouched.
    expect(JSON.stringify(w.repo.blocks.get(w.mainOf(X.bailu))!.blocks)).toContain(SPARK);
  });
});

describe('I1.4 part 12: a question, short, its sides as blocks', () => {
  const ask = (o: { question: string; context?: string }) =>
    svc()
      .context(PROJECT, `page:${K.harun}`, { limit: 500, offset: 0 })
      .then(async (ctx: any) => {
        const find = (re: RegExp) => ctx.passages.find((x: any) => re.test(x.excerpt));
        const a = find(/Caliph of the Sands/u);
        const b = find(/Sultan Harun/u);
        expect(a && b, JSON.stringify(ctx.passages.map((x: any) => x.excerpt))).toBeTruthy();
        return w.call('inconsistency_report', {
          project: PROJECT,
          subject: `page:${K.harun}`,
          aspect: 'title in 4A 300',
          conflict: 'Caliph or Sultan',
          reasoning: 'Neither page decides.',
          kind: 'question',
          run: 'i14-q',
          ...o,
          passages: [
            { passageId: a.passageId, role: 'side', side: 'Caliph of the Sands' },
            { passageId: b.passageId, role: 'side', side: 'Sultan' },
          ],
        });
      });

  it('refuses a question of two sentences or over 200 characters, and a context over 300, saying how to shorten', async () => {
    // The live case: a question that was a paragraph, listing both sides in it.
    const two = await ask({
      question:
        'Was Harun Caliph of the Sands in 4A 300? The court rolls call him Sultan in the same year, and the Polity Reference dates the Sultanate later.',
    });
    expect(two.isError, two.text).toBe(true);
    expect(two.body.error.code).toBe('QUESTION_TOO_LONG');
    expect(two.body.error.message).toMatch(/2 sentences: ask it in one sentence of at most 200 characters/u);
    expect(two.body.error.message).toMatch(/the sides are the options: never list them in it/u);
    const long = await ask({ question: `Which title did Harun hold in 4A 300${', at court'.repeat(20)}?` });
    expect(long.body.error.code).toBe('QUESTION_TOO_LONG');
    const ctx = await ask({ question: 'Which title did Harun hold in 4A 300?', context: 'x '.repeat(200) });
    expect(ctx.body.error.code).toBe('CONTEXT_TOO_LONG');
    expect(ctx.body.error.message).toMatch(/at most 300/u);
    expect(
      svc()
        .store.reports(PROJECT, { subjectKey: `page:${K.harun}` })
        .filter((r) => r.kind === 'question'),
    ).toEqual([]);
  });

  it('a short question is recorded with its context; each side carries its passage’s block', async () => {
    const r = await ask({
      question: 'Which title did Harun hold in 4A 300?',
      context: 'The Polity Reference dates the Sultanate from 4A 312.',
    });
    expect(r.isError, r.text).toBe(false);
    const key = `ir:${r.body.recorded.id}`;
    const item = (await owner.get(`/inconsistencies/item?project=${PROJECT}&key=${key}`)).json.item;
    expect(item, JSON.stringify(r.body)).toBeTruthy();
    expect(item.question).toBe('Which title did Harun hold in 4A 300?');
    expect(item.context).toBe('The Polity Reference dates the Sultanate from 4A 312.');
    const sides = (item.passages as any[]).filter((p) => p.role === 'side');
    expect(sides.map((p) => p.side)).toEqual(['Caliph of the Sands', 'Sultan']);
    expect(sides.map((p) => p.blocks)).toEqual([
      [{ kind: 'paragraph', text: CALIPH, blockId: 'qc1' }],
      [{ kind: 'paragraph', text: SULTAN, blockId: 'qc2' }],
    ]);
  });
});
