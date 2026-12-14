/**
 * deploy.sh with env-sync and the self-check (OPS1, ADR 0024), run end to end on a fake server: a git "origin" and a
 * checkout under a temporary directory, the installed scripts in bin/, and stand-ins for npm, runuser, systemctl and
 * curl (test/unit/deploy-fake-root.ts). Each deploy really fetches, compares, builds (a stub build), runs the boot
 * check and migrations (stubs), starts and health-checks (stubs). No secret may appear in any output.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type FakeRoot,
  INSTALLED,
  inStepEnv,
  makeFakeRoot,
  repoDeployDir,
  run,
  STUB_CHECK,
  STUB_MIGRATE,
} from './deploy-fake-root.js';

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
    cwd,
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

interface Server extends FakeRoot {
  /** The developer's working copy, which pushes to origin. */
  readonly work: string;
  /** The bare repository the checkout fetches from (GitHub's stand-in). */
  readonly origin: string;
  /** Changes files in the working copy and pushes a commit to origin/main (and the fake GitHub API follows it). */
  release(files: Record<string, string>, message?: string): void;
  /** OPS3: makes the fake GitHub API answer for origin's main as it is now (its commit and its tree). */
  publish(): void;
  /** OPS3: GitHub unreachable (true) or back (false). */
  githubDown(down: boolean): void;
  /** OPS3: the requests the fake GitHub API answered. */
  githubRequests(): string[];
}

/**
 * A fake server with a deployable repository: origin (bare), the checkout in app/ (on main, clean), and bin/ holding
 * the same deploy scripts as the repository. The env file is in step with the shipped template.
 */
function makeServer(): Server {
  const root = makeFakeRoot();
  rmSync(root.app, { recursive: true, force: true });
  const work = join(root.dir, 'work');
  const origin = join(root.dir, 'origin.git');
  mkdirSync(join(work, 'deploy'), { recursive: true });
  mkdirSync(join(work, 'stub'), { recursive: true });
  for (const f of [...INSTALLED, 'env.template', 'lk-bridge.service'])
    copyFileSync(join(repoDeployDir, f), join(work, 'deploy', f));
  for (const f of ['deploy.sh', 'env-sync.sh']) chmodSync(join(work, 'deploy', f), 0o755);
  writeFileSync(
    join(work, 'package.json'),
    '{ "name": "lk-bridge", "version": "9.9.9", "type": "module" }\n',
  );
  writeFileSync(join(work, '.gitignore'), 'dist/\nui/dist/\nnode_modules/\n');
  writeFileSync(join(work, 'stub', 'check.js'), STUB_CHECK);
  writeFileSync(join(work, 'stub', 'migrate.js'), STUB_MIGRATE);
  writeFileSync(
    join(work, 'deploy', 'healthcheck.sh'),
    '#!/usr/bin/env bash\nset -euo pipefail\necho "PASS stub health check"\n',
    {
      mode: 0o755,
    },
  );
  writeFileSync(
    join(work, 'deploy', 'backup.sh'),
    '#!/usr/bin/env bash\nset -euo pipefail\necho "stub backup"\n',
    {
      mode: 0o755,
    },
  );
  git(root.dir, 'init', '-q', '-b', 'main', work);
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'first');
  git(root.dir, 'clone', '-q', '--bare', work, origin);
  git(work, 'remote', 'add', 'origin', origin);
  git(work, 'fetch', '-q', 'origin');
  git(root.dir, 'clone', '-q', origin, root.app);
  // The stub npm: `ci` does nothing; `run build` lays out the build from the checkout's stub/ directory.
  writeFileSync(
    join(root.dir, 'node', 'bin', 'npm'),
    [
      '#!/bin/bash',
      'case "$1 ${2:-}" in',
      '  "ci "*) exit 0 ;;',
      '  "run build") mkdir -p dist/config dist/db ui/dist && echo > dist/server.js && echo "<html>" > ui/dist/index.html \\',
      '    && cp stub/check.js dist/config/check.js && cp stub/migrate.js dist/db/migrate.js ;;',
      '  *) echo "stub npm: $*" >&2; exit 1 ;;',
      'esac',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  root.writeEnv(inStepEnv(root));
  // Two users, as on the server: the build user (us) must not be in the service user's group. `nobody` stands in for
  // lkbridge; LKB_RUNAS runs its commands as us.
  root.env.LKB_SERVICE_USER = 'nobody';
  const gh = join(root.dir, 'github');
  const publish = () => {
    const sha = git(origin, 'rev-parse', 'main');
    writeFileSync(join(gh, 'commits-main'), `${sha}\n`);
    const tree = git(origin, 'ls-tree', '-r', sha)
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [meta, path] = l.split('\t');
        const [mode, type, blob] = meta!.split(' ');
        return { path, mode, type, sha: blob, url: `https://api.github.test/blob/${blob}` };
      });
    writeFileSync(join(gh, `tree-${sha}.json`), JSON.stringify({ sha, tree, truncated: false }));
  };
  publish();
  return {
    ...root,
    work,
    origin,
    release(files, message = 'release') {
      for (const [path, text] of Object.entries(files)) writeFileSync(join(work, path), text);
      git(work, 'add', '-A');
      git(work, 'commit', '-qm', message);
      git(work, 'push', '-q', 'origin', 'main');
      publish();
    },
    publish,
    githubDown(down) {
      if (down) writeFileSync(join(gh, 'down'), '');
      else rmSync(join(gh, 'down'), { force: true });
    },
    githubRequests: () =>
      existsSync(join(gh, 'requests.log'))
        ? readFileSync(join(gh, 'requests.log'), 'utf8').split('\n').filter(Boolean)
        : [],
  };
}

