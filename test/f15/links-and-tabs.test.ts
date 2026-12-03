/**
 * v3 F15.1 (ADR 0090 amendment 1) against the mock LegendKeeper:
 *
 * 1. The Main table's link labels: every Main row the bridge writes (a split, a count update) labels its table link with
 *    the linked table document's name and its timeline link with the timeline document's name; the relabel repair gives
 *    older rows (labelled with the page's name) the same, touching only the links' text.
 * 2. The tab order: a split puts each new part directly after the part it came from, in range order; the reorder repair
 *    puts an age's existing parts right after the first part, moving no other document; unsplit ages are left alone.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { rankBetween } from '../../src/tree/rank-between.js';
import { partsOf } from '../../src/chronology/parts.js';
import { C, CUTS, f15World, FOURTH, intact, PROJECT, type F15World, type Obj } from './world.js';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

const PAGE_NAME = '[BSRC] Universal Chronology - Chronology';
const OTHER = ['Archon Age', 'First Arkonan Age', 'Third Arkonan Age'];

const rt = (w: F15World) => w.stack.runtime;
const ch = (w: F15World) => rt(w).chronology;
const mainDoc = (w: F15World) => w.repo.blocks.get(w.mainDoc)! as { version: number; blocks: Obj[] };

interface Link {
  doc: string | null;
  text: string | null;
}
interface MainLinks {
  id: string;
  age: string;
  count: string;
  table: Link;
  timeline: Link;
}

const paragraphOf = (cell: Obj) => (cell.children as Obj[])[0] as { content: Obj[] };
const linkOf = (cell: Obj): Link => {
  const m = paragraphOf(cell).content.find((r) => r.mention)?.mention as Obj | undefined;
  return {
    doc: typeof m?.documentId === 'string' ? m.documentId : null,
    text: typeof m?.text === 'string' ? m.text : null,
  };
};
const mainLinks = (w: F15World): MainLinks[] => {
  const table = mainDoc(w).blocks.find((b) => b.kind === 'table')!;
  return (table.children as Obj[]).slice(1).map((r) => {
    const cells = r.children as Obj[];
    const text = (c: Obj) =>
      paragraphOf(c)
        .content.map((x) => (typeof x.text === 'string' ? x.text : ''))
        .join('');
    return {
      id: String(r.id),
      age: text(cells[0]!),
      count: text(cells[1]!),
      table: linkOf(cells[2]!),
      timeline: linkOf(cells[3]!),
    };
  });
};
/** The Main rows' links as the owner's older rows have them: labelled with the page's name. */
const olderStyle = (w: F15World, only?: (age: string) => boolean) => {
  const table = mainDoc(w).blocks.find((b) => b.kind === 'table')!;
  for (const r of (table.children as Obj[]).slice(1)) {
    const cells = r.children as Obj[];
    const age = paragraphOf(cells[0]!)
      .content.map((x) => (typeof x.text === 'string' ? x.text : ''))
      .join('');
    if (only && !only(age)) continue;
    for (const c of [cells[2]!, cells[3]!])
      for (const run of paragraphOf(c).content) if (run.mention) (run.mention as Obj).text = PAGE_NAME;
  }
  mainDoc(w).version++;
};

const approve = async (w: F15World, id: string) => {
  const proposals = rt(w).policy.proposals;
  await rt(w).policy.commands.approve('owner', id);
  for (let i = 0; i < 300 && !['executed', 'failed', 'conflicted'].includes(proposals.get(id)!.state); i++)
    await new Promise((res) => setTimeout(res, 20));
  return proposals.get(id)!;
};
const propose = async (w: F15World, fix: Parameters<ReturnType<typeof ch>['proposeFix']>[2]) => {
  const r = await ch(w).proposeFix('owner', PROJECT, fix);
  if (r.status !== 'proposal_captured') return r;
  const done = await approve(w, r.proposalId);
  expect(done.state, JSON.stringify(done)).toBe('executed');
  return r;
};

/** The page's documents in tab order (by rank, in code units). */
const tabOrder = (w: F15World): string[] =>
  [...w.repo.liveDocs(w.repo.res.get(C.resource)!)]
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0))
    .map((d) => d.id);
const ranks = (w: F15World): Record<string, string> =>
  Object.fromEntries(w.repo.liveDocs(w.repo.res.get(C.resource)!).map((d) => [d.id, d.rank]));
