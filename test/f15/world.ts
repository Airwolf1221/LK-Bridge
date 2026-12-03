/**
 * The test world of v3 F15 (ADR 0090): the chronology world (the REAL server, runtime, MCP transport, policy and job
 * engine against the mock LegendKeeper) with helpers to split an age's table into parts, run a split to its end (or to
 * a stop), and check that nothing was lost or doubled: every row of the age in exactly one part (the one holding its
 * start year), each event linked to its row's part, each part's Main row counting its rows.
 */
import type { Client } from '@modelcontextprotocol/client';
import { PROJECT } from '../tools/helpers.js';
import { C, chronologyWorld, type ChronologyWorld } from '../chronology/world.js';
import type { SplitRecord } from '../../src/chronology/split-run.js';
import type { AgeConfig } from '../../src/chronology/index.js';
import { partsOf } from '../../src/chronology/parts.js';
import type { ToolsSettings } from '../../src/config/tools.js';

export { C, PROJECT };
export type Obj = Record<string, unknown>;
export const FOURTH = 'Fourth Arkonan Age';
/** The cuts of the three-part split: 4A 1 to 4A 100, 4A 101 to 4A 423, 4A 424 onwards. */
export const CUTS = ['4A 101', '4A 424'] as const;

export interface F15World extends ChronologyWorld {
  client: Client;
  call(tool: string, args: Obj): Promise<{ body: Obj; text: string }>;
  age(name?: string): AgeConfig;
  /** The documents of an age's parts, in order. */
  partDocs(name?: string): string[];
  /** A table document's rows: `id`, and `date | description | KCY`. */
  rowsOf(doc: string): { id: string; text: string }[];
  /** The Main table's rows: id, Age cell, count, the table and timeline mentions' documents. */
  mainRows(): { id: string; age: string; count: string; table: string | null; timeline: string | null }[];
  /** Plans and approves a split of the age, and waits for it to stop or finish. */
  split(
    cuts?: readonly (string | number)[],
    o?: { age?: string; tableDocumentId?: string },
  ): Promise<SplitRecord>;
  /** Waits for a split to stop or finish. */
  settle(id: number): Promise<SplitRecord>;
  resume(id: number): Promise<SplitRecord>;
  /** A clean check, as the owner runs it (P0): its findings. */
  check(): Promise<Obj[]>;
}

const textOf = (c: Obj) =>
  (((c.children as Obj[])[0]?.content ?? []) as Obj[])
    .map((r) =>
      typeof r.text === 'string'
        ? r.text
        : r.mention && typeof (r.mention as Obj).text === 'string'
          ? ((r.mention as Obj).text as string)
          : '',
    )
    .join('');
const mentionOf = (c: Obj): string | null => {
  const m = (((c.children as Obj[])[0]?.content ?? []) as Obj[]).find((r) => r.mention)?.mention as
    Obj | undefined;
  return typeof m?.documentId === 'string' ? m.documentId : null;
};

export async function f15World(
  env: Record<string, string> = {},
  tools: Partial<ToolsSettings> = {},
): Promise<F15World> {
  // Many plans, splits and checks in one file: more than LegendKeeper publishes (the budget is not tested here).
  const w = (await chronologyWorld({
    env: { LK_TIER_LIMITS: JSON.stringify({ 'key-min': 5000, 'write-min': 2000 }), ...env },
    limits: { 'key-min': 5000, 'write-min': 2000 },
    tools,
  })) as F15World;
  const ch = () => w.stack.runtime.chronology;
  w.client = await w.stack.connect();
  w.call = async (tool, args) => {
    const r = await w.stack.call(w.client, tool, { project: 'test', ...args });
    return { body: r.body as Obj, text: r.text };
  };
  w.age = (name = FOURTH) =>
    ch()
      .config(PROJECT)
      .ages.find((a) => a.name === name)!;
  w.partDocs = (name = FOURTH) => partsOf(w.age(name)).map((p) => p.tableDocumentId);
  w.rowsOf = (doc) => {
    const blocks = (w.repo.blocks.get(doc)?.blocks ?? []) as Obj[];
    const table = blocks.find((b) => b.kind === 'table');
    if (!table) return [];
    return (table.children as Obj[]).slice(1).map((r) => {
      const cells = r.children as Obj[];
      return { id: String(r.id), text: `${textOf(cells[1]!)} | ${textOf(cells[0]!)} | ${textOf(cells[2]!)}` };
    });
  };
  w.mainRows = () => {
    const blocks = w.repo.blocks.get(w.mainDoc)!.blocks as Obj[];
    const table = blocks.find((b) => b.kind === 'table')!;
    return (table.children as Obj[]).slice(1).map((r) => {
      const cells = r.children as Obj[];
      return {
        id: String(r.id),
        age: textOf(cells[0]!),
        count: textOf(cells[1]!),
        table: mentionOf(cells[2]!),
        timeline: mentionOf(cells[3]!),
      };
    });
  };
  w.settle = async (id) => {
    let r = ch().splits.get(PROJECT, id)!;
    for (let i = 0; i < 1200 && r.state === 'running'; i++) {
      await new Promise((res) => setTimeout(res, 25));
      r = ch().splits.get(PROJECT, id)!;
    }
    return r;
  };
  w.split = async (cuts = CUTS, o = {}) => {
    const age = o.age ?? FOURTH;
    const plan = await ch().planSplit(PROJECT, {
      age,
      cuts,
      ...(o.tableDocumentId ? { tableDocumentId: o.tableDocumentId } : {}),
    });
    if (plan.problems.length > 0) throw new Error(`plan refused: ${plan.problems.join(' ')}`);
    const rec = await ch().startSplit('owner', PROJECT, {
      age,
      cuts: plan.cuts.map((c) => c.kcy),
      planKey: plan.planKey,
      tableDocumentId: plan.source.tableDocumentId,
    });
    return w.settle(rec.id);
  };
  w.resume = async (id) => {
    await ch().resumeSplit('owner', PROJECT, id);
    return w.settle(id);
  };
  w.check = async () => {
    await ch().check(PROJECT, 'manual', 'P0');
    return ch().store.lastCheck(PROJECT)!.findings as unknown as Obj[];
  };
  return w;
}

