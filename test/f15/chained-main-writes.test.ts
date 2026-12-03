/**
 * v3 F15.2 against the mock LegendKeeper: several writes to the Main document in ONE job.
 *
 * The owner's first live relabel (the Archon Age) wrote the table link, then was refused on the timeline link in the same
 * row: VERSION_CONFLICT, "changed since" the version the first write had been sent, the document having moved on. The
 * job chained the second write's If-Match from the first write's answer, and a block write's answer is not trusted to
 * carry the document's new version. Each later write to the Main document now reads the version itself, inside the lock
 * the job holds on the document, so any number of label and count writes succeed in one job. The mock here answers an
 * `updateBlock` with the version the document HAD (`answerStaleBlockVersions`), which is what refuses a chained write.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { partsOf } from '../../src/chronology/parts.js';
import { CUTS, f15World, FOURTH, PROJECT, type F15World, type Obj } from './world.js';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

const PAGE_NAME = '[BSRC] Universal Chronology - Chronology';
const rt = (w: F15World) => w.stack.runtime;
const ch = (w: F15World) => rt(w).chronology;
const mainDoc = (w: F15World) => w.repo.blocks.get(w.mainDoc)! as { version: number; blocks: Obj[] };
const paragraphOf = (cell: Obj) => (cell.children as Obj[])[0] as { content: Obj[] };
const mainTable = (w: F15World) => mainDoc(w).blocks.find((b) => b.kind === 'table')!;
const rowOf = (w: F15World, id: string) =>
  (mainTable(w).children as Obj[]).find((r) => r.id === id)!.children as Obj[];
const labelOf = (cell: Obj): string | null => {
  const m = paragraphOf(cell).content.find((r) => r.mention)?.mention as Obj | undefined;
  return typeof m?.text === 'string' ? m.text : null;
};
const textOf = (cell: Obj) =>
  paragraphOf(cell)
    .content.map((x) => (typeof x.text === 'string' ? x.text : ''))
    .join('');
const docName = (w: F15World, id: string) => w.repo.docs.get(id)!.name;

/** The Main rows' links as the owner's older rows have them: labelled with the page's name. */
const olderStyle = (w: F15World, only?: (age: string) => boolean) => {
  for (const r of (mainTable(w).children as Obj[]).slice(1)) {
    const cells = r.children as Obj[];
    if (only && !only(textOf(cells[0]!))) continue;
    for (const c of [cells[2]!, cells[3]!])
      for (const run of paragraphOf(c).content) if (run.mention) (run.mention as Obj).text = PAGE_NAME;
  }
  mainDoc(w).version++;
};
const approve = async (w: F15World, id: string) => {
  await rt(w).policy.commands.approve('owner', id);
  const proposals = rt(w).policy.proposals;
  for (let i = 0; i < 300 && !['executed', 'failed', 'conflicted'].includes(proposals.get(id)!.state); i++)
    await new Promise((res) => setTimeout(res, 20));
  return proposals.get(id)!;
};
const propose = async (w: F15World, fix: Parameters<ReturnType<typeof ch>['proposeFix']>[2]) => {
  const r = await ch(w).proposeFix('owner', PROJECT, fix);
  if (r.status !== 'proposal_captured') return { r, done: null };
  return { r, done: await approve(w, r.proposalId) };
};

