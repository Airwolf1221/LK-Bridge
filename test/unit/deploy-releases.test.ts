/**
 * OPS4 (ADR 0136): release directories. deploy.sh builds the new release in build/ and stages it in releases/<commit>
 * while the old one keeps running, stops the service only for the backup, the switch of the app link, the migrations
 * and the start, keeps the newest three releases, and goes back with --previous by switching the link. Run end to end
 * on the fake server of deploy-server.ts (stand-ins for npm, systemctl and curl; the real scripts otherwise). Also the
 * once-only move of an existing server (migrate-to-releases.sh).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { repoDeployDir, run } from './deploy-fake-root.js';
import { makeServer, type Server } from './deploy-server.js';

let server: Server | undefined;
afterEach(() => {
  server?.cleanup();
  server = undefined;
});

const deploy = (s: Server, ...args: string[]) => run(s, 'deploy.sh', ['--local-health', ...args]);
/** The release directories in releases/ (commits), sorted. */
const releaseDirs = (s: Server) =>
  readdirSync(s.releases)
    .filter((f) => /^[0-9a-f]{40}(\.partial)?$/.test(f))
    .sort();
const history = (s: Server) =>
  readFileSync(join(s.releases, 'HISTORY'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split(' ')[1]);

/** Every file under DIR with its mode and content hash (links by target): changes if anything in it is written. */
function fingerprint(dir: string): string {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = lstatSync(p);
      const rel = relative(dir, p);
      if (st.isSymbolicLink()) out.push(`${rel} -> ${readlinkSync(p)}`);
      else if (st.isDirectory()) {
        out.push(`${rel}/ ${st.mode.toString(8)}`);
        walk(p);
      } else
        out.push(
          `${rel} ${st.mode.toString(8)} ${createHash('sha256').update(readFileSync(p)).digest('hex')}`,
        );
    }
  };
  walk(dir);
  return out.join('\n');
}

/** A release with a small change (a new README each time). */
let n = 0;
const bump = (s: Server) => s.release({ 'README.md': `release ${++n}\n` }, `release ${n}`);