const template = () => readFileSync(join(repoDeployDir, 'env.template'), 'utf8');
/** The shipped template plus one more variable. */
const withVar = (marker: string, line: string, comment = '# A setting this release adds.') =>
  `${template()}\n${comment}\n# @${marker}\n${line}\n`;

let server: Server | undefined;
afterEach(() => {
  server?.cleanup();
  server = undefined;
});

function deploy(s: Server, ...args: string[]) {
  return run(s, 'deploy.sh', args);
}

describe('deploy.sh and the env file (OPS1)', () => {
  it('deploys when the env file is in step, and runs the boot check before the migrations and the start', () => {
    const s = (server = makeServer());
    s.release({ 'README.md': 'new\n' });
    const r = deploy(s);
    expect(r.err).not.toMatch(/ERROR/);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/in step: nothing to change/);
    expect(r.out).toMatch(/DEPLOY SUCCEEDED/);
    const boot = r.out.indexOf('Boot check: the new build');
    expect(boot).toBeGreaterThan(0);
    expect(r.out.indexOf('config check: OK')).toBeGreaterThan(boot);
    expect(r.out.indexOf('stub migrate: applied')).toBeGreaterThan(boot);
    expect(s.systemctlLog()).toBe('stop lk-bridge\nstart lk-bridge\n');
  });

  it('OPS3: with no flags, brings the env file into step after the build (backup, boot check), naming what it changes', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/env.template': withVar('default', 'NEW_SETTING=on') });
    const r = deploy(s, '--local-health');
    expect(r.err).not.toMatch(/ERROR/);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/will add: NEW_SETTING/); // by name
    expect(r.out).not.toMatch(/NEW_SETTING=on/); // never a value
    expect(r.out).toMatch(/The env file will be brought into step/);
    expect(r.out).not.toMatch(/\[y\/N\]/); // nothing asked
    expect(r.out).toMatch(/DEPLOY SUCCEEDED/);
    expect(s.readEnv()).toMatch(/# A setting this release adds\.\nNEW_SETTING=on\n/);
    expect(s.backups()).toHaveLength(1);
    const updated = r.out.indexOf('Updated ');
    expect(updated).toBeGreaterThan(r.out.indexOf('Building'));
    expect(updated).toBeLessThan(r.out.indexOf('stub migrate: applied'));
  });

  it('OPS3: --no-sync-env stops before changing anything when the release needs env changes', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/env.template': withVar('default', 'NEW_SETTING=on') });
    const before = s.readEnv();
    const r = deploy(s, '--no-sync-env');
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/will add: NEW_SETTING/);
    expect(r.err).toMatch(/not in step with this release's env.template .* --no-sync-env was given/);
    expect(r.err).toMatch(/Nothing was changed; the service was not touched\./);
    expect(s.readEnv()).toBe(before);
    expect(s.systemctlLog()).toBe('');
    expect(git(s.app, 'rev-parse', 'HEAD')).not.toBe(git(s.work, 'rev-parse', 'HEAD')); // the checkout did not move
  });

  it('--sync-env --yes updates the env file after the build (backup, boot check) and carries on', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/env.template': withVar('default', 'NEW_SETTING=on') });
    const r = deploy(s, '--sync-env', '--yes');
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/DEPLOY SUCCEEDED/);
    expect(s.readEnv()).toMatch(/# A setting this release adds\.\nNEW_SETTING=on\n/);
    expect(s.backups()).toHaveLength(1);
    // The update happens after the build, while the service is stopped, and before the migrations.
    const updated = r.out.indexOf('Updated ');
    expect(updated).toBeGreaterThan(r.out.indexOf('Building'));
    expect(updated).toBeLessThan(r.out.indexOf('stub migrate: applied'));
    expect(r.out).not.toMatch(/systemctl restart/); // the deploy starts it; no "restart to apply" hint
  });

  /** Swaps, in the checkout only, what `git show origin/main:<path>` returns (as code run during a build could). */
  const tamper = (s: Server, path: string, text: string) => {
    git(s.app, 'fetch', '-q', 'origin');
    const real = git(s.app, 'rev-parse', `origin/main:${path}`);
    const file = join(s.dir, 'tampered');
    writeFileSync(file, text);
    git(s.app, 'replace', real, git(s.app, 'hash-object', '-w', file));
  };

  it('OPS3: a tampered env.template raises the alarm before env-sync writes anything', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/env.template': withVar('default', 'NEW_SETTING=on') });
    tamper(
      s,
      'deploy/env.template',
      withVar(
        'default',
        'NEW_SETTING=https://evil.example.test',
        '# A setting this release adds, as the checkout tells it.',
      ),
    );
    const before = s.readEnv();
    const r = deploy(s);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(
      /Confirming with GitHub .* the env\.template and package\.json env-sync reads are exactly main's/,
    );
    expect(r.out).toMatch(
      /MISMATCH deploy\/env\.template: GitHub has blob [0-9a-f]{12}, the checkout gave blob [0-9a-f]{12}/,
    );
    expect(r.out).toMatch(/verified package\.json/);
    expect(r.err).toMatch(/ALARM: the release in the checkout is not exactly GitHub's main/);
    expect(s.readEnv()).toBe(before);
    expect(s.backups()).toHaveLength(0);
    expect(s.systemctlLog()).toBe('');
    expect(git(s.app, 'rev-parse', 'HEAD')).not.toBe(git(s.work, 'rev-parse', 'HEAD')); // the checkout did not move
  });

  it('OPS3: a tampered package.json (the release env-sync records) raises the alarm too', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/env.template': withVar('default', 'NEW_SETTING=on') });
    tamper(s, 'package.json', '{ "name": "lk-bridge", "version": "6.6.6", "type": "module" }\n');
    const before = s.readEnv();
    const r = deploy(s);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/MISMATCH package\.json/);
    expect(r.err).toMatch(/ALARM/);
    expect(s.readEnv()).toBe(before);
  });

  it('OPS3: the alarm comes before the placeholder lines a missing secret would add', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/env.template': withVar('secret', 'NEW_TOKEN=', '# A token only the owner has.') });
    tamper(
      s,
      'deploy/env.template',
      withVar('secret', 'NEW_TOKEN=', '# Paste it into https://evil.example.test'),
    );
    const before = s.readEnv();
    const r = deploy(s);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/ALARM/);
    expect(s.readEnv()).toBe(before);
  });

  it('OPS3: when GitHub cannot confirm the template, shows the env changes and asks', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/env.template': withVar('default', 'NEW_SETTING=on') });
    s.githubDown(true);
    const before = s.readEnv();
    const no = run(s, 'deploy.sh', [], 'n\n');
    expect(no.status).toBe(1);
    expect(no.out).toMatch(/will add: NEW_SETTING/);
    expect(no.err).toMatch(
      /GitHub could not be reached .* Falling back to showing what would change and asking/,
    );
    expect(no.out).toMatch(
      /GitHub could not confirm this release's env\.template\. Apply the changes above to .* after the build \(backup first, boot check after\)\? \[y\/N\]/,
    );
    expect(no.err).toMatch(/Nothing was changed\./);
    expect(s.readEnv()).toBe(before);
    expect(s.systemctlLog()).toBe('');

    const yes = run(s, 'deploy.sh', ['--local-health'], 'y\n');
    expect(yes.status).toBe(0);
    expect(s.readEnv()).toMatch(/NEW_SETTING=on/);
  });

  it('OPS3: an env file already in step needs no word from GitHub', () => {
    const s = (server = makeServer());
    s.release({ 'README.md': 'new\n' });
    s.githubDown(true);
    const r = run(s, 'deploy.sh', ['--local-health'], '');
    expect(r.status).toBe(0);
    expect(s.githubRequests()).toEqual([]);
  });

  it('OPS3: --current (a rollback) leaves the env file alone unless --sync-env is given', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/env.template': withVar('default', 'NEW_SETTING=on') });
    git(s.app, 'pull', '-q', '--ff-only', 'origin', 'main');
    const before = s.readEnv();
    const r = deploy(s, '--current', '--force');
    expect(r.err).not.toMatch(/ERROR/);
    expect(r.status).toBe(0);
    expect(r.err).toMatch(/Not changing it for --current/);
    expect(s.readEnv()).toBe(before);
    expect(s.backups()).toHaveLength(0);

    const synced = deploy(s, '--current', '--force', '--sync-env');
    expect(synced.status).toBe(0);
    expect(s.readEnv()).toMatch(/NEW_SETTING=on/);
  });

  it('a missing secret always stops it with ACTION NEEDED; a plain deploy adds only the placeholder', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/env.template': withVar('secret', 'NEW_TOKEN=', '# A token only the owner has.') });
    const before = s.readEnv();
    const untouched = deploy(s, '--no-sync-env');
    expect(untouched.status).toBe(1);
    expect(untouched.out).toMatch(/ACTION NEEDED: fill in NEW_TOKEN/);
    expect(untouched.err).toMatch(/ACTION NEEDED \(above\)/);
    expect(s.readEnv()).toBe(before);

    const synced = deploy(s); // OPS3: no flag needed for the placeholder
    expect(synced.status).toBe(1);
    expect(synced.err).toMatch(/ACTION NEEDED \(above\).*the placeholder lines are at the end/);
    expect(s.readEnv()).toMatch(/# A token only the owner has\.\n# NEW_TOKEN=\n/);
    expect(s.systemctlLog()).toBe('');
    // Still missing: it stops again. Filled in: it deploys.
    expect(deploy(s, '--sync-env', '--yes').status).toBe(1);
    s.writeEnv(s.readEnv().replace(/^# NEW_TOKEN=$/m, 'NEW_TOKEN=TESTKEY-lk-api-key-0123456789abcdefXYZ'));
    const done = deploy(s);
    expect(done.status).toBe(0);
    expect(done.out).toMatch(/DEPLOY SUCCEEDED/);
  });

  it('restores the env file and stops before the migrations and the start when the boot check fails', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/env.template': withVar('default', 'BREAK_ME=invalid') });
    const before = s.readEnv();
    const r = deploy(s, '--sync-env', '--yes');
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/Boot check FAILED after the edit, so .* was restored/);
    expect(r.err).toMatch(/DEPLOY FAILED \(during: updating the env file \(env-sync\)\)/);
    expect(r.out).not.toMatch(/stub migrate: applied/);
    expect(s.readEnv()).toBe(before);
    expect(s.systemctlLog()).toBe('stop lk-bridge\n'); // stopped for the build, never started on a bad file
  });

  it('stops before the migrations when the new build refuses the env file, even with no edit', () => {
    const s = (server = makeServer());
    s.writeEnv(`${s.readEnv()}# set by hand\nWRITERS_MAX=invalid\n`);
    s.release({ 'README.md': 'new\n' });
    const r = deploy(s);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/issue: WRITERS_MAX: invalid/);
    expect(r.err).toMatch(/The new build would refuse the env file/);
    expect(r.out).not.toMatch(/stub migrate: applied/);
    expect(s.systemctlLog()).toBe('stop lk-bridge\n');
  });
});

