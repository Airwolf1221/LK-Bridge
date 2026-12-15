/**
 * OPS3 (ADR 0115): liveness that tells the truth. Real processes, stopped and killed here, replay what happened on the
 * owner's server on 13–14 December 2026; nothing reaches Google, Drive or the live bridge.
 *
 * - A restore frozen with Ctrl-Z was killed, but its frozen parent (offsite-restore.sh) left it a zombie; `kill(pid, 0)`
 *   counts a zombie as alive, so run 96 showed "Running" for 21 hours. The shared helper reads /proc/<pid>/stat: a
 *   zombie is gone, and the run is marked interrupted as soon as anything reads it.
 * - A frozen run (stopped, e.g. by Ctrl-Z) is shown as frozen, with its parent and the command that ends it.
 * - A pid the kernel has given to another process (another start time, another user) is gone.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  describeProcess,
  inspectProcess,
  parseStat,
  processesHolding,
  processStartToken,
} from '../../src/observability/liveness.js';
import { OffsiteService } from '../../src/offsite/service.js';
import { InstanceGuard } from '../../src/projects/instance.js';
import { makeWorld, PUBLIC_URL, type World } from './world.js';

const LINUX = process.platform === 'linux';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits until /proc says the process is in one of `states`. */
async function until(pid: number, states: RegExp): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const i2 = inspectProcess(pid, { uid: null });
    const st = i2.kind === 'gone' ? (i2.process?.state ?? '-') : i2.process.state;
    if (states.test(st)) return;
    await sleep(20);
  }
  throw new Error(`pid ${pid} never reached ${String(states)}`);
}

/**
 * A script with a child, as offsite-restore.sh runs node: bash starts `sleep` and waits for it. Returns both pids.
 * The caller freezes and kills them as the incident did.
 */