const docName = (w: F15World, id: string) => w.repo.docs.get(id)!.name;
const rankWrites = (w: F15World) => w.repo.mutations.filter((m) => m.op === 'updateDocument').length;

describe('a split labels the Main links with the documents’ names and places its parts after their source', () => {
  let w: F15World;
  let before: { id: string; text: string }[];
  let tabsBefore: string[];

  beforeAll(async () => {
    w = await f15World();
    before = w.rowsOf(w.ages[FOURTH]!.table);
    olderStyle(w); // every Main row labelled with the page's name, as the owner's older rows are
    tabsBefore = tabOrder(w);
    const rec = await w.split();
    expect(rec.state, rec.error ?? '').toBe('complete');
  });
  afterAll(async () => {
    await w?.close();
  });

  it('the split’s Main rows (the source’s too) label the table link with the part’s name and the timeline link with the timeline’s', () => {
    expect(intact(w, before)).toEqual([]);
    const parts = partsOf(w.age());
    expect(parts).toHaveLength(3);
    const rows = mainLinks(w);
    for (const p of parts) {
      const row = rows.find((r) => r.id === p.mainRowId)!;
      expect(row.table).toEqual({ doc: p.tableDocumentId, text: docName(w, p.tableDocumentId) });
      expect(row.timeline).toEqual({
        doc: w.age().timelineDocumentId,
        text: docName(w, w.age().timelineDocumentId),
      });
    }
    expect(rows.find((r) => r.id === parts[0]!.mainRowId)!.table.text).toBe(
      'Fourth Arkonan Age - Table (4A 1 to 4A 100)',
    );
    expect(rows.find((r) => r.id === parts[2]!.mainRowId)!.timeline.text).toBe(
      'Fourth Arkonan Age - Timeline',
    );
  });

  it('the other ages’ rows are not touched by the split', () => {
    for (const a of OTHER) {
      const row = mainLinks(w).find((r) => r.age === a)!;
      expect(row.table.text).toBe(PAGE_NAME);
      expect(row.timeline.text).toBe(PAGE_NAME);
    }
  });

  it('each new part stands directly after the part it came from, in range order; no other document moved', () => {
    const parts = partsOf(w.age());
    const order = tabOrder(w);
    const at = order.indexOf(parts[0]!.tableDocumentId);
    expect(order.slice(at, at + 3)).toEqual(parts.map((p) => p.tableDocumentId));
    // Every other document keeps its relative order and its own rank.
    const mine = new Set(parts.map((p) => p.tableDocumentId));
    expect(order.filter((id) => !mine.has(id))).toEqual(tabsBefore.filter((id) => !mine.has(id)));
  });

  it('the check finds nothing wrong with the split’s own rows and order, and names the older rows’ labels', async () => {
    const findings = await w.check();
    expect(findings.filter((f) => f.kind === 'parts_out_of_order')).toEqual([]);
    const labels = findings.filter((f) => f.kind === 'main_link_label');
    expect(labels.map((f) => f.age).sort()).toEqual([...OTHER].sort());
    expect(String(labels[0]!.message)).toContain('Main link label not the document’s name');
    expect((labels[0]!.detail as Obj).count).toBe(2);
    expect(findings.filter((f) => f.age === FOURTH)).toEqual([]);
  });

  it('a count update on a Main row also labels its links, in the same job (the count and the targets as ever)', async () => {
    const parts = partsOf(w.age());
    const mid = parts[1]!;
    olderStyle(w, (a) => a === `${FOURTH} (${mid.range})`);
    const rowBefore = mainLinks(w).find((r) => r.id === mid.mainRowId)!;
    expect(rowBefore.table.text).toBe(PAGE_NAME);
    const version = mainDoc(w).version;
    const r = await w.call('create_timeline_event', {
      date: '4A 150',
      name: 'Labelled',
      description: 'By count',
    });
    expect(r.body.status, r.text).toBe('written');
    const row = mainLinks(w).find((x) => x.id === mid.mainRowId)!;
    expect(row.count).toBe(String(Number(rowBefore.count) + 1));
    expect(row.table).toEqual({ doc: mid.tableDocumentId, text: docName(w, mid.tableDocumentId) });
    expect(row.timeline).toEqual({
      doc: w.age().timelineDocumentId,
      text: docName(w, w.age().timelineDocumentId),
    });
    expect(row.age).toBe(rowBefore.age);
    // The count and the two labels: three writes to the Main document, one job.
    expect(mainDoc(w).version).toBe(version + 3);
  });

  it('the count fix and the wrong-part fix label too', async () => {
    const parts = partsOf(w.age());
    const last = parts[2]!;
    olderStyle(w, (a) => a === `${FOURTH} (${last.range})`);
    // Count out of step by hand, then the count fix.
    const table = mainDoc(w).blocks.find((b) => b.kind === 'table')!;
    const row = (table.children as Obj[]).find((r) => r.id === last.mainRowId)!;
    (paragraphOf((row.children as Obj[])[1]!).content[0] as Obj).text = '99';
    mainDoc(w).version++;
    const r = await propose(w, { kind: 'count', age: FOURTH, tableDocumentId: last.tableDocumentId });
    expect(r.status).toBe('proposal_captured');
    const now = mainLinks(w).find((x) => x.id === last.mainRowId)!;
    expect(now.count).toBe(String(w.rowsOf(last.tableDocumentId).length));
    expect(now.table.text).toBe(docName(w, last.tableDocumentId));
    expect(now.timeline.text).toBe(docName(w, w.age().timelineDocumentId));
  });
});

