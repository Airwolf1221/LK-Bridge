/**
 * OPS3 (ADR 0115): one writer at a time for a wiki file. On 13–14 December 2026 an import, the images report and a
 * shadow comparison, pasted together after a deploy that had failed, were stopped with Ctrl-Z and sat frozen for an
 * hour while nothing said so; a second import started meanwhile would have written the same wiki file at the same time.
 *
 * Every command that writes a wiki (or opens it through `WikiService.open`, which may create and migrate it) takes the
 * lock first: `wiki:images` (src/wiki/images/cli.ts). Until W7a.3 (ADR 0145) so did `wiki:import`, `wiki:shadow`,
 * `wiki:switchover` and the bridge's own shadow sync and catch-up, which went with the importer (`wiki:clone`, W3a's
 * trial wiki's, went in W4f). The lock is a file beside the wiki, `<wiki file>.lock`, created with O_EXCL, holding the
 * holder's pid, its process start token (so a reused pid is never taken for it), its command and when it started
 * (JSON, mode 0600).
 *
 * - A second writer refuses at once, naming the holder and saying whether it is running or frozen, and how to end it.
 * - A lock whose process has gone (no such process, a zombie, another user's or a later process under its pid: the
 *   shared liveness helper) is taken over, with a note saying so.
 * - The lock goes when its holder ends (released by the holder, and by an exit hook on any exit Node sees).
 *
 * Read-only tools (`wiki:roundtrip` opens the file with SQLite's `readonly`) take no lock; they may say who holds it.
 */
