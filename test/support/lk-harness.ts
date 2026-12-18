/**
 * Harness for tests that need a project served against the mock LegendKeeper (the policy and maintenance rigs, the
 * governor's floors): SQLite in a temp file, chunk 1's FakeClock and mock LK (with the stateful `LkModel` plugged in),
 * and a transport per handle that tests can gate (hold requests) or kill (simulate the process dying).
 *
 * W7a.5 (ADR 0145): the job-engine harness this came from went with the engine; what the kept tests used of it stays.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultGovernorSettings, type GovernorSettings } from '../../src/config/lk.js';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase, type Db } from '../../src/db/open.js';
import { createLkClient, type LkClient } from '../../src/lk/client.js';
import { FakeClock, flushMicrotasks } from '../../src/lk/governor/clock.js';
import { StaticProjects } from '../../src/projects/index.js';
import { MockLk, type SeenCall } from '../contract/mock-lk.js';
import { LkModel } from '../jobs/lk-model.js';

export const API_KEY = 'mock-key-not-real';
/** The mock project's LegendKeeper id. */
export const PROJECT = 'proj_mock';
/** Its registered name. */
export const PROJECT_NAME = 'mock';

export interface Wire {
  readonly method: string;
  readonly url: string;
}

/** One "process": a database connection, an LK client on its own transport, and the projects runtime over them. */
export interface LkHandle {
  readonly lk: LkClient;
  readonly projects: StaticProjects;
  readonly db: Db;
  /** Every request this handle sent, in order. */
  readonly sent: Wire[];
  /** Holds matching requests until the returned function is called. */
  hold(match: (w: Wire) => boolean): () => void;
  /** Stops answering after the first matching request has reached LK (the process "dies"). */
  killAfter(match: (w: Wire) => boolean): Promise<void>;
  readonly killed: () => boolean;
  /** The process dies now: nothing more is sent and the database connection is closed. */
  crash(): void;
}

export interface Harness {
  readonly clock: FakeClock;
  readonly mock: MockLk;
  readonly model: LkModel;
  readonly dbPath: string;
  readonly handles: LkHandle[];
  newHandle(o?: { governor?: Partial<GovernorSettings> }): LkHandle;
  /** Drives the fake clock until `done`, letting the handle's real I/O settle between timers. */
  drive(h: LkHandle, done: () => boolean, maxVirtualMs?: number): Promise<void>;
  /** Waits in real time until `done`. */
  until(done: () => boolean, realMs?: number): Promise<void>;
  close(): Promise<void>;
}

const realDelay = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function harness(): Promise<Harness> {
  const clock = new FakeClock();
  const model = new LkModel(() => clock.now());
  const mock = new MockLk({ clock, apiKey: API_KEY, respond: model.respond });
  const baseUrl = await mock.start();
  const dir = mkdtempSync(join(tmpdir(), 'lkb-harness-'));
  const dbPath = join(dir, 'bridge.db');
  const handles: LkHandle[] = [];

  const newHandle: Harness['newHandle'] = (o = {}) => {
    const db = openDatabase(dbPath);
    runMigrations(db);
    const sent: Wire[] = [];
    const holds: { match: (w: Wire) => boolean; gate: Promise<void> }[] = [];
    let killed = false;
    let killMatch: ((w: Wire) => boolean) | null = null;
    let onKilled: () => void = () => {};
    const never = () => new Promise<never>(() => {});
    const transport = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const w: Wire = {
        method: (init?.method ?? 'GET').toUpperCase(),
        url: input instanceof Request ? input.url : input.toString(),
      };
      if (killed) return never();
      sent.push(w);
      for (const h of holds) if (h.match(w)) await h.gate;
      if (killed) return never();
      const response = await fetch(input, init);
      if (killMatch?.(w)) {
        killed = true;
        killMatch = null;
        await response.arrayBuffer().catch(() => undefined);
        onKilled();
        return never();
      }
      return response;
    };
    const lk = createLkClient({
      apiKey: API_KEY,
      projectId: PROJECT,
      baseUrl,
      clock,
      random: () => 0.5,
      transport,
      governor: defaultGovernorSettings({ requestTimeoutMs: 10_000, ...o.governor }),
    });
    const projects = new StaticProjects(db, [{ client: lk, name: PROJECT_NAME }], () => clock.now());
    const handle: LkHandle = {
      lk,
      projects,
      db,
      sent,
      hold(match) {
        let release: () => void = () => {};
        const gate = new Promise<void>((r) => (release = r));
        const h = { match, gate };
        holds.push(h);
        return () => {
          holds.splice(holds.indexOf(h), 1);
          release();
        };
      },
      killAfter(match) {
        killMatch = match;
        return new Promise<void>((r) => (onKilled = r));
      },
      killed: () => killed,
      crash() {
        killed = true;
        try {
          db.close();
        } catch {
          // already closed
        }
      },
    };
    handles.push(handle);
    return handle;
  };

  const until: Harness['until'] = async (done, realMs = 3000) => {
    const start = performance.now();
    while (!done()) {
      if (performance.now() - start > realMs) throw new Error('until: condition not met in time');
      await realDelay(2);
      await flushMicrotasks();
    }
  };

  const drive: Harness['drive'] = async (h, done, maxVirtualMs = 24 * 3600_000) => {
    const limit = clock.now() + maxVirtualMs;
    let idle = 0;
    for (;;) {
      if (done()) return;
      const start = performance.now();
      let quiet = 0;
      while (quiet < 3 && performance.now() - start < 2000) {
        await flushMicrotasks();
        if (done()) return;
        if (h.lk.governor.snapshot().inFlight === 0) quiet++;
        else {
          quiet = 0;
          await realDelay(1);
        }
      }
      if (done()) return;
      const next = clock.nextTimerAt();
      if (next === undefined) {
        if (++idle > 300) throw new Error('drive: nothing scheduled and work not done');
        await realDelay(3);
        continue;
      }
      idle = 0;
      if (next > limit) throw new Error('drive: virtual time limit reached');
      await clock.runNext();
    }
  };

  return {
    clock,
    mock,
    model,
    dbPath,
    handles,
    newHandle,
    drive,
    until,
    async close() {
      for (const h of handles) {
        h.lk.governor.close();
        try {
          h.db.close();
        } catch {
          // closed by crash()
        }
      }
      await mock.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Requests the mock saw for a method and path pattern. */
export function seen(mock: MockLk, method: string, path: RegExp): SeenCall[] {
  return mock.calls.filter((c) => c.method === method && path.test(c.path.replace(/\/$/, '')));
}

/** Settles a promise while driving the clock. */
export async function settle<T>(
  h: Harness,
  e: LkHandle,
  p: Promise<T>,
): Promise<{ value?: T; error?: unknown }> {
  const state: { done: boolean; value?: T; error?: unknown } = { done: false };
  p.then(
    (value) => Object.assign(state, { done: true, value }),
    (error: unknown) => Object.assign(state, { done: true, error }),
  );
  await h.drive(e, () => state.done);
  return state;
}
