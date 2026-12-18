/**
 * W7a.3 (ADR 0145): `npm run wiki:images`, the image completeness report the off-site restore rehearsal runs on a
 * restored copy, on a command of its own now that the importer (whose command it was) has gone. On the frozen image
 * world, written to a file with its images: clean (exit 0); a file gone, not clean (exit 1), naming it; a file holding
 * no wiki asks for --wiki-slug (exit 2). Fixtures only.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { main } from '../../src/wiki/images/cli.js';
import { relativePathOf } from '../../src/wiki/images/store.js';
import { WikiService } from '../../src/wiki/service.js';
import { frozenWiki } from './frozen/worlds.js';

const dir = mkdtempSync(join(tmpdir(), 'wiki-images-cli-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let out: string[];
let err: string[];
beforeEach(() => {
  out = [];
  err = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((s) => (out.push(String(s)), true));
  vi.spyOn(process.stderr, 'write').mockImplementation((s) => (err.push(String(s)), true));
});
afterEach(() => vi.restoreAllMocks());

it('reports a restored copy clean, then names a file that has gone', () => {
  const wiki = join(dir, 'copy', 'wiki.db');
  const images = join(dir, 'copy', 'wiki-images');
  const svc = frozenWiki('images', { path: wiki, imageDir: images });
  const files = svc.db
    .prepare<[], { sha256: string }>('SELECT sha256 FROM image_files ORDER BY sha256')
    .all();
  svc.close();
  expect(files.length).toBeGreaterThan(0);

  expect(main(['--wiki', wiki, '--json'])).toBe(0);
  expect(JSON.parse(out.join('')) as { clean: boolean }).toMatchObject({ clean: true });

  rmSync(join(images, relativePathOf(files[0]!.sha256)));
  out = [];
  const report = join(dir, 'report.json');
  expect(main(['--wiki', wiki, '--images', images, '--report', report])).toBe(1);
  expect(out.join('')).toContain(files[0]!.sha256.slice(0, 12));
});

it('asks for --wiki-slug when the file holds no wiki, and for --wiki when none is named', () => {
  const empty = join(dir, 'empty', 'wiki.db');
  WikiService.open(empty).close();
  expect(main(['--wiki', empty])).toBe(2);
  expect(err.join('')).toContain('This file holds no wiki: name one with --wiki-slug.');
  expect(main([])).toBe(2);
  expect(err.join('')).toContain('Name the wiki file: --wiki /path/to/wiki.db');
});
