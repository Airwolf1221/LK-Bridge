/**
 * v3 F7c (ADR 0075, Z2): safe unpacking, against the mock world (nothing live). FB-072 (ADR 0149): a ZIP comes in through
 * `wiki_image`'s `file` (ChatGPT's attachment) and is read with the same reader, src/images/archive-zip.ts. A mixed zip
 * gives the right outcome for every entry; ratio bombs (one entry, and the whole archive); the entry and size caps;
 * traversal names never written anywhere; a ZIP64 archive; an unreadable zip; an entry whose declared size lies; a slot
 * prepared for a zip takes only a zip.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listArchive } from '../../src/images/archive-zip.js';
import { auth, codeOf, wikiUploadWorld, type WikiUploadWorld } from '../images/wiki-world.js';
import { tinyImage, zip } from './zip.js';

let w: WikiUploadWorld | undefined;
afterEach(async () => {
  await w?.close();
  w = undefined;
});

interface Skipped {
  file: string;
  reason: string;
  code?: string;
}
interface Imported {
  name: string;
  folder?: string | null;
  new: boolean;
}

/** Imports `bytes` as a ChatGPT file named art.zip. */
async function importZip(bytes: Buffer, o: Parameters<typeof wikiUploadWorld>[0] = {}) {
  w ??= await wikiUploadWorld(o);
  const name = randomUUID();
  w.files.set(name, { status: 200, type: 'application/zip', body: bytes });
  return w.call({ file: { download_url: w.fileUrl(name), file_id: `file-${name}`, file_name: 'art.zip' } });
}
const skippedOf = (r: { body: Record<string, unknown> }, entry: string): Skipped | undefined =>
  (r.body.skipped as Skipped[] | undefined)?.find((s) => s.file === `art.zip › ${entry}`);
const imported = (r: { body: Record<string, unknown> }) =>
  ((r.body.images as Imported[] | undefined) ?? []).map((i) => [i.name, i.folder ?? null]);

