/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- the dashboard's answers are untyped JSON */
/**
 * v3 F14 (ADR 0084): discovery. The migration map built from two snapshots with no LegendKeeper request; every
 * classification rule's positive and negative cases on the fixture's prose; scope and coverage; re-runs (identical
 * findings and keys, an acknowledgement that sticks, a fixed mention gone).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Finding } from '../../src/audits/types.js';
import { f14World, K14, ownerClient, PROJECT, P, type F14World } from './world.js';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

let w: F14World;
let before: string;
let buildCalls = 0;
let built: Record<string, any>;
beforeAll(async () => {
  w = await f14World();
  ({ before } = await w.migrate());
  const owner = ownerClient(w);
  const n0 = w.mockCalls();
  built = (
    await owner.post('/chronology/migration-map', { confirm: true, project: PROJECT, snapshotId: before })
  ).json;
  buildCalls = w.mockCalls() - n0;
  const n1 = w.mockCalls();
  await w.stack.runtime.audits.run(PROJECT, 'manual');
  discoveryCalls = w.mockCalls() - n1;
});
afterAll(async () => {
  await w?.close();
});
let discoveryCalls = 0;

const prose = (): Finding[] =>
  w.stack.runtime.audits.store.list(PROJECT, {
    code: [
      'chronology_prose_kcy',
      'chronology_prose_old_date',
      'chronology_prose_review',
      'chronology_prose_unreadable',
    ],
    state: 'open',
    acknowledged: 'include',
    limit: 1000,
  }).findings;
const onBlock = (block: string) => prose().filter((f) => f.blockId === block);
const one = (block: string, mention: string): Finding | undefined =>
  onBlock(block).find((f) => f.evidence.mention === mention);

describe('the migration map', () => {
  it('is built from two snapshots with no LegendKeeper request, and its counts are right', () => {
    expect(buildCalls).toBe(0);
    expect(built.ok).toBe(true);
    expect(built.map.counts).toEqual({
      mapped: 10,
      dateChanged: 7,
      kcyOnly: 1,
      onlyBefore: 1,
      onlyNow: 2,
      descriptionChanged: 1,
      oldUnreadable: 0,
    });
    expect(built.map.before.snapshotId).toBe(before);
  });
  it('the panel lists the snapshots holding the chronology, newest first, the oldest flagged', async () => {
    const r = (await ownerClient(w).get(`/chronology/migration-map?project=${PROJECT}`)).json;
    expect(r.active.id).toBe(built.map.id);
    expect(r.candidates.length).toBeGreaterThanOrEqual(2);
    expect(r.candidates.at(-1).oldestKept).toBe(true);
    expect(r.candidates[0].takenAt).toBeGreaterThan(r.candidates.at(-1).takenAt);
  });
});

describe('discovery costs nothing', () => {
  it('the audit (and its prose check) makes no LegendKeeper request', () => {
    expect(discoveryCalls).toBe(0);
  });
});

describe('rule 1: wrong KCY (chronology_prose_kcy)', () => {
  it('with a date in the sentence: the engine’s KCY of that date (its new date when the date itself moves)', () => {
    expect(one('pb3', '1,251,000')).toMatchObject({ code: 'chronology_prose_kcy' });
    expect(one('pb3', '1,251,000')!.fix!.args.to).toBe('1,251,207');
    expect(one('pb1', '1,250,407')!.fix!.args.to).toBe('1,250,357');
  });
  it('a right KCY beside its date is not a finding', () => {
    expect(one('pb4', '1,251,209')).toBeUndefined();
  });
  it('without a date: a value outside the range that every old row maps to one new KCY', () => {
    expect(one('pb5', '-2,500,000')!.fix!.args.to).toBe('-1,988,119');
    expect(one('pb5', '1,300,000')!.fix!.args.to).toBe('1,251,212');
  });
  it('without a date and no single mapping: for review', () => {
    expect(one('pb6', '3,000,000')).toMatchObject({ code: 'chronology_prose_review' });
    expect(one('pb6', '3,000,000')!.evidence.why).toBe('kcy_several');
  });
});

describe('rule 2: obsolete date (chronology_prose_old_date)', () => {
  it('at day precision, in its original form', () => {
    expect(one('pb1', 'Camue 1st, 4A 100')!.fix!.args.to).toBe('Camue 1st, 4A 50');
    expect(one('pb2', 'Camue 3rd, 4A 400')!.fix!.args.to).toBe('Camue 3rd, 4A 200');
  });
  it('at year precision; the Archon countdown above the calendar’s range', () => {
    expect(one('pb7', '4A 400')!.fix!.args.to).toBe('4A 200');
    expect(one('pb7', 'Kumikas 1st, AA 2,500,000')!.fix!.args.to).toBe('Kumikas 1st, AA 1,988,119');
  });
  it('a split row keeps its id: the old date follows it', () => {
    expect(one('pb13', 'Highsun 4th, 4A 800')!.fix!.args.to).toBe('Highsun 4th, 4A 360');
  });
  it('the protected interval is never converted by arithmetic, nor a current date', () => {
    expect(one('pb4', 'Azah 3rd, 4A 902')).toBeUndefined();
    expect(one('pb4', 'Azah 2nd, 4A 901')).toBeUndefined();
    expect(one('pb3', 'Azah 1st, 4A 900')).toBeUndefined();
  });
  it('in the sidebar: the Temporal Scope field', () => {
    const f = prose().find((x) => x.pageId === K14.prose && x.fix?.args.field === 'Temporal Scope');
    expect(f).toMatchObject({ code: 'chronology_prose_old_date' });
    expect(f!.fix!.args.to).toBe('Camue 1st, 4A 50');
  });
});

describe('rule 3: for the author’s judgement (chronology_prose_review)', () => {
  const why = (block: string, mention: string) => one(block, mention)?.evidence.why;
  it('several new keys; an old and a current row; interpolated; outside the calendar; a deleted row', () => {
    expect(why('pb8', '4A 600')).toBe('several');
    // v3 F14.2 (A1): an old and a current row share Camue 3rd, 4A 200, and the sentence's words ("bells") are the old
    // row's ("The bells ring"): an old date, no longer "could be either" (test/f14/event-words.test.ts has that case).
    expect(one('pb9', 'Camue 3rd, 4A 200')).toMatchObject({ code: 'chronology_prose_old_date' });
    expect(one('pb9', 'Camue 3rd, 4A 200')!.fix!.args.to).toBe('Camue 3rd, 4A 150');
    expect(why('pb10', 'Isar 5th, 4A 250')).toBe('interpolated');
    expect(one('pb10', 'Isar 5th, 4A 250')!.evidence.suggestions).toEqual([
      'between Camue 3rd, 4A 150 and Camue 3rd, 4A 200 (interpolated; check)',
    ]);
    expect(why('pb11', 'Kumikas 1st, AA 2,600,000')).toBe('outside_calendar');
    expect(why('pb12', 'Kumikas 9th, 4A 700')).toBe('several');
  });
  it('a quotation, a duration above the threshold, a narrative chapter', () => {
    expect(why('pb14', 'Camue 3rd, 4A 400')).toBe('quotation');
    expect(why('pb15', '2,000 years')).toBe('duration');
    expect(why('pb15', '1,500 years old')).toBe('duration');
    const ch = prose().find((f) => f.pageId === K14.chapter);
    expect(ch).toMatchObject({ code: 'chronology_prose_review' });
    expect(ch!.evidence.why).toBe('narrative');
    expect(ch!.evidence.suggestions).toEqual(['Camue 1st, 4A 50']);
  });
  it('review findings carry no fix', () => {
    for (const f of prose().filter((x) => x.code === 'chronology_prose_review')) expect(f.fix).toBeNull();
  });
});

describe('rule 4: cannot be edited safely (chronology_prose_unreadable)', () => {
  it('date-shaped junk; a date split across runs is editable since C1.1 (ADR 0098)', () => {
    // C1.1: the shared span editor edits across marks, so a split date is an ordinary old date now.
    expect(one('pb16', 'Camue 3rd, 4A 400')).toMatchObject({ code: 'chronology_prose_old_date' });
    expect(one('pb17', '4A 1,23')!.evidence.why).toBe('unreadable');
  });
});

describe('scope and coverage', () => {
  it('every exclusion holds', () => {
    const pages = new Set(prose().map((f) => f.pageId));
    for (const id of [K14.legacyPage, K14.working, K14.archived, K14.au, P.fourthAge])
      expect(pages.has(id)).toBe(false);
    // The non-current section's old date is left out.
    expect(onBlock('pb18')).toEqual([]);
  });
  it('the coverage is recorded, and the summary never says clean without it', () => {
    const last = w.stack.runtime.chronologyProse.lastRun(PROJECT)!;
    const c = last.coverage;
    expect(c.map!.id).toBe(built.map.id);
    expect(c.map!.beforeSnapshotId).toBe(before);
    expect(c.excluded).toMatchObject({
      'chronology page': 1,
      'Legacy Canon Archive': expect.any(Number),
      Working: expect.any(Number),
      Archived: expect.any(Number),
      'AU continuity': expect.any(Number),
    });
    expect(c.unitsExcluded['non-current section']).toBeGreaterThanOrEqual(1);
    expect(c.pagesInScope).toBeGreaterThan(0);
    const total = Object.values(c.counts).reduce((a, b) => a + b, 0);
    expect(total).toBe(prose().length);
    expect(last.summary).toMatch(/in-scope pages, as of snapshot .* \(\d+ min old\)/);
    expect(last.summary).toMatch(/pages excluded \(/);
    expect(w.stack.runtime.audits.store.latestRun(PROJECT)!.summary).toContain('Chronology prose:');
  });
});

describe('re-runs', () => {
  it('give identical findings and keys; an acknowledgement sticks', async () => {
    const a = prose()
      .map((f) => `${f.fingerprint}|${f.evidenceHash}`)
      .sort();
    const target = one('pb8', '4A 600')!;
    w.stack.runtime.audits.acknowledge('owner', PROJECT, target.id, 'intentional: the two councils');
    await w.stack.runtime.audits.run(PROJECT, 'manual');
    const b = prose()
      .map((f) => `${f.fingerprint}|${f.evidenceHash}`)
      .sort();
    expect(b).toEqual(a);
    expect(prose().find((f) => f.id === target.id)!.acknowledgement?.reason).toBe(
      'intentional: the two councils',
    );
    // Hidden by default from audit_findings.
    const r = await w.call('audit_findings', {
      project: 'test',
      code: 'chronology_prose_review',
      page: K14.prose,
      limit: 100,
    });
    expect((r.body.findings as { id: number }[]).some((f) => f.id === target.id)).toBe(false);
  });
  it('a mention fixed (in LegendKeeper, then snapshotted) goes "gone" at the next run', async () => {
    const f = one('pb13', 'Highsun 4th, 4A 800')!;
    const doc = w.mainOf(K14.prose);
    const body = w.repo.blocks.get(doc)!;
    const blocks = (body.blocks as Record<string, unknown>[]).map((b) =>
      b.id === 'pb13' ? { ...b, content: [{ text: 'The coronation fell on Highsun 4th, 4A 360.' }] } : b,
    );
    w.repo.blocks.set(doc, { version: body.version + 1, blocks });
    await w.snapPages([K14.prose]);
    await w.stack.runtime.audits.run(PROJECT, 'manual');
    expect(w.stack.runtime.audits.store.get(PROJECT, f.id)!.state).toBe('gone');
  });
});

describe('audit_findings reads them, the review suggestions with detail full', () => {
  it('pages by code and page', async () => {
    const r = await w.call('audit_findings', {
      project: 'test',
      code: 'chronology_prose_review',
      page: K14.prose,
      detail: 'full',
      limit: 100,
    });
    expect(r.isError, r.text).toBe(false);
    const f = (r.body.findings as { evidence: Record<string, unknown> }[]).find(
      (x) => x.evidence.why === 'interpolated',
    );
    expect(f!.evidence.suggestions).toEqual([
      'between Camue 3rd, 4A 150 and Camue 3rd, 4A 200 (interpolated; check)',
    ]);
  });
});
