/**
 * R4 B12 (review finding A8-01): the nightly audit no longer holds the event loop.
 *
 * At Arkona's scale (1,500 sources in the F6a.1 scale world, plus 400 characters with a Core and a Biography each, so
 * the consistency check has restatements to compare; the vocabulary published and the pack approved), an audit run
 * gives the event loop a turn every slice, between its phases and inside the long ones (src/observability/slices.ts).
 * Requests made while it runs (a dashboard GET every 25 ms) are each answered within the watchdog's threshold
 * (EVENT_LOOP_LAG_WARN_MS, as the runtime has it), and the watchdog, which logs any block above that threshold, says
 * nothing. The run is measured twice: as the nightly run after the facts index is up to date, and as the first run after
 * a new full snapshot, when the consistency check reads every page's facts again.
 *
 * The longest stretch is also bounded, at 500 ms: before B12 it was 1.35–1.63 s on the development machine (the
 * consistency check's per-character pass, in one go), the rules check 0.57–0.76 s and the findings' commit, taxonomy,
 * reference types and governance 0.17–0.25 s each; after it, 0.15–0.19 s at most (the findings' commit, one
 * transaction, which a turn must never split). Requests during the run took up to 0.84 s before, at most 0.21 s after.
 * The live watchdog's log is the owner's to check after deploy.
 */
import { performance } from 'node:perf_hooks';
import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_WATCHDOG_SETTINGS } from '../../src/config/tools.js';
import { PROJECT } from '../tools/helpers.js';
import { scaleWorld, type ScaleWorld } from '../f6a1/world.js';

const CHARACTERS = 400;
/** The bound on the longest stretch (see the module comment). */
const STRETCH_MAX_MS = 500;

let s: ScaleWorld;
const logs: string[] = [];
const rt = () => s.w.stack.runtime;
const id36 = (i: number) => i.toString(36).padStart(4, '0');

/** The characters: an index each, under one character index, with a Core and a Biography restating its life state. */
function seedCharacters(): void {
  const r = s.w.repo;
  const top = r.seed({ id: 'b12chidx', name: '[INDEX] B12 Characters', parentId: 'sclroot1' });
  for (let i = 0; i < CHARACTERS; i++) {
    const subject = `Hero${i} Vantar${i % 37}`;
    const index = r.seed({ id: `b12i${id36(i)}`, name: `[INDEX] ${subject}`, parentId: top.id });
    const core = r.seed({
      id: `b12c${id36(i)}`,
      name: `[BSRC] ${subject} - Character Core`,
      parentId: index.id,
      tags: ['CANON', 'Character', 'Human'],
      referenceType: 'Character Core',
    });
    for (const [k, v] of [
      ['Status', 'Authoritative'],
      ['Continuity Type', 'CANON'],
      ['Continuity', 'Main'],
      ['Subject', subject],
      ['Personal / Given Name', `Hero${i}`],
      ['Family / Surname', `Vantar${i % 37}`],
      ['Race / Species', 'Human'],
      ['Naming Culture', 'Menkheti'],
      ['Life State', i % 3 === 0 ? 'Deceased' : 'Alive'],
      ['Temporal Scope', 'Fourth Age'],
    ] as const)
      r.outside.setRow(core.id, k, v);
    const bio = r.seed({
      id: `b12b${id36(i)}`,
      name: `[BSRC] ${subject} - Character Biography`,
      parentId: index.id,
      tags: ['CANON', 'Character', 'Human'],
      referenceType: 'Character Biography',
    });
    for (const [k, v] of [
      ['Status', 'Authoritative'],
      ['Continuity Type', 'CANON'],
      ['Continuity', 'Main'],
      ['Subject', subject],
      ['Life State', i % 5 === 0 ? 'Alive' : i % 3 === 0 ? 'Deceased' : 'Alive'],
    ] as const)
      r.outside.setRow(bio.id, k, v);
  }
}

