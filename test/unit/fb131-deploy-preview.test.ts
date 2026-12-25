/**
 * FB-131: in fetch mode deploy.sh lists the commits it is about to deploy. It piped `git log` into `head -20` under
 * `set -euo pipefail`, so with more than 20 commits head closed the pipe, git died of SIGPIPE, and the deploy stopped
 * with a banner naming the env check. The list is now limited by git itself (`commit_preview` in lib.sh), says how many
 * more there are, and a preview that fails is only a warning that names the preview.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { repoDeployDir, run } from './deploy-fake-root.js';
import { git, makeServer, type Server } from './deploy-server.js';

let server: Server | undefined;
let tmp: string | undefined;
afterEach(() => {
  server?.cleanup();
  server = undefined;
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = undefined;
});

/** A repository with `count` commits after a first one; returns it and the first commit. */
function repoWithCommits(count: number): { dir: string; first: string } {
  const dir = (tmp = mkdtempSync(join(tmpdir(), 'lkb-fb131-')));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'first');
  const first = git(dir, 'rev-parse', 'HEAD');
  for (let i = 1; i <= count; i++) git(dir, 'commit', '-q', '--allow-empty', '-m', `change ${i}`);
  return { dir, first };
}

/** Runs commit_preview from lib.sh under `set -euo pipefail`, as deploy.sh does. */
function preview(dir: string, from: string, to = 'HEAD') {
  const r = spawnSync(
    'bash',
    [
      '-c',
      'set -euo pipefail; source "$1"; commit_preview "$2" "$3" git; echo "after the preview"',
      'fb131',
      join(repoDeployDir, 'lib.sh'),
      from,
      to,
    ],
    { cwd: dir, encoding: 'utf8' },
  );
  return { status: r.status, out: r.stdout, err: r.stderr };
}

describe('FB-131: the commit preview of a fetch-mode deploy', () => {
  it('FB-131 the deploy preview survives more than 20 commits', () => {
    const { dir, first } = repoWithCommits(30);
    const r = preview(dir, first);
    expect(r.err).toBe('');
    expect(r.status).toBe(0);
    const lines = r.out.trimEnd().split('\n');
    expect(lines).toHaveLength(22);
    // Newest first, as git log gives them: changes 30 down to 11, then the count of the rest.
    expect(lines[0]).toMatch(/^[0-9a-f]{7,} change 30$/);
    expect(lines[19]).toMatch(/^[0-9a-f]{7,} change 11$/);
    expect(lines[20]).toBe('… and 10 more');
    expect(lines[21]).toBe('after the preview');
  });

  it('FB-131 twenty commits or fewer are listed with no count line', () => {
    for (const count of [3, 20]) {
      const { dir, first } = repoWithCommits(count);
      const r = preview(dir, first);
      expect(r.status).toBe(0);
      const lines = r.out.trimEnd().split('\n');
      expect(lines).toHaveLength(count + 1);
      expect(r.out).not.toMatch(/more$/m);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('FB-131 a deploy of more than 20 commits lists 20, says how many more, and goes on', () => {
    const s = (server = makeServer());
    for (let i = 1; i <= 29; i++) git(s.work, 'commit', '-q', '--allow-empty', '-m', `change ${i}`);
    s.release({ 'README.md': 'release 30\n' }, 'change 30');
    const r = run(s, 'deploy.sh', ['--local-health']);
    expect(r.err).not.toMatch(/DEPLOY FAILED|Broken pipe/);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/^[0-9a-f]{7,} change 30$/m);
    expect(r.out).toMatch(/^[0-9a-f]{7,} change 11$/m);
    expect(r.out).not.toMatch(/^[0-9a-f]{7,} change 10$/m);
    expect(r.out).toMatch(/^… and 10 more$/m);
    expect(s.running()).toBe(s.head());
  });

  it('FB-131 a commit preview that fails is a warning naming the preview, and the deploy goes on', () => {
    const s = (server = makeServer());
    // The build user's PATH starts with the private Node's bin/: a git there fails `git log` (run as
    // `git --no-pager log` since DEPLOY-1) and passes the rest on.
    const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(
      join(s.dir, 'node', 'bin', 'git'),
      `#!/bin/sh\nif [ "$1" = --no-pager ]; then shift; fi\nif [ "$1" = log ]; then echo "fatal: stand-in git log failure" >&2; exit 128; fi\nexec ${realGit} "$@"\n`,
      { mode: 0o755 },
    );
    s.release({ 'README.md': 'a release\n' }, 'a release');
    const r = run(s, 'deploy.sh', ['--local-health']);
    expect(r.err).not.toMatch(/DEPLOY FAILED/);
    expect(r.err).toMatch(/^WARNING: Could not list the commits from [0-9a-f]{9} to [0-9a-f]{9}/m);
    expect(r.err).toMatch(/only a preview/);
    expect(r.err).not.toMatch(/env check|env\.template \(above\)/);
    expect(r.status).toBe(0);
    expect(s.running()).toBe(s.head());
  });
});
