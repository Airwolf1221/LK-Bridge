/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- parsed JSON tool results */
/**
 * v3 F15 (ADR 0090): an age's table split into three parts by year against the mock LegendKeeper, then every chronology
 * path across them: the clean check, the Main rows and counts, the events repointed, the settings, the unsplit ages
 * untouched; the timeline tools routing a new or moved row to the part holding its start year (a row at a cut year, a
 * range row); a row in the wrong part found and moved; a later part split again; the refusals while a split waits.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { storedFrom } from '../../src/chronology/settings.js';
import { partsOf } from '../../src/chronology/parts.js';
import { C, CUTS, f15World, FOURTH, intact, PROJECT, type F15World, type Obj } from './world.js';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

let w: F15World;
let before: { id: string; text: string }[];
let others: Record<string, string[]>;
let mainBefore: ReturnType<F15World['mainRows']>;
let source: string;
const OTHER = ['Archon Age', 'First Arkonan Age', 'Third Arkonan Age'];
const ch = () => w.stack.runtime.chronology;
const stored = () => w.stack.runtime.projects.find('test')!.settings?.chronology as Obj;

beforeAll(async () => {
  w = await f15World();
  source = w.ages[FOURTH]!.table;
  before = w.rowsOf(source);
  others = Object.fromEntries(OTHER.map((a) => [a, w.rows(a)]));
  mainBefore = w.mainRows();
});
afterAll(async () => {
  await w?.close();
});

describe('before any split: every age is one part, stored as before', () => {
  it('reads each age as one part and stores no parts (the settings are unchanged by the parts model)', async () => {
    for (const a of ch().config(PROJECT).ages) {
      expect(partsOf(a)).toHaveLength(1);
      expect(partsOf(a)[0]).toMatchObject({
        tableDocumentId: a.tableDocumentId,
        mainRowId: a.mainRowId,
        range: null,
      });
    }
    for (const a of stored().ages as Obj[]) expect(a.parts).toBeUndefined();
    // A round trip through the stored form keeps it so.
    expect(storedFrom(ch().config(PROJECT)).ages!.every((a) => (a as Obj).parts === undefined)).toBe(true);
    const findings = await w.check();
    expect(findings).toEqual([]);
    const sizes = ch().store.lastCheck(PROJECT)!.ages as unknown as Obj[];
    expect(sizes.find((a) => a.age === FOURTH)!.bytes).toBeGreaterThan(1000);
  });
});

describe('the split plan', () => {
  it('is read-only, shows each part’s range, rows and size, and takes the owner’s cuts', async () => {
    const done = w.mark();
    const plan = await ch().planSplit(PROJECT, { age: FOURTH, cuts: CUTS });
    expect(done().writes).toBe(0);
    expect(plan.problems).toEqual([]);
    expect(plan.parts.map((p) => [p.name, p.label, p.rows])).toEqual([
      ['Fourth Arkonan Age - Table (4A 1 to 4A 100)', 'Fourth Arkonan Age (4A 1 to 4A 100)', 2],
      ['Fourth Arkonan Age - Table (4A 101 to 4A 423)', 'Fourth Arkonan Age (4A 101 to 4A 423)', 3],
      ['Fourth Arkonan Age - Table (4A 424 onwards)', 'Fourth Arkonan Age (4A 424 onwards)', 4],
    ]);
    // “to” and “onwards”, never dashes, in a part's name.
    for (const p of plan.parts) expect(p.range).not.toMatch(/[-–—]/);
    // The range row (4A 100 to 4A 102) belongs to the part holding its start year.
    expect(plan.parts[0]!.rowIds).toContain('rfour001');
    for (const p of plan.parts) expect(p.bytes).toBeGreaterThan(0);
    expect(plan.estimate.writes).toBeGreaterThan(0);
    // A cut moved to another year is planned again; a cut outside the table is refused.
    const moved = await ch().planSplit(PROJECT, { age: FOURTH, cuts: ['4A 180', '4A 424'] });
    expect(moved.parts.map((p) => p.rows)).toEqual([3, 2, 4]);
    expect(moved.planKey).not.toBe(plan.planKey);
    const outside = await ch().planSplit(PROJECT, { age: FOURTH, cuts: ['3A 10'] });
    expect(outside.problems.join(' ')).toContain('outside');
    const first = await ch().planSplit(PROJECT, { age: FOURTH, cuts: ['4A 1'] });
    expect(first.problems.join(' ')).toContain('outside');
  });

  it('refuses an approval whose table changed since the plan (nothing is done)', async () => {
    const plan = await ch().planSplit(PROJECT, { age: FOURTH, cuts: CUTS });
    // An edit in the app: the table's version moves on.
    w.repo.blocks.get(source)!.version++;
    await expect(
      ch().startSplit('owner', PROJECT, {
        age: FOURTH,
        cuts: plan.cuts.map((c) => c.kcy),
        planKey: plan.planKey,
      }),
    ).rejects.toMatchObject({ code: 'PLAN_CHANGED' });
    expect(ch().splits.list(PROJECT)).toEqual([]);
  });
});

describe('a fixture age split into three parts', () => {
  let rec: Awaited<ReturnType<F15World['split']>>;
  beforeAll(async () => {
    rec = await w.split();
  });

  it('completes, and the check is clean', async () => {
    expect(rec.state, rec.error ?? '').toBe('complete');
    expect(ch().readiness(PROJECT).ok).toBe(true);
    expect(ch().splitting(PROJECT).size).toBe(0);
    expect(await w.check()).toEqual([]);
  });

  it('keeps every row once, in the part holding its start year; nothing lost, nothing doubled', () => {
    expect(intact(w, before)).toEqual([]);
    const docs = w.partDocs();
    expect(docs[0]).toBe(source);
    expect(w.rowsOf(docs[0]!).map((r) => r.id)).toEqual(['rfour000', 'rfour001']);
    expect(w.rowsOf(docs[1]!).map((r) => r.id)).toEqual(['rfour002', 'rfour003', 'rfour004']);
    expect(w.rowsOf(docs[2]!).map((r) => r.id)).toEqual(['rfour005', 'rfour006', 'rfour007', 'rfour008']);
  });

  it('names the parts “to” and “onwards”; the original keeps its introduction (and its inline icon)', () => {
    const docs = w.partDocs();
    const name = (id: string) => w.repo.docs.get(id)!.name;
    expect(docs.map(name)).toEqual([
      'Fourth Arkonan Age - Table (4A 1 to 4A 100)',
      'Fourth Arkonan Age - Table (4A 101 to 4A 423)',
      'Fourth Arkonan Age - Table (4A 424 onwards)',
    ]);
    const first = w.repo.blocks.get(source)!.blocks as Obj[];
    expect(first.map((b) => b.id)).toEqual(['hfour', 'ifour', 'tfour', 'bfour']);
    expect(JSON.stringify(first[1])).toContain('hourglass');
    // A later part: the age heading, one sentence naming its range and pointing to the first part, then its table.
    const later = w.repo.blocks.get(docs[2]!)!.blocks as Obj[];
    expect(later.map((b) => b.kind)).toEqual(['heading', 'paragraph', 'table']);
    const sentence = later[1]!.content as Obj[];
    expect(sentence.map((r) => r.text ?? '').join('')).toContain('holds the events from 4A 424 onwards');
    expect(sentence.find((r) => r.mention)?.mention).toMatchObject({
      resourceId: C.resource,
      documentId: source,
    });
  });

  it('has a Main row per part with its own count and table, all to the one timeline', () => {
    const main = w.mainRows();
    const fourth = main.filter((m) => m.age.startsWith(FOURTH));
    expect(fourth.map((m) => [m.age, m.count])).toEqual([
      ['Fourth Arkonan Age (4A 1 to 4A 100)', '2'],
      ['Fourth Arkonan Age (4A 101 to 4A 423)', '3'],
      ['Fourth Arkonan Age (4A 424 onwards)', '4'],
    ]);
    expect(new Set(fourth.map((m) => m.timeline))).toEqual(new Set([w.ages[FOURTH]!.timeline]));
    expect(fourth.map((m) => m.table)).toEqual(w.partDocs());
    // The original's Main row is the first part's (its id kept); the new rows follow it.
    expect(fourth[0]!.id).toBe(w.ages[FOURTH]!.mainRow);
    expect(main.map((m) => m.id).indexOf(fourth[2]!.id)).toBe(
      main.map((m) => m.id).indexOf(fourth[0]!.id) + 2,
    );
  });

  it('repoints each event to its row’s part (one timeline)', () => {
    const tl = w.ages[FOURTH]!.timeline;
    const docs = w.partDocs();
    const uri = (e: string) => w.events(tl).find((x) => x.id === e)!.uri;
    expect(uri('efour000')).toBe(`lk://resources/${C.resource}/docs/${docs[0]}`);
    expect(uri('efour003')).toBe(`lk://resources/${C.resource}/docs/${docs[1]}`);
    expect(uri('efour008')).toBe(`lk://resources/${C.resource}/docs/${docs[2]}`);
  });

  it('stores the age’s parts in the settings (the confirmed ranges, contiguous, the last open)', () => {
    const a = (stored().ages as Obj[]).find((x) => x.name === FOURTH)!;
    expect(a.parts).toEqual([
      expect.objectContaining({ tableDocumentId: source, fromKcy: null, range: '4A 1 to 4A 100' }),
      expect.objectContaining({ tableDocumentId: w.partDocs()[1], range: '4A 101 to 4A 423' }),
      expect.objectContaining({ tableDocumentId: w.partDocs()[2], toKcy: null, range: '4A 424 onwards' }),
    ]);
    // The age's own fields still name its first part.
    expect(a.tableDocumentId).toBe(source);
  });

  it('leaves the unsplit ages and their Main rows exactly as they were', () => {
    for (const a of OTHER) expect(w.rows(a)).toEqual(others[a]);
    for (const m of mainBefore.filter((x) => !x.age.startsWith(FOURTH)))
      expect(w.mainRows().find((x) => x.id === m.id)).toEqual(m);
    for (const a of OTHER) expect(partsOf(w.age(a))).toHaveLength(1);
  });

  it('reads the split age back the same way on the next lookup (a new confirmation changes nothing)', async () => {
    const found = await ch().lookup(PROJECT);
    expect(found.problems).toEqual([]);
    const a = found.proposed!.ages!.find((x) => x.name === FOURTH)! as Obj;
    expect((a.parts as Obj[]).map((p) => [p.tableDocumentId, p.range])).toEqual(
      partsOf(w.age()).map((p) => [p.tableDocumentId, p.range]),
    );
    ch().update('owner', PROJECT, found.proposed!);
    expect(await w.check()).toEqual([]);
  });
});

describe('the timeline tools route a row by its start year', () => {
  const expectWritten = (r: { body: Obj; text: string }) => expect(r.body.status, r.text).toBe('written');
  const inPart = (i: number, text: string) => w.rowsOf(w.partDocs()[i]!).some((r) => r.text.includes(text));

  it('a row at a cut year goes to the part the cut starts; the year before stays in the earlier part', async () => {
    expectWritten(
      await w.call('create_timeline_event', { date: '4A 101', name: 'Cut', description: 'At the cut' }),
    );
    expectWritten(
      await w.call('create_timeline_event', {
        date: '4A 100',
        name: 'Before',
        description: 'Just before the cut',
      }),
    );
    expect(inPart(1, 'At the cut')).toBe(true);
    expect(inPart(0, 'Just before the cut')).toBe(true);
    expect(w.mainRows().find((m) => m.age.endsWith('(4A 101 to 4A 423)'))!.count).toBe('4');
  });

  it('a range row goes to the part holding its start year, even when it ends in the next', async () => {
    expectWritten(
      await w.call('create_timeline_event', {
        date: '4A 420 - 4A 430',
        name: 'Border',
        description: 'The Border Wars across the cut',
      }),
    );
    expect(inPart(1, 'The Border Wars across the cut')).toBe(true);
    expect(inPart(2, 'The Border Wars across the cut')).toBe(false);
    const ev = w.events(w.ages[FOURTH]!.timeline).find((e) => e.name === 'Border')!;
    expect(ev.uri).toBe(`lk://resources/${C.resource}/docs/${w.partDocs()[1]}`);
  });

  it('a date moved into another part moves its row there (counts on both Main rows)', async () => {
    const r = await w.call('update_timeline_event', {
      event: { date: '4A 100', description: 'Just before the cut' },
      date: '4A 500',
    });
    expectWritten(r);
    expect(inPart(0, 'Just before the cut')).toBe(false);
    expect(inPart(2, 'Just before the cut')).toBe(true);
    const ev = w.events(w.ages[FOURTH]!.timeline).find((e) => e.name === 'Before')!;
    expect(ev.uri).toBe(`lk://resources/${C.resource}/docs/${w.partDocs()[2]}`);
    expect(await w.check()).toEqual([]);
  });

  it('a delete takes the row from its own part', async () => {
    expectWritten(
      await w.call('delete_timeline_event', {
        event: { date: '4A 101', description: 'At the cut' },
        confirm: true,
      }),
    );
    expect(inPart(1, 'At the cut')).toBe(false);
    expect(await w.check()).toEqual([]);
  });
});

describe('a row in the wrong part', () => {
  it('is found by the check and moved to its part by the fix (its event repointed, both counts)', async () => {
    // An edit in the app: the 4A 881 row cut from the last part and pasted into the second.
    const [, second, last] = w.partDocs();
    const take = (doc: string, id: string) => {
      const t = (w.repo.blocks.get(doc)!.blocks as Obj[]).find((b) => b.kind === 'table')!;
      const list = t.children as Obj[];
      const at = list.findIndex((r) => r.id === id);
      const [row] = list.splice(at, 1);
      w.repo.blocks.get(doc)!.version++;
      return row!;
    };
    const row = take(last!, 'rfour006');
    const t2 = (w.repo.blocks.get(second!)!.blocks as Obj[]).find((b) => b.kind === 'table')!;
    (t2.children as Obj[]).push(row);
    w.repo.blocks.get(second!)!.version++;
    const findings = await w.check();
    const wrong = findings.find((f) => f.kind === 'row_in_wrong_part');
    expect(wrong, JSON.stringify(findings)).toBeDefined();
    expect(wrong!.message).toContain('4A 424 onwards');
    const fix = await ch().proposeFix(
      'owner',
      PROJECT,
      { kind: 'part', age: FOURTH, rowId: 'rfour006' },
      {
        ownerConfirmed: true,
      },
    );
    expect(fix, JSON.stringify(fix)).toMatchObject({ status: 'job_submitted' });
    const jobId = (fix as { jobId: string }).jobId;
    let job = await w.stack.runtime.engine.wait(PROJECT, jobId, 20_000);
    for (let i = 0; i < 10 && !['succeeded', 'failed', 'cancelled'].includes(job.status); i++)
      job = await w.stack.runtime.engine.wait(PROJECT, jobId, 20_000);
    expect(job.status).toBe('succeeded');
    expect(w.rowsOf(second!).some((r) => r.id === 'rfour006')).toBe(false);
    expect(w.rowsOf(last!).some((r) => r.id === 'rfour006')).toBe(true);
    expect(await w.check()).toEqual([]);
  });
});

describe('the open last part split again', () => {
  it('splits 4A 424 onwards at 4A 881: four parts, the source renamed, its sentence and the Main rows updated', async () => {
    const all = w.partDocs().flatMap((d) => w.rowsOf(d));
    const last = w.partDocs()[2]!;
    const rec = await w.split(['4A 881'], { tableDocumentId: last });
    expect(rec.state, rec.error ?? '').toBe('complete');
    expect(partsOf(w.age()).map((p) => p.range)).toEqual([
      '4A 1 to 4A 100',
      '4A 101 to 4A 423',
      '4A 424 to 4A 880',
      '4A 881 onwards',
    ]);
    expect(w.repo.docs.get(last)!.name).toBe('Fourth Arkonan Age - Table (4A 424 to 4A 880)');
    const sentence = (w.repo.blocks.get(last)!.blocks as Obj[])[1]!.content as Obj[];
    expect(sentence.map((r) => r.text ?? '').join('')).toContain('from 4A 424 to 4A 880');
    // The new part points to the age's first part, not to the part it came from.
    const fourth = w.repo.blocks.get(w.partDocs()[3]!)!.blocks as Obj[];
    expect(((fourth[1]!.content as Obj[]).find((r) => r.mention)!.mention as Obj).documentId).toBe(source);
    expect(intact(w, all)).toEqual([]);
    expect(await w.check()).toEqual([]);
  });
});

describe('while a split waits (stopped)', () => {
  it('the age’s timeline tools and repairs refuse; other ages carry on; cancel only before the links move', async () => {
    let stopAt = true;
    ch().splitHooks.afterPhase = (p) => {
      if (stopAt && p === 'fill') throw new Error('stopped by the test');
    };
    const docs = w.partDocs();
    const rec = await w.split(['4A 180'], { tableDocumentId: docs[1]! });
    stopAt = false;
    delete ch().splitHooks.afterPhase;
    expect(rec.state).toBe('stopped');
    expect(ch().splitting(PROJECT).has(FOURTH)).toBe(true);
    const r = await w.call('create_timeline_event', { date: '4A 50', name: 'Wait', description: 'Waits' });
    expect((r.body.error as Obj | undefined)?.code, r.text).toBe('CHRONOLOGY_SPLITTING');
    await expect(
      ch().proposeFix('owner', PROJECT, { kind: 'count', age: FOURTH }, { ownerConfirmed: true }),
    ).rejects.toMatchObject({ code: 'CHRONOLOGY_SPLITTING' });
    const other = await w.call('create_timeline_event', {
      date: '3A 300',
      name: 'Other',
      description: 'Other age',
    });
    expect(other.body.status, other.text).toBe('written');
    // The check leaves the age alone while it waits.
    const findings = await w.check();
    expect(findings.filter((f) => f.age === FOURTH)).toEqual([]);
    // Stopped after its copies were checked: cancelled, the settings and Main unchanged.
    const settingsBefore = JSON.stringify(stored());
    const c = ch().cancelSplit('owner', PROJECT, rec.id);
    expect(c.state).toBe('cancelled');
    expect(JSON.stringify(stored())).toBe(settingsBefore);
    expect(ch().splitting(PROJECT).size).toBe(0);
    // Its new document is left for the owner to delete; the age is as it was.
    expect(w.partDocs()).toEqual(docs);
  });
});
