/**
 * PERF-2 (ADR 0160, amendment of 23 December 2026): the enrichment queue keeps one reader, and its worker, between
 * drains. It is ended after a minute idle and on close(), and a drain still running when it is closed fails rather
 * than start a worker nothing would end.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Worker } from 'node:worker_threads';
import { afterEach, expect, it, vi } from 'vitest';
import { dueIndex } from '../../src/wiki/enrichment-due.js';
import { WikiService } from '../../src/wiki/service.js';
import { ARKONA_CALENDAR, WIKI } from './helpers.js';
import { OWNER } from './w5a-tools.js';

interface Kept {
  reader: { worker: Worker | undefined } | undefined;
}
const kept = (svc: WikiService) => (dueIndex(svc) as unknown as Kept).reader;

const opened: { svc: WikiService; dir: string }[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const { svc, dir } of opened.splice(0)) {
    await dueIndex(svc).close();
    if (svc.db.open) svc.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function fileWiki() {
  const dir = mkdtempSync(join(tmpdir(), 'perf2-reader-'));
  const svc = WikiService.open(join(dir, 'wiki.db'), { liveChecks: false });
  svc.createWiki(WIKI, 'Arkona', ARKONA_CALENDAR);
  opened.push({ svc, dir });
  return svc;
}
const place = (svc: WikiService, name: string) =>
  svc.edit(WIKI, OWNER, [{ op: 'create_entity', type: 'place', name, ref: '$p' }]);

it('PERF-2 keeps one reader between drains, and ends it after a minute idle', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const svc = fileWiki();
  place(svc, 'Arch');
  await dueIndex(svc).drain();
  const first = kept(svc)?.worker;
  expect(first).toBeDefined();
  place(svc, 'Bay');
  await dueIndex(svc).drain();
  expect(kept(svc)?.worker).toBe(first);
  vi.advanceTimersByTime(59_000);
  expect(kept(svc)?.worker).toBe(first);
  const exited = new Promise((resolve) => first!.once('exit', resolve));
  vi.advanceTimersByTime(1_000);
  expect(kept(svc)).toBeUndefined();
  await exited;
  // The next drain starts a reader again.
  place(svc, 'Cape');
  await dueIndex(svc).drain();
  expect(kept(svc)?.worker).toBeDefined();
  expect(kept(svc)?.worker).not.toBe(first);
});

it('PERF-2 close() ends the kept reader, and a drain still running then fails instead of starting another', async () => {
  const svc = fileWiki();
  place(svc, 'Arch');
  await dueIndex(svc).drain();
  const reader = kept(svc)!;
  const worker = reader.worker!;
  const exited = new Promise((resolve) => worker.once('exit', resolve));
  await dueIndex(svc).close();
  await exited;
  expect(kept(svc)).toBeUndefined();
  await expect(
    (reader as unknown as { read(job: unknown): Promise<unknown> }).read({ revision: 1 }),
  ).rejects.toThrow(/closed/);
  expect(reader.worker).toBeUndefined();
  // The queue itself carries on with a new reader.
  place(svc, 'Bay');
  await dueIndex(svc).drain();
  expect(
    svc.db.prepare('SELECT 1 FROM enrichment_pending UNION ALL SELECT 1 FROM enrichment_dirty').get(),
  ).toBe(undefined);
});
