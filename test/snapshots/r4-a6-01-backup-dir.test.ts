/**
 * R4 A6-01: BACKUP_DIR, the directory of the database copies (deploy/backup.sh writes them, deploy/offsite.sh and the
 * Off-site copy page's database copies card read them; the Snapshots page's card until W7a.2), is a bootstrap setting: in the registry (so on the Settings page), in the
 * tools schema, in .env.example and deploy/env.template (test/unit/config-registry.test.ts and
 * deploy-env-template.test.ts check those), with today's default, backups/ next to the database. The bridge reads it
 * from its configuration, never straight from the process environment.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SNAPSHOT_SETTINGS, loadToolsConfig } from '../../src/config/tools.js';
import { registryEntry } from '../../src/config/registry.js';
import { PUBLIC_URL } from '../tools/helpers.js';
import { snapshotsWorld, type SnapshotsWorld } from './world.js';

vi.setConfig({ testTimeout: 120_000 });

let w: SnapshotsWorld | undefined;
const dirs: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await w?.close();
  w = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('BACKUP_DIR', () => {
  it('is a bootstrap setting of the server, read into the snapshot settings (unset: backups/ by the database)', () => {
    expect(registryEntry('BACKUP_DIR')).toMatchObject({
      scope: 'env',
      schemas: ['tools'],
      group: 'server',
      type: 'string',
      default: null,
      applies: 'bootstrap',
      editedOn: 'server',
      secret: false,
    });
    expect(registryEntry('BACKUP_DIR')?.bootstrapReason).toMatch(/backup\.sh/);
    expect(DEFAULT_SNAPSHOT_SETTINGS.backupDir).toBeNull();
    expect(loadToolsConfig({}).snapshots?.backupDir).toBeNull();
    expect(loadToolsConfig({ BACKUP_DIR: '/var/lib/lk-bridge/copies' }).snapshots?.backupDir).toBe(
      '/var/lib/lk-bridge/copies',
    );
  });

  it('the Off-site copy page lists the copies in the configured directory, not one the process environment names', async () => {
    const configured = mkdtempSync(join(tmpdir(), 'lkb-backups-'));
    const elsewhere = mkdtempSync(join(tmpdir(), 'lkb-env-backups-'));
    dirs.push(configured, elsewhere);
    writeFileSync(join(configured, 'nightly-20261126T023000Z.db.gz'), Buffer.alloc(120));
    writeFileSync(join(elsewhere, 'nightly-20261101T023000Z.db.gz'), Buffer.alloc(10));
    vi.stubEnv('BACKUP_DIR', elsewhere);
    w = await snapshotsWorld({ snapshots: { backupDir: configured } });
    const s = w.stack.services;
    const session = s.owner.createSession('127.0.0.1', 'vitest');
    const res = await fetch(`${w.stack.base}/api/admin/offsite/backups`, {
      headers: { cookie: `${s.owner.sessionCookie}=${session}`, origin: PUBLIC_URL },
    });
    expect(res.status).toBe(200);
    const b = (await res.json()) as { dir: string; files: { name: string; size: number }[] };
    expect(b.dir).toBe(configured);
    expect(b.files.map((f) => [f.name, f.size])).toEqual([['nightly-20261126T023000Z.db.gz', 120]]);
  });
});
