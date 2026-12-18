/**
 * Test helpers for images: the image fixtures, and a throwaway certificate for the local https hosts the image tests
 * serve (`storage.test`, `assets.test`). W7a.5 (ADR 0145): the LegendKeeper-era images world (the resources world,
 * the mock's upload and asset answers) went with the engine; test/images/wiki-world.ts is the world the kept tests use.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const fixture = (name: string): Buffer =>
  readFileSync(new URL(`../fixtures/images/${name}`, import.meta.url));

let certCache: { key: Buffer; cert: string } | null = null;

/** A throwaway certificate for `storage.test` and `assets.test` (also the assumptions dry run's upload host, LIM1). */
export function certificate(): { key: Buffer; cert: string } {
  if (certCache) return certCache;
  const dir = mkdtempSync(join(tmpdir(), 'lkb-img-cert-'));
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      join(dir, 'key.pem'),
      '-out',
      join(dir, 'cert.pem'),
      '-days',
      '1',
      '-subj',
      '/CN=storage.test',
      '-addext',
      'subjectAltName=DNS:storage.test,DNS:assets.test',
    ],
    { stdio: 'ignore' },
  );
  certCache = { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem'), 'utf8') };
  rmSync(dir, { recursive: true, force: true });
  return certCache;
}