async function scriptWithChild(): Promise<{ sh: ChildProcess; script: number; child: number }> {
  const sh = spawn('bash', ['-c', 'sleep 300 & echo $!; wait'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const child = Number(
    await new Promise<string>((resolve) => sh.stdout.once('data', (d) => resolve(String(d).trim()))),
  );
  // `$!` is printed as soon as bash forks: the child is still a copy of bash until it execs `sleep` (CI once froze it
  // before then, and it read as bash). Wait for the exec.
  for (let i = 0; i < 500; i++) {
    let comm: string;
    try {
      comm = readFileSync(`/proc/${child}/comm`, 'utf8').trim();
    } catch {
      comm = '';
    }
    if (comm === 'sleep') return { sh, script: sh.pid!, child };
    await sleep(20);
  }
  throw new Error(`pid ${child} never became sleep`);
}

const spawned: ChildProcess[] = [];
afterEach(() => {
  for (const c of spawned.splice(0)) {
    try {
      process.kill(c.pid!, 'SIGKILL');
    } catch {
      // already gone
    }
  }
});

describe.runIf(LINUX)('the shared liveness helper, against the kernel', () => {
  it('confirms the cause: kill(pid, 0) counts a zombie (killed under a frozen parent) as alive; /proc says gone', async () => {
    const { sh, script, child } = await scriptWithChild();
    spawned.push(sh);
    // Ctrl-Z stops the whole job: the script and its child.
    process.kill(script, 'SIGSTOP');
    process.kill(child, 'SIGSTOP');
    // Both stopped as the kernel reports them: a signal is delivered asynchronously, so the child can read as stopped
    // before its parent does (CI once saw the chain without the parent).
    await until(script, /^[Tt]$/);
    await until(child, /^[Tt]$/);
    // The child is killed; its frozen parent cannot reap it.
    process.kill(child, 'SIGKILL');
    await until(child, /^Z$/);
    expect(() => process.kill(child, 0)).not.toThrow(); // the old check: "alive"
    const info = inspectProcess(child);
    expect(info.kind).toBe('gone');
    expect(info.kind === 'gone' && info.reason).toBe('zombie');
    expect(describeProcess(info)).toMatch(
      new RegExp(
        `^gone \\(pid ${child} has ended but was never reaped: its parent, pid ${script}, bash, is frozen\\)$`,
      ),
    );
  });

  it('a frozen process is frozen, not running: with when it last ran, its frozen parent and the command that ends both', async () => {
    const { sh, script, child } = await scriptWithChild();
    spawned.push(sh);
    expect(inspectProcess(child).kind).toBe('running');
    const before = Date.now();
    process.kill(script, 'SIGSTOP');
    process.kill(child, 'SIGSTOP');
    // Both stopped as the kernel reports them: a signal is delivered asynchronously, so the child can read as stopped
    // before its parent does (CI once saw the chain without the parent).
    await until(script, /^[Tt]$/);
    await until(child, /^[Tt]$/);
    const info = inspectProcess(child);
    expect(info.kind).toBe('frozen');
    if (info.kind !== 'frozen') return;
    expect(info.frozenChain.map((p) => p.pid)).toEqual([script, child]);
    expect(info.parent?.pid).toBe(script);
    expect(info.endCommand).toBe(`sudo kill -TERM ${script} ${child} && sudo kill -CONT ${script} ${child}`);
    if (info.since !== null) {
      // The scheduler's clock and the wall clock agree to well within a few seconds.
      expect(info.since).toBeGreaterThan(before - 5000);
      expect(info.since).toBeLessThan(Date.now() + 5000);
    }
    expect(describeProcess(info)).toMatch(
      new RegExp(
        `^frozen \\(stopped, e\\.g\\. by Ctrl-Z\\) since .* \\(pid ${child}, sleep; its parent \\(pid ${script}, bash\\) is frozen too\\)\\. ` +
          'To end it: in the terminal where it was stopped, `fg` then Ctrl-C; or from anywhere: sudo kill -TERM',
      ),
    );
    // The command it gives works: TERM is held while stopped, CONT delivers it, and nothing is left a zombie.
    process.kill(script, 'SIGTERM');
    process.kill(child, 'SIGTERM');
    process.kill(script, 'SIGCONT');
    process.kill(child, 'SIGCONT');
    await new Promise((r) => sh.once('exit', r));
    await sleep(100);
    expect(inspectProcess(child).kind).toBe('gone');
  });

  it('a pid now held by a later process is gone: by its start token, and by a start after the record', async () => {
    const c = spawn('sleep', ['30']);
    spawned.push(c);
    await until(c.pid!, /^[SR]$/);
    const token = processStartToken(c.pid);
    expect(token).toMatch(/^.+:\d+$/);
    expect(inspectProcess(c.pid!, { startToken: token }).kind).toBe('running');
    const reused = inspectProcess(c.pid!, { startToken: `${token}0` });
    expect(reused.kind === 'gone' && reused.reason).toBe('reused');
    const later = inspectProcess(c.pid!, { startedBy: Date.now() - 3_600_000 });
    expect(later.kind === 'gone' && later.reason).toBe('reused');
    expect(inspectProcess(c.pid!, { startedBy: Date.now() }).kind).toBe('running');
  });

  it('another user’s process under the pid is gone (what EPERM meant)', () => {
    const me = process.getuid!();
    const info = inspectProcess(process.pid, { uid: me + 1 });
    expect(info.kind === 'gone' && info.reason).toBe('other_user');
    expect(inspectProcess(process.pid).kind).toBe('running');
  });

  it('no process at all is gone', async () => {
    const c = spawn(process.execPath, ['-e', '0']);
    await new Promise((r) => c.on('close', r));
    expect(describeProcess(inspectProcess(c.pid!))).toBe(`gone (no process ${c.pid})`);
  });
});

describe('parsing /proc (fixtures)', () => {
  it('reads a command name with spaces and parentheses in it', () => {
    const stat = `4242 (my (odd) name) T 4240 4240 4240 0 -1 4194560 ${'0 '.repeat(12)}123456 0 0`;
    const f = parseStat(stat);
    expect(f).toEqual({ name: 'my (odd) name', state: 'T', ppid: 4240, pgrp: 4240, startTicks: '123456' });
  });

  it('works from a fixture /proc: the start time from btime, when it last ran from the scheduler', () => {
    const proc = mkdtempSync(join(tmpdir(), 'lkb-proc-'));
    try {
      const pdir = (pid: number) => {
        mkdirSync(join(proc, String(pid)), { recursive: true });
        return join(proc, String(pid));
      };
      mkdirSync(join(proc, 'sys', 'kernel', 'random'), { recursive: true });
      writeFileSync(join(proc, 'sys', 'kernel', 'random', 'boot_id'), 'boot-1\n');
      writeFileSync(join(proc, 'stat'), 'cpu 1 2 3\nbtime 1765584000\n'); // 2025-12-13T00:00:00Z
      const stat = (pid: number, name: string, st: string, ppid: number, ticks: number) =>
        `${pid} (${name}) ${st} ${ppid} ${ppid} ${ppid} 0 -1 0 ${'0 '.repeat(12)}${ticks} 0 0`;
      writeFileSync(join(pdir(96), 'stat'), stat(96, 'node', 'T', 95, 360000)); // started 01:00
      writeFileSync(join(pdir(96), 'cmdline'), 'node\0dist/offsite/cli.js\0restore\0');
      writeFileSync(join(pdir(96), 'sched'), 'node (96, #threads: 11)\n---\nse.exec_start : 7200000.5\n');
      writeFileSync(join(pdir(95), 'stat'), stat(95, 'offsite-restore', 'T', 90, 359000));
      writeFileSync(join(pdir(90), 'stat'), stat(90, 'bash', 'S', 1, 1000));
      const now = Date.parse('2025-12-13T03:00:00Z');
      const info = inspectProcess(96, {
        procRoot: proc,
        uid: null,
        startToken: 'boot-1:360000',
        now: () => now,
        monotonicMs: () => 7200000.5 + 3_600_000, // last ran an hour ago
      });
      expect(info.kind).toBe('frozen');
      if (info.kind !== 'frozen') return;
      expect(new Date(info.startedAt!).toISOString()).toBe('2025-12-13T01:00:00.000Z');
      expect(new Date(info.since!).toISOString()).toBe('2025-12-13T02:00:00.000Z');
      expect(info.process.command).toBe('node dist/offsite/cli.js restore');
      expect(info.frozenChain.map((p) => p.pid)).toEqual([95, 96]);
      expect(info.endCommand).toBe('sudo kill -TERM 95 96 && sudo kill -CONT 95 96');
      // A token from another boot: a later process.
      expect(inspectProcess(96, { procRoot: proc, uid: null, startToken: 'boot-0:360000' }).kind).toBe(
        'gone',
      );
    } finally {
      rmSync(proc, { recursive: true, force: true });
    }
  });
});

describe.runIf(LINUX)('the off-site runs and the dashboard check for themselves', () => {
  let w: World;
  beforeEach(async () => {
    w = await makeWorld();
  });
  afterEach(async () => {
    await w.close();
  });
  const service = () =>
    new OffsiteService({ db: w.db, secrets: w.secrets, publicUrl: PUBLIC_URL, requestDir: w.requestDir });

  it('run 96 replayed: a restore killed under its frozen script is marked interrupted the moment the page reads it', async () => {
    const { sh, script, child } = await scriptWithChild();
    spawned.push(sh);
    const id = w.store.startRun({ kind: 'restore', trigger: 'cli', folder: 'x', pid: child });
    expect(w.store.run(id)!.pidStart).toMatch(/:\d+$/);
    process.kill(script, 'SIGSTOP');
    process.kill(child, 'SIGSTOP');
    // Both stopped as the kernel reports them: a signal is delivered asynchronously, so the child can read as stopped
    // before its parent does (CI once saw the chain without the parent).
    await until(script, /^[Tt]$/);
    await until(child, /^[Tt]$/);
    process.kill(child, 'SIGKILL');
    await until(child, /^Z$/);
    // No timer, no runner: the dashboard's read alone settles it.
    const st = (await service().status()) as { running: unknown; runs: { id: number; state: string }[] };
    expect(st.running).toBeNull();
    expect(st.runs.find((r) => r.id === id)?.state).toBe('interrupted');
    expect(w.store.run(id)!.message).toMatch(
      new RegExp(
        `^Interrupted: its process had gone \\(pid ${child} has ended but was never reaped: its parent, pid ${script}, bash, is frozen\\), when this was found at `,
      ),
    );
  });

  it('a frozen run is shown as frozen, with the fix, on the page, the Overview and `status`; it is not marked interrupted', async () => {
    const { sh, script, child } = await scriptWithChild();
    spawned.push(sh);
    const id = w.store.startRun({ kind: 'restore', trigger: 'cli', folder: 'x', pid: child });
    process.kill(script, 'SIGSTOP');
    process.kill(child, 'SIGSTOP');
    // Both stopped as the kernel reports them: a signal is delivered asynchronously, so the child can read as stopped
    // before its parent does (CI once saw the chain without the parent).
    await until(script, /^[Tt]$/);
    await until(child, /^[Tt]$/);
    const svc = service();
    const st = (await svc.status()) as {
      running: { id: number; process: { state: string; endCommand: string; description: string } };
    };
    expect(st.running.id).toBe(id);
    expect(st.running.process.state).toBe('frozen');
    expect(st.running.process.endCommand).toBe(
      `sudo kill -TERM ${script} ${child} && sudo kill -CONT ${script} ${child}`,
    );
    const h = svc.health();
    expect(h.state).not.toBe('ok');
    expect(h.messages.join('\n')).toMatch(
      new RegExp(`run ${id} \\(restore\\) is frozen \\(stopped, e\\.g\\. by Ctrl-Z\\) since`),
    );
    expect(w.store.run(id)!.state).toBe('running');
    const lines: string[] = [];
    const r = await w.runner({ log: (l) => lines.push(l) }).startUp();
    expect(r.frozen).toEqual([id]);
    expect(lines.join('\n')).toMatch(new RegExp(`Run ${id} \\(restore\\) is frozen`));
  });

  it('a recorded pid now held by a later process is not the run’s: interrupted', () => {
    // This test process stands in for the later process: the run recorded another start token.
    const id = w.store.startRun({
      kind: 'copy',
      trigger: 'cli',
      folder: 'x',
      pid: process.pid,
      pidStart: 'boot-0:1',
    });
    const r = w.store.checkRunning();
    expect(r.interrupted.map((x) => x.run.id)).toEqual([id]);
    expect(w.store.run(id)!.message).toMatch(/now belongs to a later process/);
  });

  it('a holder of the database that is a zombie is not "another bridge": the instance check takes over', async () => {
    const { sh, script, child } = await scriptWithChild();
    spawned.push(sh);
    process.kill(script, 'SIGSTOP');
    process.kill(child, 'SIGSTOP');
    // Both stopped as the kernel reports them: a signal is delivered asynchronously, so the child can read as stopped
    // before its parent does (CI once saw the chain without the parent).
    await until(script, /^[Tt]$/);
    await until(child, /^[Tt]$/);
    process.kill(child, 'SIGKILL');
    await until(child, /^Z$/);
    const at = Date.now();
    w.db
      .prepare(
        `INSERT INTO bridge_instance (slot, instance_id, pid, hostname, started_at, heartbeat_at)
         VALUES (1, 'zombie', ?, ?, ?, ?)
         ON CONFLICT (slot) DO UPDATE SET instance_id = 'zombie', pid = excluded.pid, hostname = excluded.hostname,
           started_at = excluded.started_at, heartbeat_at = excluded.heartbeat_at`,
      )
      .run(child, (await import('node:os')).hostname(), at, at);
    const g = new InstanceGuard({ db: w.db, heartbeatMs: 1e9 });
    expect(g.acquire().tookOver?.pid).toBe(child);
    g.release();
  });
});

describe.runIf(LINUX)('who holds a file', () => {
  it('names this user’s processes that have the file open, with their state', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lkb-hold-'));
    const file = join(dir, 'bridge.db');
    writeFileSync(file, 'x');
    const c = spawn('bash', ['-c', `exec 3<'${file}'; sleep 30`]);
    spawned.push(c);
    try {
      let found: ReturnType<typeof processesHolding>['holders'] = [];
      for (let i = 0; i < 50 && found.length === 0; i++) {
        await sleep(20);
        found = processesHolding(file).holders;
      }
      expect(found.map((h) => h.pid)).toContain(c.pid);
      const h = found.find((x) => x.pid === c.pid)!;
      expect(h.info.kind).toBe('running');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