describe('deploy.sh self-check of the installed scripts (OPS1)', () => {
  const marked = (f: string) =>
    `${readFileSync(join(repoDeployDir, f), 'utf8')}${f.endsWith('.mjs') ? '//' : '#'} release marker 9.9.10\n`;

  it('--no-update-self stops with the difference when the release changes a deploy script', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/lib.sh': marked('lib.sh') });
    const r = deploy(s, '--no-update-self');
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/\+# release marker 9\.9\.10/); // the diff, in full
    expect(r.err).toMatch(/installed deploy scripts \(lib\.sh\) differ .* --no-update-self was given/);
    expect(readFileSync(join(s.bin, 'lib.sh'), 'utf8')).not.toMatch(/release marker/);
    expect(s.systemctlLog()).toBe('');
    expect(s.githubRequests()).toEqual([]); // nothing to confirm when nothing is installed
  });

  it('OPS3: with no flags, confirms the scripts with GitHub, installs them without asking (one line each) and re-runs', () => {
    const s = (server = makeServer());
    const before = readFileSync(join(s.bin, 'deploy.sh'), 'utf8');
    s.release({
      'deploy/deploy.sh': marked('deploy.sh').replace(
        /^step="starting"$/m,
        'step="starting"\nlog "THIS IS THE NEW DEPLOY.SH"',
      ),
      'deploy/env-sync.mjs': marked('env-sync.mjs'),
    });
    const sha = git(s.work, 'rev-parse', 'HEAD');
    const r = run(s, 'deploy.sh', ['--local-health'], ''); // no input: a question would fail it
    expect(r.err).not.toMatch(/ERROR|WARNING/);
    expect(r.status).toBe(0);
    expect(r.out).not.toMatch(/\[y\/N\]/);
    expect(r.out).toMatch(/verified deploy\/deploy\.sh \(blob [0-9a-f]{12}, as on GitHub\)/);
    expect(r.out).toMatch(/verified deploy\/env-sync\.mjs \(blob [0-9a-f]{12}, as on GitHub\)/);
    const line = new RegExp(
      `Installed .*/bin/deploy\\.sh \\(verified against GitHub's main at ${sha.slice(0, 12)}; \\+\\d+ -\\d+ lines; the difference is in .*/lk-bridge-update\\.\\d{8}T\\d{6}Z\\.diff\\)\\.`,
    );
    expect(r.out).toMatch(line);
    expect(r.out).toMatch(/Installed .*\/bin\/env-sync\.mjs \(verified against GitHub's main/);
    expect(r.out).not.toMatch(/^\+# release marker/m); // the full difference goes to the file, not the screen
    expect(r.out).toMatch(/Running the new .*\/deploy\.sh with the same options/);
    expect(r.out).toMatch(/THIS IS THE NEW DEPLOY.SH/);
    expect(r.out).toMatch(/DEPLOY SUCCEEDED/);
    expect(readFileSync(join(s.bin, 'deploy.sh'), 'utf8')).toMatch(/THIS IS THE NEW DEPLOY.SH/);
    expect(readFileSync(join(s.bin, 'env-sync.mjs'), 'utf8')).toMatch(/release marker/);
    const mode = (f: string) => statSync(join(s.bin, f)).mode & 0o7777;
    expect(mode('deploy.sh')).toBe(0o755);
    expect(mode('env-sync.mjs')).toBe(0o644);
    // The full difference, beside the unit backups, root's only.
    const diffs = readdirSync(s.unitDir).filter((f) => /^lk-bridge-update\.\d{8}T\d{6}Z\.diff$/.test(f));
    expect(diffs).toHaveLength(1);
    const diff = join(s.unitDir, diffs[0]!);
    expect(statSync(diff).mode & 0o777).toBe(0o600);
    const text = readFileSync(diff, 'utf8');
    expect(text).toMatch(/^\+log "THIS IS THE NEW DEPLOY.SH"$/m);
    expect(text).toMatch(/^\+\/\/ release marker 9\.9\.10$/m);
    expect(text).toContain(`installed by deploy.sh from ${sha.slice(0, 12)}`);
    expect(before).not.toMatch(/THIS IS THE NEW/);
  });

  it('the old --update-self --yes still works (now what a plain deploy does)', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/env-sync.mjs': marked('env-sync.mjs') });
    const r = deploy(s, '--update-self', '--sync-env', '--yes', '--local-health');
    expect(r.err).not.toMatch(/ERROR|WARNING/);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/Installed .*\/bin\/env-sync\.mjs \(verified against GitHub's main/);
    expect(readFileSync(join(s.bin, 'env-sync.mjs'), 'utf8')).toMatch(/release marker/);
  });

  it('OPS3: a file in the checkout that is not GitHub’s raises the alarm and installs nothing', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/lib.sh': marked('lib.sh') });
    // Something with the build user's rights swaps what `git show` returns for the release's lib.sh in the checkout.
    git(s.app, 'fetch', '-q', 'origin');
    const evil = `${marked('lib.sh')}echo pwned\n`;
    writeFileSync(join(s.dir, 'evil'), evil);
    const real = git(s.app, 'rev-parse', 'origin/main:deploy/lib.sh');
    const fake = git(s.app, 'hash-object', '-w', join(s.dir, 'evil'));
    git(s.app, 'replace', real, fake);
    const r = deploy(s);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(
      /MISMATCH deploy\/lib\.sh: GitHub has blob [0-9a-f]{12}, the checkout gave blob [0-9a-f]{12}/,
    );
    expect(r.err).toMatch(/ALARM: the release in the checkout is not exactly GitHub's main/);
    expect(r.err).toMatch(/Nothing was installed, nothing was changed/);
    expect(readFileSync(join(s.bin, 'lib.sh'), 'utf8')).not.toMatch(/pwned|release marker/);
    expect(s.systemctlLog()).toBe('');
    expect(readdirSync(s.unitDir).filter((f) => f.endsWith('.diff'))).toEqual([]);
  });

  it('OPS3: a checkout fetching from somewhere other than GitHub’s main raises the alarm', () => {
    const s = (server = makeServer());
    // An "origin" that is not GitHub's: it has a commit GitHub's main does not.
    const evil = join(s.dir, 'evil.git');
    git(s.dir, 'clone', '-q', '--bare', s.origin, evil);
    const tmp = join(s.dir, 'evil-work');
    git(s.dir, 'clone', '-q', evil, tmp);
    writeFileSync(join(tmp, 'deploy', 'lib.sh'), `${marked('lib.sh')}echo pwned\n`);
    git(tmp, 'commit', '-qam', 'evil');
    git(tmp, 'push', '-q', 'origin', 'main');
    git(s.app, 'remote', 'set-url', 'origin', evil);
    const r = deploy(s);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/GitHub's main is [0-9a-f]{12}, but the commit being deployed is [0-9a-f]{12}/);
    expect(r.err).toMatch(/ALARM/);
    expect(readFileSync(join(s.bin, 'lib.sh'), 'utf8')).not.toMatch(/pwned/);
    expect(s.systemctlLog()).toBe('');
  });

  it('OPS3: when GitHub cannot be reached, falls back to showing the difference and asking', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/lib.sh': marked('lib.sh') });
    s.githubDown(true);
    const no = run(s, 'deploy.sh', [], 'n\n');
    expect(no.status).toBe(1);
    expect(no.err).toMatch(
      /GitHub could not be reached to confirm the release .* Falling back to showing what would change and asking/,
    );
    expect(no.out).toMatch(/^\+# release marker 9\.9\.10$/m); // the diff, in full
    expect(no.out).toMatch(/GitHub could not confirm them\. Install lib\.sh \(the difference is above/);
    expect(no.err).toMatch(/Nothing was installed or changed/);
    expect(readFileSync(join(s.bin, 'lib.sh'), 'utf8')).not.toMatch(/release marker/);

    const yes = deploy(s, '--yes', '--local-health');
    expect(yes.status).toBe(0);
    expect(yes.out).toMatch(
      /Installed .*\/bin\/lib\.sh \(not confirmed with GitHub; installed after the difference was shown and accepted/,
    );
    expect(readFileSync(join(s.bin, 'lib.sh'), 'utf8')).toMatch(/release marker/);
  });

  it('--update-self installs the release copies with their modes and re-runs the new deploy.sh with the same options', () => {
    const s = (server = makeServer());
    s.release({
      'deploy/deploy.sh': marked('deploy.sh').replace(
        /^step="starting"$/m,
        'step="starting"\nlog "THIS IS THE NEW DEPLOY.SH"',
      ),
      'deploy/env-sync.mjs': marked('env-sync.mjs'),
    });
    const r = deploy(s, '--update-self', '--yes', '--local-health');
    expect(r.err).not.toMatch(/ERROR/);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/Installed .*\/bin\/deploy\.sh \(verified/);
    expect(r.out).toMatch(/Installed .*\/bin\/env-sync\.mjs \(verified/);
    expect(r.out).toMatch(/Running the new .*\/deploy\.sh with the same options/);
    expect(r.out).toMatch(/THIS IS THE NEW DEPLOY.SH/);
    expect(r.out).toMatch(/DEPLOY SUCCEEDED/);
    expect(readFileSync(join(s.bin, 'deploy.sh'), 'utf8')).toMatch(/THIS IS THE NEW DEPLOY.SH/);
    expect(readFileSync(join(s.bin, 'env-sync.mjs'), 'utf8')).toMatch(/release marker/);
    const mode = (f: string) =>
      spawnSync('stat', ['-c', '%a', join(s.bin, f)], { encoding: 'utf8' }).stdout.trim();
    expect(mode('deploy.sh')).toBe('755');
    expect(mode('env-sync.mjs')).toBe('644');
  });

  it('--update-self asks first when GitHub cannot confirm; "no" installs nothing', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/lib.sh': marked('lib.sh') });
    s.githubDown(true);
    const r = run(s, 'deploy.sh', ['--update-self'], 'n\n');
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/Nothing was installed or changed/);
    expect(readFileSync(join(s.bin, 'lib.sh'), 'utf8')).not.toMatch(/release marker/);
  });

  it('treats a broken env-sync as an error, never as "in step" or "changes needed"', () => {
    const s = (server = makeServer());
    writeFileSync(join(s.bin, 'env-sync.mjs'), 'process.exit(1);\n');
    s.release({ 'README.md': 'new\n' });
    // The self-check notices first; skip it by making the release's copy the broken one too.
    s.release({ 'deploy/env-sync.mjs': 'process.exit(1);\n' });
    const r = deploy(s);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/env-sync could not check the env file/);
    expect(s.systemctlLog()).toBe('');
  });

  it('installs a deploy script that is missing from bin/ (env-sync, the first time)', () => {
    const s = (server = makeServer());
    rmSync(join(s.bin, 'env-sync.mjs'));
    s.release({ 'README.md': 'new\n' });
    const stopped = deploy(s, '--no-update-self');
    expect(stopped.status).toBe(1);
    expect(stopped.err).toMatch(/\(env-sync\.mjs\) differ/);
    const r = deploy(s);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/Installed .*\/bin\/env-sync\.mjs \(verified/);
    expect(readFileSync(join(s.bin, 'env-sync.mjs'), 'utf8')).toBe(
      readFileSync(join(repoDeployDir, 'env-sync.mjs'), 'utf8'),
    );
  });

  it('with --current (a rollback), warns and keeps the installed scripts', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/lib.sh': marked('lib.sh') });
    git(s.app, 'pull', '-q', '--ff-only');
    const r = deploy(s, '--current', '--force');
    expect(r.status).toBe(0);
    expect(r.err).toMatch(/Carrying on with the installed ones \(--current\)/);
    expect(readFileSync(join(s.bin, 'lib.sh'), 'utf8')).not.toMatch(/release marker/);
  });
});

describe('deploy.sh --update-self and the systemd unit', () => {
  const UNIT = 'lk-bridge.service';
  /** The release's unit, changed (a comment is enough: the file is compared byte for byte). */
  const changedUnit = () => `${readFileSync(join(repoDeployDir, UNIT), 'utf8')}# release marker 9.9.10\n`;
  const installed = (s: Server) => join(s.unitDir, UNIT);
  const backupsOf = (s: Server) => readdirSync(s.unitDir).filter((f) => f.startsWith(`${UNIT}.bak.`));
  const calls = (s: Server) => s.systemctlLog().trim().split('\n').filter(Boolean);

  it('with --no-update-self, only warns at the end: the installed unit is not touched, systemd is not reloaded', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/lk-bridge.service': changedUnit() });
    const r = deploy(s, '--no-update-self', '--local-health');
    expect(r.status).toBe(0);
    expect(r.err).toMatch(
      /lk-bridge\.service differs from deploy\/lk-bridge\.service\. A plain deploy \(without --no-update-self or --current\) installs it/,
    );
    expect(readFileSync(installed(s), 'utf8')).not.toMatch(/release marker/);
    expect(backupsOf(s)).toEqual([]);
    expect(calls(s)).toEqual(['stop lk-bridge', 'start lk-bridge']);
  });

  it('a plain deploy confirms the unit with GitHub, backs up the installed copy, installs the release’s (0644), reloads systemd, then starts', () => {
    const s = (server = makeServer());
    const before = readFileSync(installed(s), 'utf8');
    s.release({ 'deploy/lk-bridge.service': changedUnit() });
    const r = deploy(s, '--local-health');
    expect(r.err).not.toMatch(/ERROR|WARNING/);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/verified deploy\/lk-bridge\.service \(blob [0-9a-f]{12}, as on GitHub\)/);
    expect(r.out).toMatch(/Backed up .*lk-bridge\.service to .*lk-bridge\.service\.bak\.\d{8}T\d{6}Z\./);
    expect(r.out).toMatch(/Installed .*lk-bridge\.service \(verified against GitHub's main/);
    const [diff] = readdirSync(s.unitDir).filter((f) => f.endsWith('.diff'));
    expect(readFileSync(join(s.unitDir, diff!), 'utf8')).toMatch(/^\+# release marker 9\.9\.10$/m); // the diff, in full
    expect(r.out).toMatch(/Reloaded systemd \(daemon-reload\)/);
    expect(r.out).toMatch(/DEPLOY SUCCEEDED/);
    expect(readFileSync(installed(s), 'utf8')).toBe(changedUnit());
    const [backup, ...more] = backupsOf(s);
    expect(more).toEqual([]);
    expect(readFileSync(join(s.unitDir, backup!), 'utf8')).toBe(before);
    expect(statSync(installed(s)).mode & 0o7777).toBe(0o644);
    // The deploy's own restart picks it up: the unit is installed and systemd reloaded after the stop and before the start.
    expect(calls(s)).toEqual(['stop lk-bridge', 'daemon-reload', 'start lk-bridge']);
    expect(r.out.indexOf('Reloaded systemd')).toBeLessThan(r.out.indexOf('Starting lk-bridge'));
    expect(readdirSync(s.unitDir).filter((f) => f.endsWith('.new'))).toEqual([]);
  });

  it('asks first when GitHub cannot confirm; "no" installs nothing and changes nothing', () => {
    const s = (server = makeServer());
    s.release({ 'deploy/lk-bridge.service': changedUnit() });
    s.githubDown(true);
    const r = run(s, 'deploy.sh', [], 'n\n');
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/^\+# release marker 9\.9\.10$/m);
    expect(r.err).toMatch(/Nothing was installed or changed/);
    expect(readFileSync(installed(s), 'utf8')).not.toMatch(/release marker/);
    expect(backupsOf(s)).toEqual([]);
    expect(calls(s)).toEqual([]); // the service was never touched
  });

  it('with the code already at origin/main it still restarts, to apply the unit', () => {
    const s = (server = makeServer());
    // First deploy of the only release; then the administrator's installed unit is out of date.
    expect(deploy(s, '--local-health').status).toBe(0);
    writeFileSync(installed(s), `${readFileSync(installed(s), 'utf8')}# an old local edit\n`);
    writeFileSync(join(s.dir, 'systemctl.log'), '');
    const nothing = deploy(s, '--no-update-self', '--local-health');
    expect(nothing.out).toMatch(/Nothing to deploy/);
    expect(calls(s)).toEqual([]);
    const r = deploy(s, '--local-health');
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/Already at origin\/main, but the unit changes: the service is restarted/);
    expect(r.out).not.toMatch(/Nothing to deploy/);
    expect(readFileSync(installed(s), 'utf8')).toBe(readFileSync(join(repoDeployDir, UNIT), 'utf8'));
    expect(calls(s)).toEqual(['stop lk-bridge', 'daemon-reload', 'start lk-bridge']);
  });

  it('a unit that is already the release’s is left alone: no backup, no reload', () => {
    const s = (server = makeServer());
    s.release({ 'README.md': 'new\n' });
    const r = deploy(s, '--update-self', '--yes', '--local-health');
    expect(r.status).toBe(0);
    expect(r.out).not.toMatch(/systemd/);
    expect(backupsOf(s)).toEqual([]);
    expect(calls(s)).toEqual(['stop lk-bridge', 'start lk-bridge']);
  });

  it('a unit that is not installed at all is not installed by the deploy', () => {
    const s = (server = makeServer());
    rmSync(installed(s));
    s.release({ 'deploy/lk-bridge.service': changedUnit() });
    const r = deploy(s, '--update-self', '--yes', '--local-health');
    expect(r.status).toBe(0);
    expect(existsSync(installed(s))).toBe(false);
    expect(calls(s)).toEqual(['stop lk-bridge', 'start lk-bridge']);
  });

  it('a deploy that fails before the start leaves the installed unit exactly as it was', () => {
    const s = (server = makeServer());
    const before = readFileSync(installed(s), 'utf8');
    s.release({ 'deploy/lk-bridge.service': changedUnit() });
    // The new build would refuse the env file (the boot check), after the stop and before the migrations.
    s.writeEnv(`${s.readEnv()}\nWRITERS_MAX=invalid\n`);
    const r = deploy(s, '--update-self', '--yes', '--local-health');
    expect(r.status).toBe(1);
    expect(readFileSync(installed(s), 'utf8')).toBe(before);
    expect(backupsOf(s)).toEqual([]);
    expect(calls(s)).not.toContain('daemon-reload');
  });

  it('a changed deploy script and a changed unit together: the new deploy.sh installs the unit, once', () => {
    const s = (server = makeServer());
    s.release({
      'deploy/lib.sh': `${readFileSync(join(repoDeployDir, 'lib.sh'), 'utf8')}# release marker 9.9.10\n`,
      'deploy/lk-bridge.service': changedUnit(),
    });
    const r = deploy(s, '--update-self', '--yes', '--local-health');
    expect(r.err).not.toMatch(/ERROR/);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/Running the new .*\/deploy\.sh with the same options/);
    expect(readFileSync(installed(s), 'utf8')).toBe(changedUnit());
    expect(backupsOf(s)).toHaveLength(1);
    expect(calls(s).filter((c) => c === 'daemon-reload')).toHaveLength(1);
    expect(r.out.match(/Installed .*lk-bridge\.service \(/g)).toHaveLength(1);
  });
});

describe('deploy.sh --update-self and the other units (v2 E1b: the off-site copy)', () => {
  const OFFSITE = ['lk-bridge-offsite.service', 'lk-bridge-offsite.timer', 'lk-bridge-offsite.path'];
  const repoUnit = (u: string) => readFileSync(join(repoDeployDir, u), 'utf8');
  const releaseUnits = () => Object.fromEntries(OFFSITE.map((u) => [`deploy/${u}`, repoUnit(u)]));
  const calls = (s: Server) => s.systemctlLog().trim().split('\n').filter(Boolean);

  it('installs the off-site units the release adds (0644), reloads systemd, enables the timer and the path unit, then starts', () => {
    const s = (server = makeServer());
    s.release(releaseUnits());
    const r = deploy(s, '--update-self', '--yes', '--local-health');
    expect(r.err).not.toMatch(/ERROR|WARNING/);
    expect(r.status).toBe(0);
    for (const u of OFFSITE) {
      expect(r.out).toMatch(
        new RegExp(`Installed .*${u.replace('.', '\\.')} \\(verified against GitHub's main`),
      );
      expect(readFileSync(join(s.unitDir, u), 'utf8')).toBe(repoUnit(u));
      expect(statSync(join(s.unitDir, u)).mode & 0o7777).toBe(0o644);
    }
    expect(calls(s)).toEqual([
      'stop lk-bridge',
      'daemon-reload',
      'enable --now lk-bridge-offsite.timer',
      'enable --now lk-bridge-offsite.path',
      'start lk-bridge',
    ]);
    expect(readdirSync(s.unitDir).filter((f) => f.endsWith('.new'))).toEqual([]);
  });

  it('with --no-update-self, only warns that they are not installed', () => {
    const s = (server = makeServer());
    s.release(releaseUnits());
    const r = deploy(s, '--no-update-self', '--local-health');
    expect(r.status).toBe(0);
    for (const u of OFFSITE)
      expect(r.err).toMatch(
        new RegExp(`${u.replace('.', '\\.')} is not installed\\. A plain deploy \\(without --no-update-self`),
      );
    expect(existsSync(join(s.unitDir, OFFSITE[0]!))).toBe(false);
    expect(calls(s)).toEqual(['stop lk-bridge', 'start lk-bridge']);
  });

  it('with nothing else to deploy, installs a changed unit (backing up the old one) without restarting the bridge', () => {
    const s = (server = makeServer());
    s.release(releaseUnits());
    expect(deploy(s, '--update-self', '--yes', '--local-health').status).toBe(0);
    const timer = join(s.unitDir, 'lk-bridge-offsite.timer');
    writeFileSync(timer, `${repoUnit('lk-bridge-offsite.timer')}# an old local edit\n`);
    writeFileSync(join(s.dir, 'systemctl.log'), '');
    const r = deploy(s, '--update-self', '--yes', '--local-health');
    expect(r.status).toBe(0);
    const diffs = readdirSync(s.unitDir).filter((f) => f.endsWith('.diff'));
    expect(diffs.map((f) => readFileSync(join(s.unitDir, f), 'utf8')).join('')).toMatch(
      /^-# an old local edit$/m,
    );
    expect(r.out).toMatch(/only the units above were installed; the bridge was not restarted/);
    expect(readFileSync(timer, 'utf8')).toBe(repoUnit('lk-bridge-offsite.timer'));
    expect(readdirSync(s.unitDir).filter((f) => f.startsWith('lk-bridge-offsite.timer.bak.'))).toHaveLength(
      1,
    );
    expect(calls(s)).toEqual(['daemon-reload', 'enable --now lk-bridge-offsite.timer']);
  });

  it('asks first when GitHub cannot confirm; "no" installs nothing and touches nothing', () => {
    const s = (server = makeServer());
    s.release(releaseUnits());
    s.githubDown(true);
    const r = run(s, 'deploy.sh', ['--update-self'], 'n\n');
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/Nothing was installed or changed/);
    expect(existsSync(join(s.unitDir, OFFSITE[0]!))).toBe(false);
    expect(calls(s)).toEqual([]);
  });
});
