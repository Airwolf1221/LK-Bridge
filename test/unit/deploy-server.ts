/**
 * A fake server with a deployable repository, for the end-to-end deploy tests (deploy-env-gate.test.ts,
 * deploy-releases.test.ts): a git "origin" (GitHub's stand-in, with a fake GitHub API that follows it), the developer's
 * working copy that pushes to it, and the server itself in the release layout of OPS4 (ADR 0136):
 *
 *   build/                 the build user's checkout (fetched and built by deploy.sh)
 *   releases/<commit>      the running release; releases/HISTORY
 *   app -> releases/<commit>
 *
 * It is made the way an existing server is moved: a clone into app/ (the layout before OPS4), built there, then the
 * real migrate-to-releases.sh (or left before the move, with `move: false`). The stand-in npm builds from the commit's stub/ directory and logs each call to
 * events.log beside systemctl's, so the tests can see what ran while the "bridge" was up.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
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

export const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
    cwd,
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

export interface Server extends FakeRoot {
  /** The developer's working copy, which pushes to origin. */
  readonly work: string;
  /** The bare repository the checkout fetches from (GitHub's stand-in). */
  readonly origin: string;
  /** OPS4: the build user's checkout, where git and npm run. */
  readonly build: string;
  /** OPS4: the release directories. */
  readonly releases: string;
  /** Changes files in the working copy and pushes a commit to origin/main (and the fake GitHub API follows it). */
  release(files: Record<string, string>, message?: string): void;
  /** OPS3: makes the fake GitHub API answer for origin's main as it is now (its commit and its tree). */
  publish(): void;
  /** OPS3: GitHub unreachable (true) or back (false). */
  githubDown(down: boolean): void;
  /** OPS3: the requests the fake GitHub API answered. */
  githubRequests(): string[];
  /** OPS4: makes the stand-in npm fail when called with exactly these arguments (e.g. "run --silent build:server"). */
  npmFails(...args: string[]): void;
  /** OPS4: makes the stand-in build leave a file anyone may write (ui/dist/index.html, 0666). */
  worldWritableBuild(): void;
  /** OPS4: the commit the app link points at. */
  running(): string;
  /** OPS4: the newest commit on origin's main. */
  head(): string;
}

/**
 * The stand-in npm. `ci` makes node_modules/ (a package and a file that changes with the lock file); the builds lay out
 * dist/ and ui/dist/ from the commit's stub/ directory, as the real build lays them out from src/ and ui/.
 */
function stubNpm(dir: string): string {
  const events = join(dir, 'events.log');
  const fails = join(dir, 'npm-fail');
  return [
    '#!/bin/bash',
    `echo "npm $*" >> '${events}'`,
    `if [[ -f '${fails}' ]] && grep -qxF -- "$*" '${fails}'; then echo "stub npm: $* failed" >&2; exit 1; fi`,
    'server() { mkdir -p dist/config dist/db && echo "// built" > dist/server.js && cp stub/check.js dist/config/check.js && cp stub/migrate.js dist/db/migrate.js; }',
    `ui() { mkdir -p ui/dist && echo "<html>" > ui/dist/index.html; if [[ -f '${join(dir, 'npm-world-writable')}' ]]; then chmod 0666 ui/dist/index.html; fi; }`,
    'case "$*" in',
    '  "ci --no-audit --no-fund") rm -rf node_modules && mkdir -p node_modules/pkg && cp package-lock.json node_modules/pkg/lock-seen ;;',
    '  "run build") server && ui ;;',
    '  "run --silent build:server") server ;;',
    '  "run --silent build:ui") ui ;;',
    '  *) echo "stub npm: $*" >&2; exit 1 ;;',
    'esac',
    '',
  ].join('\n');
}

/**
 * A fake server with a deployable repository, in the release layout, running origin's first commit; bin/ holds the
 * same deploy scripts as the repository, and the env file is in step with the shipped template.
 */
