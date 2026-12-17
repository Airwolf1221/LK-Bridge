/**
 * W5c.1 (ADR 0142): the import's fixture world with maps. The fixture's tree, plus a continent (Ranalore), a settlement
 * (Tidegate) and Ranalore's map page, whose tabs are the cases the map import meets:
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
import sharp from 'sharp';
import { runImport } from '../../../src/wiki/import/importer.js';
import type { ImportReport } from '../../../src/wiki/import/report.js';
import { BridgeReader } from '../../../src/wiki/import/source.js';
import { WikiService } from '../../../src/wiki/service.js';
import { frozenWiki, worldFor } from '../frozen/worlds.js';
import { buildFixture, entryOf, pageSpecs, type Built, type PageSpec } from '../import/fixture.js';

export const WIKI = 'arkona';
export const BOUNDS: [[number, number], [number, number]] = [
  [0, 0],
  [50, 100],
];

const t = (text: string) => ({ text });
const row = (id: string, key: string, ...content: unknown[]) => ({ id, rank: id, key, content });
const m = (resourceId: string, text?: string) => ({ mention: { resourceId, ...(text ? { text } : {}) } });

export const png = (width: number, height: number, r: number) =>
  sharp({ create: { width, height, channels: 3, background: { r, g: 60, b: 90 } } })
    .png()
    .toBuffer();

export interface MapBytes {
  a: Buffer;
  b: Buffer;
  c: Buffer;
}

const image = (url: string, assetId: string, width: number, height: number) => ({
  url,
  assetId,
  width,
  height,
  bounds: BOUNDS,
});

/** The map page's tabs (LegendKeeper's features, in `[lat, lng]`). */
export function mapTabs(o: { themes?: boolean } = {}): NonNullable<PageSpec['docs']> {
  const A = image('https://assets.example/ranalore-a.png', 'as_ranalore_a', 1000, 500);
  const themed = (id: string, name: string, rank: string, feature: Record<string, unknown>) => ({
    id,
    name,
    type: 'map' as const,
    rank,
    mapImage: A,
    features: [feature],
  });
  const themes = !o.themes
    ? []
    : [
        themed('d-civ250', 'Civilisation Band - 4A 250', 'g', {
          id: 'f-band250',
          type: 'region',
          name: 'Coastal band',
          polygon: [
            [0, 0],
            [0, 30],
            [20, 30],
            [20, 0],
          ],
        }),
        themed('d-civ350', 'Civilisation Band 4A 350', 'h', {
          id: 'f-band350',
          type: 'region',
          name: 'Coastal band',
          polygon: [
            [0, 0],
            [0, 60],
            [30, 60],
            [30, 0],
          ],
        }),
        themed('d-trade320', 'Trade Routes: 4A 320', 'i', {
          id: 'f-salt',
          type: 'path',
          name: 'Salt road',
          polyline: [
            [10, 10],
            [40, 90],
          ],
        }),
        themed('d-trade2', 'Trade Routes 2', 'j', {
          id: 'f-oldroad',
          type: 'path',
          name: 'Old road',
          polyline: [
            [5, 5],
            [45, 95],
          ],
        }),
        themed('d-harvest', 'Harvests - The Long Night', 'k', {
          id: 'f-granary',
          type: 'pin',
          name: 'Granary',
          pos: [30, 30],
        }),
      ];
  return [
    {
      id: 'd-rmain',
      name: 'Main',
      blocks: [{ id: 'rm1', kind: 'paragraph', content: [t('The map of Ranalore.')] }],
    },
    {
      id: 'd-geo',
      name: 'Geography',
      type: 'map',
      rank: 'b',
      mapImage: A,
      features: [
        {
          id: 'f-tide',
          type: 'pin',
          name: 'Port',
          pos: [25, 50],
          uri: 'lk://resources/tidegate',
          rank: 'a',
          iconShape: 'pin',
          iconColor: '#aa3300',
        },
        {
          id: 'f-tide2',
          type: 'pin',
          name: 'Tidegate',
          pos: [10, 20],
          rank: 'b',
          iconGlyph: 'fas fa-anchor',
        },
        { id: 'f-mount', type: 'label', name: 'Mount Hollow', pos: [40, 80], rank: 'c', labelSize: 'lg' },
        {
          id: 'f-basin',
          type: 'region',
          name: 'Ranalore Basin',
          polygon: [
            [0, 0],
            [0, 50],
            [25, 50],
            [25, 0],
          ],
          rank: 'd',
          color: '#336699',
          fillOpacity: 0.3,
        },
        {
          id: 'f-river',
          type: 'path',
          name: 'River Ash',
          polyline: [
            [50, 0],
            [0, 100],
          ],
          rank: 'e',
          strokeWidth: 3,
        },
        { id: 'f-folder', type: 'folder', name: 'Secrets', isHidden: true, rank: 'f' },
        { id: 'f-secret', type: 'pin', name: 'Hidden Cove', pos: [5, 95], parentId: 'f-folder', rank: 'g' },
        { id: 'f-nopos', type: 'pin', name: 'Nowhere', rank: 'h' },
      ],
    },
    {
      id: 'd-p300',
      name: 'Political - 4A 300',
      type: 'map',
      rank: 'c',
      mapImage: A,
      features: [
        {
          id: 'f-ashar300',
          type: 'region',
          name: 'Kingdom of Ashar',
          polygons: [
            [
              [0, 0],
              [0, 60],
              [50, 60],
              [50, 0],
            ],
          ],
        },
        {
          id: 'f-claim',
          type: 'region',
          name: 'Ashari claims',
          polygon: [
            [0, 60],
            [0, 100],
            [50, 100],
            [50, 60],
          ],
          fillStyle: 'striped',
        },
      ],
    },
    {
      id: 'd-p400',
      name: 'Political - 4A 400',
      type: 'map',
      rank: 'd',
      mapImage: image('https://assets.example/ranalore-b.png', 'as_ranalore_b', 2000, 1000),
      features: [
        {
          id: 'f-ashar400',
          type: 'region',
          name: 'Kingdom of Ashar',
          polygon: [
            [0, 0],
            [0, 80],
            [50, 80],
            [50, 0],
          ],
        },
      ],
    },
    {
      id: 'd-pnight',
      name: 'Political - The Long Night',
      type: 'map',
      rank: 'e',
      mapImage: A,
      features: [
        {
          id: 'f-dark',
          type: 'region',
          name: 'The Dark',
          polygon: [
            [10, 10],
            [10, 20],
            [20, 20],
          ],
        },
      ],
    },
    {
      id: 'd-tide',
      name: 'Tidegate',
      type: 'map',
      rank: 'f',
      mapImage: image('https://assets.example/tidegate-c.png', 'as_tidegate_c', 600, 600),
      features: [{ id: 'f-harbour', type: 'pin', name: 'Harbour', pos: [25, 50] }],
    },
    ...themes,
  ];
}