describe('Z2: one outcome per entry', () => {
  it('a mixed zip: images, a text file, __MACOSX, a nested zip, an encrypted entry and a duplicate', async () => {
    const a = await tinyImage('png');
    const b = await tinyImage('jpeg');
    const nested = zip([{ name: 'inner.png', data: await tinyImage('png') }]);
    const r = await importZip(
      zip([
        { name: 'Outfit/' },
        { name: 'a.png', data: a, method: 'deflate' },
        { name: 'Outfit/b.jpg', data: b },
        { name: 'notes.txt', data: Buffer.from('not an image at all, whatever the name says') },
        { name: 'looks-like.png', data: Buffer.from('plain text with a .png name') },
        { name: '__MACOSX/._a.png', data: Buffer.from('resource fork') },
        { name: '.DS_Store', data: Buffer.from('finder') },
        { name: 'inner.zip', data: nested },
        { name: 'secret.png', data: a, encrypted: true },
        { name: 'Outfit/a copy.png', data: a },
      ]),
    );
    expect(r.isError, r.text).toBe(false);
    expect(imported(r).sort()).toEqual([
      ['A', null],
      ['B', 'Outfit'],
    ]);
    expect(skippedOf(r, 'notes.txt')?.code).toBe('NOT_AN_IMAGE');
    expect(skippedOf(r, 'looks-like.png')?.code).toBe('NOT_AN_IMAGE');
    expect(skippedOf(r, 'inner.zip')?.code).toBe('NESTED_ARCHIVE');
    expect(skippedOf(r, 'secret.png')?.code).toBe('ENCRYPTED');
    // The copy is the same picture: imported once.
    expect(r.body.duplicates).toEqual([{ file: 'art.zip › Outfit/a copy.png', sameAs: 'art.zip › a.png' }]);
    // Mac and Finder clutter is passed over in silence.
    expect(JSON.stringify(r.body)).not.toContain('__MACOSX');
    expect(JSON.stringify(r.body)).not.toContain('.DS_Store');
  });

  it('a ratio bomb: an entry over 100:1 is refused; a whole archive over 100:1 is refused whole', async () => {
    const one = await importZip(
      zip([
        { name: 'fine.png', data: await tinyImage('png') },
        { name: 'bomb.png', data: Buffer.alloc(300_000), method: 'deflate' },
        // padding, stored, so the whole archive stays under 100:1
        { name: 'pad.png', data: await tinyImage('png') },
        ...Array.from({ length: 40 }, (_, i) => ({ name: `big${i}.bin`, data: Buffer.alloc(200, i) })),
      ]),
    );
    expect(one.isError, one.text).toBe(false);
    expect(skippedOf(one, 'bomb.png')?.code).toBe('ARCHIVE_BOMB');
    expect(imported(one).map(([n]) => n)).toContain('Fine');
    const before = w!.images();
    const whole = await importZip(
      zip([{ name: 'zeros.png', data: Buffer.alloc(5_000_000), method: 'deflate' }]),
    );
    expect(codeOf(whole)).toBe('ARCHIVE_BOMB');
    expect(w!.images()).toBe(before);
  });

  it('the entry cap refuses the archive whole', async () => {
    const r = await importZip(
      zip(
        await Promise.all(
          [1, 2, 3, 4].map(async (i) => ({ name: `${i}.png`, data: await tinyImage('png') })),
        ),
      ),
      { images: { archiveMaxEntries: 3 } },
    );
    expect(codeOf(r)).toBe('ARCHIVE_TOO_MANY_ENTRIES');
  });

  it('the size cap refuses the archive whole', async () => {
    // The file itself stays under the cap (it compresses); what it would unpack to does not.
    const r = await importZip(zip([{ name: 'x.png', data: Buffer.alloc(1_100_000, 7), method: 'deflate' }]), {
      images: { archiveMaxUncompressedBytes: 1_048_576 },
    });
    expect(codeOf(r)).toMatch(/^ARCHIVE_TOO_LARGE$|^ARCHIVE_BOMB$/);
  });

  it('traversal and absolute names are refused, and nothing is ever written under a name from the zip', async () => {
    const r = await importZip(
      zip([
        { name: '../x.png', data: await tinyImage('png') },
        { name: 'a/../../y.png', data: await tinyImage('png') },
        { name: '/etc/z.png', data: await tinyImage('png') },
        { name: 'ok.png', data: await tinyImage('png') },
      ]),
    );
    expect(r.isError, r.text).toBe(false);
    for (const p of ['../x.png', 'a/../../y.png', '/etc/z.png'])
      expect(skippedOf(r, p)?.code, p).toBe('UNSAFE_PATH');
    expect(imported(r)).toEqual([['Ok', null]]);
    // Nothing named from the zip exists anywhere: not beside the wiki's image directory, not inside it, nor in the
    // image pipeline's directory. The parent is only listed, never walked: it may be the system's temporary directory,
    // which holds other processes' folders this one cannot read (CI's `snap-private-tmp`).
    const names = (d: string): string[] =>
      existsSync(d)
        ? readdirSync(d, { withFileTypes: true }).flatMap((e) =>
            e.isDirectory() ? names(join(d, e.name)) : [e.name],
          )
        : [];
    const beside = readdirSync(dirname(w!.x.dir));
    const all = [...beside, ...names(w!.x.dir), ...names(w!.dataDir)];
    expect(all.filter((n) => /x\.png|y\.png|z\.png|ok\.png/.test(n))).toEqual([]);
  });

  it('a ZIP64 archive is read', async () => {
    const r = await importZip(
      zip(
        [
          { name: 'z64/one.png', data: await tinyImage('png') },
          { name: 'z64/two.webp', data: await tinyImage('webp'), method: 'deflate' },
        ],
        { zip64: true },
      ),
    );
    expect(r.isError, r.text).toBe(false);
    expect(imported(r).sort()).toEqual([
      ['One', 'z64'],
      ['Two', 'z64'],
    ]);
  });

  it('an unreadable zip is one clear error, and nothing is kept', async () => {
    const r = await importZip(Buffer.from('PK\u0003\u0004 this is no zip at all, only its first bytes'));
    expect(r.isError).toBe(true);
    expect(codeOf(r)).toBe('ARCHIVE_UNREADABLE');
    // The downloaded file is removed as its batch ends, a moment after the answer.
    const uploads = join(dirname(w!.x.dir), 'wiki-art-uploads');
    const left = () => (existsSync(uploads) ? readdirSync(uploads) : []);
    for (let i = 0; i < 100 && left().length; i++) await new Promise((res) => setTimeout(res, 20));
    expect(left()).toEqual([]);
  });

  it('an entry whose declared size lies is refused on its own (the rest are imported)', async () => {
    const img = await tinyImage('png');
    const r = await importZip(
      zip([
        { name: 'liar.png', data: img, declaredSize: img.length + 5 },
        { name: 'honest.png', data: await tinyImage('png') },
      ]),
    );
    expect(r.isError, r.text).toBe(false);
    expect(skippedOf(r, 'liar.png')?.code).toBe('ENTRY_UNREADABLE');
    expect(imported(r)).toEqual([['Honest', null]]);
  });
});

describe('the reader itself', () => {
  it('listArchive streams one entry at a time from disk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lkb-zip-'));
    try {
      const file = join(dir, 'a.zip');
      const bytes = zip([{ name: 'a.png', data: await tinyImage('png') }]);
      writeFileSync(file, bytes);
      const l = await listArchive(file, bytes.length, {
        maxEntries: 10,
        maxUncompressedBytes: 10_000_000,
        maxEntryBytes: 10_000_000,
        maxPixels: 1_000_000,
        maxFrames: 10,
      });
      expect(l.entries).toHaveLength(1);
      expect(l.entries[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a slot prepared for a zip', () => {
  it('takes only a zip (the endpoint checks the first bytes against the type prepared)', async () => {
    w = await wikiUploadWorld();
    const png = await tinyImage('png');
    const p = await w.prepare(png, { type: 'application/zip', name: 'art.zip' });
    expect(p.r.isError, p.r.text).toBe(false);
    const r = await w.post(`/uploads/${p.upload}`, { body: png, headers: auth(p.capability) });
    expect(r.status).toBe(422);
    expect(r.body.error).toBe('type_mismatch');
  });
});
