/**
 * M1 (ADR 0093): the map-page world. The owners world (the Arkona pack, approved, with the map template `[BSRC] AI Map`
 * attached as its `map` role), the oracle's calendar as the chronology keeps it, and a model of map documents (images
 * by asset, features), with nothing live:
 *
 * - `[INDEX] Arkona` holds `[BSRC] Arkona Geography - World` (`bwrldgeo`, with the map “Arkona Map”, `pi75x7lh` in
 *   the real project: an image, folders, pins, a linked region, a label) and `[BSRC] Arkona Cosmology - World`;
 * - `[INDEX] Salahad` holds `[BSRC] Salahad - Continent Reference` (the owners world's);
 * - the map model answers as `test/maps/world.ts` does, for what these tests use: `getDocument` carries `mapImage`, an
 *   image is set by asset id (the frame follows), features are listed and created with the caller's ids.
 */
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { readFileSync } from 'node:fs';
import { DEFAULT_SNAPSHOT_SETTINGS } from '../../src/config/index.js';
import { ProjectStore } from '../../src/projects/store.js';
import type { MockResponse } from '../contract/mock-lk.js';
import { SidebarModel } from '../resources/world.js';
import { appFrame } from '../maps/world.js';
import { buildModels } from '../discover/world.js';
import { O, OWNER_KEYS, OTPL, ownersWorld, PROJECT, type OwnersWorld } from '../packs/owners-world.js';
import { TPL } from '../packs/world.js';

type Obj = Record<string, unknown>;

const ORACLE = JSON.parse(
  readFileSync(new URL('../fixtures/calendar/oracle.json', import.meta.url), 'utf8'),
) as { calendar: Obj };

export const MAP_TEMPLATE = 'tplmap01';
export const A = {
  geography: 'bwrldgeo',
  cosmology: 'bwrldcos',
} as const;

export interface M1World extends OwnersWorld {
  /** The library's images by name. */
  readonly assetIds: Record<string, string>;
  /** The Arkona Map's document id (on Arkona Geography - World). */
  readonly arkonaMap: string;
  features(docId: string): Obj[];
  liveFeatures(docId: string): Obj[];
  image(docId: string): Obj | null;
  setImage(docId: string, assetName: string): void;
  /** The next `n`-th (0-based) request for this operation fails with `response` (once). */
  failAt(op: 'createFeature' | 'updateDocument', n: number, response?: MockResponse): void;
  /** Runs `fn` when the `n`-th (0-based, from now) `listFeatures` of a map arrives, before it is answered. */
  hook(n: number, fn: () => void): void;
  snapshot(): Promise<void>;
}

const err = (status: number, code: string): MockResponse => ({
  status,
  body: { message: `model ${code}`, code, requestId: `model-${code}` },
});
const ID = /^[a-z](?:[0-9a-z]{7}|[0-9a-z]{23})$/;