/**
 * Nothing lost, nothing doubled: the age's rows across its parts are exactly `expected` (by id and text), each once,
 * each in the part holding its start year (by the confirmed ranges); each event's link names its row's part; each part's
 * Main row counts its rows and mentions its document and the age's one timeline.
 */
export function intact(
  w: F15World,
  expected: readonly { id: string; text: string }[],
  age = FOURTH,
): string[] {
  const problems: string[] = [];
  const a = w.age(age);
  const parts = partsOf(a);
  const seen = new Map<string, string>();
  for (const p of parts)
    for (const r of w.rowsOf(p.tableDocumentId)) {
      if (seen.has(r.id)) problems.push(`row ${r.id} in ${seen.get(r.id)} and ${p.tableDocumentId}`);
      seen.set(r.id, p.tableDocumentId);
      const kcy = Number((r.text.split(' | ')[2] ?? '').split(' - ')[0]!.replace(/,/g, ''));
      if ((p.fromKcy !== null && kcy < p.fromKcy) || (p.toKcy !== null && kcy > p.toKcy))
        problems.push(`row ${r.id} (${r.text}) is not in its part's range ${p.range ?? ''}`);
    }
  const now = parts.flatMap((p) => w.rowsOf(p.tableDocumentId));
  const want = new Map(expected.map((r) => [r.id, r.text]));
  for (const r of now)
    if (!want.has(r.id)) problems.push(`unexpected row ${r.id} (${r.text})`);
    else if (want.get(r.id) !== r.text) problems.push(`row ${r.id} changed: ${r.text}`);
  for (const [id] of want) if (!seen.has(id)) problems.push(`row ${id} is lost`);
  // The events: each linked to the part holding its row (the link store's pair, else the fixture's: e… ↔ r…).
  const links = w.stack.runtime.chronology.store.links(PROJECT);
  for (const e of w.events(a.timelineDocumentId)) {
    const l = links.find((x) => x.eventId === e.id);
    const rowId = l?.rowId ?? String(e.id).replace(/^e/, 'r');
    const doc = seen.get(rowId);
    if (!doc) {
      if (l) problems.push(`event ${String(e.id)} is linked to a row no part holds (${l.rowId})`);
      continue;
    }
    if (l && l.tableDocumentId !== doc)
      problems.push(`event ${String(e.id)}'s link record names ${l.tableDocumentId}`);
    else if (e.uri !== `lk://resources/${C.resource}/docs/${doc}`)
      problems.push(`event ${String(e.id)} points to ${String(e.uri)}, not its row's part ${doc}`);
  }
  // The Main rows.
  const main = w.mainRows();
  for (const p of parts) {
    const m = main.find((x) => x.id === p.mainRowId);
    if (!m) {
      problems.push(`no Main row for ${p.range ?? age}`);
      continue;
    }
    const label = parts.length > 1 ? `${age} (${p.range ?? ''})` : age;
    if (m.age !== label) problems.push(`Main row ${m.id} says “${m.age}”, not “${label}”`);
    if (m.count !== String(w.rowsOf(p.tableDocumentId).length))
      problems.push(`Main row ${m.id} counts ${m.count}; its part has ${w.rowsOf(p.tableDocumentId).length}`);
    if (m.table !== p.tableDocumentId) problems.push(`Main row ${m.id} links ${m.table ?? 'nothing'}`);
    if (m.timeline !== a.timelineDocumentId)
      problems.push(`Main row ${m.id}'s timeline is ${m.timeline ?? 'nothing'}`);
  }
  return problems;
}
