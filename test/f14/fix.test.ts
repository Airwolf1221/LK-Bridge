/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return -- tool results and LK blocks are untyped JSON */
/**
 * v3 F14 (ADR 0084, Parts C and D): the fix. One job per page (three findings across two documents and the sidebar);
 * a dry run writes nothing; only the mentions change (every other run, mark, link, mention and block byte for byte);
 * read back; a block changed since the audit is skipped and recorded, never overwritten; a stale If-Match is refused;
 * an interrupted run never applies an edit twice; the sidebar through facts at its version; the tool's selection,
 * PLAN_CHANGED and PROSE_FINDING_NOT_FIXABLE; the propose scope; the automation codes at Propose and Apply.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Finding } from '../../src/audits/types.js';
import { PROPOSE_ONLY, CATALOGUE } from '../../src/automation/registry.js';
import { withAutomationGovernance } from '../automation/world.js';
import { f14World, K14, ownerClient, PROJECT, type F14World } from './world.js';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

type Obj = Record<string, any>;
let w: F14World;

const audits = () => w.stack.runtime.audits;
const open = (page: string, codes = ['chronology_prose_kcy', 'chronology_prose_old_date']): Finding[] =>
  audits().store.list(PROJECT, { code: codes, pageId: page, state: 'open', limit: 500 }).findings;
const blocksOf = (doc: string): Obj[] => w.repo.blocks.get(doc)!.blocks as Obj[];
const block = (doc: string, id: string) => blocksOf(doc).find((b) => b.id === id)!;
const scope = (page: string) =>
  ((w.sidebars.pages.get(page)!.props[0] as any).rows as Obj[]).find((r) => r.key === 'Temporal Scope')!;
const writes = (from: number) => w.stack.mock.calls.slice(from).filter((c) => c.method !== 'GET');

beforeAll(async () => {
  w = await f14World();
  const { before } = await w.migrate();
  await ownerClient(w).post('/chronology/migration-map', {
    confirm: true,
    project: PROJECT,
    snapshotId: before,
  });
  await audits().run(PROJECT, 'manual');
});
afterAll(async () => {
  await w?.close();
});

describe('the tool: chronology_prose_fix', () => {
  it('a dry run writes nothing, and gives the plan, its selection and the cost', async () => {
    const n = w.mockCalls();
    const r = await w.call('chronology_prose_fix', { project: 'test', page: K14.prose, dryRun: true });
    expect(r.isError, r.text).toBe(false);
    expect(writes(n)).toEqual([]);
    const b = r.body as Obj;
    expect(b.selection.planVersion).toMatch(/^pv1-/);
    expect(b.selection.items.length).toBe(open(K14.prose).length);
    expect(b.cost).toMatchObject({ reads: 2, readBacks: 2, discovery: expect.stringContaining('none') });
    expect(b.cost.writes).toBeGreaterThan(0);
    // Each finding carries its evidence: the map and the chronology rows it came from.
    const oldDate = (b.findings as Obj[]).find((f) => f.code === 'chronology_prose_old_date')!;
    expect(oldDate.evidence.mapId).toMatch(/^cmm_/);
    expect(oldDate.evidence.rows.length).toBeGreaterThan(0);
  });

  it('refuses review and unreadable findings (PROSE_FINDING_NOT_FIXABLE)', async () => {
    const review = audits().store.list(PROJECT, {
      code: ['chronology_prose_review'],
      pageId: K14.prose,
      limit: 5,
    }).findings[0]!;
    const r = await w.call('chronology_prose_fix', { project: 'test', findingIds: [review.id] });
    expect(r.isError).toBe(true);
    expect((r.body as Obj).error.code).toBe('PROSE_FINDING_NOT_FIXABLE');
  });

  it('only and exclude need the dry run’s planVersion; a changed plan is refused (PLAN_CHANGED)', async () => {
    const dry = (await w.call('chronology_prose_fix', { project: 'test', page: K14.twoDocs, dryRun: true }))
      .body as Obj;
    const items = dry.selection.items as { id: string }[];
    expect(items.length).toBe(3); // two documents and the sidebar
    const r = await w.call('chronology_prose_fix', {
      project: 'test',
      page: K14.twoDocs,
      exclude: [items[0]!.id],
      planVersion: 'pv1-000000000000000000000000',
    });
    expect((r.body as Obj).error.code).toBe('PLAN_CHANGED');
  });

  it('a page with three findings across two documents and its sidebar is ONE job, and only the mentions change', async () => {
    const before2 = structuredClone(blocksOf(w.secondDoc));
    const main = w.mainOf(K14.twoDocs);
    const beforeMain = structuredClone(blocksOf(main));
    const jobsBefore = w.stack.runtime.engine.queries.listJobs(PROJECT, { limit: 100 }).length;
    const n = w.mockCalls();
    const r = await w.call('chronology_prose_fix', { project: 'test', page: K14.twoDocs });
    expect(r.isError, r.text).toBe(false);
    expect((r.body as Obj).status).toBe('written');
    expect((r.body as Obj).verified).toBe(true);
    // One read of the page in the lock serves the page check and the whole-sidebar check (no listProperties): the
    // page is read by the plan and in the lock before the field's write, and the rows once (their version, If-Match).
    const calls = w.stack.mock.calls.slice(n);
    const patch = calls.findIndex((c) => c.method === 'PATCH');
    const beforeWrite = calls
      .slice(0, patch)
      .map((c) => `${c.method} ${c.path.replace(/^.*\/resources\//, '')}`);
    expect(beforeWrite.filter((c) => /^GET [^/]+\/$/.test(c))).toHaveLength(2);
    expect(beforeWrite.filter((c) => /\/properties\/$/.test(c))).toHaveLength(0);
    expect(beforeWrite.filter((c) => /\/rows\/$/.test(c))).toHaveLength(1);
    const jobs = w.stack.runtime.engine.queries.listJobs(PROJECT, { limit: 100 });
    expect(jobs.length - jobsBefore).toBe(1);
    expect(block(main, 'td2').content).toEqual([
      { text: 'The river quarter was walled on Camue 3rd, 4A 200.' },
    ]);
    expect(block(w.secondDoc, 'td3').content).toEqual([
      { text: 'Its first market met on Camue 1st, 4A 50.' },
    ]);
    // Every other block byte for byte.
    expect(blocksOf(main).filter((b) => b.id !== 'td2')).toEqual(beforeMain.filter((b) => b.id !== 'td2'));
    expect(blocksOf(w.secondDoc).filter((b) => b.id !== 'td3')).toEqual(
      before2.filter((b) => b.id !== 'td3'),
    );
    // The sidebar through the facts write.
    expect(scope(K14.twoDocs).content).toEqual([{ text: 'Walled Camue 3rd, 4A 200' }]);
    // Last Major Revision by the rule (auto): number-only substitutions are not a major revision.
    expect(String((r.body as Obj).lastMajorRevision)).toMatch(/skipped|not set/);
  });

  it('keeps every other run, mark, link and mention; skips a block changed since the audit; reads back', async () => {
    const doc = w.mainOf(K14.prose);
    // pb13 was edited in the app since the audit: its finding is skipped, the newer text kept.
    const b = w.repo.blocks.get(doc)!;
    w.repo.blocks.set(doc, {
      version: b.version + 1,
      blocks: (b.blocks as Obj[]).map((x) =>
        x.id === 'pb13'
          ? { ...x, content: [{ text: 'The coronation fell on Highsun 9th, 4A 800, the chronicle says.' }] }
          : x,
      ),
    });
    const before = structuredClone(blocksOf(doc));
    const r = await w.call('chronology_prose_fix', { project: 'test', page: K14.prose });
    expect(r.isError, r.text).toBe(false);
    const body = r.body as Obj;
    expect(body.verified).toBe(true);
    const skipped = (body.findings as Obj[]).filter((f) => f.outcome === 'skipped');
    expect(skipped.map((f) => f.from)).toEqual(['Highsun 4th, 4A 800']);
    expect(skipped[0]!.why).toMatch(/changed since the audit/);
    expect(block(doc, 'pb13').content).toEqual([
      { text: 'The coronation fell on Highsun 9th, 4A 800, the chronicle says.' },
    ]);
    expect(block(doc, 'pb2').content).toEqual([
      { mention: expect.objectContaining({ resourceId: 'yasmcor1', text: 'Yasmin al-Naim' }) },
      { text: ' arrived on ' },
      { text: 'Camue 3rd, 4A 200', bold: true },
      { text: ' with the envoys.' },
    ]);
    expect(block(doc, 'pb3').content).toEqual([
      { text: 'The reading room opened on ' },
      { text: 'Azah 1st, 4A 900 (1,251,207 KCY)', link: 'https://example.org/archive' },
      { text: '.' },
    ]);
    expect(block(doc, 'pb1').content).toEqual([
      { text: 'The archive was founded on Camue 1st, 4A 50 (1,250,357 KCY), by the river.' },
    ]);
    // v3 F14.2 (A1): pb9's words ("bells") are the old row's ("The bells ring", now Camue 3rd, 4A 150), not the
    // current row's ("The siege of the gate"): an old date now, fixed with the rest.
    expect(block(doc, 'pb9').content).toEqual([{ text: 'The bells rang on Camue 3rd, 4A 150.' }]);
    // C1.1: the date split across a bold run is fixed, and the bold kept where the span begins.
    expect(block(doc, 'pb16').content).toEqual([
      { text: 'The walls fell on Camue 3rd, 4A ' },
      { text: '200', bold: true },
      { text: ' at dusk.' },
    ]);
    // The review and unreadable blocks, the quotation and the non-current section: untouched.
    for (const id of ['pb4', 'pb6', 'pb8', 'pb10', 'pb14', 'pb15', 'pb17', 'pb18'])
      expect(block(doc, id)).toEqual(before.find((x) => x.id === id));
    expect(scope(K14.prose).content).toEqual([{ text: 'Founded Camue 1st, 4A 50; still standing' }]);
    expect((body.leftForReview as Obj[]).length).toBeGreaterThan(0);
  });

  it('is idempotent: a page whose findings are applied writes nothing', async () => {
    const n = w.mockCalls();
    const r = await w.call('chronology_prose_fix', { project: 'test', page: K14.prose });
    expect(r.isError, r.text).toBe(false);
    expect(writes(n)).toEqual([]);
    expect((r.body as Obj).status).toBe('nothing_to_do');
  });

  it('a fixed mention goes "gone" at the next run', async () => {
    const was = open(K14.twoDocs).map((f) => f.id);
    await w.snapPages([K14.twoDocs]);
    await audits().run(PROJECT, 'manual');
    for (const id of was) expect(audits().store.get(PROJECT, id)!.state).toBe('gone');
  });
});

describe('a stale If-Match, an interruption', () => {
  it('a stale If-Match is refused (412): nothing is overwritten; a re-run never applies an edit twice', async () => {
    // A fresh fixture page: two mentions in two blocks.
    const id = K14.chapter; // not used: narratives are never fixed; use the second annals document instead
    void id;
    const doc = w.secondDoc;
    const b = w.repo.blocks.get(doc)!;
    w.repo.blocks.set(doc, {
      version: b.version + 1,
      blocks: [
        { id: 'td4', kind: 'paragraph', content: [{ text: 'The tower rose on Camue 3rd, 4A 400.' }] },
        { id: 'td5', kind: 'paragraph', content: [{ text: 'The bridge fell on Camue 1st, 4A 100.' }] },
      ],
    });
    await w.snapPages([K14.twoDocs]);
    await audits().run(PROJECT, 'manual');
    expect(open(K14.twoDocs).length).toBe(2);
    // The second block write is refused as stale: the job stops after the first.
    let seen = 0;
    w.stack.mock.inject(
      (c) => c.method === 'PUT' && c.path.includes(`/docs/${doc}/blocks/`) && ++seen === 2,
      { kind: 'status', status: 412, code: 'VERSION_MISMATCH' },
    );
    const r1 = await w.call('chronology_prose_fix', { project: 'test', page: K14.twoDocs });
    expect(r1.isError).toBe(true);
    expect((r1.body as Obj).error.code).toBe('WRITTEN_IN_PART');
    expect((r1.body as Obj).error.notWritten).toEqual(['replace block td5']);
    // The block-by-block write that stopped part-way is undone from its own record (ADR 0046): the page is as before.
    const text = () => blocksOf(doc).map((x) => (x.content as Obj[])[0]!.text as string);
    for (let i = 0; i < 200 && text()[0] !== 'The tower rose on Camue 3rd, 4A 400.'; i++)
      await new Promise((res) => setTimeout(res, 25));
    expect(text()).toEqual(['The tower rose on Camue 3rd, 4A 400.', 'The bridge fell on Camue 1st, 4A 100.']);
    // The re-run applies each mention exactly once.
    const n = w.mockCalls();
    const r2 = await w.call('chronology_prose_fix', { project: 'test', page: K14.twoDocs });
    expect(r2.isError, r2.text).toBe(false);
    const outcomes = (r2.body as Obj).findings as Obj[];
    expect(outcomes.map((o) => o.outcome)).toEqual(['planned', 'planned']);
    expect(writes(n).filter((c) => c.method === 'PUT').length).toBe(2);
    expect(text()).toEqual(['The tower rose on Camue 3rd, 4A 200.', 'The bridge fell on Camue 1st, 4A 50.']);
    // And a third run finds nothing to do: an edit is never applied twice.
    const n3 = w.mockCalls();
    const r3 = await w.call('chronology_prose_fix', { project: 'test', page: K14.twoDocs });
    expect((r3.body as Obj).status).toBe('nothing_to_do');
    expect(writes(n3)).toEqual([]);
  });
});

describe('the automation codes', () => {
  const PROSE = ['chronology_prose_kcy', 'chronology_prose_old_date'];
  it('are proposal-first with Apply allowed, a page at a time; the other two are never eligible', () => {
    for (const code of PROSE) {
      const e = CATALOGUE.find((x) => x.code === code)!;
      expect(e).toMatchObject({
        automatable: 'propose',
        defaultMode: 'propose',
        applyDirect: true,
        perPage: true,
      });
    }
    for (const code of ['chronology_prose_review', 'chronology_prose_unreadable'])
      expect(CATALOGUE.find((x) => x.code === code)!.automatable).toBeUndefined();
  });

  it('at Propose: ONE proposal per page (every finding of the code on it); at Apply: one job per page, within the caps', async () => {
    const g = await withAutomationGovernance(w as any);
    void g;
    const a = w.stack.runtime.automation;
    for (const e of [...PROPOSE_ONLY, ...CATALOGUE.filter((x) => x.automatable === 'mechanical')])
      if (!PROSE.includes(e.code)) a.store.setMode(PROJECT, e.code, 'off', 'owner');
    // A fresh page of findings: two old dates and a KCY on one page.
    const doc = w.secondDoc;
    const b = w.repo.blocks.get(doc)!;
    w.repo.blocks.set(doc, {
      version: b.version + 1,
      blocks: [
        {
          id: 'td6',
          kind: 'paragraph',
          content: [{ text: 'A gate on Camue 3rd, 4A 400 and a wall in 4A 400.' }],
        },
        { id: 'td7', kind: 'paragraph', content: [{ text: 'Its stone reads KCY 1,300,000.' }] },
      ],
    });
    await w.snapPages([K14.twoDocs]);
    await audits().run(PROJECT, 'manual');
    expect(open(K14.twoDocs, ['chronology_prose_old_date']).length).toBe(2);
    expect(open(K14.twoDocs, ['chronology_prose_kcy']).length).toBe(1);
    const run = await a.run(PROJECT, 'manual', { codes: new Set(PROSE) });
    // This page's items (the world's other pages hold old dates too: Harun's Life State, Yasmin's Temporal Scope).
    const ours = (i: { pageId: string | null }) => (i.pageId ?? '').startsWith(`page:${K14.twoDocs}:`);
    const items = a.store.items(run.id).filter((i) => PROSE.includes(i.code) && ours(i));
    const proposed = items.filter((i) => i.outcome === 'proposed');
    // One proposal per page and code: the old dates' (two findings) and the KCY's (one).
    expect(proposed.map((i) => i.code).sort()).toEqual(PROSE.slice().sort());
    const props = proposed.map((i) => w.stack.runtime.policy.proposals.get(i.proposalId!)!);
    expect(new Set(props.map((p) => p.id)).size).toBe(2);
    // The page is not proposed again while its findings are the same.
    const again = await a.run(PROJECT, 'manual', { codes: new Set(PROSE) });
    expect(a.store.items(again.id).filter((i) => i.outcome === 'proposed' && ours(i))).toEqual([]);
    // Apply: the KCY code's job runs for the page, its findings changed since its proposal.
    a.store.setMode(PROJECT, 'chronology_prose_kcy', 'apply', 'owner');
    // A new finding set for the page (the proposed one is withdrawn by a text change).
    const b2 = w.repo.blocks.get(doc)!;
    w.repo.blocks.set(doc, {
      version: b2.version + 1,
      blocks: [
        ...(b2.blocks as Obj[]),
        { id: 'td8', kind: 'paragraph', content: [{ text: 'And KCY -2,500,000.' }] },
      ],
    });
    await w.snapPages([K14.twoDocs]);
    await audits().run(PROJECT, 'manual');
    const applied = await a.run(PROJECT, 'manual', { codes: new Set(['chronology_prose_kcy']) });
    const it2 = a.store.items(applied.id).filter((i) => i.code === 'chronology_prose_kcy' && ours(i));
    expect(it2.map((i) => i.outcome)).toEqual(['applied']);
    expect(blocksOf(doc).find((x) => x.id === 'td7')!.content).toEqual([
      { text: 'Its stone reads KCY 1,251,212.' },
    ]);
    expect(blocksOf(doc).find((x) => x.id === 'td8')!.content).toEqual([{ text: 'And KCY -1,988,119.' }]);
    // The old dates (still at Propose) are not touched by the KCY job.
    expect(blocksOf(doc).find((x) => x.id === 'td6')!.content).toEqual([
      { text: 'A gate on Camue 3rd, 4A 400 and a wall in 4A 400.' },
    ]);
  });
});
