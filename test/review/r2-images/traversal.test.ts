/**
 * CR2 images, attacks C1 to C6 (path traversal in server staging): ids, names, hashes, `../`, absolute paths, NUL, very
 * long names, encoded separators and SQL in every place an outside value meets the image directory: the content store
 * (`ByteStore`, src/images/kept.ts), the binary endpoint's slots (src/images/slots.ts, src/images/http.ts), the MCP
 * tool's upload id, and image names.
 *
 * FB-072 (ADR 0149), W7a.2 (ADR 0145): the tool is `wiki_image` (its `import`'s `upload`, and names in the wiki's image
 * store); the LegendKeeper staging's `staged_id` and the dashboard's Staging routes went with upload_image.
 *
 * The safe behaviour: refused or not found; nothing read, written or removed outside the bridge's image directory.
 */
import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ByteStore } from '../../../src/images/kept.js';
import { codeOf as code, fixture, wikiUploadWorld, type WikiUploadWorld } from '../../images/wiki-world.js';

let w: WikiUploadWorld;
beforeAll(async () => {
  w = await wikiUploadWorld();
});
afterAll(async () => w.close());

const EVIL = [
  '../../../../etc/passwd',
  '..%2f..%2fetc%2fpasswd',
  '/etc/passwd',
  'img_../../../../etc/passwd',
  'upl_../../../../../../../tmp',
  `img_${'A'.repeat(5000)}`,
  'img_abc\u0000def',
  "img_x' OR '1'='1",
  '..\\..\\windows\\win.ini',
];

const call = (args: Record<string, unknown>) => w.call(args);

/** Every file under the image directory, relative to it. */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    let names: string[];
    try {
      names = readdirSync(d);
    } catch {
      return;
    }
    for (const n of names) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p));
    }
  };
  walk(dir);
  return out;
}

describe('C1: the content store takes nothing but a SHA-256', () => {
  it('has / get / remove refuse traversal, absolute paths, NUL and long names', async () => {
    const dir = join(w.dataDir, 'c1-store');
    const store = new ByteStore(dir);
    // A file outside the store that a traversal would reach.
    mkdirSync(join(w.dataDir, 'outside'), { recursive: true });
    writeFileSync(join(w.dataDir, 'outside', 'victim'), 'victim');
    for (const bad of [
      ...EVIL,
      '../outside/victim',
      `${'a'.repeat(64)}/../../outside/victim`,
      'A'.repeat(64),
    ]) {
      expect(await store.has(bad), bad).toBe(false);
      expect(await store.get(bad), bad).toBeNull();
      await expect(store.remove(bad), bad).rejects.toThrow(/not a SHA-256/);
    }
    expect(readdirSync(join(w.dataDir, 'outside'))).toEqual(['victim']);
  });
});

describe('C2: the MCP tool’s upload id', () => {
  it.each(EVIL)('%s is unknown, never a path', async (bad) => {
    const u = await call({ import: { images: [{ upload: bad.slice(0, 64) }] } });
    expect(u.isError, u.text).toBe(true);
    expect(code(u) ?? 'INVALID_ARGUMENTS', u.text).toMatch(/^UPLOAD_ID_UNKNOWN$|^INVALID_ARGUMENTS$/);
  });
});

describe('C3: the binary endpoint', () => {
  it.each(EVIL)('POST /uploads/%s gets the one generic refusal', async (bad) => {
    const res = await fetch(`${w.stack.base}/uploads/${encodeURIComponent(bad)}`, {
      method: 'POST',
      headers: { authorization: `Upload ${'A'.repeat(43)}`, 'content-type': 'application/octet-stream' },
      body: new Uint8Array(fixture('alpha.png')),
    });
    expect([403, 404, 414]).toContain(res.status);
    expect(await res.text()).not.toContain('root:');
  });
});

describe('C5: names never become paths', () => {
  it('an image named with ../, an absolute path, NUL and 200 characters is stored under its hash only', async () => {
    const before = new Set([...filesUnder(w.dataDir), ...filesUnder(w.x.dir).map((f) => `wiki/${f}`)]);
    const names = [
      '../../../../tmp/pwned.png',
      '/etc/cron.d/pwned',
      'nul\u0000byte',
      `${'n'.repeat(199)}`,
      '..',
    ];
    for (const [i, name] of names.entries()) {
      // A new picture each time, so each is stored (the wiki keeps one file per picture).
      const img = await sharp({
        create: { width: 4, height: 4, channels: 3, background: { r: 10 * i, g: 200, b: 30 } },
      })
        .png()
        .toBuffer();
      const r = await call({ import: { images: [{ base64: img.toString('base64'), name }] } });
      expect(r.isError, r.text).toBe(false);
    }
    const added = [...filesUnder(w.dataDir), ...filesUnder(w.x.dir).map((f) => `wiki/${f}`)].filter(
      (f) => !before.has(f),
    );
    expect(added.length).toBeGreaterThanOrEqual(names.length);
    for (const f of added)
      expect(f, f).toMatch(/^wiki\/(thumbs\/\d+\/)?[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{64}\.webp$/);
  });
});