describe('the relabel repair', () => {
  let w: F15World;

  beforeAll(async () => {
    w = await f15World();
    olderStyle(w);
  });
  afterAll(async () => {
    await w?.close();
  });

  it('gives an age’s Main links their documents’ names and changes nothing else (targets, counts, Age cells)', async () => {
    const found = (await w.check()).filter((f) => f.kind === 'main_link_label');
    expect(found).toHaveLength(4); // every age: the page's name on both links
    const finding = found.find((f) => f.age === FOURTH)!;
    expect(finding.detail).toMatchObject({ count: 2 });
    const rowsBefore = mainLinks(w);
    const blocksBefore = structuredClone(mainDoc(w).blocks);
    const version = mainDoc(w).version;

    const done = w.mark();
    const r = await propose(w, { kind: 'label', age: FOURTH });
    expect(r.status).toBe('proposal_captured');
    expect(done().writes).toBe(2); // the table link and the timeline link: one block each

    // Only the two links' text changed: the whole Main document equals the old one with those labels patched.
    const expected = structuredClone(blocksBefore);
    const table = expected.find((b) => b.kind === 'table')!;
    const row = (table.children as Obj[]).find((x) => x.id === w.ages[FOURTH]!.mainRow)!;
    const cells = row.children as Obj[];
    (paragraphOf(cells[2]!).content[0]!.mention as Obj).text = `${FOURTH} - Table`;
    (paragraphOf(cells[3]!).content[0]!.mention as Obj).text = `${FOURTH} - Timeline`;
    expect(mainDoc(w).blocks).toEqual(expected);
    expect(mainDoc(w).version).toBe(version + 2);

    const rowsAfter = mainLinks(w);
    for (const [i, row] of rowsAfter.entries()) {
      expect(row.count).toBe(rowsBefore[i]!.count);
      expect(row.age).toBe(rowsBefore[i]!.age);
      expect(row.table.doc).toBe(rowsBefore[i]!.table.doc);
      expect(row.timeline.doc).toBe(rowsBefore[i]!.timeline.doc);
      if (row.age !== FOURTH) expect(row.table.text).toBe(PAGE_NAME);
    }
    // The check no longer lists the age.
    const after = (await w.check()).filter((f) => f.kind === 'main_link_label');
    expect(after.map((f) => f.age).sort()).toEqual([...OTHER].sort());
  });

  it('asked again, or for an age whose links are right, says there is nothing to fix and proposes nothing', async () => {
    const proposals = rt(w).policy.proposals.list({ project: PROJECT }).length;
    const r = await ch(w).proposeFix('owner', PROJECT, { kind: 'label', age: FOURTH });
    expect(r.status).toBe('nothing_to_do');
    expect(r.status === 'nothing_to_do' && r.message).toMatch(/nothing to fix/);
    expect(rt(w).policy.proposals.list({ project: PROJECT })).toHaveLength(proposals);
  });

  it('is an automation code (Propose by default): the automation proposes it once per age', async () => {
    const view = rt(w)
      .automation.codes(PROJECT)
      .find((c) => c.code === 'chronology_main_link_label')!;
    expect(view.mode).toBe('propose');
    expect(view.modes).toEqual(['off', 'propose', 'apply']);
    const r = await ch(w).repair(
      'automation',
      PROJECT,
      { kind: 'label', age: OTHER[0]! },
      {
        mode: 'propose',
        origin: { kind: 'ui', client: 'owner', tool: 'test' },
      },
    );
    expect(r.status).toBe('proposal_captured');
  });
});