describe('deploy.sh builds the new release while the old one runs (OPS4)', () => {
  it('builds and stages while the service runs, then stops only for the backup, the switch, the migrations and the start', () => {
    const s = (server = makeServer());
    writeFileSync(join(s.dir, 'data', 'bridge.db'), ''); // so the (stub) pre-deploy backup runs
    const old = s.running();
    const oldPrint = fingerprint(join(s.releases, old));
    bump(s);
    const r = deploy(s);
    expect(r.err).not.toMatch(/ERROR/);
    expect(r.status).toBe(0);

    // Every npm call (install and build) came before the stop; the start after it.
    const ev = s.events();
    const stop = ev.indexOf('systemctl stop lk-bridge');
    expect(stop).toBeGreaterThan(0);
    expect(ev.slice(0, stop).filter((e) => e.startsWith('npm '))).toEqual([
      'npm ci --no-audit --no-fund',
      'npm run --silent build:server',
      'npm run --silent build:ui',
    ]);
    expect(ev.slice(stop).filter((e) => e.startsWith('npm '))).toEqual([]);
    expect(ev.indexOf('systemctl start lk-bridge')).toBeGreaterThan(stop);

    // The old release was not touched; the app link now points at the new one, which is recorded.
    expect(fingerprint(join(s.releases, old))).toBe(oldPrint);
    expect(s.running()).toBe(s.head());
    expect(lstatSync(s.app).isSymbolicLink()).toBe(true);
    expect(releaseDirs(s)).toEqual([old, s.head()].sort());
    expect(history(s)).toEqual([old, s.head()]);
    // The release holds the commit's files, the build and the packages, and is not a checkout.
    const rel = join(s.releases, s.head());
    for (const f of [
      'README.md',
      'dist/server.js',
      'dist/config/check.js',
      'ui/dist/index.html',
      'node_modules/pkg/lock-seen',
    ])
      expect(existsSync(join(rel, f)), f).toBe(true);
    expect(existsSync(join(rel, '.git'))).toBe(false);

    // Every step's time, and the downtime.
    for (const re of [
      /^ {2}pre-flight: \d+\.\d s$/m,
      /^ {2}fetch: \d+\.\d s$/m,
      /^ {2}install: \d+\.\d s \(npm ci: no record of the last install\)$/m,
      /^ {2}build \(server\): \d+\.\d s$/m,
      /^ {2}build \(dashboard\): \d+\.\d s$/m,
      /^ {2}stage: \d+\.\d s$/m,
      /^ {2}checks \(permissions\): \d+\.\d s$/m,
      /^ {2}checks \(boot\): \d+\.\d s$/m,
      /^ {2}stop \(drain\): \d+\.\d s$/m,
      /^ {2}backup: \d+\.\d s \(copy 0\.1 s, check 0\.1 s, compress 0\.2 s\)$/m,
      /^ {2}switch: \d+\.\d s \(.*\/app -> releases\/[0-9a-f]{9}\)$/m,
      /^ {2}migrations: \d+\.\d s$/m,
      /^ {2}start \(to \/healthz\): \d+\.\d s$/m,
      /^ {2}health check: \d+\.\d s$/m,
    ])
      expect(r.out).toMatch(re);
    expect(r.out).toMatch(/^Where the time went:$/m);
    expect(r.out).toMatch(
      /^The bridge was down for \d+\.\d s \(stop \d+\.\d s, backup \d+\.\d s \[copy 0\.1 s, check 0\.1 s, compress 0\.2 s\], switch \d+\.\d s, migrations \d+\.\d s, start \d+\.\d s\)\.$/m,
    );
    expect(r.out).toMatch(
      new RegExp(
        `Now running ${s.head().slice(0, 9)} \\(was ${old.slice(0, 9)}; built while the old version ran\\)\\.`,
      ),
    );
    expect(r.out).toMatch(
      new RegExp(`To go back: sudo .*/deploy\\.sh --previous .*switches back to ${old.slice(0, 9)}`),
    );
    // The order of the output follows the order of the work.
    const at = (t: string) => r.out.indexOf(t);
    expect(at('Building the server')).toBeLessThan(at('The release is ready. Stopping'));
    expect(at('Boot check')).toBeLessThan(at('The release is ready. Stopping'));
    expect(at('stub backup')).toBeLessThan(at('  switch:'));
    expect(at('  switch:')).toBeLessThan(at('stub migrate: applied'));
  });

  it('a failed build changes nothing: no stop, no switch, no release', () => {
    const s = (server = makeServer());
    const old = s.running();
    bump(s);
    s.npmFails('run --silent build:server');
    const r = deploy(s);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/DEPLOY FAILED \(during: building\)/);
    expect(r.err).toMatch(
      new RegExp(`Nothing was changed: the old version kept running \\(${old.slice(0, 9)}\\)`),
    );
    expect(s.systemctlLog()).toBe('');
    expect(s.running()).toBe(old);
    expect(releaseDirs(s)).toEqual([old]);
    expect(history(s)).toEqual([old]);
  });

  it('a failed install changes nothing either', () => {
    const s = (server = makeServer());
    const old = s.running();
    s.release({ 'package-lock.json': '{ "lockfileVersion": 3, "packages": { "": {} } }\n' });
    s.npmFails('ci --no-audit --no-fund');
    const r = deploy(s);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/DEPLOY FAILED \(during: installing dependencies\)/);
    expect(s.systemctlLog()).toBe('');
    expect(s.running()).toBe(old);
    expect(releaseDirs(s)).toEqual([old]);
  });

  it('runs npm ci only when package-lock.json changed since the last install, and says which', () => {
    const s = (server = makeServer());
    bump(s);
    expect(deploy(s).status).toBe(0); // the first deploy after the move installs once
    const first = s.running();

    // Same lock file: no npm ci; the packages are hard links to the running release's.
    const before = s.events().length;
    bump(s);
    const same = deploy(s);
    expect(same.status).toBe(0);
    const ev = s.events().slice(before);
    expect(ev.filter((e) => e.startsWith('npm ci'))).toEqual([]);
    expect(ev.filter((e) => e.startsWith('npm run'))).toEqual([
      'npm run --silent build:server',
      'npm run --silent build:ui',
    ]);
    expect(same.out).toMatch(
      /^ {2}install: \d+\.\d s \(reused: package-lock\.json and Node v24\.99\.0 unchanged since the last install\)$/m,
    );
    expect(same.out).toMatch(/the packages linked from the running release \(the same install\)/);
    const ino = (sha: string) => statSync(join(s.releases, sha, 'node_modules', 'pkg', 'lock-seen')).ino;
    expect(ino(s.running())).toBe(ino(first));

    // A changed lock file: npm ci, and the packages are copied from the build checkout.
    const mark = s.events().length;
    s.release({ 'package-lock.json': '{ "lockfileVersion": 3, "packages": { "": { "name": "x" } } }\n' });
    const changed = deploy(s);
    expect(changed.status).toBe(0);
    expect(s.events().slice(mark)).toContain('npm ci --no-audit --no-fund');
    expect(changed.out).toMatch(/^ {2}install: \d+\.\d s \(npm ci: package-lock\.json changed\)$/m);
    expect(changed.out).toMatch(/the packages copied from the build checkout/);
    expect(readFileSync(join(s.releases, s.running(), 'node_modules', 'pkg', 'lock-seen'), 'utf8')).toMatch(
      /"x"/,
    );
  });

  it('leaves out build output whose source is not in the commit', () => {
    const s = (server = makeServer());
    bump(s);
    // An output left in the build checkout by an older commit whose source has since been deleted.
    writeFileSync(join(s.build, 'dist', 'gone.js'), '// stale\n');
    const r = deploy(s);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/3 build files \(1 left out: no source in this commit/);
    expect(existsSync(join(s.releases, s.running(), 'dist', 'gone.js'))).toBe(false);
  });

  it('runs the permission checks on the new release before anything stops', () => {
    const s = (server = makeServer());
    const old = s.running();
    bump(s);
    s.worldWritableBuild();
    const r = deploy(s);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(
      /could write .*\/releases\/[0-9a-f]{40}\/ui\/dist\/index\.html \(in the new release\)\. Nothing was switched/,
    );
    expect(s.systemctlLog()).toBe('');
    expect(s.running()).toBe(old);
    // Built, but never started: the next deploy of the same commit runs the same checks on it and refuses again.
    const again = deploy(s);
    expect(again.status).toBe(1);
    expect(again.out).toMatch(/is already built .*; reusing it, after the same checks/);
    expect(again.err).toMatch(/could write .*\(in the new release\)/);
    expect(s.systemctlLog()).toBe('');
  });
});