import { closeSync, linkSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import {
  describeProcess,
  inspectProcess,
  processStartToken,
  type ProcessInfo,
} from '../observability/liveness.js';

export interface LockHolder {
  readonly pid: number;
  readonly pidStart: string | null;
  /** What holds it, in words a person would type or recognise (`wiki:images --wiki /var/lib/lk-bridge/wiki.db`). */
  readonly command: string;
  readonly startedAt: number;
  readonly host: string;
}

export class WikiLockedError extends Error {
  readonly code = 'WIKI_LOCKED';
  constructor(
    message: string,
    readonly holder: LockHolder,
    readonly info: ProcessInfo,
  ) {
    super(message);
    this.name = 'WikiLockedError';
  }
}

export const lockPathFor = (wikiPath: string): string => `${wikiPath}.lock`;

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

function parseHolder(text: string): LockHolder | null {
  try {
    const o = JSON.parse(text) as Partial<LockHolder>;
    if (typeof o.pid !== 'number' || !Number.isInteger(o.pid) || typeof o.command !== 'string') return null;
    return {
      pid: o.pid,
      pidStart: typeof o.pidStart === 'string' ? o.pidStart : null,
      command: o.command,
      startedAt: typeof o.startedAt === 'number' ? o.startedAt : 0,
      host: typeof o.host === 'string' ? o.host : '',
    };
  } catch {
    return null;
  }
}

/** The lock's holder and what its process is doing now; null when the wiki is not locked. */
export function readWikiLock(
  wikiPath: string,
  inspect: (h: LockHolder) => ProcessInfo = inspectHolder,
): { holder: LockHolder; info: ProcessInfo; raw: string } | null {
  let raw: string;
  try {
    raw = readFileSync(lockPathFor(wikiPath), 'utf8');
  } catch {
    return null;
  }
  const holder = parseHolder(raw);
  if (!holder) {
    // Unreadable (a crash while it was written): nobody can be holding it.
    const h: LockHolder = {
      pid: 0,
      pidStart: null,
      command: 'an unreadable lock file',
      startedAt: 0,
      host: '',
    };
    return {
      holder: h,
      info: { kind: 'gone', pid: 0, reason: 'no_process', process: null, parent: null },
      raw,
    };
  }
  return { holder, info: inspect(holder), raw };
}

/** What is under the holder's pid: on this host the liveness helper; another host's lock is never judged gone. */
export function inspectHolder(h: LockHolder): ProcessInfo {
  if (h.host && h.host !== hostname()) {
    return {
      kind: 'running',
      pid: h.pid,
      process: { pid: h.pid, name: '', command: h.command, state: '?', uid: null },
      startedAt: null,
    };
  }
  return inspectProcess(h.pid, { startToken: h.pidStart, startedBy: h.startedAt || null });
}

/** "this wiki is held by <command> (pid N), running|frozen since <time>; end it with …" */
export function heldMessage(wikiPath: string, holder: LockHolder, info: ProcessInfo): string {
  const by = `${holder.command} (pid ${holder.pid}${holder.host && holder.host !== hostname() ? ` on ${holder.host}` : ''})`;
  if (info.kind === 'frozen') {
    return (
      `This wiki (${wikiPath}) is held by ${by}, frozen since ${info.since !== null ? iso(info.since) : 'an unknown time'} ` +
      `(stopped, e.g. by Ctrl-Z; it started ${iso(holder.startedAt)}). End it with: ${info.endCommand} ` +
      '(or `fg` then Ctrl-C in the terminal where it was stopped), then run this again.'
    );
  }
  if (holder.command.startsWith(BRIDGE_PREFIX)) {
    return (
      `This wiki (${wikiPath}) is held by the running bridge's ${holder.command.slice(BRIDGE_PREFIX.length)} ` +
      `(pid ${holder.pid}), running since ${iso(holder.startedAt)}. Wait for it to finish (the dashboard's Wiki page ` +
      'shows its progress), then run this again.'
    );
  }
  return (
    `This wiki (${wikiPath}) is held by ${by}, running since ${iso(holder.startedAt)}. Wait for it to finish, ` +
    `or end it with: sudo kill -TERM ${holder.pid}; then run this again.`
  );
}

/** The command a lock the bridge itself takes is recorded under: `lk-bridge: <what>`. */
export const BRIDGE_PREFIX = 'lk-bridge: ';

const live = new Set<string>();
let hooked = false;
function exitHook(): void {
  if (hooked) return;
  hooked = true;
  process.once('exit', () => {
    for (const p of live) {
      try {
        const h = parseHolder(readFileSync(p, 'utf8'));
        if (h?.pid === process.pid) rmSync(p, { force: true });
      } catch {
        // gone already
      }
    }
  });
}

export interface WikiWriterLock {
  readonly path: string;
  readonly holder: LockHolder;
  /** Set when a lock whose process had gone was taken over: one sentence saying whose and why. */
  readonly tookOver: string | null;
  release(): void;
}

/**
 * Takes the wiki's writer lock for `command`, or throws `WikiLockedError` naming the holder. A lock left by a process
 * that has gone is taken over (`tookOver` says whose). `:memory:` wikis need no lock.
 */
export function acquireWikiLock(
  wikiPath: string,
  command: string,
  o: { now?: () => number; inspect?: (h: LockHolder) => ProcessInfo } = {},
): WikiWriterLock {
  const now = o.now ?? Date.now;
  const holder: LockHolder = {
    pid: process.pid,
    pidStart: processStartToken(),
    command,
    startedAt: now(),
    host: hostname(),
  };
  if (wikiPath === ':memory:') return { path: '', holder, tookOver: null, release: () => undefined };
  const path = lockPathFor(wikiPath);
  const text = `${JSON.stringify(holder)}\n`;
  let tookOver: string | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    let fd: number;
    try {
      fd = openSync(path, 'wx', 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const cur = readWikiLock(wikiPath, o.inspect ?? inspectHolder);
      if (!cur) continue; // released meanwhile: try again
      if (cur.holder.pid === process.pid && cur.holder.pidStart === holder.pidStart) {
        // This process holds it already (a second command in the same process): refuse like any other writer.
        throw new WikiLockedError(heldMessage(wikiPath, cur.holder, cur.info), cur.holder, cur.info);
      }
      if (cur.info.kind !== 'gone') {
        throw new WikiLockedError(heldMessage(wikiPath, cur.holder, cur.info), cur.holder, cur.info);
      }
      // Gone: move the stale lock aside (only one taker's rename finds it), check it is the one judged, take over.
      const aside = `${path}.stale.${process.pid}`;
      try {
        renameSync(path, aside);
      } catch {
        continue; // another taker moved it first
      }
      let movedText: string;
      try {
        movedText = readFileSync(aside, 'utf8');
      } catch {
        movedText = '';
      }
      if (movedText !== cur.raw) {
        // Someone else's fresh lock was moved: put it back if the path is still free, and look again.
        try {
          linkSync(aside, path);
        } catch {
          // the path was taken again meanwhile; that holder decides
        }
        rmSync(aside, { force: true });
        continue;
      }
      rmSync(aside, { force: true });
      tookOver =
        cur.holder.pid === 0
          ? `Took over an unreadable lock file beside ${wikiPath}.`
          : `Took over the lock of ${cur.holder.command} (pid ${cur.holder.pid}, started ${iso(cur.holder.startedAt)}): ` +
            `its process had ${describeProcess(cur.info)}.`;
      continue;
    }
    try {
      writeSync(fd, text);
    } finally {
      closeSync(fd);
    }
    live.add(path);
    exitHook();
    let released = false;
    return {
      path,
      holder,
      tookOver,
      release() {
        if (released) return;
        released = true;
        live.delete(path);
        try {
          const h = parseHolder(readFileSync(path, 'utf8'));
          if (h && h.pid === holder.pid && h.startedAt === holder.startedAt) rmSync(path, { force: true });
        } catch {
          // gone already
        }
      },
    };
  }
  const cur = readWikiLock(wikiPath, o.inspect ?? inspectHolder);
  if (cur) throw new WikiLockedError(heldMessage(wikiPath, cur.holder, cur.info), cur.holder, cur.info);
  throw new Error(`Could not take the writer lock beside ${wikiPath}: it kept changing. Run this again.`);
}

/**
 * For the command-line tools: takes the lock, prints a take-over note to stderr, and on refusal prints the message and
 * returns null (the caller exits 4: refused, nothing done). Releases on SIGINT, SIGTERM and SIGHUP too.
 */
export function lockForCommand(wikiPath: string, command: string): WikiWriterLock | null {
  try {
    const lock = acquireWikiLock(wikiPath, command);
    if (lock.tookOver) process.stderr.write(`Note: ${lock.tookOver}\n`);
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
      process.once(sig, () => {
        lock.release();
        process.exit(128 + ({ SIGINT: 2, SIGTERM: 15, SIGHUP: 1 } as const)[sig]);
      });
    }
    return lock;
  } catch (e) {
    if (e instanceof WikiLockedError) {
      process.stderr.write(`REFUSED: ${e.message}\n`);
      return null;
    }
    throw e;
  }
}

/** Exit code of a command refused because another writer holds the wiki. */
export const LOCKED_EXIT = 4;
