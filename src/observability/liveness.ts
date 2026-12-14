/**
 * OPS3 (ADR 0115): whether a recorded process is still there, told truthfully. The one helper every check of a recorded
 * process uses (the off-site runs, the one-bridge-per-database instance check, the wiki's writer lock, the vacuum's
 * report of who holds the file).
 *
 * `kill(pid, 0)` alone lied twice on the owner's server (13–14 December 2026): a process killed while its parent was
 * frozen with Ctrl-Z stays a zombie until the parent is reaped, and `kill(pid, 0)` counts a zombie as alive, so run 96
 * showed "Running" for 21 hours; and a frozen process looks exactly like a running one. This reads `/proc/<pid>/stat`:
 *
 * - no such process, or state Z (zombie) or X (dead): **gone**;
 * - state T or t (stopped, e.g. by Ctrl-Z, or traced): **frozen**, with when it last ran, its parent and the command
 *   that ends it (the frozen process and every frozen ancestor above it, so a frozen script cannot leave its child a
 *   zombie again);
 * - a process of another user (`kill` would say EPERM): **gone**. Every process the bridge records is its own user's,
 *   so another user's process under that pid is a reused pid;
 * - a process that started after the recorded one (its start time, `startToken`, differs; or it began after the time
 *   the record says it was already running, `startedBy`): **gone**, the pid was reused;
 * - anything else: **running**.
 *
 * Where there is no `/proc` (not Linux) it falls back to `kill(pid, 0)`, with EPERM read as gone.
 */
import { readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Clock ticks per second for /proc's times. Linux reports USER_HZ, which is 100 on every architecture it runs on. */
const CLK_TCK = 100;

export interface ProcessRef {
  readonly pid: number;
  /** The command name the kernel gives (`comm`, at most 15 characters). */
  readonly name: string;
  /** The command line, shortened to 160 characters; the name when it cannot be read. */
  readonly command: string;
  /** The kernel's one-letter state (R, S, D, T, t, Z, X, I ...). */
  readonly state: string;
  readonly uid: number | null;
}

export type GoneReason = 'no_process' | 'zombie' | 'other_user' | 'reused';

export type ProcessInfo =
  | {
      readonly kind: 'running';
      readonly pid: number;
      readonly process: ProcessRef;
      /** When the process started (ms since the epoch), or null when it cannot be told. */
      readonly startedAt: number | null;
    }
  | {
      readonly kind: 'frozen';
      readonly pid: number;
      readonly process: ProcessRef;
      readonly startedAt: number | null;
      /** About when it last ran (ms since the epoch): when it was stopped. Null when the kernel does not say. */
      readonly since: number | null;
      readonly parent: ProcessRef | null;
      /** The frozen process and every frozen ancestor above it, the outermost first. */
      readonly frozenChain: readonly ProcessRef[];
      /** The command that ends them: TERM is held while a process is stopped, so CONT follows it. */
      readonly endCommand: string;
    }
  | {
      readonly kind: 'gone';
      readonly pid: number;
      readonly reason: GoneReason;
      /** What was under the pid, for a zombie or another user's process. */
      readonly process: ProcessRef | null;
      /** For a zombie: its parent, which has not reaped it. */
      readonly parent: ProcessRef | null;
    };

export interface InspectOptions {
  /** The token `processStartToken` gave for the recorded process when it was recorded. Null or absent: not compared. */
  readonly startToken?: string | null;
  /**
   * A time (ms since the epoch) at which the recorded process was certainly already running (the run's start, the
   * heartbeat's first write). A process under the pid that started more than two seconds after it is another one.
   */
  readonly startedBy?: number | null;
  /** The user the recorded process ran as (default: this process's user). */
  readonly uid?: number | null;
  /** Where /proc is (tests point it at a fixture). */
  readonly procRoot?: string;
  readonly now?: () => number;
  /** For tests: the monotonic clock in ms, as the kernel's scheduler counts it. */
  readonly monotonicMs?: () => number;
}

interface StatFields {
  readonly name: string;
  readonly state: string;
  readonly ppid: number;
  readonly pgrp: number;
  readonly startTicks: string;
}

/** Parses /proc/<pid>/stat. The name is in parentheses and may itself hold spaces and parentheses. */
export function parseStat(text: string): StatFields | null {
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const rest = text
    .slice(close + 1)
    .trim()
    .split(/\s+/);
  // rest[0] is field 3 (state), so field n is rest[n - 3].
  const state = rest[0];
  const ppid = Number(rest[1]);
  const pgrp = Number(rest[2]);
  const startTicks = rest[19];
  if (!state || !Number.isInteger(ppid) || !startTicks || !/^\d+$/.test(startTicks)) return null;
  return { name: text.slice(open + 1, close), state, ppid, pgrp, startTicks };
}

function read(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function bootId(procRoot: string): string {
  return (read(join(procRoot, 'sys', 'kernel', 'random', 'boot_id')) ?? '').trim() || 'boot';
}

function bootTimeMs(procRoot: string): number | null {
  const m = /^btime\s+(\d+)$/m.exec(read(join(procRoot, 'stat')) ?? '');
  return m ? Number(m[1]) * 1000 : null;
}

function procAvailable(procRoot: string): boolean {
  try {
    return statSync(join(procRoot, 'self', 'stat')).isFile();
  } catch {
    return false;
  }
}

function ref(procRoot: string, pid: number, f: StatFields): ProcessRef {
  let uid: number | null;
  try {
    uid = statSync(join(procRoot, String(pid))).uid;
  } catch {
    uid = null;
  }
  const raw = read(join(procRoot, String(pid), 'cmdline'));
  const cmd = raw ? raw.replace(/\0+$/, '').split('\0').join(' ').trim() : '';
  const command = cmd ? (cmd.length > 160 ? `${cmd.slice(0, 157)}...` : cmd) : f.name;
  return { pid, name: f.name, command, state: f.state, uid };
}

function statOf(procRoot: string, pid: number): StatFields | null {
  const t = read(join(procRoot, String(pid), 'stat'));
  return t ? parseStat(t) : null;
}

/**
 * The token that identifies a process across pid reuse: the boot it belongs to and its start time in clock ticks since
 * that boot. Null where there is no /proc. Record it beside the pid.
 */
export function processStartToken(pid: number = process.pid, procRoot = '/proc'): string | null {
  const f = statOf(procRoot, pid);
  return f ? `${bootId(procRoot)}:${f.startTicks}` : null;
}

/** When a process started (ms since the epoch), from its start ticks and the boot time; null when unknown. */
function startedAtMs(procRoot: string, f: StatFields): number | null {
  const boot = bootTimeMs(procRoot);
  return boot === null ? null : boot + (Number(f.startTicks) * 1000) / CLK_TCK;
}

/**
 * About when a stopped process last ran: the scheduler's `se.exec_start` (ms on the scheduler's clock). That clock is
 * not the monotonic clock: in a virtual machine it can fall tens of seconds behind it (time the machine was paused or
 * not scheduled). So it is read against the scheduler's own "now": this thread's `se.exec_start` in `/proc/self/sched`,
 * which is when this thread was last put on a CPU (it is running, so within a time slice of now). Only without that
 * file (a fixture `/proc`) is the monotonic clock used.
 */
function lastRanMs(procRoot: string, pid: number, o: InspectOptions): number | null {
  const execStart = (text: string | null) => {
    const m = /^se\.exec_start\s*:\s*([\d.]+)/m.exec(text ?? '');
    return m ? Number(m[1]) : null;
  };
  const then = execStart(read(join(procRoot, String(pid), 'sched')));
  if (then === null) return null;
  const self = o.monotonicMs ? null : execStart(read(join(procRoot, 'self', 'sched')));
  const nowOnItsClock =
    self ?? (o.monotonicMs ? o.monotonicMs() : Number(process.hrtime.bigint() / 1_000_000n));
  const ago = nowOnItsClock - then;
  if (!Number.isFinite(ago) || ago < 0) return null;
  return (o.now ?? Date.now)() - ago;
}

const isFrozen = (state: string) => state === 'T' || state === 't';
const isDead = (state: string) => state === 'Z' || state === 'X' || state === 'x';

function fallbackInspect(pid: number): ProcessInfo {
  const p: ProcessRef = { pid, name: '', command: '', state: '?', uid: null };
  try {
    process.kill(pid, 0);
    return { kind: 'running', pid, process: p, startedAt: null };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return {
      kind: 'gone',
      pid,
      reason: code === 'EPERM' ? 'other_user' : 'no_process',
      process: null,
      parent: null,
    };
  }
}

/** Whether the recorded process `pid` is running, frozen or gone (see the file's comment). */
export function inspectProcess(pid: number, o: InspectOptions = {}): ProcessInfo {
  const procRoot = o.procRoot ?? '/proc';
  if (!Number.isInteger(pid) || pid <= 0)
    return { kind: 'gone', pid, reason: 'no_process', process: null, parent: null };
  if (!o.procRoot && !procAvailable(procRoot)) return fallbackInspect(pid);
  const f = statOf(procRoot, pid);
  if (!f) return { kind: 'gone', pid, reason: 'no_process', process: null, parent: null };
  const p = ref(procRoot, pid, f);
  const parentFields = f.ppid > 0 ? statOf(procRoot, f.ppid) : null;
  const parent = parentFields ? ref(procRoot, f.ppid, parentFields) : null;
  if (isDead(f.state)) return { kind: 'gone', pid, reason: 'zombie', process: p, parent };
  const uid = o.uid === undefined ? (process.getuid?.() ?? null) : o.uid;
  if (uid !== null && p.uid !== null && p.uid !== uid) {
    return { kind: 'gone', pid, reason: 'other_user', process: p, parent: null };
  }
  if (o.startToken && `${bootId(procRoot)}:${f.startTicks}` !== o.startToken) {
    return { kind: 'gone', pid, reason: 'reused', process: p, parent: null };
  }
  const startedAt = startedAtMs(procRoot, f);
  if (o.startedBy != null && startedAt !== null && startedAt > o.startedBy + 2000) {
    return { kind: 'gone', pid, reason: 'reused', process: p, parent: null };
  }
  if (!isFrozen(f.state)) return { kind: 'running', pid, process: p, startedAt };

  // Frozen: walk up while the ancestors are frozen too (a script stopped with its child, as Ctrl-Z stops a whole job).
  const chain: ProcessRef[] = [p];
  let up = parentFields;
  let upPid = f.ppid;
  while (up && isFrozen(up.state) && upPid > 1 && chain.length < 16) {
    chain.unshift(ref(procRoot, upPid, up));
    upPid = up.ppid;
    up = upPid > 0 ? statOf(procRoot, upPid) : null;
  }
  const pids = chain.map((c) => c.pid).join(' ');
  return {
    kind: 'frozen',
    pid,
    process: p,
    startedAt,
    since: lastRanMs(procRoot, pid, o),
    parent,
    frozenChain: chain,
    endCommand: `sudo kill -TERM ${pids} && sudo kill -CONT ${pids}`,
  };
}

/** True unless the process is gone. A frozen process is still there: it holds what it held. */
export const isPresent = (i: ProcessInfo): boolean => i.kind !== 'gone';

const when = (ms: number | null): string =>
  ms === null ? 'an unknown time' : new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

const who = (r: ProcessRef): string => `pid ${r.pid}${r.name ? `, ${r.name}` : ''}`;

/** One line for people: what is under the pid now. */
export function describeProcess(i: ProcessInfo): string {
  switch (i.kind) {
    case 'running':
      return `running (pid ${i.pid}${i.process.name ? `, ${i.process.name}` : ''})`;
    case 'frozen': {
      const parent =
        i.parent && i.frozenChain.length > 1
          ? `; its parent (${who(i.parent)}) is frozen too`
          : i.parent
            ? `; its parent is ${who(i.parent)}`
            : '';
      return (
        `frozen (stopped, e.g. by Ctrl-Z) since ${when(i.since)} (pid ${i.pid}${i.process.name ? `, ${i.process.name}` : ''}${parent}). ` +
        `To end it: in the terminal where it was stopped, \`fg\` then Ctrl-C; or from anywhere: ${i.endCommand}`
      );
    }
    case 'gone':
      switch (i.reason) {
        case 'zombie':
          return `gone (pid ${i.pid} has ended but was never reaped${i.parent ? `: its parent, ${who(i.parent)}, ${isFrozen(i.parent.state) ? 'is frozen' : 'has not collected it'}` : ''})`;
        case 'other_user':
          return `gone (pid ${i.pid} now belongs to another user's process)`;
        case 'reused':
          return `gone (pid ${i.pid} now belongs to a later process${i.process?.name ? `, ${i.process.name}` : ''})`;
        default:
          return `gone (no process ${i.pid})`;
      }
  }
}

/**
 * The processes of this user that have `file` open (or its -wal, -shm or -journal), from /proc/<pid>/fd. Another
 * user's processes cannot be seen this way; `unseen` says whether any were skipped.
 */
export function processesHolding(
  file: string,
  o: { procRoot?: string; self?: number } = {},
): { holders: (ProcessRef & { info: ProcessInfo })[]; unseen: boolean } {
  const procRoot = o.procRoot ?? '/proc';
  const self = o.self ?? process.pid;
  const targets = new Set([file, `${file}-wal`, `${file}-shm`, `${file}-journal`]);
  const holders: (ProcessRef & { info: ProcessInfo })[] = [];
  let unseen = false;
  let entries: string[];
  try {
    entries = readdirSync(procRoot).filter((n) => /^\d+$/.test(n));
  } catch {
    return { holders, unseen: true };
  }
  for (const name of entries) {
    const pid = Number(name);
    if (pid === self) continue;
    let fds: string[];
    try {
      fds = readdirSync(join(procRoot, name, 'fd'));
    } catch {
      unseen = true;
      continue;
    }
    const holds = fds.some((fd) => {
      try {
        return targets.has(readlinkSync(join(procRoot, name, 'fd', fd)));
      } catch {
        return false;
      }
    });
    if (!holds) continue;
    const f = statOf(procRoot, pid);
    if (!f) continue;
    holders.push({ ...ref(procRoot, pid, f), info: inspectProcess(pid, { procRoot, uid: null }) });
  }
  return { holders, unseen };
}

/** The user name for a uid, from /etc/passwd; the number when it is not listed. */
export function userName(uid: number | null, passwd = '/etc/passwd'): string {
  if (uid === null) return 'unknown user';
  const line = (read(passwd) ?? '').split('\n').find((l) => l.split(':')[2] === String(uid));
  return line?.split(':')[0] || String(uid);
}
