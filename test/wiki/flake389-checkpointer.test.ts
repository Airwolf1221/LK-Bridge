/**
 * #389 (ADR 0172): the wiki's write-ahead log is checkpointed by a worker thread, never by SQLite's automatic checkpoint
 * inside a commit on the event loop (`test/wiki/perf/due.perf.ts` measured that commit at over 100 ms on busy runners).
 */
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkpointerOf, START_BYTES, startCheckpointer } from '../../src/wiki/checkpointer.js';
import { WikiService } from '../../src/wiki/service.js';

const dirs: string[] = [];
const opened: WikiService[] = [];
afterEach(() => {
  for (const s of opened.splice(0)) if (s.db.open) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fileWiki(): { svc: WikiService; file: string } {
  const dir = mkdtempSync(join(tmpdir(), 'flake389-'));
  dirs.push(dir);
  const file = join(dir, 'wiki.db');
  const svc = WikiService.open(file);
  opened.push(svc);
  return { svc, file };
}

/** Grows the log past `bytes` with ordinary commits on the wiki's connection. */
function grow(svc: WikiService, file: string, bytes: number): void {
  svc.db.exec('CREATE TABLE IF NOT EXISTS flake389(x BLOB)');
  const put = svc.db.prepare('INSERT INTO flake389 VALUES (randomblob(4000))');
  while (statSync(`${file}-wal`).size < bytes) put.run();
}

const autocheckpoint = (svc: WikiService) => svc.db.pragma('wal_autocheckpoint', { simple: true });

describe('#389 the wiki’s log is checkpointed off the event loop', () => {
  it('#389 a wiki opened from a file never checkpoints inside a commit', () => {
    const { svc, file } = fileWiki();
    expect(autocheckpoint(svc)).toBe(0);
    // Past SQLite's own threshold, the commits still leave every page in the log.
    grow(svc, file, 2 * START_BYTES);
    const [r] = svc.db.pragma('wal_checkpoint(NOOP)') as { log: number; checkpointed: number }[];
    expect(r!.log).toBeGreaterThan(1_000);
    expect(r!.checkpointed).toBe(0);
  });

  it('#389 the worker starts once the log reaches the threshold, and checkpoints it', async () => {
    const { svc, file } = fileWiki();
    const cp = checkpointerOf(svc.db)!;
    grow(svc, file, START_BYTES / 2);
    await cp.check();
    expect(cp.state()).toEqual({ mode: 'monitoring', checkpoints: 0 });
    grow(svc, file, START_BYTES + 4096);
    await cp.check();
    expect(cp.state()).toMatchObject({ mode: 'worker', checkpoints: 1 });
    const [r] = svc.db.pragma('wal_checkpoint(NOOP)') as { log: number; checkpointed: number }[];
    expect(r!.checkpointed).toBe(r!.log);
    // Nothing written since: no second checkpoint.
    await cp.check();
    expect(cp.state().checkpoints).toBe(1);
    svc.db.prepare('INSERT INTO flake389 VALUES (randomblob(10))').run();
    await cp.check();
    expect(cp.state().checkpoints).toBe(2);
  });

  it('#389 a worker that fails gives the connection its automatic checkpoint back', async () => {
    const { svc, file } = fileWiki();
    checkpointerOf(svc.db)!.close();
    const cp = startCheckpointer(svc.db, {
      startBytes: 0,
      checkMs: 60_000,
      workerSource: "throw new Error('no worker here')",
    })!;
    grow(svc, file, 1);
    await cp.check();
    await expect.poll(() => cp.state().mode).toBe('fallback');
    expect(cp.state().lastError).toMatch(/no worker here/);
    expect(autocheckpoint(svc)).toBe(1_000);
  });

  it('#389 closing the wiki ends the worker, and the last connection’s checkpoint still removes the log', async () => {
    const { svc, file } = fileWiki();
    const cp = checkpointerOf(svc.db)!;
    grow(svc, file, START_BYTES + 4096);
    await cp.check();
    expect(cp.state().mode).toBe('worker');
    svc.close();
    expect(cp.state().mode).toBe('closed');
    await expect.poll(() => existsSync(`${file}-wal`), { timeout: 5_000 }).toBe(false);
  });

  it('#389 an in-memory wiki has no checkpointer', () => {
    const svc = WikiService.open(':memory:');
    opened.push(svc);
    expect(checkpointerOf(svc.db)).toBeUndefined();
  });
});
