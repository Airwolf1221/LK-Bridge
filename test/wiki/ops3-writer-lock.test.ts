/**
 * OPS3 (ADR 0115): one writer at a time for a wiki file. Fixtures and real local processes only (a `sleep` stands in
 * for another command holding the lock); nothing reaches LegendKeeper, the live bridge or the server.
 *
 * On 13–14 December 2026 an import, the images report and a shadow comparison were frozen with Ctrl-Z and sat for an
 * hour; nothing stopped a second import writing the same wiki meanwhile. Now a second writer refuses at once, naming
 * the holder and whether it is running or frozen, with how to end it; a lock whose process has gone (a zombie too) is
 * taken over with a note; the bridge's own sync and catch-up honour the lock and the Wiki page says so.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inspectProcess, processStartToken } from '../../src/observability/liveness.js';
import { main as importCli } from '../../src/wiki/import/cli.js';
import { runImport } from '../../src/wiki/import/importer.js';
import { BridgeReader } from '../../src/wiki/import/source.js';
import { wikiStatus } from '../../src/wiki/import/status.js';
import { ShadowSync } from '../../src/wiki/import/sync.js';
import { WikiService } from '../../src/wiki/service.js';
import {
  acquireWikiLock,
  LOCKED_EXIT,
  lockPathFor,
  readWikiLock,
  WikiLockedError,
} from '../../src/wiki/writer-lock.js';
import { buildFixture, PROJECT } from './import/fixture.js';

const LINUX = process.platform === 'linux';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let dir: string;
let wikiPath: string;
const spawned: ChildProcess[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lkb-wiki-lock-'));
  wikiPath = join(dir, 'wiki.db');
});
afterEach(() => {
  for (const c of spawned.splice(0)) {
    try {
      process.kill(c.pid!, 'SIGKILL');
    } catch {
      // gone
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

/** Waits until a process has exec'd into `command` (its `comm`), as certain to happen as `state`'s waits: 10 s. */
async function execed(pid: number, command: string): Promise<void> {
  for (let i = 0; i < 500; i++) {
    let comm: string;
    try {
      comm = readFileSync(`/proc/${pid}/comm`, 'utf8').trim();
    } catch {
      comm = '';
    }
    if (comm === command) return;
    await sleep(20);
  }
  throw new Error(`pid ${pid} never became ${command}`);
}

/**
 * Waits for the kernel to put a process in a state. Only ever a wait for something certain to happen (W4c.1, ADR 0122:
 * no races), so the bound is generous for a loaded shared runner: 10 s, polled every 20 ms.
 */
async function state(pid: number, re: RegExp): Promise<void> {
  for (let i = 0; i < 500; i++) {
    const info = inspectProcess(pid, { uid: null });
    const st = info.kind === 'gone' ? (info.process?.state ?? '-') : info.process.state;
    if (re.test(st)) return;
    await sleep(20);
  }
  throw new Error(`pid ${pid} never reached ${String(re)}`);
}

/** Another command holding the lock: a real process, recorded in the lock file as a command would record itself. */
async function otherHolder(command = 'wiki:import --wiki /var/lib/lk-bridge/wiki.db'): Promise<ChildProcess> {
  const c = spawn('sleep', ['60']);
  spawned.push(c);
  await state(c.pid!, /^[SR]$/);
  writeFileSync(
    lockPathFor(wikiPath),
    `${JSON.stringify({ pid: c.pid, pidStart: processStartToken(c.pid), command, startedAt: Date.now() - 1000, host: hostname() })}\n`,
    { mode: 0o600 },
  );
  return c;
}

describe('the lock file', () => {
  it('names the holder (pid, start token, command, start time) and goes when released', () => {
    const lock = acquireWikiLock(wikiPath, 'wiki:import --wiki x');
    const held = JSON.parse(readFileSync(lockPathFor(wikiPath), 'utf8')) as Record<string, unknown>;
    expect(held).toMatchObject({ pid: process.pid, command: 'wiki:import --wiki x', host: hostname() });
    expect(typeof held.startedAt).toBe('number');
    if (LINUX) expect(held.pidStart).toBe(processStartToken());
    lock.release();
    expect(existsSync(lockPathFor(wikiPath))).toBe(false);
  });

  it('a second writer in this process refuses too', () => {
    const lock = acquireWikiLock(wikiPath, 'wiki:import');
    expect(() => acquireWikiLock(wikiPath, 'wiki:clone')).toThrow(WikiLockedError);
    lock.release();
  });
});