describe('the reorder repair', () => {
  let w: F15World;
  let parts: ReturnType<typeof partsOf>;

  beforeAll(async () => {
    w = await f15World();
    const rec = await w.split();
    expect(rec.state, rec.error ?? '').toBe('complete');
    parts = partsOf(w.age());
  });
  afterAll(async () => {
    await w?.close();
  });

  /** The parts at the end of the page's documents, in range order: where the first F15 split put them. */
  const pushToEnd = (ids: readonly string[]) => {
    let last = tabOrder(w)
      .filter((id) => !ids.includes(id))
      .map((id) => w.repo.docs.get(id)!.rank)
      .sort()
      .pop()!;
    for (const id of ids) {
      last = rankBetween(last, null);
      w.repo.docs.get(id)!.rank = last;
    }
  };

  it('finds parts that are not right after the first part, and puts them there, moving no other document', async () => {
    pushToEnd([parts[1]!.tableDocumentId, parts[2]!.tableDocumentId]);
    const found = (await w.check()).filter((f) => f.kind === 'parts_out_of_order');
    expect(found).toHaveLength(1);
    expect(found[0]!.age).toBe(FOURTH);
    expect(String(found[0]!.message)).toContain('not in range order directly after the first part');
    const otherDocs = tabOrder(w).filter((id) => !parts.some((p) => p.tableDocumentId === id));
    const ranksBefore = ranks(w);
    const writes = rankWrites(w);

    const done = w.mark();
    await propose(w, { kind: 'tabs', age: FOURTH });
    expect(done().writes).toBe(2); // one updateDocument for each part out of place
    expect(rankWrites(w) - writes).toBe(2);

    const order = tabOrder(w);
    const at = order.indexOf(parts[0]!.tableDocumentId);
    expect(order.slice(at, at + 3)).toEqual(parts.map((p) => p.tableDocumentId));
    // No other document moved: its rank and its place among the others are as they were.
    expect(order.filter((id) => !parts.some((p) => p.tableDocumentId === id))).toEqual(otherDocs);
    for (const id of otherDocs) expect(ranks(w)[id]).toBe(ranksBefore[id]);
    expect((await w.check()).filter((f) => f.kind === 'parts_out_of_order')).toEqual([]);
    // The content of the parts is not touched.
    expect(
      intact(
        w,
        w
          .rowsOf(parts[0]!.tableDocumentId)
          .concat(w.rowsOf(parts[1]!.tableDocumentId), w.rowsOf(parts[2]!.tableDocumentId)),
      ),
    ).toEqual([]);
  });

  it('moves only the part that is out of place', async () => {
    pushToEnd([parts[2]!.tableDocumentId]);
    const found = (await w.check()).filter((f) => f.kind === 'parts_out_of_order');
    expect(found).toHaveLength(1);
    const writes = rankWrites(w);
    await propose(w, { kind: 'tabs', age: FOURTH });
    expect(rankWrites(w) - writes).toBe(1);
    const order = tabOrder(w);
    const at = order.indexOf(parts[0]!.tableDocumentId);
    expect(order.slice(at, at + 3)).toEqual(parts.map((p) => p.tableDocumentId));
  });

  it('parts in two wrong orders are put in range order (the later part first)', async () => {
    pushToEnd([parts[2]!.tableDocumentId, parts[1]!.tableDocumentId]);
    await propose(w, { kind: 'tabs', age: FOURTH });
    const order = tabOrder(w);
    const at = order.indexOf(parts[0]!.tableDocumentId);
    expect(order.slice(at, at + 3)).toEqual(parts.map((p) => p.tableDocumentId));
  });

  it('asked when the parts are in place, says there is nothing to fix; an unsplit age is never touched', async () => {
    const writes = rankWrites(w);
    for (const age of [FOURTH, ...OTHER]) {
      const r = await ch(w).proposeFix('owner', PROJECT, { kind: 'tabs', age });
      expect(r.status, age).toBe('nothing_to_do');
    }
    expect(rankWrites(w)).toBe(writes);
    const findings = await w.check();
    expect(findings.filter((f) => f.kind === 'parts_out_of_order')).toEqual([]);
    // The unsplit ages' own tables and timelines keep their place.
    for (const a of OTHER) expect(tabOrder(w)).toContain(w.ages[a]!.table);
  });

  it('is an automation code (Propose by default)', () => {
    const view = rt(w)
      .automation.codes(PROJECT)
      .find((c) => c.code === 'chronology_parts_out_of_order')!;
    expect(view.mode).toBe('propose');
    expect(view.modes).toEqual(['off', 'propose', 'apply']);
  });
});