describe("the release directories are root's (OPS4)", () => {
  it('deploy.sh refuses a releases/ that others could write, before anything is built or stopped', () => {
    const s = (server = makeServer());
    bump(s);
    chmodSync(s.releases, 0o775);
    const r = deploy(s);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(
      /releases is writable by its group or by others: only root may add, rename or remove a release/,
    );
    expect(s.events()).toEqual([]);
  });

  it('healthcheck.sh --permissions-only judges the app link and releases/ without waiting for the bridge', () => {
    const s = (server = makeServer());
    chmodSync(s.releases, 0o777);
    // (the releases in these fixtures carry a stub healthcheck.sh; the repository's is the one judged here)
    const real = spawnSync(join(repoDeployDir, 'healthcheck.sh'), ['--permissions-only'], {
      encoding: 'utf8',
      env: s.env,
      timeout: 30_000,
    });
    expect(real.status).not.toBe(0);
    expect(real.stdout).toMatch(
      /FAIL\s+the app link \(.*\/app\) and .*\/releases are root's, and neither user can change them/,
    );
    expect(real.stdout).toMatch(/Some permission checks FAILED\./);
    expect(real.stdout).not.toMatch(/healthz/);
  });
});

describe('deploy.sh --previous and the kept releases (OPS4)', () => {
  it('goes back by switching the link to the release that ran before, and forward again without rebuilding', () => {
    const s = (server = makeServer());
    writeFileSync(join(s.dir, 'data', 'bridge.db'), '');
    const a = s.running();
    bump(s);
    expect(deploy(s).status).toBe(0);
    const b = s.running();
    expect(b).not.toBe(a);

    let mark = s.events().length;
    const back = deploy(s, '--previous');
    expect(back.err).not.toMatch(/ERROR/);
    expect(back.status).toBe(0);
    expect(s.running()).toBe(a);
    expect(back.out).toMatch(
      new RegExp(`Release ${a.slice(0, 9)} is already built .*; reusing it, after the same checks`),
    );
    expect(back.out).toMatch(/stub backup/); // the backup before the switch still runs
    expect(back.out).toMatch(/stub migrate: applied/);
    expect(back.out).toMatch(new RegExp(`Now running ${a.slice(0, 9)} \\(was ${b.slice(0, 9)}; reused\\)`));
    expect(
      s
        .events()
        .slice(mark)
        .filter((e) => e.startsWith('npm ')),
    ).toEqual([]); // nothing built
    expect(s.events().slice(mark)).toEqual(['systemctl stop lk-bridge', 'systemctl start lk-bridge']);
    expect(history(s)).toEqual([a, b, a]);

    // Forward again: a plain deploy of origin/main reuses b.
    mark = s.events().length;
    const fwd = deploy(s);
    expect(fwd.status).toBe(0);
    expect(s.running()).toBe(b);
    expect(fwd.out).toMatch(/is already built .*; reusing it/);
    expect(
      s
        .events()
        .slice(mark)
        .filter((e) => e.startsWith('npm ')),
    ).toEqual([]);
  });

  it('--previous with no earlier release says so and changes nothing', () => {
    const s = (server = makeServer());
    const r = deploy(s, '--previous');
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/There is no earlier release to go back to/);
    expect(s.systemctlLog()).toBe('');
  });

  it('keeps the newest three releases', () => {
    const s = (server = makeServer());
    const seen = [s.running()];
    for (let i = 0; i < 3; i++) {
      bump(s);
      const r = deploy(s);
      expect(r.status, r.all).toBe(0);
      seen.push(s.running());
      if (i === 2) expect(r.out).toMatch(new RegExp(`Removed older releases: ${seen[0]!.slice(0, 9)} `));
    }
    expect(releaseDirs(s)).toEqual(seen.slice(1).sort());
    expect(s.running()).toBe(seen[3]);
  });
});