/** The fixture's tree with Ranalore, Tidegate and Ranalore's map page. */
export function mapSpecs(b: MapBytes, o: { themes?: boolean } = {}): PageSpec[] {
  const specs = pageSpecs();
  specs.push(
    { id: 'places', parentId: 'root', name: '[INDEX] Places' },
    // As in Arkona: the area's map page sits in the area's own index, after its Continent Reference.
    { id: 'ranalore-index', parentId: 'places', name: '[INDEX] Ranalore' },
    {
      id: 'ranalore',
      parentId: 'ranalore-index',
      name: '[BSRC] Ranalore - Continent Reference',
      rows: [row('a', 'Reference Type', t('Continent Reference')), row('b', 'Subject', t('Ranalore'))],
      docs: [
        {
          id: 'd-ran',
          name: 'Main',
          blocks: [{ id: 'r1', kind: 'paragraph', content: [t('A continent.')] }],
        },
      ],
    },
    {
      id: 'tidegate',
      parentId: 'places',
      name: '[BSRC] Tidegate - Settlement Reference',
      rows: [row('a', 'Reference Type', t('Settlement Reference')), row('b', 'Subject', t('Tidegate'))],
      docs: [
        { id: 'd-tg', name: 'Main', blocks: [{ id: 'tg1', kind: 'paragraph', content: [t('A port.')] }] },
      ],
    },
    {
      id: 'ranalore-map',
      parentId: 'ranalore-index',
      name: '[BSRC] Ranalore - Map',
      rows: [row('a', 'Reference Type', t('Map Reference')), row('b', 'Subject', m('ranalore', 'Ranalore'))],
      docs: mapTabs(o),
      images: [
        { url: 'https://assets.example/ranalore-a.png', assetId: 'as_ranalore_a', bytes: b.a },
        { url: 'https://assets.example/ranalore-b.png', assetId: 'as_ranalore_b', bytes: b.b },
        { url: 'https://assets.example/tidegate-c.png', assetId: 'as_tidegate_c', bytes: b.c },
      ],
    },
  );
  return specs;
}

/** The fixture pack's Reference Types, with the Place category's continent and settlement. */
const CATEGORIES = [
  {
    category: 'Character',
    types: [
      { name: 'Character Core', role: 'Character Core' },
      { name: 'Character Biography', role: 'Biography' },
      { name: 'Joint Character Relationship Reference', role: 'Relationship' },
      { name: 'Character Personality & Lifestyle Reference', role: 'Personality & Lifestyle' },
      { name: 'Character Art', role: 'Character Art' },
    ],
  },
  { category: 'Polity', types: [{ name: 'Polity Reference', role: 'Polity Reference' }] },
  {
    category: 'Event',
    types: [{ name: 'Conflict Reference', role: 'Conflict Reference' }, { name: 'Chronology Reference' }],
  },
  {
    category: 'Place',
    types: [
      { name: 'Continent Reference', role: 'Continent' },
      { name: 'Settlement Reference', role: 'Settlement' },
      { name: 'Map Reference', role: 'Map' },
    ],
  },
];

export interface MapWorld {
  readonly f: Built;
  readonly svc: WikiService;
  readonly dir: string;
  readonly imported: ImportReport;
  readonly bytes: MapBytes;
}

/** The fixture world imported (structure and images), its maps not yet: the map import's input. */
export async function importedMapWorld(
  o: { dir?: string; wiki?: string; themes?: boolean } = {},
): Promise<MapWorld> {
  const bytes: MapBytes = {
    a: await png(1000, 500, 10),
    b: await png(2000, 1000, 200),
    c: await png(600, 600, 120),
  };
  const f = buildFixture({
    specs: mapSpecs(bytes, o),
    rules: { referenceTypes: { categories: CATEGORIES } },
  });
  // Lay the full snapshot again with the map page's images' bytes (the fixture's first lay used no bytes).
  f.world.snapshots.length = 0;
  f.world.manifests.clear();
  f.world.addSnapshot(
    'full',
    Date.UTC(2026, 11, 12),
    mapSpecs(bytes, o).map((s) => entryOf(f.world, s)),
  );
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), 'lkb-wiki-maps-'));
  const svc = WikiService.open(':memory:');
  const imported = await runImport(svc, new BridgeReader(f.db), f.world, {
    wiki: o.wiki ?? WIKI,
    imageDir: dir,
  });
  return { f, svc, dir, imported, bytes };
}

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