describe('a split page with LegendKeeper’s own kind of document ranks (v3 F15.2)', () => {
  let w: F15World;
  afterAll(async () => {
    await w?.close();
  });

  it('places the new parts between "de" and "e", in range order, and the repair finds nothing left to do', async () => {
    w = await f15World();
    // The live page's ranks: the Fourth Age's table is "de" and the next document "e": no base-62 key lies between.
    expect(ranks(w)[w.ages[FOURTH]!.table]).toBe('de');
    const idsBefore = tabOrder(w);
    const next = idsBefore[idsBefore.indexOf(w.ages[FOURTH]!.table) + 1]!;
    expect(ranks(w)[next]).toBe('e');
    const rec = await w.split(CUTS);
    expect(rec.state, rec.error ?? '').toBe('complete');
    expect(rec.progress.placement).toBeUndefined();
    const parts = partsOf(w.age());
    const now = ranks(w);
    const mine = parts.map((p) => now[p.tableDocumentId]!);
    expect(mine[0]).toBe('de');
    expect(mine[1]! > 'de' && mine[1]! < mine[2]! && mine[2]! < 'e').toBe(true);
    const order = tabOrder(w);
    const at = order.indexOf(parts[0]!.tableDocumentId);
    expect(order.slice(at, at + 3)).toEqual(parts.map((p) => p.tableDocumentId));
    expect(order[at + 3]).toBe(next);
    expect((await w.check()).filter((f) => f.kind === 'parts_out_of_order')).toEqual([]);
  });

  it('the repair places parts that stand at the end after "de" and before "e" (the live page after the first F15 split)', async () => {
    const parts = partsOf(w.age());
    // As the first F15 split left them: the later parts at the end ("|" and "}").
    w.repo.docs.get(parts[1]!.tableDocumentId)!.rank = '|';
    w.repo.docs.get(parts[2]!.tableDocumentId)!.rank = '}';
    expect((await w.check()).filter((f) => f.kind === 'parts_out_of_order')).toHaveLength(1);
    await propose(w, { kind: 'tabs', age: FOURTH });
    const now = ranks(w);
    const [r0, r1, r2] = parts.map((p) => now[p.tableDocumentId]!);
    expect(r0).toBe('de');
    expect(r1! > 'de' && r1! < r2! && r2! < 'e').toBe(true);
    expect((await w.check()).filter((f) => f.kind === 'parts_out_of_order')).toEqual([]);
  });
});

describe('a split page whose order keys cannot be placed between', () => {
  let w: F15World;
  afterAll(async () => {
    await w?.close();
  });

  it('still finishes the split, says why the parts were not placed, and the repair refuses with the reason', async () => {
    w = await f15World();
    // The only keys nothing can be placed between: the part's own rank empty, the next document's the lowest ("0").
    w.repo.docs.get(w.ages[FOURTH]!.table)!.rank = '';
    w.repo.docs.get(w.mainDoc)!.rank = '0';
    const rec = await w.split(CUTS);
    expect(rec.state, rec.error ?? '').toBe('complete');
    expect(String(rec.progress.placement)).toContain('could not be worked out');
    // The parts stand where the model put them (the end); the check says so, and the repair refuses, writing nothing.
    const found = (await w.check()).filter((f) => f.kind === 'parts_out_of_order');
    expect(found).toHaveLength(1);
    const writes = rankWrites(w);
    await expect(ch(w).proposeFix('owner', PROJECT, { kind: 'tabs', age: FOURTH })).rejects.toMatchObject({
      code: 'RANK_UNUSABLE',
    });
    expect(rankWrites(w)).toBe(writes);
  });
});
