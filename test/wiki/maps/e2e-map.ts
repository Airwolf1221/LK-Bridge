/**
 * W5c.1 (ADR 0142): a map for the browser tests (test/e2e/maps.spec.ts), added to the reader world: "The Salahad", of
 * Arka, on a 2,400 × 1,600 WebP image written into the image store (its tiles are cut by the bridge at start). Four
 * political moments (5A 100, 400, 700 and 900), each with 300 control regions of three polities (certain at the moment,
 * "possibly" until the next, decision 1), a claim, 200 pins (two linked: Arka and Ashar City), 50 roads and a scale of
 * 2 kilometres a pixel with two speeds. Nothing here is real.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { relativePathOf } from '../../../src/wiki/images/store.js';
import type { WikiService } from '../../../src/wiki/service.js';
import { MAP_TYPE_DEFINED, runUpgrades } from '../../../src/wiki/upgrades.js';
import { readDate } from '../../../src/wiki/reader.js';

export const E2E_MAP = 'The Salahad';
export const E2E_MAP_SIZE = { width: 2_400, height: 1_600 } as const;
const MOMENTS = ['5A 100', '5A 400', '5A 700', '5A 900'] as const;
const PER_MOMENT = 300;

export async function addE2eMap(svc: WikiService, slug: string, imageDir: string): Promise<{ map: string }> {
  runUpgrades(svc, [MAP_TYPE_DEFINED]);
  const { width, height } = E2E_MAP_SIZE;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<defs><radialGradient id="g"><stop offset="0" stop-color="#e3cf9c"/><stop offset="1" stop-color="#8fae9a"/></radialGradient></defs>` +
    `<rect width="${width}" height="${height}" fill="#5f8fb0"/>` +
    `<ellipse cx="1200" cy="800" rx="1100" ry="700" fill="url(#g)"/>` +
    `<path d="M300 900 C700 600 1500 1100 2100 700" stroke="#4d7aa0" stroke-width="18" fill="none"/></svg>`;
  const webp = await sharp(Buffer.from(svg)).webp({ quality: 80 }).toBuffer();
  const sha = createHash('sha256').update(webp).digest('hex');
  const file = join(imageDir, relativePathOf(sha));
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, webp);

  const owner = { author: 'owner' };
  const uid = (name: string) =>
    svc.db
      .prepare<[string], { uid: string }>('SELECT uid FROM entities WHERE display_name = ? AND deleted = 0')
      .get(name)!.uid;
  const made = svc.edit(slug, owner, [
    { op: 'create_entity', ref: '$img', type: 'image', name: 'The Salahad, painted', distinct: true },
    { op: 'create_entity', ref: '$map', type: 'map', name: E2E_MAP, distinct: true },
    { op: 'create_entity', ref: '$emirate', type: 'polity', name: 'Salahad Emirate' },
    { op: 'create_entity', ref: '$free', type: 'polity', name: 'The Free Cities' },
  ]).refs;
  const wikiId = svc.wiki(slug).id;
  svc.db
    .prepare(
      "INSERT INTO image_files (sha256, bytes, width, height, mode, created_at) VALUES (?, ?, ?, ?, 'converted', 0)",
    )
    .run(sha, webp.length, width, height);
  svc.db
    .prepare('INSERT INTO images (entity_id, wiki_id, file_sha256) VALUES (?, ?, ?)')
    .run(svc.store.entity(made.$img!).id, wikiId, sha);
  const polities = [uid('Kingdom of Ashar'), made.$emirate!, made.$free!];
  svc.edit(slug, owner, [
    {
      op: 'create_map',
      map: made.$map!,
      image: made.$img!,
      place: uid('Arka'),
      scale: { perPixel: 2, unit: 'kilometres' },
      speeds: [
        { name: 'On foot', perDay: 30 },
        { name: 'Caravan', perDay: 45 },
      ],
    },
  ]);

  // A grid of square regions per moment, each held by one of the polities (which one shifts with the moment).
  const spec = (text: string) => readDate(svc, slug, text).spec;
  const ops: Record<string, unknown>[] = [];
  const cols = 20;
  const rows = PER_MOMENT / cols;
  const cw = width / cols;
  const ch = height / rows;
  MOMENTS.forEach((m, k) => {
    for (let i = 0; i < PER_MOMENT; i++) {
      const x = (i % cols) * cw;
      const y = Math.floor(i / cols) * ch;
      ops.push({
        op: 'add_feature',
        map: made.$map!,
        type: 'region',
        name: `Holding ${k}.${i}`,
        geometry: {
          polygons: [
            [
              [x + 2, y + 2],
              [x + cw - 2, y + 2],
              [x + cw - 2, y + ch - 2],
              [x + 2, y + ch - 2],
            ],
          ],
        },
        style: { color: ['#a33b2b', '#2b6ea3', '#3b8f4a'][(i + k) % 3] },
        group: `Political - ${m}`,
        entity: polities[(i + k) % 3],
        meaning: 'control',
        start: spec(m),
        ...(k + 1 < MOMENTS.length ? { end: spec(MOMENTS[k + 1]!) } : {}),
        certainty: 'at_start',
      });
    }
  });
  ops.push({
    op: 'add_feature',
    map: made.$map!,
    type: 'region',
    name: 'Ashari claims',
    geometry: {
      polygons: [
        [
          [1500, 200],
          [2300, 200],
          [2300, 900],
          [1500, 900],
        ],
      ],
    },
    group: 'Political - claims',
    entity: polities[0],
    meaning: 'claim',
    start: spec('5A 400'),
  });
  ops.push(
    {
      op: 'add_feature',
      map: made.$map!,
      type: 'pin',
      name: 'Arka',
      geometry: { point: [600, 500] },
      entity: uid('Arka'),
    },
    {
      op: 'add_feature',
      map: made.$map!,
      type: 'pin',
      name: 'Ashar City',
      geometry: { point: [900, 500] },
      entity: uid('Ashar City'),
      style: { labelVisibility: 'always' },
    },
  );
  for (let i = 0; i < 198; i++)
    ops.push({
      op: 'add_feature',
      map: made.$map!,
      type: 'pin',
      name: `Well ${i}`,
      geometry: { point: [60 + ((i * 97) % 2280), 60 + ((i * 53) % 1480)] },
      group: 'Wells',
    });
  for (let i = 0; i < 50; i++)
    ops.push({
      op: 'add_feature',
      map: made.$map!,
      type: 'path',
      name: `Road ${i}`,
      geometry: {
        line: Array.from({ length: 8 }, (_, k) => [100 + k * 280, 100 + ((i * 31 + k * 47) % 1400)]),
      },
      group: 'Roads',
    });
  for (let i = 0; i < ops.length; i += 400) svc.edit(slug, owner, ops.slice(i, i + 400));
  // P-10. The garrison changes, the sovereign stays, and the claim is undated.
  // The coronation names a life. The accord names the kingdom but no place.
  const city = uid('Ashar City');
  svc.edit(slug, owner, [
    {
      op: 'link',
      from: city,
      property: 'controlled_by',
      to: polities[0]!,
      start: spec('5A 600'),
      end: spec('5A 888'),
    },
    { op: 'link', from: city, property: 'controlled_by', to: made.$free!, start: spec('5A 889') },
    { op: 'link', from: city, property: 'sovereign', to: polities[0]!, start: spec('5A 600') },
    { op: 'link', from: city, property: 'claimed_by', to: made.$emirate! },
    { op: 'link', from: uid('Coronation of Ashar'), property: 'place', to: city },
    { op: 'create_entity', ref: '$accord', type: 'event', name: 'Accord of the Wells' },
    { op: 'set_fact', subject: '$accord', property: 'date', value: { date: spec('5A 888') } },
    { op: 'link', from: '$accord', property: 'participant', to: polities[0]!, role: 'signatory' },
  ]);
  return { map: made.$map! };
}
