/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- wrapping better-sqlite3's statements to count them */
/**
 * R4 B13: SQLite's statistics, and the indexes of the hottest queries.
 *
 * - `PRAGMA optimize` (src/db/open.ts `optimizeDatabase`) runs on a schedule (the weekly `sqlite-optimise`
 *   maintenance job), after a full snapshot's big writes, and at shutdown, just before the database closes (the stop
 *   report says how it went).
 * - The five hottest queries use an index. "Hottest" is measured, not guessed: every statement is counted while the
 *   bridge takes a full snapshot, runs an audit and answers an agent's usual reads (the bridge's own tools since W7a.2); the
 *   five SELECTs run most often are explained (`EXPLAIN QUERY PLAN`), and none may scan a table whole.
 */
import Database from 'better-sqlite3';
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PROJECT } from '../tools/helpers.js';
import { snapshotsWorld, type SnapshotsWorld } from './world.js';

vi.setConfig({ testTimeout: 120_000 });

/** Executions per SQL text, counted on every statement of every connection while the workload runs. */
const counts = new Map<string, number>();
const proto = (Database as any).prototype as { prepare: (sql: string) => unknown };
const realPrepare = proto.prepare;

let w: SnapshotsWorld;
let c: Client;

beforeAll(async () => {
  proto.prepare = function (this: unknown, sql: string) {
    const stmt = realPrepare.call(this, sql) as Record<string, unknown>;
    return new Proxy(stmt, {
      get(target, prop) {
        const v = Reflect.get(target, prop, target);
        if (typeof v !== 'function') return v;
        if (prop === 'get' || prop === 'all' || prop === 'run' || prop === 'iterate')
          return (...args: unknown[]) => {
            counts.set(sql, (counts.get(sql) ?? 0) + 1);
            return (v as (...a: unknown[]) => unknown).apply(target, args);
          };
        return (v as (...a: unknown[]) => unknown).bind(target);
      },
    });
  };
  w = await snapshotsWorld();
  c = await w.stack.connect();
});
afterAll(async () => {
  proto.prepare = realPrepare;
  await w?.close();
});

/** The statement's parameters as nulls (positional `?` and named `@x`/`:x`/`$x`), for EXPLAIN. */
function nulls(sql: string): unknown[] {
  const named = [...new Set([...sql.matchAll(/[@:$]([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]!))];
  const positional = (sql.replace(/'[^']*'/g, '').match(/\?/g) ?? []).length;
  const args: unknown[] = Array.from({ length: positional }, () => null);
  if (named.length > 0) args.push(Object.fromEntries(named.map((n) => [n, null])));
  return args;
}

describe('R4 B13: SQLite statistics and the hottest queries’ indexes', () => {
  it('PRAGMA optimize runs after a full snapshot', async () => {
    const pragma = vi.spyOn(w.stack.db, 'pragma');
    try {
      const r = await w.stack.runtime.snapshots.full(PROJECT, 'test');
      expect(r.changed, JSON.stringify(r)).toBe(true);
      expect(pragma.mock.calls.some(([p]) => p === 'optimize')).toBe(true);
    } finally {
      pragma.mockRestore();
    }
  });

  it('the five SELECTs run most often (a full snapshot, an audit, an agent’s reads) each use an index', async () => {
    // The workload: the full snapshot above, the audit it starts (waited for here), and an agent's reads.
    await w.stack.runtime.audits.settled();
    // W7a.2 (ADR 0145): LegendKeeper's read tools are withdrawn; an agent's reads here are the bridge's own.
    for (const [name, args] of [
      ['bridge_info', {}],
      ['list_projects', {}],
      ['bridge_errors_recent', {}],
      ['bridge_job_status', { jobId: 'j_none' }],
    ] as const)
      await w.stack.call(c, name, args);

    const hottest = [...counts.entries()]
      .filter(
        ([sql]) => /^\s*SELECT\b/i.test(sql) && !/\bsqlite_(master|schema)\b|^\s*SELECT\s+\d+\s*$/i.test(sql),
      )
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
    expect(hottest).toHaveLength(5);
    const db = new Database(w.stack.dbPath, { readonly: true });
    try {
      const report: { sql: string; runs: number; plan: string[] }[] = [];
      for (const [sql, runs] of hottest) {
        const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...nulls(sql)) as { detail: string }[]).map(
          (r) => r.detail,
        );
        report.push({ sql: sql.replace(/\s+/g, ' ').trim().slice(0, 160), runs, plan });
      }
      // For the record (the PR quotes them): the five, their counts and their plans.
      console.log(JSON.stringify(report, null, 2));
      for (const r of report) {
        // A whole-table scan ("SCAN t", with no index named) is what a hot query must never do; a search through an
        // index, the primary key, or a covering index is fine, and so is a scan of an index in its own order.
        const whole = r.plan.filter((d) => /^SCAN \w+$/.test(d.trim()));
        expect(whole, `${r.sql} (run ${r.runs} times): ${r.plan.join(' | ')}`).toEqual([]);
      }
    } finally {
      db.close();
    }
  });

  it('PRAGMA optimize runs at shutdown, just before the database closes', async () => {
    const report = await w.stack.restart();
    expect(report.optimised.ok, JSON.stringify(report.optimised)).toBe(true);
    expect(report.optimised.ms).toBeGreaterThanOrEqual(0);
  });
});