beforeAll(async () => {
  s = await scaleWorld({
    pages: 1500,
    snapshot: false,
    logStream: new Writable({
      write(chunk: Buffer, _enc, cb) {
        logs.push(
          ...chunk
            .toString('utf8')
            .split('\n')
            .filter((l) => l !== ''),
        );
        cb();
      },
    }),
  });
  seedCharacters();
  await rt().tree.sweep(PROJECT, 'manual');
  await rt().tree.whenIdle();
  // The vocabulary published (as on the owner's copy), and the pack approved again.
  const pub = await rt().referenceTypes.publish('owner', PROJECT);
  if (pub.jobId) await rt().engine.wait(PROJECT, pub.jobId, 120_000);
  await rt().packs.governance('arkona');
  await rt().packs.commands.approve('owner', 'arkona');
  // A full snapshot (the audit after it is the run that builds the facts index), then the runs measured below.
  await s.w.snapshot();
  await rt().audits.settled();
}, 600_000);
afterAll(async () => s?.close());

interface Measured {
  readonly state: string;
  readonly requests: number;
  readonly requestMaxMs: number;
  readonly stretchMaxMs: number;
  readonly blockedWarnings: number;
}

/** One audit run, with a dashboard GET every 25 ms and the loop's stretches sampled every millisecond. */
async function measuredRun(): Promise<Measured> {
  const warningsBefore = logs.filter((l) => l.includes('event loop blocked')).length;
  let stretchMax = 0;
  let last = performance.now();
  let recording = true;
  const sampler = setInterval(() => {
    const now = performance.now();
    if (recording) stretchMax = Math.max(stretchMax, now - last);
    last = now;
  }, 1);
  const latencies: number[] = [];
  let probing = true;
  const prober = (async () => {
    while (probing) {
      const t = performance.now();
      const r = await s.http.get('/audits?limit=1');
      latencies.push(performance.now() - t);
      expect(r.status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  })();
  const out = await rt().audits.run(PROJECT, 'manual');
  probing = false;
  await prober;
  recording = false;
  clearInterval(sampler);
  // The watchdog samples every second: let it see the run's last second before its log is read.
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  return {
    state: out.state,
    requests: latencies.length,
    requestMaxMs: Math.round(Math.max(0, ...latencies)),
    stretchMaxMs: Math.round(stretchMax),
    blockedWarnings: logs.filter((l) => l.includes('event loop blocked')).length - warningsBefore,
  };
}

describe('the audit gives the event loop a turn (R4 B12, A8-01)', () => {
  // The watchdog's threshold as the runtime reads it: the Settings page's value, else the default (2 s).
  const threshold = () =>
    Number(
      rt().configSettings.live.get('EVENT_LOOP_LAG_WARN_MS') ?? DEFAULT_WATCHDOG_SETTINGS.eventLoopLagWarnMs,
    );

  it('the nightly run at 1,500 pages and 400 characters: every request answered within the watchdog’s threshold', async () => {
    const m = await measuredRun();
    console.log(`B12 nightly run: ${JSON.stringify(m)} (threshold ${threshold()} ms)`);
    expect(m.state).toBe('succeeded');
    // Requests were made all through the run, not only before or after it.
    expect(m.requests).toBeGreaterThan(20);
    expect(m.requestMaxMs).toBeLessThan(threshold());
    expect(m.blockedWarnings).toBe(0);
    expect(m.stretchMaxMs).toBeLessThan(STRETCH_MAX_MS);
  }, 300_000);

  it('the first run after a new full snapshot (every page’s facts read again): the same', async () => {
    s.w.stack.db.prepare('DELETE FROM consistency_index_state WHERE project_id = ?').run(PROJECT);
    const m = await measuredRun();
    console.log(`B12 run with the facts index rebuilt: ${JSON.stringify(m)} (threshold ${threshold()} ms)`);
    expect(m.state).toBe('succeeded');
    expect(m.requests).toBeGreaterThan(20);
    expect(m.requestMaxMs).toBeLessThan(threshold());
    expect(m.blockedWarnings).toBe(0);
    expect(m.stretchMaxMs).toBeLessThan(STRETCH_MAX_MS);
  }, 300_000);
});