export async function m1World(o: Parameters<typeof ownersWorld>[0] = {}): Promise<M1World> {
  const assetIds: Record<string, string> = {};
  let arkonaMap = '';
  const w = (await ownersWorld({
    toolModes: 'seed',
    ...o,
    tools: { ...o.tools, snapshots: { ...DEFAULT_SNAPSHOT_SETTINGS, minFreeBytes: 0 } },
    seed: (world) => {
      const r = world.repo;
      r.seed({
        id: A.geography,
        name: '[BSRC] Arkona Geography - World',
        parentId: O.arkonaIndex,
        referenceType: 'World Reference',
      });
      r.seed({
        id: A.cosmology,
        name: '[BSRC] Arkona Cosmology - World',
        parentId: O.arkonaIndex,
        referenceType: 'World Reference',
      });
      r.seed({ id: MAP_TEMPLATE, name: '[BSRC] AI Map', parentId: null, props: false });
      arkonaMap = r.outside.addDocument(A.geography, 'Arkona Map', 'map').id;
      o.seed?.(world);
    },
  })) as M1World;
  // The library: three images only, each served (a full snapshot takes the library's bytes: complete, not partial).
  w.assets.assets.clear();
  w.served.clear();
  const bytes = await sharp({
    create: { width: 8, height: 4, channels: 3, background: { r: 9, g: 60, b: 9 } },
  })
    .webp()
    .toBuffer();
  const img = (name: string, id: string, width: number, height: number) => {
    const aid = w.assets.image(name, null, { id, width, height });
    (w.assets.assets.get(aid) as unknown as Obj).url = `https://assets.test:${w.port}/a/${aid}.webp`;
    w.served.set(aid, bytes);
    assetIds[name] = aid;
  };
  img('Arkona base 2048x1024', 'imgarkon', 2048, 1024);
  img('Salahad base 1500x700', 'imgsalah', 1500, 700);
  img('Other 1024', 'imgother', 1024, 1024);
  w.stack.db.prepare('DELETE FROM asset_items WHERE project_id = ?').run(PROJECT);
  w.stack.db.prepare('DELETE FROM asset_folders WHERE project_id = ?').run(PROJECT);
  buildModels(w.stack, w.repo, w.assets);
  (w as { assetIds: Record<string, string> }).assetIds = assetIds;
  (w as { arkonaMap: string }).arkonaMap = arkonaMap;

  // The map template: the owner rows, Dependencies, Related Sources, the tags (as the other owner templates).
  const blank = (keys: string[]) => keys.map((k) => [k, ''] as [string, string]);
  w.sidebars.page(MAP_TEMPLATE, [
    SidebarModel.kv('kvtmap', 'PROPERTIES', blank(OWNER_KEYS)),
    SidebarModel.links('dptmap', 'Dependencies', []),
    SidebarModel.links('rltmap', 'Related Sources', []),
    { id: 'tgtmap', kind: 'unsupported' as const, title: 'TAGS' },
  ]);
  const mainOf = (id: string) => w.repo.liveDocs(w.repo.live(id)!).find((d) => d.name === 'Main')!;
  w.repo.blocks.set(mainOf(MAP_TEMPLATE).id, {
    version: 1,
    blocks: ['Purpose', 'Coverage', 'Conventions', 'Source Boundaries', 'Unresolved Material'].flatMap(
      (h, i) => [
        { id: `tmaph${i}`, kind: 'heading', level: 2, content: [{ text: h }] },
        { id: `tmapp${i}`, kind: 'paragraph', content: [{ text: `[Describe the ${h.toLowerCase()}.]` }] },
      ],
    ),
  });
  // The template list gains the map template; the attachment maps the `map` role to it.
  const templatesRoute = [...w.overrides.entries()].find(([re]) => re.source === '\\/templates$')!;
  w.overrides.set(templatesRoute[0], (req) => {
    const r = templatesRoute[1](req);
    if (!r || req.method !== 'GET') return r;
    const body = r.body as { data: Obj[] };
    return {
      ...r,
      body: {
        ...body,
        data: [...body.data, { id: MAP_TEMPLATE, name: '[BSRC] AI Map', parentId: 'templates' }],
      },
    };
  });
  const rt = w.stack.runtime;
  await rt.registry.forProject(PROJECT).commands.refreshTemplates('owner');
  rt.packs.commands.attach('owner', 'arkona', PROJECT, {
    index: TPL.index,
    core: TPL.core,
    compact: TPL.compact,
    general: TPL.general,
    art: TPL.art,
    relationship: TPL.relationship,
    polity: OTPL.polity,
    place: OTPL.place,
    magictech: OTPL.magictech,
    creature: OTPL.creature,
    map: MAP_TEMPLATE,
  });
  if (o.approve !== false) await rt.packs.commands.approve('owner', 'arkona');

  // The calendar, as the chronology keeps it.
  rt.chronology.remember(PROJECT, ORACLE.calendar);
  const store = new ProjectStore(w.stack.db);
  const prev = (store.byId(PROJECT)?.settings as Obj | undefined)?.chronology as Obj | undefined;
  store.setSetting(PROJECT, 'chronology', { ...prev, calendarId: String(ORACLE.calendar.id) });

  // ------------------------------------------------------------------------------------------ the map model
  interface MapDoc {
    resourceId: string;
    features: Obj[];
    mapImage: Obj | null;
  }
  const maps = new Map<string, MapDoc>();
  const imageOf = (name: string): Obj => {
    const a = w.assets.assets.get(assetIds[name]!)!;
    return {
      assetId: a.id,
      url: a.url ?? `https://assets.legendkeeper.com/${randomUUID()}.webp`,
      ...appFrame(a.width ?? 512, a.height ?? 768),
    };
  };
  const pos = (x: number, y: number) => [-y / 8, x / 8];
  maps.set(arkonaMap, {
    resourceId: A.geography,
    mapImage: imageOf('Arkona base 2048x1024'),
    features: [
      { id: 'fcities1', type: 'folder', name: 'Cities', rank: 'a0' },
      { id: 'fruins01', type: 'folder', name: 'Ruins', parentId: 'fcities1', rank: 'a2' },
      {
        id: 'pashgat1',
        type: 'pin',
        name: 'Ashgate',
        parentId: 'fcities1',
        rank: 'a0',
        pos: pos(1024, 512),
        iconShape: 'shield',
        uri: `lk://resources/${O.qasr}`,
      },
      {
        id: 'pisar001',
        type: 'pin',
        name: 'Isar Harbour',
        parentId: 'fcities1',
        rank: 'a1',
        pos: pos(1500, 800),
      },
      { id: 'poldgat1', type: 'pin', name: 'Old Gate', parentId: 'fruins01', rank: 'a0', pos: pos(700, 400) },
      {
        id: 'rqasr001',
        type: 'region',
        name: 'Emirate of Qasr',
        rank: 'a1',
        polygon: [pos(200, 200), pos(600, 200), pos(600, 500)],
        color: '#a8d8ff',
        uri: `lk://resources/${O.qasr}`,
      },
      { id: 'larkona1', type: 'label', name: 'Arkona', rank: 'a2', pos: pos(1024, 50) },
    ],
  });
  const faults: { op: string; n: number; seen: number; response: MockResponse }[] = [];
  const fault = (op: string) => {
    for (const x of faults) if (x.op === op && x.seen++ === x.n) return x.response;
    return undefined;
  };
  const hooks: { n: number; seen: number; fn: () => void }[] = [];
  const docRec = (did: string) => w.repo.docs.get(did);
  const docView = (did: string, r: MockResponse | undefined): MockResponse | undefined => {
    const m = maps.get(did);
    if (r?.status === 200 && m && docRec(did)?.type === 'map')
      return { ...r, body: { ...(r.body as Obj), mapImage: structuredClone(m.mapImage) } };
    return r;
  };
  w.overrides.set(/\/resources\/[^/]+\/docs\/[^/]+(\/features(\/[^/]+)?)?$/, (req) => {
    const m = /\/resources\/([^/]+)\/docs\/([^/]+)(?:\/features(?:\/([^/]+))?)?$/.exec(
      req.path.replace(/\/$/, ''),
    );
    if (!m) return undefined;
    const [, rid, did, featureId] = m;
    const D = docRec(did!);
    if (!D || D.resourceId !== rid) return undefined;
    if (!maps.has(did!) && (D.type === 'map' || D.type === 'blank'))
      maps.set(did!, { resourceId: rid, features: [], mapImage: null });
    const doc = maps.get(did!);
    if (!doc) return undefined;
    if (D.deletedAt !== null) return err(404, 'NOT_FOUND');
    const body = (req.body ?? {}) as Obj;
    if (!/\/features/.test(req.path)) {
      if (req.method === 'GET') return docView(did!, w.repo.respond(req));
      if (req.method === 'PATCH') {
        const f0 = fault('updateDocument');
        if (f0) return f0;
        const { mapImage, ...rest } = body;
        if (mapImage !== undefined) {
          const assetId = (mapImage as Obj | null)?.assetId;
          const a = typeof assetId === 'string' ? w.assets.assets.get(assetId) : undefined;
          if (!a || (a.type !== 'IMAGE' && a.type !== 'MAP')) return err(400, 'VALIDATION_ERROR');
          doc.mapImage = {
            assetId: a.id,
            url: a.url ?? `https://assets.legendkeeper.com/${randomUUID()}.webp`,
            ...appFrame(a.width ?? 512, a.height ?? 768),
          };
          D.type = 'map';
        }
        const r = w.repo.respond({ ...req, body: rest });
        return r?.status === 200
          ? docView(did!, w.repo.respond({ ...req, method: 'GET', body: undefined }))
          : r;
      }
      return undefined;
    }
    if (featureId) {
      const f = doc.features.find((x) => x.id === featureId);
      return f ? { status: 200, body: structuredClone(f) } : err(404, 'NOT_FOUND');
    }
    if (req.method === 'GET') {
      for (const h of hooks) if (h.seen++ === h.n) h.fn();
      return { status: 200, body: { data: doc.features.map((x) => structuredClone(x)) } };
    }
    if (req.method === 'POST') {
      const f1 = fault('createFeature');
      if (f1) return f1;
      if (typeof body.id === 'string' && !ID.test(body.id)) return err(400, 'VALIDATION_ERROR');
      if ('labelSize' in body) return err(400, 'VALIDATION_ERROR');
      const id = typeof body.id === 'string' ? body.id : `x${randomUUID().replace(/-/g, '').slice(0, 7)}`;
      if (doc.features.some((x) => x.id === id)) return err(409, 'DUPLICATE_ID');
      if (
        typeof body.parentId === 'string' &&
        body.parentId !== '' &&
        !doc.features.some((x) => x.id === body.parentId)
      )
        return err(404, 'NOT_FOUND');
      const created = { ...structuredClone(body), id };
      doc.features.push(created);
      if (D.type === 'blank') D.type = 'map';
      return { status: 201, body: structuredClone(created) };
    }
    return undefined;
  });

  return Object.assign(w, {
    features: (d: string) => (maps.get(d)?.features ?? []).map((x) => structuredClone(x)),
    liveFeatures: (d: string) => maps.get(d)!.features,
    image: (d: string) => (maps.get(d)?.mapImage ? structuredClone(maps.get(d)!.mapImage) : null),
    setImage: (d: string, name: string) => {
      if (!maps.has(d)) maps.set(d, { resourceId: docRec(d)!.resourceId, features: [], mapImage: null });
      maps.get(d)!.mapImage = imageOf(name);
    },
    failAt: (op: string, n: number, response = err(400, 'VALIDATION_ERROR')) =>
      faults.push({ op, n, seen: 0, response }),
    hook: (n: number, fn: () => void) => hooks.push({ n, seen: 0, fn }),
    async snapshot() {
      await rt.snapshots.full(PROJECT, 'manual');
      await rt.audits.settled();
    },
  });
}

export { O, PROJECT };