export function makeServer(opts: { move?: boolean } = {}): Server {
  const root = makeFakeRoot();
  rmSync(root.app, { recursive: true, force: true });
  const work = join(root.dir, 'work');
  const origin = join(root.dir, 'origin.git');
  const build = root.env.LKB_BUILD_DIR!;
  const releases = root.env.LKB_RELEASES_DIR!;
  mkdirSync(join(work, 'deploy'), { recursive: true });
  for (const d of ['stub', 'src/config', 'src/db', 'ui']) mkdirSync(join(work, d), { recursive: true });
  for (const f of [...INSTALLED, 'env.template', 'lk-bridge.service'])
    copyFileSync(join(repoDeployDir, f), join(work, 'deploy', f));
  for (const f of ['deploy.sh', 'env-sync.sh', 'migrate-to-releases.sh'])
    chmodSync(join(work, 'deploy', f), 0o755);
  writeFileSync(
    join(work, 'package.json'),
    `${JSON.stringify(
      {
        name: 'lk-bridge',
        version: '9.9.9',
        type: 'module',
        scripts: { build: 'stub', 'build:server': 'stub', 'build:ui': 'stub' },
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(work, 'package-lock.json'), '{ "lockfileVersion": 3, "packages": {} }\n');
  writeFileSync(join(work, '.gitignore'), 'dist/\nui/dist/\nnode_modules/\n');
  // The sources the build output comes from (the staging keeps only output whose source is in the commit).
  for (const f of ['src/server.ts', 'src/config/check.ts', 'src/db/migrate.ts'])
    writeFileSync(join(work, f), '');
  writeFileSync(join(work, 'stub', 'check.js'), STUB_CHECK);
  writeFileSync(join(work, 'stub', 'migrate.js'), STUB_MIGRATE);
  writeFileSync(
    join(work, 'deploy', 'healthcheck.sh'),
    '#!/usr/bin/env bash\nset -euo pipefail\necho "PASS stub health check"\n',
    { mode: 0o755 },
  );
  writeFileSync(
    join(work, 'deploy', 'backup.sh'),
    '#!/usr/bin/env bash\nset -euo pipefail\necho "stub backup"\necho "Backup timings: copy 0.1 s, check 0.1 s, compress 0.2 s"\n',
    { mode: 0o755 },
  );
  git(root.dir, 'init', '-q', '-b', 'main', work);
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'first');
  git(root.dir, 'clone', '-q', '--bare', work, origin);
  git(work, 'remote', 'add', 'origin', origin);
  git(work, 'fetch', '-q', 'origin');
  writeFileSync(join(root.dir, 'node', 'bin', 'npm'), stubNpm(root.dir), { mode: 0o755 });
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

  // The server as it was before OPS4 (a built checkout in app/), moved once by the real migrate-to-releases.sh.
  git(root.dir, 'clone', '-q', origin, root.app);
  for (const args of [
    ['ci', '--no-audit', '--no-fund'],
    ['run', 'build'],
  ]) {
    const r = spawnSync(join(root.dir, 'node', 'bin', 'npm'), args, { cwd: root.app, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`stub npm ${args.join(' ')}: ${r.stderr}`);
  }
  const server: Server = {
    ...root,
    work,
    origin,
    build,
    releases,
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
    npmFails(...args) {
      writeFileSync(join(root.dir, 'npm-fail'), args.map((a) => `${a}\n`).join(''));
    },
    worldWritableBuild: () => writeFileSync(join(root.dir, 'npm-world-writable'), ''),
    running: () => basename(readlinkSync(root.app)),
    head: () => git(origin, 'rev-parse', 'main'),
  };
  if (opts.move !== false) {
    const moved = run(server, 'migrate-to-releases.sh', ['--local-health']);
    if (moved.status !== 0) throw new Error(`migrate-to-releases.sh failed:\n${moved.all}`);
  }
  for (const f of ['systemctl.log', 'events.log']) rmSync(join(root.dir, f), { force: true });
  return server;
}
