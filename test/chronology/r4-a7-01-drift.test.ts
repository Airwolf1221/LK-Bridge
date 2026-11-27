/**
 * R4 A7-01: the chronology's row checks the day LegendKeeper adds a field to every paragraph and every run (the vendored
 * spec has neither). A row the bridge wrote before the field appeared is still "as the job left it": Revert's preview
 * (src/review/revert-chronology.ts) and the check inside its lock (src/chronology/checkers.ts, the whole row compared
 * as a verify compares blocks) both see the row unchanged, and the Revert puts the row back.
 */
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { jobOf, PROJECT, revertAndWait, writeAgent } from '../review/r2-revert/helpers.js';
import { chronologyWorld, type ChronologyWorld } from './world.js';

type Obj = Record<string, unknown>;
let w: ChronologyWorld;
let client: Client;
const FOURTH = 'Fourth Arkonan Age';

beforeAll(async () => {
  w = await chronologyWorld({
    env: { LK_TIER_LIMITS: JSON.stringify({ 'key-min': 5000, 'write-min': 2000 }) },
    limits: { 'key-min': 5000, 'write-min': 2000 },
  });
  client = (await writeAgent(w.stack, 'r4-a7-01-chronology')).client;
});
afterAll(async () => w?.close());

const runsText = (c: unknown) =>
  (Array.isArray(c) ? (c as Obj[]) : []).map((r) => (typeof r.text === 'string' ? r.text : '')).join('');
const holds = (doc: string, text: string): boolean => {
  const walk = (list: Obj[]): boolean =>
    list.some(
      (b) =>
        (b.kind === 'paragraph' && runsText(b.content) === text) ||
        (Array.isArray(b.children) && walk(b.children as Obj[])),
    );
  return walk(w.repo.blocks.get(doc)!.blocks as Obj[]);
};

describe('R4 A7-01: a chronology row the job wrote, read back once LegendKeeper adds a field', () => {
  it('is still as the job left it: the Revert is not refused, and puts the row back', async () => {
    const r = await w.stack.call(client, 'update_timeline_event', {
      project: 'test',
      event: { date: '4A 881 - 4A 900', description: 'The Quiet Years' },
      description: 'The Quiet Years of the east',
    });
    expect(r.body.status, r.text).toBe('written');
    const jobId = jobOf(r);
    await w.stack.runtime.engine.wait(PROJECT, jobId, 25_000);
    const table = w.ages[FOURTH]!.table;
    expect(holds(table, 'The Quiet Years of the east')).toBe(true);

    w.stack.mock.drift = { ParagraphBlock: { textAlign: 'start' }, Run: { color: null } };
    try {
      const { r: rv, job } = await revertAndWait(w.stack, jobId);
      expect(rv.status, JSON.stringify(rv)).toBe('submitted');
      expect(job?.status, JSON.stringify(job?.lastError ?? null)).toBe('succeeded');
      expect(holds(table, 'The Quiet Years')).toBe(true);
      expect(holds(table, 'The Quiet Years of the east')).toBe(false);
    } finally {
      w.stack.mock.drift = undefined;
    }
  });
});
