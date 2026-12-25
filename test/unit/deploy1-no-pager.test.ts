/**
 * DEPLOY-1: on the deploy of 25 December 2026 the owner's terminal showed "WARNING: terminal is not fully functional /
 * Press RETURN to continue" and the deploy waited for a key. The list of incoming commits (`commit_preview` in lib.sh)
 * went through git's pager, which git starts only when its output is a terminal. Every git command in deploy/ whose
 * output can reach the terminal now runs with --no-pager.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { repoDeployDir } from './deploy-fake-root.js';
import { git } from './deploy-server.js';

let tmp: string | undefined;
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = undefined;
});

/** Quotes one word for sh. */
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

describe('DEPLOY-1: the deploy never stops for git’s pager', () => {
  it('DEPLOY-1 commit_preview on a terminal never starts the pager', () => {
    const dir = (tmp = mkdtempSync(join(tmpdir(), 'lkb-deploy1-')));
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'first');
    const first = git(dir, 'rev-parse', 'HEAD');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'second');
    // A pager that marks its output and swallows the rest; a real one (less) would wait for a key.
    const inner = [
      'set -euo pipefail',
      `export GIT_PAGER=${q('echo PAGER-STARTED; cat >/dev/null')}`,
      `source ${q(join(repoDeployDir, 'lib.sh'))}`,
      `commit_preview ${first} HEAD git`,
      'echo after the preview',
    ].join('; ');
    // `script` gives git a pseudo-terminal, as the owner's SSH session does; through a pipe git never pages.
    const r = spawnSync('script', ['-qec', `bash -c ${q(inner)}`, '/dev/null'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(r.status).toBe(0);
    expect(r.stdout).not.toMatch(/PAGER-STARTED/);
    expect(r.stdout).toMatch(/second/);
    expect(r.stdout).toMatch(/after the preview/);
  });

  it('DEPLOY-1 every git log, show or diff in deploy/ runs without a pager or into a file', () => {
    // A git command (or commit_preview's "$@", which is `as_build git`) that prints history: log, show, diff and kin.
    const call = /(?:^|[\s;(&|])(?:git|"\$@")((?:\s+-[\w-]+)*)\s+(log|show|diff|shortlog|blame|reflog)\b/;
    const offenders: string[] = [];
    for (const f of readdirSync(repoDeployDir).filter((n) => n.endsWith('.sh'))) {
      readFileSync(join(repoDeployDir, f), 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (/^\s*#/.test(line)) return;
          const m = call.exec(line);
          if (!m) return;
          const rest = line.slice(m.index + m[0].length);
          const toFile = /(^|\s)>\s*["/$]/.test(rest);
          if (!/--no-pager/.test(m[1] ?? '') && !toFile) offenders.push(`${f}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(offenders).toEqual([]);
  });
});
