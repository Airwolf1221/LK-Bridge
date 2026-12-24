/**
 * DASH-5 (the December dashboard audit, agreed by the owner on 24 December 2026): "Empty the bin" deletes only the
 * images it listed, and "Take all of these out" restores exactly the images just put in the bin together. Through the
 * admin routes, on the imported fixture world with its image directory. Fixtures only: nothing live is touched.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { binImages, binView, takeOutOfBin, type BinRow } from '../../src/wiki/images/bin.js';
import { relativePathOf } from '../../src/wiki/images/store.js';
import { startAdminStack } from '../admin/helpers.js';
import { imageWorld, type ImageWorld } from './w5a-world.js';

const OWNER = { author: 'owner', agent: false } as const;

async function world() {
  const x = await imageWorld();
  const stack = await startAdminStack({
    env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary', WIKI_IMAGE_DIR: x.dir },
  });
  x.svc.db.prepare('UPDATE wikis SET slug = ?').run(stack.runtime.projects.agentDefault().name);
  stack.runtime.wiki.attach(x.svc);
  const slug = stack.runtime.projects.agentDefault().name;
  const close = async () => {
    stack.runtime.wiki.attach(null);
    x.close();
    await stack.close();
  };
  return { x, stack, slug, close };
}

const rowOf = (x: ImageWorld, image: string) =>
  x.svc.db
    .prepare<[number], BinRow>('SELECT * FROM image_bin WHERE image_id = ? ORDER BY id DESC LIMIT 1')
    .get(x.svc.store.entity(image).id)!;
const fileOf = (x: ImageWorld, image: string) =>
  join(
    x.dir,
    relativePathOf(
      x.svc.db
        .prepare<[number], { file_sha256: string }>('SELECT file_sha256 FROM images WHERE entity_id = ?')
        .get(x.svc.store.entity(image).id)!.file_sha256,
    ),
  );

describe('DASH-5: Empty the bin and Take all of these out', () => {
  it('DASH-5 emptying the bin deletes only the images listed', async () => {
    const { x, stack, slug, close } = await world();
    try {
      const [listed, takenOut, since1, since2] = ['as_art1', 'as_lib1', 'as_art2', 'as_couple'].map((a) =>
        x.imageOf(a),
      ) as [string, string, string, string];
      // The files, found now: an image deleted for good has no images row to find its file by.
      const file = new Map([listed, takenOut, since1, since2].map((i) => [i, fileOf(x, i)]));
      expect(new Set(file.values()).size).toBe(4);
      for (const f of file.values()) expect(existsSync(f)).toBe(true);
      // What the Bin view lists when the owner presses "Empty the bin": two images.
      binImages(x.svc, slug, [listed], OWNER);
      binImages(x.svc, slug, [takenOut], OWNER);
      const shown = binView(x.svc, slug).waiting.map((b) => b.bin);
      expect(shown).toHaveLength(2);
      // Before they confirm: two more put in the bin, and one of the two listed taken out again.
      binImages(x.svc, slug, [since1, since2], OWNER);
      takeOutOfBin(x.svc, slug, rowOf(x, takenOut).uid, 'owner');

      const r = await stack.post('/api/admin/wiki/gallery/bin/empty', { bins: shown, confirm: true });
      expect(r.status, r.text).toBe(200);
      expect(r.json).toEqual({
        deleted: 1,
        returned: 0,
        failed: 0,
        passedOver: [
          { bin: rowOf(x, takenOut).uid, name: x.svc.store.entity(takenOut).display_name, why: 'taken out' },
        ],
        addedSince: 2,
      });
      // Only the one listed and still waiting went, row and file.
      expect(rowOf(x, listed).state).toBe('deleted');
      expect(existsSync(file.get(listed)!)).toBe(false);
      // The two put in the bin since stay there, with their files.
      for (const i of [since1, since2]) {
        expect(rowOf(x, i).state).toBe('waiting');
        expect(rowOf(x, i).due_at).toBeGreaterThan(x.svc.store.now());
        expect(existsSync(file.get(i)!)).toBe(true);
      }
      // The one taken out meanwhile is back, with its file.
      expect(rowOf(x, takenOut).state).toBe('restored');
      expect(x.svc.store.entity(takenOut).deleted).toBe(0);
      expect(existsSync(file.get(takenOut)!)).toBe(true);
    } finally {
      await close();
    }
  });

  it('DASH-5 emptying the bin sends the images listed: the form with nothing listed is refused', async () => {
    const { x, stack, slug, close } = await world();
    try {
      binImages(x.svc, slug, [x.imageOf('as_art1')], OWNER);
      const r = await stack.post('/api/admin/wiki/gallery/bin/empty', { confirm: true });
      expect(r.status, r.text).toBe(400);
      expect(rowOf(x, x.imageOf('as_art1')).state).toBe('waiting');
      expect(existsSync(fileOf(x, x.imageOf('as_art1')))).toBe(true);
    } finally {
      await close();
    }
  });

  it('DASH-5 taking all of them out restores every image just binned', async () => {
    const { x, stack, slug, close } = await world();
    try {
      const other = x.imageOf('as_art2');
      binImages(x.svc, slug, [other], OWNER);
      const several = ['as_art1', 'as_lib1', 'as_couple'].map((a) => x.imageOf(a));
      const b = await stack.post('/api/admin/wiki/gallery/bin', { images: several });
      expect(b.status, b.text).toBe(200);
      const put = b.json as { images: { bin: string }[]; revisions: string[] };
      // One revision for each image: the reason the message no longer promises one Revert.
      expect(put.revisions).toHaveLength(3);
      for (const i of several) expect(x.svc.store.entity(i).deleted).toBe(1);

      const r = await stack.post('/api/admin/wiki/gallery/bin/restore', {
        bins: put.images.map((i) => i.bin),
      });
      expect(r.status, r.text).toBe(200);
      const out = r.json as { revisions: string[]; passedOver: unknown[] };
      expect(out.revisions).toHaveLength(3);
      expect(out.passedOver).toEqual([]);
      for (const i of several) {
        expect(x.svc.store.entity(i).deleted).toBe(0);
        expect(rowOf(x, i).state).toBe('restored');
      }
      // And no others: the one binned before stays in the bin.
      expect(x.svc.store.entity(other).deleted).toBe(1);
      expect(rowOf(x, other).state).toBe('waiting');
      // Asked again, each is passed over (out of the bin already), and nothing changes.
      const again = await stack.post('/api/admin/wiki/gallery/bin/restore', {
        bins: put.images.map((i) => i.bin),
      });
      expect(again.status, again.text).toBe(200);
      expect((again.json as { passedOver: { why: string }[] }).passedOver.map((p) => p.why)).toEqual([
        'taken out',
        'taken out',
        'taken out',
      ]);
      expect(rowOf(x, other).state).toBe('waiting');
    } finally {
      await close();
    }
  });
});