describe.runIf(LINUX)('a second writer', () => {
  it('refuses at once while the holder runs, naming it and how to end it', async () => {
    const c = await otherHolder();
    let err: unknown;
    try {
      acquireWikiLock(wikiPath, 'wiki:import --wiki again');
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(WikiLockedError);
    expect((err as Error).message).toMatch(
      new RegExp(
        `^This wiki \\(.*wiki\\.db\\) is held by wiki:import --wiki /var/lib/lk-bridge/wiki\\.db \\(pid ${c.pid}\\), running since \\d{4}-.*Z\\. ` +
          `Wait for it to finish, or end it with: sudo kill -TERM ${c.pid}; then run this again\\.$`,
      ),
    );
  });

  it('says when the holder is frozen (Ctrl-Z), since when, and the command that ends it', async () => {
    const c = await otherHolder();
    process.kill(c.pid!, 'SIGSTOP');
    await state(c.pid!, /^[Tt]$/);
    expect(() => acquireWikiLock(wikiPath, 'wiki:import')).toThrow(
      new RegExp(
        `is held by wiki:import .*\\(pid ${c.pid}\\), frozen since .*\\(stopped, e\\.g\\. by Ctrl-Z; it started .*\\)\\. ` +
          `End it with: sudo kill -TERM \\d+.* && sudo kill -CONT .*${c.pid}`,
      ),
    );
  });

  it('takes over a lock whose holder has gone, with a note', async () => {
    const c = await otherHolder();
    process.kill(c.pid!, 'SIGKILL');
    await new Promise((r) => c.once('exit', r));
    const lock = acquireWikiLock(wikiPath, 'wiki:import');
    expect(lock.tookOver).toMatch(
      new RegExp(
        `^Took over the lock of wiki:import .*\\(pid ${c.pid}, started .*\\): its process had gone \\(no process ${c.pid}\\)\\.$`,
      ),
    );
    expect(readWikiLock(wikiPath)?.holder.pid).toBe(process.pid);
    lock.release();
  });

  it('takes over a lock whose holder is a zombie (ended, and its parent never reaped it)', async () => {
    // W4c.1 (ADR 0122): deterministic. The parent forks the holder, prints its pid and then becomes a `sleep` itself
    // (exec), so nothing in it ever waits for a child: once the holder is killed it stays a zombie until the parent
    // goes. (It used to stop the parent with SIGSTOP and kill the child, which raced: a parent not yet stopped reaped
    // the child first, and the test saw no zombie, as in CI run 49387918905.)
    const sh = spawn('bash', ['-c', 'sleep 300 & echo $!; exec sleep 300'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    spawned.push(sh);
    const child = Number(
      await new Promise<string>((r) => sh.stdout.once('data', (d) => r(String(d).trim()))),
    );
    await state(child, /^[SR]$/);
    // Only once the parent IS `sleep`: before its exec, bash itself reaps a child that dies, and no zombie is left
    // (CI run on 26f7f62, shard 4: the kill landed between the echo and the exec).
    await execed(sh.pid!, 'sleep');
    writeFileSync(
      lockPathFor(wikiPath),
      JSON.stringify({
        pid: child,
        pidStart: processStartToken(child),
        command: 'wiki:images',
        startedAt: Date.now(),
        host: hostname(),
      }),
    );
    process.kill(child, 'SIGKILL');
    await state(child, /^Z$/);
    const lock = acquireWikiLock(wikiPath, 'wiki:import');
    expect(lock.tookOver).toMatch(/has ended but was never reaped/);
    lock.release();
  });

  it('a pid now held by a later process (another start time) is not the holder: taken over', async () => {
    const c = await otherHolder();
    const held = JSON.parse(readFileSync(lockPathFor(wikiPath), 'utf8')) as Record<string, unknown>;
    writeFileSync(lockPathFor(wikiPath), JSON.stringify({ ...held, pidStart: 'another-boot:1' }));
    const lock = acquireWikiLock(wikiPath, 'wiki:import');
    expect(lock.tookOver).toMatch(new RegExp(`pid ${c.pid} now belongs to a later process`));
    lock.release();
  });

  it('the import command refuses with exit 4 and the message, before opening anything', async () => {
    await otherHolder();
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const code = await importCli('import', ['--wiki', wikiPath]);
      expect(code).toBe(LOCKED_EXIT);
      expect(err.mock.calls.map((c) => String(c[0])).join('')).toMatch(
        /^REFUSED: This wiki .* is held by wiki:import/,
      );
    } finally {
      err.mockRestore();
    }
    expect(existsSync(wikiPath)).toBe(false); // nothing was created
  });
});

describe.runIf(LINUX)('the bridge’s sync and catch-up honour the lock', () => {
  it('a catch-up while a command holds the wiki does not run, says why, and the Wiki page says so', async () => {
    const g = buildFixture();
    const wiki = WikiService.open(wikiPath);
    try {
      await runImport(wiki, new BridgeReader(g.db), g.world, { wiki: 'arkona', imageDir: join(dir, 'img') });
      const c = await otherHolder();
      const sync = new ShadowSync({
        wiki: () => wiki,
        bridge: () => new BridgeReader(g.db),
        source: () => g.world,
        slugOf: () => 'arkona',
        images: () => ({ imageDir: join(dir, 'img') }),
        lockRetryMs: 50,
      });
      expect(sync.catchUp(PROJECT)).toBe('queued');
      await sync.idle();
      const last = sync.lastCatchUp(PROJECT)!;
      expect(last.ok).toBe(false);
      expect(last.summary).toMatch(
        new RegExp(
          `^The catch-up did not run: This wiki .* is held by wiki:import .*\\(pid ${c.pid}\\), running since .* then ask for it again\\.$`,
        ),
      );
      expect(sync.held(PROJECT)?.kind).toBe('catch-up');
      const st = wikiStatus({
        project: { id: PROJECT, name: 'arkona' },
        wiki,
        wikiEnabled: true,
        sync,
        imageDir: join(dir, 'img'),
        snapshot: (id) => g.world.snapshots.find((s) => s.id === id) ?? null,
        changesAfter: () => [],
      });
      expect(st.heldBy?.frozen).toBe(false);
      expect(st.heldBy?.message).toMatch(new RegExp(`held by wiki:import .*\\(pid ${c.pid}\\)`));
      expect(st.summary).toMatch(/^The shadow sync is on but waits: This wiki .* is held by wiki:import/);

      // A change re-import while held is put back, and tried again once the holder has gone.
      const before = sync.recent().length;
      sync.afterChange(PROJECT, ['some-page']);
      await sync.idle();
      expect(sync.recent().length).toBe(before);
      expect(sync.held(PROJECT)?.kind).toBe('change');
      process.kill(c.pid!, 'SIGKILL');
      await new Promise((r) => c.once('exit', r));
      for (let i = 0; i < 100 && sync.recent().length === before; i++) {
        await sleep(20);
        await sync.idle();
      }
      expect(sync.recent().length).toBe(before + 1);
      expect(sync.catchUp(PROJECT)).toBe('queued');
      await sync.idle();
      expect(sync.lastCatchUp(PROJECT)!.ok).toBe(true);
      expect(sync.held(PROJECT)).toBeNull();
      // While the bridge's run held it, the lock named the bridge; after, it is free.
      expect(existsSync(lockPathFor(wikiPath))).toBe(false);
      sync.stop();
    } finally {
      wiki.close();
    }
  });

  it('a command started while the bridge’s run holds the wiki is told to wait, not to kill the bridge', () => {
    writeFileSync(
      lockPathFor(wikiPath),
      JSON.stringify({
        pid: process.pid,
        pidStart: processStartToken(),
        command: 'lk-bridge: catch-up',
        startedAt: Date.now(),
        host: hostname(),
      }),
    );
    const info = readWikiLock(wikiPath)!;
    expect(info.info.kind).toBe('running');
    // Another process would read this message; here the same text is built from the lock.
    expect(() => acquireWikiLock(wikiPath, 'wiki:import')).toThrow(
      /is held by the running bridge's catch-up \(pid \d+\), running since .*\. Wait for it to finish \(the dashboard's Wiki page shows its progress\), then run this again\.$/,
    );
  });
});
