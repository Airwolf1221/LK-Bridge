/**
 * W5a's imported fixture world with images: the fixture's tree with Mehrana's core image, a Character Art page of two
 * images (period 4A 300), relationship art depicting Mehrana and Tarek, and one library asset; imported as the live
 * wiki was (frozen in W7a.1, ADR 0145: test/fixtures/wiki-worlds/images), then given the image type as it stood before
 * W5a (its outfit text), so a pass of W5a runs on the data the live wiki holds. Fixtures only: nothing live is touched.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { WikiService } from '../../src/wiki/service.js';
import { frozenWiki } from './frozen/worlds.js';

export const WIKI = 'arkona';

/** The image type as W2b defined it (before W5a: outfit was text, authority not single). */
export const IMAGE_BEFORE_W5A = {
  label: 'Image',
  fields: [
    { key: 'depicts', label: 'Depicts', value: 'entity' },
    {
      key: 'authority',
      label: 'Authority',
      value: 'enum',
      values: ['approved_reference', 'alternative', 'mood', 'retired', 'unreviewed'],
    },
    { key: 'outfit', label: 'Outfit', value: 'text' },
    { key: 'period', label: 'Period or form', value: 'text' },
  ],
};

export const png = (r: number, g: number, b: number, width = 8, height = 6) =>
  sharp({ create: { width, height, channels: 3, background: { r, g, b } } })
    .png()
    .toBuffer();

export interface ImageWorld {
  readonly svc: WikiService;
  readonly dir: string;
  /** The image entity's uid for a LegendKeeper asset id. */
  imageOf(assetId: string): string;
  /** An entity's uid by its name. */
  uidOf(name: string): string;
  close(): void;
}

/**
 * The image world: the frozen `images` world (W7a.1, ADR 0145) with its image files in a new directory, then given
 * the image type as it stood before W5a.
 */
export function imageWorld(): Promise<ImageWorld> {
  const dir = mkdtempSync(join(tmpdir(), 'lkb-w5a-'));
  const svc = frozenWiki('images', { imageDir: dir });
  // As the live wiki stood before W5a: the image type's outfit was text.
  const w = svc.wiki(WIKI).id;
  svc.store.defineType(w, 'image', IMAGE_BEFORE_W5A, true);
  svc.db.prepare("DELETE FROM types WHERE wiki_id = ? AND key = 'outfit'").run(w);
  return Promise.resolve({
    svc,
    dir,
    imageOf: (assetId) => {
      const row = svc.db
        .prepare<[string], { uid: string }>(
          'SELECT e.uid FROM image_lk k JOIN entities e ON e.id = k.entity_id WHERE k.lk_ref = ?',
        )
        .get(`asset:${assetId}`);
      if (!row) throw new Error(`no image for ${assetId}`);
      return row.uid;
    },
    uidOf: (name) => svc.entity(WIKI, name).uid,
    close: () => {
      svc.close();
      rmSync(dir, { recursive: true, force: true });
    },
  });
}
