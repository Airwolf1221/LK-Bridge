/**
 * BACKUP-1 (issue #321), part 3: the Overview's disk line. Free space where the databases live (injected here), amber
 * below DISK_WARN_GB, red below the larger of 2 GB and twice the two databases' size, nothing while there is room;
 * read at most once a minute, and logged at most once a day.
 */
import { describe, expect, it } from 'vitest';
import { DiskSpace } from '../../src/observability/disk.js';

const GB = 1_000_000_000;

function world(o: { free: number; sizes?: Record<string, number>; warnGb?: number }) {
  let t = Date.UTC(2026, 11, 24, 12);
  const logged: { level: string; msg: string }[] = [];
  let free = o.free;
  let reads = 0;
  const disk = new DiskSpace({
    paths: ['/var/lib/lk-bridge/bridge.db', '/var/lib/lk-bridge/wiki.db'],
    warnGb: () => o.warnGb ?? 10,
    now: () => t,
    freeBytes: (dir) => {
      expect(dir).toBe('/var/lib/lk-bridge');
      reads++;
      return free;
    },
    sizeOf: (p) => o.sizes?.[p] ?? 0,
    log: {
      warn: (_o, msg) => logged.push({ level: 'warn', msg }),
      error: (_o, msg) => logged.push({ level: 'error', msg }),
    },
  });
  return {
    disk,
    logged,
    advance: (ms: number) => (t += ms),
    setFree: (n: number) => (free = n),
    reads: () => reads,
  };
}

describe('BACKUP-1 the disk line', () => {
  it('nothing while there is room', () => {
    const w = world({ free: 50 * GB });
    expect(w.disk.health()).toEqual({ state: 'ok', messages: [], freeBytes: 50 * GB });
    expect(w.logged).toEqual([]);
  });

  it('amber below DISK_WARN_GB, saying how much is free, what the bridge needs it for, and that the disk is shared', () => {
    const w = world({ free: 8.4 * GB });
    const h = w.disk.health();
    expect(h.state).toBe('warning');
    expect(h.messages[0]).toBe(
      'The disk is filling up: 8.4 GB free where the databases live (/var/lib/lk-bridge), below the 10.0 GB of the disk warning setting.',
    );
    expect(h.messages[1]).toMatch(/needs room there for its databases to grow/);
    expect(h.messages[1]).toMatch(/Other programs share this disk/);
    // The setting is read on each check.
    expect(world({ free: 8.4 * GB, warnGb: 5 }).disk.health().state).toBe('ok');
  });

  it('red below 2 GB, or below twice the two databases together when that is larger', () => {
    expect(world({ free: 1.5 * GB }).disk.health().state).toBe('bad');
    const sizes = { '/var/lib/lk-bridge/bridge.db': 1.5 * GB, '/var/lib/lk-bridge/wiki.db': 1 * GB };
    const w = world({ free: 4.5 * GB, sizes });
    const h = w.disk.health();
    expect(h.state).toBe('bad');
    expect(h.messages[0]).toBe(
      'The disk is nearly full: 4.5 GB free where the databases live (/var/lib/lk-bridge), less than the 5.0 GB a night’s backup needs. When it is full, writes are refused (nothing is damaged). Free some space now.',
    );
    expect(h.messages[1]).toContain('twice the databases’ 2.5 GB');
    expect(world({ free: 5.5 * GB, sizes }).disk.health().state).toBe('warning');
  });

  it('reads the disk at most once a minute, and logs at most once a day', () => {
    const w = world({ free: 1 * GB });
    w.disk.health();
    w.disk.health();
    expect(w.reads()).toBe(1);
    expect(w.logged).toHaveLength(1);
    expect(w.logged[0]).toMatchObject({ level: 'error' });
    expect(w.logged[0]!.msg).toMatch(/^The disk is nearly full: 1\.0 GB free/);
    w.advance(61_000);
    w.disk.health();
    expect(w.reads()).toBe(2);
    expect(w.logged).toHaveLength(1); // the same day: not again
    w.advance(86_400_000);
    w.setFree(9 * GB);
    expect(w.disk.health().state).toBe('warning');
    expect(w.logged).toHaveLength(2);
    expect(w.logged[1]).toMatchObject({ level: 'warn' });
    // Room again: nothing shown, nothing logged.
    w.advance(86_400_000);
    w.setFree(40 * GB);
    expect(w.disk.health().messages).toEqual([]);
    expect(w.logged).toHaveLength(2);
  });
});