describe('migrate-to-releases.sh: the once-only move (OPS4)', () => {
  it('a deploy on the old layout installs the new scripts, then stops and says how to move', () => {
    const s = (server = makeServer({ move: false }));
    bump(s);
    const r = run(s, 'deploy.sh', ['--local-health']);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/still has the layout from before OPS4/);
    expect(r.err).toMatch(/migrate-to-releases\.sh --check/);
    expect(r.err).toMatch(/the service was not touched/);
    expect(s.systemctlLog()).toBe('');
    expect(lstatSync(s.app).isDirectory()).toBe(true);
  });

  it('--check changes nothing; the move makes the app a link to a release, keeps the checkout in build/, and a deploy follows', () => {
    const s = (server = makeServer({ move: false }));
    const sha0 = s.head();
    const appPrint = fingerprint(s.app);
    const check = run(s, 'migrate-to-releases.sh', ['--check']);
    expect(check.status, check.all).toBe(0);
    expect(check.out).toMatch(/would: stop the bridge, move .*\/app to .*\/releases\//);
    expect(check.out).toMatch(/Check finished: nothing was changed\./);
    expect(fingerprint(s.app)).toBe(appPrint);
    expect(existsSync(s.releases)).toBe(false);
    expect(s.systemctlLog()).toBe('');

    const move = run(s, 'migrate-to-releases.sh', ['--local-health']);
    expect(move.status, move.all).toBe(0);
    expect(move.out).toMatch(/MOVED TO RELEASE DIRECTORIES/);
    expect(lstatSync(s.app).isSymbolicLink()).toBe(true);
    expect(readlinkSync(s.app)).toBe(join(s.releases, sha0));
    expect(existsSync(join(s.releases, sha0, '.git'))).toBe(false);
    expect(existsSync(join(s.releases, sha0, 'dist', 'server.js'))).toBe(true);
    expect(existsSync(join(s.build, '.git'))).toBe(true);
    expect(existsSync(join(s.build, 'node_modules', '.lkb-deps'))).toBe(false);
    expect(history(s)).toEqual([sha0]);
    expect(s.systemctlLog()).toMatch(/stop lk-bridge\nstart lk-bridge\n$/);
    expect(statSync(s.releases).mode & 0o022).toBe(0);

    // Running it again only verifies.
    const again = run(s, 'migrate-to-releases.sh', ['--local-health']);
    expect(again.status).toBe(0);
    expect(again.out).toMatch(/Already moved/);

    bump(s);
    const r = deploy(s);
    expect(r.status, r.all).toBe(0);
    expect(r.out).toMatch(/install: \d+\.\d s \(npm ci: no record of the last install\)/);
    expect(s.running()).toBe(s.head());
  });

  it('stops before changing anything when the checkout is not clean', () => {
    const s = (server = makeServer({ move: false }));
    writeFileSync(join(s.app, 'stray.txt'), 'x\n');
    const r = run(s, 'migrate-to-releases.sh', []);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/STOPPED: The checkout has local changes or untracked files/);
    expect(lstatSync(s.app).isDirectory()).toBe(true);
    expect(existsSync(s.releases)).toBe(false);
    expect(s.systemctlLog()).toBe('');
  });

  it('refuses to run from a copy inside the checkout', () => {
    const s = (server = makeServer({ move: false }));
    const r = run(s, '../app/deploy/migrate-to-releases.sh', ['--check']);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/This copy is inside .*\/app/);
  });
});