describe('any number of label writes (and a count write) on one Main document succeed in one job', () => {
  let w: F15World;
  beforeAll(async () => {
    w = await f15World();
    w.answerStaleBlockVersions();
  });
  afterAll(async () => {
    await w?.close();
  });

  it('a split’s three Main rows (inserts, then the source’s labels, Age cell and count) are written in one job', async () => {
    olderStyle(w);
    const rec = await w.split(CUTS);
    expect(rec.state, rec.error ?? '').toBe('complete');
    const parts = partsOf(w.age());
    for (const p of parts) {
      const cells = rowOf(w, p.mainRowId);
      expect(labelOf(cells[2]!)).toBe(docName(w, p.tableDocumentId));
      expect(labelOf(cells[3]!)).toBe(docName(w, w.age().timelineDocumentId));
    }
    // Counts as the parts hold their rows.
    for (const p of parts)
      expect(textOf(rowOf(w, p.mainRowId)[1]!)).toBe(String(w.rowsOf(p.tableDocumentId).length));
  });

  it('a count write and the two labels of one Main row: three writes, one job, the second and third refused by no one', async () => {
    const mid = partsOf(w.age())[1]!;
    olderStyle(w, (a) => a === `${FOURTH} (${mid.range})`);
    const before = textOf(rowOf(w, mid.mainRowId)[1]!);
    const version = mainDoc(w).version;
    const r = await w.call('create_timeline_event', {
      date: '4A 150',
      name: 'Chained',
      description: 'Count + labels',
    });
    expect(r.body.status, r.text).toBe('written');
    const cells = rowOf(w, mid.mainRowId);
    expect(textOf(cells[1]!)).toBe(String(Number(before) + 1));
    expect(labelOf(cells[2]!)).toBe(docName(w, mid.tableDocumentId));
    expect(labelOf(cells[3]!)).toBe(docName(w, w.age().timelineDocumentId));
    expect(mainDoc(w).version).toBe(version + 3);
  });

  it('the relabel repair of an age with three parts: six label writes in one job', async () => {
    const parts = partsOf(w.age());
    olderStyle(w, (a) => a.startsWith(FOURTH));
    const version = mainDoc(w).version;
    const { r, done } = await propose(w, { kind: 'label', age: FOURTH });
    expect(r.status).toBe('proposal_captured');
    expect(done!.state, JSON.stringify(done)).toBe('executed');
    expect(mainDoc(w).version).toBe(version + 6);
    for (const p of parts) {
      const cells = rowOf(w, p.mainRowId);
      expect(labelOf(cells[2]!)).toBe(docName(w, p.tableDocumentId));
      expect(labelOf(cells[3]!)).toBe(docName(w, w.age().timelineDocumentId));
    }
  });

  it('the count fix with the labels: the proposal’s captured version applies to the first write only', async () => {
    const last = partsOf(w.age())[2]!;
    olderStyle(w, (a) => a === `${FOURTH} (${last.range})`);
    (paragraphOf(rowOf(w, last.mainRowId)[1]!).content[0] as Obj).text = '99';
    mainDoc(w).version++;
    const { r, done } = await propose(w, {
      kind: 'count',
      age: FOURTH,
      tableDocumentId: last.tableDocumentId,
    });
    expect(r.status).toBe('proposal_captured');
    expect(done!.state, JSON.stringify(done)).toBe('executed');
    const cells = rowOf(w, last.mainRowId);
    expect(textOf(cells[1]!)).toBe(String(w.rowsOf(last.tableDocumentId).length));
    expect(labelOf(cells[2]!)).toBe(docName(w, last.tableDocumentId));
    expect(labelOf(cells[3]!)).toBe(docName(w, w.age().timelineDocumentId));
  });
});

describe('a failed relabel is safely re-runnable', () => {
  let w: F15World;
  beforeAll(async () => {
    w = await f15World();
    olderStyle(w, (a) => a === FOURTH);
  });
  afterAll(async () => {
    await w?.close();
  });

  it('after the timeline link’s write fails, applying the finding again writes only the link not yet labelled', async () => {
    const id = w.ages[FOURTH]!.mainRow;
    // The second `updateBlock` of the job (the timeline link, after the table link) is refused.
    w.failAt('updateBlock', 1);
    const first = await propose(w, { kind: 'label', age: FOURTH });
    expect(first.r.status).toBe('proposal_captured');
    expect(first.done!.state).toBe('failed');
    let cells = rowOf(w, id);
    expect(labelOf(cells[2]!)).toBe(docName(w, w.ages[FOURTH]!.table)); // the table link: labelled
    expect(labelOf(cells[3]!)).toBe(PAGE_NAME); // the timeline link: not
    const found = (await w.check()).filter((f) => f.kind === 'main_link_label' && f.age === FOURTH);
    expect(found).toHaveLength(1);
    expect((found[0]!.detail as Obj).count).toBe(1);

    // The stopped relabel has nothing to finish: a new one supersedes it, and writes only what is left.
    const stopped = ch(w).store.incomplete(PROJECT);
    expect(stopped).toHaveLength(1);
    const version = mainDoc(w).version;
    const again = await propose(w, { kind: 'label', age: FOURTH });
    expect(again.r.status).toBe('proposal_captured');
    expect(again.done!.state, JSON.stringify(again.done)).toBe('executed');
    expect(mainDoc(w).version).toBe(version + 1); // one write: the link that was left
    cells = rowOf(w, id);
    expect(labelOf(cells[2]!)).toBe(docName(w, w.ages[FOURTH]!.table));
    expect(labelOf(cells[3]!)).toBe(docName(w, w.ages[FOURTH]!.timeline));
    expect(ch(w).store.incomplete(PROJECT)).toEqual([]);
    expect(ch(w).store.get(PROJECT, stopped[0]!.id)).toMatchObject({ state: 'resolved' });
    // And once more: nothing left to do.
    const last = await ch(w).proposeFix('owner', PROJECT, { kind: 'label', age: FOURTH });
    expect(last.status).toBe('nothing_to_do');
  });
});
