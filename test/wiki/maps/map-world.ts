/**
 * W5c.1 (ADR 0142): the import's fixture world with maps, frozen in W7a.1 (ADR 0145: test/fixtures/wiki-worlds/maps;
 * the importer and the map import that made it went in W7a.3). The fixture's tree, plus a continent (Ranalore), a
 * settlement (Tidegate) and Ranalore's map page, whose tabs are the cases the map import met:
 *
 * - `Geography` (base image A, 1000×500): a pin linked by its `uri`, a pin linked by its exact name, an unnamed-entity
 *   label (unlinked), a region and a path; a hidden folder holding a pin.
 * - `Political - 4A 300` (the same image): the Kingdom of Ashar's region (linked by name, a polity) and a claim.
 * - `Political - 4A 400` (image B, 2000×1000: the same area): a painted political image; its region scaled to A.
 * - `Political - The Long Night` (the same image, no date the calendar reads): a question for the owner.
 * - `Tidegate` (image C, 600×600: another area): a map of its own, of Tidegate.
 *
 * With `themes` (W5c.2, ADR 0143), thematic tabs on image A as the owner's Source Formatting guide names them: one theme
 * dated twice (`Civilisation Band - 4A 250`, `Civilisation Band 4A 350`, a date at the end), another dated once
 * (`Trade Routes: 4A 320`), and two left undated (`Trade Routes 2`, a bare number; `Harvests - The Long Night`, no date
 * the calendar reads).
 *
 * LegendKeeper's frame for every image: bounds [[0, 0], [50, 100]] (south, west; north, east), so `[lat, lng]` (25, 50)
 * is the image's centre.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WikiService } from '../../../src/wiki/service.js';
import { frozenWiki, worldFor } from '../frozen/worlds.js';

export const WIKI = 'arkona';

/** W7a.1 (ADR 0145): a map world opened from its frozen file, its maps already imported. */
export interface FrozenMapWorld {
  readonly svc: WikiService;
  /** The wiki's image directory, holding the world's images. */
  readonly dir: string;
}

/**
 * The map world as the tests used it (the fixture imported with its images, then its maps imported from the
 * snapshot), from the frozen `maps` world (or `maps-test`, as the admin stack's project `test`), its image files written
 * to `dir` (a new directory by default).
 */
export function mapWorld(o: { dir?: string; wiki?: string } = {}): FrozenMapWorld {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), 'lkb-wiki-maps-'));
  const svc = frozenWiki(worldFor('maps', o.wiki ?? WIKI), { imageDir: dir });
  return { svc, dir };
}
