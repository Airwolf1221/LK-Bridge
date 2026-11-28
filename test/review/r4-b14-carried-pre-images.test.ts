/**
 * R4 B14: a job that changes several sidebar rows of one page reads the page's rows once, and each row write's
 * pre-image (what Revert puts back) is still that row exactly as it was. Revert then puts every row back.
 *
 * Through the real server, MCP transport and engine against the mock LegendKeeper, at scope `write` (F3.4's facts world:
 * Asagiri Miyabi's PROPERTIES).
 */
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROJECT } from '../tools/helpers.js';
import { factsWorld, P, type FactsWorld } from '../facts/world.js';

type Obj = Record<string, unknown>;
let w: FactsWorld;
let agent: Client;

beforeAll(async () => {
  w = await factsWorld({
    env: { LK_TIER_LIMITS: JSON.stringify({ 'key-min': 5000, 'write-min': 2000 }) },
    limits: { 'key-min': 5000, 'write-min': 2000 },
  });
  const t = w.stack.newToken('b14-agent', 'write');
  agent = await w.stack.connect(t.token);
});
afterAll(async () => w?.close());

const rt = () => w.stack.runtime;
const call = (tool: string, args: Obj) => w.stack.call(agent, tool, { project: 'test', ...args });
const jobOf = (r: { body: Obj }): string =>
  typeof r.body.jobId === 'string' ? r.body.jobId : String((r.body.job as { id?: unknown } | undefined)?.id);
const textOf = (r: Obj): string =>
  typeof r.text === 'string'
    ? r.text
    : Array.isArray(r.content)
      ? (r.content as Obj[]).map((x) => (typeof x.text === 'string' ? x.text : '')).join('')
      : '';

describe('carried pre-images (R4 B14)', () => {
  it('four rows changed: the rows read once, each pre-image the row as it was, and Revert puts them all back', async () => {
    const before = w.sidebars.rows(P.miyabi).map((r) => ({ id: r.id, key: r.key, text: r.text }));
    const at = w.stack.mock.calls.length;
    const r = await call('set_facts', {
      page: P.miyabi,
      facts: {
        Status: 'Draft',
        Continuity: 'Second',
        Scope: 'A warden of the Hollow Court',
        Notes: 'Notes, changed',
      },
    });
    expect(r.body.status, r.text).toBe('written');
    const jobId = jobOf(r);
    const job = await rt().engine.wait(PROJECT, jobId, 25_000);
    expect(job?.status, JSON.stringify(job?.lastError)).toBe('succeeded');
    const calls = w.stack.mock.calls.slice(at);
    const rowWrites = calls.filter(
      (c) => c.method === 'PATCH' && /\/properties\/[^/]+\/rows\/[^/]+\/$/.test(c.path),
    );
    const rowReads = calls.filter((c) => c.method === 'GET' && /\/properties\/[^/]+\/rows\/$/.test(c.path));
    expect(rowWrites).toHaveLength(4);
    // One read of the rows serves the four writes (it was one each since v3 F12).
    expect(rowReads.length).toBeLessThanOrEqual(1);

    // Each row write's pre-image holds that row exactly as it was before the job (the row itself, or the property as the
    // tool planned it, with its rows).
    const entries = rt()
      .engine.queries.journalLookup(PROJECT, { jobId, includePreImage: true, limit: 50 })
      .filter((e) => e.opId === 'updatePropertyRow');
    expect(entries).toHaveLength(4);
    for (const e of entries) {
      const pre = e.preImage as Obj | null;
      expect(pre, JSON.stringify(e)).not.toBeNull();
      const id = e.targetId ?? (pre!.id as string);
      const preRow = pre!.id === id ? pre! : (pre!.rows as Obj[] | undefined)?.find((x) => x.id === id);
      const was = before.find((b) => b.id === id);
      expect(was, JSON.stringify(e)).toBeDefined();
      expect(preRow, JSON.stringify(pre)).toBeDefined();
      expect(textOf(preRow!)).toBe(was!.text);
    }

    // Revert: every row back as it was.
    const rv = await rt().reverts.revert('owner', PROJECT, jobId);
    expect(rv.status, JSON.stringify(rv)).toBe('submitted');
    if (rv.status !== 'submitted') return;
    const back = await rt().engine.wait(PROJECT, rv.revertJobId, 25_000);
    expect(back?.status, JSON.stringify(back?.lastError)).toBe('succeeded');
    expect(w.sidebars.rows(P.miyabi).map((x) => ({ id: x.id, key: x.key, text: x.text }))).toEqual(before);
  });
});
