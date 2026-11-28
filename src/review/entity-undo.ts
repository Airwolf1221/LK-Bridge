/**
 * v3 F12 (ADR 0081, D2 and D3): Revert of every write kind the other targets do not cover, from the job's own record and
 * the write journal's pre-images, so that every write an agent can cause has a way back (`REVERT_PATHS`, kept complete by
 * a test). One table says, per kind of entity, how to read it live, and how to make, change, delete or restore it.
 *
 * - **An update** (a lane, an event, a map feature, a sidebar or infobox property, a row, a document's fields, a
 *   calendar, board shapes or a board's content, a page's other fields): its fields back to the pre-image, only while
 *   the entity still holds what the job wrote.
 * - **A creation** (a lane, an event, a feature, a property, a row, a document, a calendar, board shapes, an asset folder,
 *   an image uploaded straight into its folder, a page): deleted again, only while it is exactly as the job made it (a
 *   page: its name, parent and tags as the job left them, its documents at the versions the job left, and no page put
 *   under it since). Deleting a page keeps its copy first (D3), so this too is recoverable.
 * - **A deletion** (D3): a lane (with its events), an event, a feature, a property, a row, a calendar or board shapes is
 *   made again from its pre-image (with its old id where LegendKeeper takes it); a page or a document comes back by
 *   LegendKeeper's own restore while it still holds it (`restoreResource`, `restoreDocument`), otherwise a page is made
 *   again from the copy kept before the delete (a follow-up of the revert: its id changes, and the pages that linked to
 *   the old id are listed); an asset is uploaded again from the bytes kept before its delete, as a new asset in the same
 *   folder under the same name, its page images relinked where the pages have not changed since (a follow-up); a folder
 *   (R4 A1-20) is made again in its old place under its old name, with the folders that were inside it, and every image
 *   inside it whose bytes were kept is uploaded again into it (one whose bytes were not kept is listed as not back).
 * - **A restore** an agent made: deleted again (with its copy).
 *
 * Every plan starts with a check of the entity inside the revert job's locks (the registered `review.revert` checker,
 * `kind: 'entity'`) and ends with a verify, as every revert target does. A plan whose inverse the registry refuses (a
 * pre-image LegendKeeper would not take back) is not revertible, with why: never a write without a way back.
 */
import { EXPECT_STEP } from '../jobs/internal-steps.js';
import { mintClientId } from '../jobs/ids.js';
import { stableJson } from '../jobs/sidebar-state.js';
import type { OpParams, StepSpec } from '../jobs/types.js';
import { operationInputSchema } from '../lk/registry.js';
import { unknownFields, type SpecObjectType } from '../lk/spec-fields.js';
import { bodyFields } from '../snapshots/restore.js';
import type { PlanIo, TargetPlan, Difference } from './revert-plan.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** R4 A1-20: an asset record (a delete's pre-image, or a child it lists) that is a folder. */
export const isFolderAsset = (a: Obj): boolean =>
  typeof a.type === 'string' && a.type.toUpperCase() === 'FOLDER';

/**
 * R4 A1-20: what a folder's delete took with it, as its pre-image lists it (every asset inside it at any depth, breadth
 * first, each with its parent folder and, for a file, its kept bytes: src/images/kept.ts).
 */
export const folderChildren = (before: Obj): Obj[] =>
  (Array.isArray(before.children) ? before.children : []).filter(
    (c): c is Obj => isObj(c) && typeof c.id === 'string',
  );

/** The kinds of entity the generic undo knows. */
export type EntityKind =
  | 'resource'
  | 'document'
  | 'lane'
  | 'event'
  | 'feature'
  | 'property'
  | 'propertyRow'
  | 'blockRow'
  | 'blockProperty'
  | 'blockPropertyRow'
  | 'calendar'
  | 'asset'
  | 'boardShapes'
  | 'board';

interface EntityDef {
  /** In words, for the owner. */
  readonly label: string;
  /** The path parameter naming the entity itself (absent: the container is the entity, as a board). */
  readonly idParam?: string;
  /** The read: an `op` by its own id, or a list (`list`) the entity is found in by id. */
  readonly get?: string;
  readonly list?: string;
  readonly create?: string;
  readonly update?: string;
  readonly remove?: string;
  readonly restore?: string;
  /** The path parameters of the container (the read and the create take these). */
  readonly container: readonly string[];
  /** Fields LegendKeeper sets itself, never sent back. */
  readonly serverFields?: readonly string[];
}

const SERVER = ['id', 'version', 'createdAt', 'updatedAt', 'deletedAt', 'createdBy', 'updatedBy'];

export const ENTITIES: Readonly<Record<EntityKind, EntityDef>> = {
  resource: {
    label: 'a page',
    idParam: 'resourceId',
    get: 'getResource',
    update: 'updateResource',
    remove: 'deleteResource',
    restore: 'restoreResource',
    container: [],
  },
  document: {
    label: 'a document',
    idParam: 'documentId',
    get: 'getDocument',
    create: 'createDocument',
    update: 'updateDocument',
    remove: 'deleteDocument',
    restore: 'restoreDocument',
    container: ['resourceId'],
  },
  lane: {
    label: 'a timeline lane',
    idParam: 'laneId',
    get: 'getLane',
    create: 'createLane',
    update: 'updateLane',
    remove: 'deleteLane',
    container: ['resourceId', 'documentId'],
  },
  event: {
    label: 'a timeline event',
    idParam: 'eventId',
    get: 'getEvent',
    create: 'createEvent',
    update: 'updateEvent',
    remove: 'deleteEvent',
    container: ['resourceId', 'documentId'],
    serverFields: ['formattedStart', 'formattedEnd'],
  },
  feature: {
    label: 'a map feature',
    idParam: 'featureId',
    get: 'getFeature',
    create: 'createFeature',
    update: 'updateFeature',
    remove: 'deleteFeature',
    container: ['resourceId', 'documentId'],
  },
  property: {
    label: 'a sidebar property',
    idParam: 'propertyId',
    get: 'getProperty',
    create: 'createProperty',
    update: 'updateProperty',
    remove: 'deleteProperty',
    container: ['resourceId'],
    // A create takes no rank (it is placed last; LegendKeeper answers its rank).
    serverFields: ['rank'],
  },
  propertyRow: {
    label: 'a sidebar row',
    idParam: 'rowId',
    list: 'listPropertyRows',
    create: 'createPropertyRow',
    update: 'updatePropertyRow',
    remove: 'deletePropertyRow',
    container: ['resourceId', 'propertyId'],
  },
  blockRow: {
    label: 'a row of a block',
    idParam: 'rowId',
    list: 'listBlockRows',
    create: 'createBlockRow',
    update: 'updateBlockRow',
    remove: 'deleteBlockRow',
    container: ['resourceId', 'documentId', 'blockId'],
  },
  blockProperty: {
    label: 'an infobox property',
    idParam: 'propertyId',
    get: 'getBlockProperty',
    create: 'createBlockProperty',
    update: 'updateBlockProperty',
    remove: 'deleteBlockProperty',
    container: ['resourceId', 'documentId', 'blockId'],
  },
  blockPropertyRow: {
    label: 'an infobox row',
    idParam: 'rowId',
    list: 'listBlockPropertyRows',
    create: 'createBlockPropertyRow',
    update: 'updateBlockPropertyRow',
    remove: 'deleteBlockPropertyRow',
    container: ['resourceId', 'documentId', 'blockId', 'propertyId'],
  },
  calendar: {
    label: 'a calendar',
    idParam: 'calendarId',
    list: 'listCalendars',
    create: 'createCalendar',
    update: 'updateCalendar',
    remove: 'deleteCalendar',
    container: [],
  },
  asset: {
    label: 'an asset',
    idParam: 'assetId',
    get: 'getAsset',
    update: 'updateAsset',
    remove: 'deleteAsset',
    container: [],
  },
  boardShapes: {
    label: 'board shapes',
    get: 'getBoardContent',
    create: 'createBoardShapes',
    update: 'updateBoardShapes',
    remove: 'deleteBoardShapes',
    container: ['resourceId', 'documentId'],
  },
  board: {
    label: 'a board’s content',
    get: 'getBoardContent',
    update: 'replaceBoardContent',
    container: ['resourceId', 'documentId'],
  },
};

/** Each write operation the generic undo handles: the entity and what the job did to it. */
export const ENTITY_OPS: Readonly<
  Record<string, { readonly entity: EntityKind; readonly action: 'update' | 'create' | 'delete' | 'restore' }>
> = {
  updateResource: { entity: 'resource', action: 'update' },
  deleteResource: { entity: 'resource', action: 'delete' },
  restoreResource: { entity: 'resource', action: 'restore' },
  createDocument: { entity: 'document', action: 'create' },
  updateDocument: { entity: 'document', action: 'update' },
  deleteDocument: { entity: 'document', action: 'delete' },
  restoreDocument: { entity: 'document', action: 'restore' },
  createLane: { entity: 'lane', action: 'create' },
  updateLane: { entity: 'lane', action: 'update' },
  deleteLane: { entity: 'lane', action: 'delete' },
  createEvent: { entity: 'event', action: 'create' },
  updateEvent: { entity: 'event', action: 'update' },
  deleteEvent: { entity: 'event', action: 'delete' },
  createFeature: { entity: 'feature', action: 'create' },
  updateFeature: { entity: 'feature', action: 'update' },
  deleteFeature: { entity: 'feature', action: 'delete' },
  createProperty: { entity: 'property', action: 'create' },
  updateProperty: { entity: 'property', action: 'update' },
  deleteProperty: { entity: 'property', action: 'delete' },
  createPropertyRow: { entity: 'propertyRow', action: 'create' },
  updatePropertyRow: { entity: 'propertyRow', action: 'update' },
  deletePropertyRow: { entity: 'propertyRow', action: 'delete' },
  createBlockRow: { entity: 'blockRow', action: 'create' },
  updateBlockRow: { entity: 'blockRow', action: 'update' },
  deleteBlockRow: { entity: 'blockRow', action: 'delete' },
  createBlockProperty: { entity: 'blockProperty', action: 'create' },
  updateBlockProperty: { entity: 'blockProperty', action: 'update' },
  deleteBlockProperty: { entity: 'blockProperty', action: 'delete' },
  createBlockPropertyRow: { entity: 'blockPropertyRow', action: 'create' },
  updateBlockPropertyRow: { entity: 'blockPropertyRow', action: 'update' },
  deleteBlockPropertyRow: { entity: 'blockPropertyRow', action: 'delete' },
  createCalendar: { entity: 'calendar', action: 'create' },
  updateCalendar: { entity: 'calendar', action: 'update' },
  deleteCalendar: { entity: 'calendar', action: 'delete' },
  // R4 A1-22: an asset folder made outside a placement, and an image uploaded with no staged image behind it.
  createAssetFolder: { entity: 'asset', action: 'create' },
  createImageAsset: { entity: 'asset', action: 'create' },
  updateAsset: { entity: 'asset', action: 'update' },
  deleteAsset: { entity: 'asset', action: 'delete' },
  createBoardShapes: { entity: 'boardShapes', action: 'create' },
  updateBoardShapes: { entity: 'boardShapes', action: 'update' },
  deleteBoardShapes: { entity: 'boardShapes', action: 'delete' },
  replaceBoardContent: { entity: 'board', action: 'update' },
};

/** What a generic undo target carries (built in targets.ts from the job's step and its journal entry). */
export interface EntityUndo {
  readonly entity: EntityKind;
  readonly action: 'update' | 'create' | 'delete' | 'restore';
  /** The write's own operation. */
  readonly op: string;
  /** The entity's path: its container's parameters and its own id. */
  readonly path: Readonly<Record<string, string>>;
  /** What the job left (an update: the fields it wrote, as LegendKeeper answered; a create: what it made). */
  readonly left: Obj | null;
  /** What it was before (an update: those fields; a delete: the whole entity). */
  readonly before: Obj | null;
  /**
   * Board shapes: the shapes' ids the job created, changed or deleted (R4 A1-24: a delete's, every shape LegendKeeper
   * deleted, the contained ones too).
   */
  readonly shapeIds?: readonly string[];
  /** R4 A1-24: board shapes deleted: the bindings that went with them, as they were (the board's pre-image). */
  readonly bindings?: readonly Obj[];
  /** A deleted page or document: the copy kept before the delete (D3). */
  readonly copy?: { readonly snapshotId: string; readonly pages: number } | null;
  /** A page the job made: the documents it wrote and their versions as the job left them. */
  readonly documents?: readonly { readonly id: string; readonly version: string }[];
  /**
   * A page the job made: the pages the same job made (put under it by the job itself). R4 A1-22: an asset the job made,
   * the assets the same job made (what it put in a folder it made is no stranger there). R4 A1-26: any other creation,
   * everything the job made (its own events, rows and features are no stranger's).
   */
  readonly madeWith?: readonly string[];
  /** R4 A1-26: a creation: the version the job left it at (the last its writes of it answered), when one answered it. */
  readonly version?: string;
  /** A page the job made: each sidebar row the job wrote on it (shown one line each on the Review card). */
  readonly sidebar?: readonly { readonly key: string; readonly value: string }[];
}

const pathOf = (
  def: EntityDef,
  path: Readonly<Record<string, string>>,
  withId: boolean,
): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const k of def.container) {
    const v = path[k];
    if (v) out[k] = v;
  }
  const id = def.idParam ? path[def.idParam] : undefined;
  if (withId && def.idParam && id) out[def.idParam] = id;
  return out;
};

const comparable = (v: unknown): string => stableJson(stripServer(v));
function stripServer(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripServer);
  if (!isObj(v)) return v ?? null;
  const out: Obj = {};
  for (const [k, x] of Object.entries(v)) {
    if (k === 'version' || k === 'updatedAt' || k === 'createdAt') continue;
    out[k] = stripServer(x);
  }
  return out;
}

/** The entity as LegendKeeper holds it now: present (with its body), deleted softly, or gone. */
async function live(
  u: EntityUndo,
  io: PlanIo,
): Promise<{ readonly state: 'present' | 'soft' | 'gone'; readonly entity: Obj | null }> {
  const def = ENTITIES[u.entity];
  if (def.get) {
    const withId = def.idParam !== undefined;
    const r = await io.read(def.get, { path: pathOf(def, u.path, withId) });
    if (!r.exists || !isObj(r.body)) return { state: 'gone', entity: null };
    if (typeof r.body.deletedAt === 'string') return { state: 'soft', entity: r.body };
    return { state: 'present', entity: r.body };
  }
  const listPath = pathOf(def, u.path, false);
  const r = await io.read(def.list!, Object.keys(listPath).length > 0 ? { path: listPath } : {});
  const data: unknown[] = isObj(r.body) && Array.isArray(r.body.data) ? (r.body.data as unknown[]) : [];
  const id = def.idParam ? u.path[def.idParam] : undefined;
  const hit = data.find((x) => isObj(x) && x.id === id);
  return isObj(hit) ? { state: 'present', entity: hit } : { state: 'gone', entity: null };
}

/** R4 A1-26: a page document as it is made: no block, or empty paragraphs only. */
const emptyPage = (blocks: readonly unknown[]): boolean =>
  blocks.every(
    (b) =>
      isObj(b) &&
      b.kind === 'paragraph' &&
      !(Array.isArray(b.children) && b.children.length > 0) &&
      (Array.isArray(b.content) ? b.content : []).every((r) => isObj(r) && r.text === ''),
  );

/**
 * R4 A1-26: where a creation is no longer as the job left it beyond its own fields: its version (a document's content, a
 * calendar), and what depends on it, which its delete would take with it or leave behind (a document's blocks, shapes,
 * features or lanes; a lane's events; a property's rows; a map folder's features), unless the job made them itself.
 */
async function dependantDiffs(
  u: EntityUndo,
  live: Obj | null,
  io: PlanIo,
  label: string,
): Promise<Difference[]> {
  const out: Difference[] = [];
  const mine = new Set(u.madeWith ?? []);
  const where = { resourceId: u.path.resourceId!, documentId: u.path.documentId! };
  const strangers = (what: string, items: readonly unknown[], keep: (x: Obj) => boolean = () => true) => {
    for (const x of items)
      if (isObj(x) && keep(x) && !mine.has(String(x.id)))
        out.push({
          path: `${label}: ${what}`,
          expected: '(only what the job made)',
          actual: str(x.name) ?? x.id,
        });
  };
  const data = (body: unknown): unknown[] => (isObj(body) && Array.isArray(body.data) ? body.data : []);
  if (u.entity === 'document') {
    const type = str(live?.type) ?? str(u.left?.type);
    if (type === 'page' || type === 'board') {
      const r = await io.read(type === 'page' ? 'getDocumentBlocks' : 'getBoardContent', { path: where });
      const body = isObj(r.body) ? r.body : {};
      const v = str(body.version);
      const items = type === 'page' ? body.blocks : body.shapes;
      if (u.version !== undefined) {
        if (v !== undefined && v !== u.version)
          out.push({
            path: `${label}: its content`,
            expected: `version ${u.version}`,
            actual: `version ${v}`,
          });
      } else if (Array.isArray(items) && (type === 'page' ? !emptyPage(items) : items.length > 0))
        out.push({
          path: `${label}: its content`,
          expected: 'empty, as the job made it',
          actual: 'written since',
        });
    }
    if (type === 'map')
      strangers('a feature in it', data((await io.read('listFeatures', { path: where })).body));
    if (type === 'time') strangers('a lane in it', data((await io.read('listLanes', { path: where })).body));
  }
  if (u.entity === 'calendar' && u.version !== undefined) {
    const v = str(live?.version);
    if (v !== undefined && v !== u.version)
      out.push({ path: `${label}: version`, expected: u.version, actual: v });
  }
  if (u.entity === 'lane') {
    const events: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const r = await io.read('listEvents', {
        path: where,
        query: { limit: 100, ...(cursor ? { cursor } : {}) },
      });
      events.push(...data(r.body));
      const b = isObj(r.body) ? r.body : {};
      if (b.hasMore !== true || typeof b.nextCursor !== 'string') break;
      cursor = b.nextCursor;
    }
    strangers('an event in it', events, (e) => e.laneId === u.path.laneId);
  }
  if (u.entity === 'property' || u.entity === 'blockProperty')
    strangers('a row in it', Array.isArray(live?.rows) ? live.rows : []);
  if (u.entity === 'feature' && str(live?.type) === 'folder')
    strangers(
      'a feature in it',
      data((await io.read('listFeatures', { path: where })).body),
      (f) => f.parentId === u.path.featureId,
    );
  return out;
}

/** R4 A1-24: what LegendKeeper sets on a board record itself (a shape patch refuses it). */
const BOARD_SERVER = ['typeName'];

/**
 * R4 A1-24: a shape after a patch (BoardShapePatch): the top-level fields it sends replace the stored ones; `props` and
 * `meta` merge one level deep, as LegendKeeper (and tldraw's `updateShapes`) merges them.
 */
function patched(shape: Obj, patch: Obj): Obj {
  const out: Obj = { ...shape, ...patch };
  for (const k of ['props', 'meta'])
    if (isObj(patch[k])) out[k] = { ...(isObj(shape[k]) ? shape[k] : {}), ...patch[k] };
  return out;
}

/** R4 A1-24: a shape as a patch sends it back: its fields, but those LegendKeeper sets itself. */
function asShapePatch(shape: Obj): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(shape))
    if (!BOARD_SERVER.includes(k) && (k === 'id' || !SERVER.includes(k))) out[k] = v;
  return out;
}

/** R4 A1-24: where a live shape does not hold what was expected of it (the fields given, `props` and `meta` by key). */
function shapeDiffs(path: string, expected: Obj, live: Obj | undefined): Difference[] {
  if (!live) return [{ path, expected: 'present', actual: '(gone)' }];
  const out: Difference[] = [];
  for (const [k, v] of Object.entries(expected)) {
    if (SERVER.includes(k) && k !== 'id') continue;
    if ((k === 'props' || k === 'meta') && isObj(v) && isObj(live[k])) {
      const have = live[k];
      for (const [pk, pv] of Object.entries(v))
        if (comparable(pv) !== comparable(have[pk]))
          out.push({ path: `${path}: ${k}.${pk}`, expected: pv, actual: have[pk] });
    } else if (comparable(v) !== comparable(live[k]))
      out.push({ path: `${path}: ${k}`, expected: v, actual: live[k] });
  }
  return out;
}

/** R4 A1-24: shapes in an order a create takes: a frame or group before the shapes it contains. */
function containersFirst(shapes: readonly Obj[]): Obj[] {
  const byId = new Map(shapes.map((x) => [x.id, x]));
  const depth = (x: Obj): number => {
    let n = 0;
    for (let at = byId.get(x.parentId); at && n < 50; at = byId.get(at.parentId)) n++;
    return n;
  };
  return [...shapes].sort((a, b) => depth(a) - depth(b));
}

/**
 * R4 A1-24: board shapes an `updateBoardShapes` changed, back to their pre-image. Each is as the job left it when the
 * patch it sent, merged over its pre-image, is what the board holds now; then the pre-image is sent back as a patch
 * (without the fields LegendKeeper sets). A key the patch added to `props` or `meta` cannot be taken off by a patch
 * (they merge): not revertible, with why.
 */
function planShapesBack(
  u: EntityUndo,
  board: Obj | null,
  label: string,
  w: (op: string, params: OpParams, what: string) => StepSpec,
): Outcome {
  const ids = u.shapeIds ?? [];
  const have = shapesOf(board, ids);
  const d: Difference[] = [];
  const back: Obj[] = [];
  const added: string[] = [];
  let asBefore = true;
  for (const id of ids) {
    const before = u.before?.[id];
    const sent = u.left?.[id];
    if (!isObj(before) || !isObj(sent))
      return { state: 'not_revertible', detail: `${label}: the journal holds no pre-image of ${id}` };
    const live = have.get(id);
    if (!live || comparable(asShapePatch(live)) !== comparable(asShapePatch(before))) asBefore = false;
    if (!live || comparable(asShapePatch(live)) !== comparable(asShapePatch(patched(before, sent))))
      d.push({ path: `${label}: ${id}`, expected: patched(before, sent), actual: live ?? '(gone)' });
    for (const k of ['props', 'meta']) {
      const was = isObj(before[k]) ? before[k] : {};
      if (isObj(sent[k]))
        for (const pk of Object.keys(sent[k])) if (!(pk in was)) added.push(`${id} ${k}.${pk}`);
    }
    back.push(asShapePatch(before));
  }
  if (asBefore) return { state: 'nothing_to_do', detail: `${label} are already as they were before the job` };
  if (d.length > 0) return { state: 'changed', detail: `${label} changed since the job`, differences: d };
  if (added.length > 0)
    return {
      state: 'not_revertible',
      detail: `${label}: the job added ${added.join(', ')}, which a shape patch cannot take off (change it in the LegendKeeper app)`,
    };
  const def = ENTITIES.boardShapes;
  const params: OpParams = { path: pathOf(def, u.path, false), body: { shapes: back } };
  const why = invalid(def.update!, params);
  if (why)
    return {
      state: 'not_revertible',
      detail: `${label}: its old content is not one LegendKeeper takes (${why})`,
    };
  return {
    state: 'ready',
    detail: `${label} back as they were`,
    writes: [w(def.update!, params, `${label} back`)],
  };
}

/** Board shapes by id, as a board's content holds them. */
function shapesOf(board: Obj | null, ids: readonly string[]): Map<string, Obj> {
  const shapes = board && Array.isArray(board.shapes) ? board.shapes : [];
  const want = new Set(ids);
  const out = new Map<string, Obj>();
  for (const s of shapes) if (isObj(s) && typeof s.id === 'string' && want.has(s.id)) out.set(s.id, s);
  return out;
}

/** The fields of `want` that `have` does not hold the same (the differences an outside edit made). */
function fieldDiffs(label: string, want: Obj, have: Obj): Difference[] {
  const out: Difference[] = [];
  for (const [k, v] of Object.entries(want)) {
    if (SERVER.includes(k)) continue;
    if (comparable(v) !== comparable(have[k]))
      out.push({ path: `${label}: ${k}`, expected: v, actual: have[k] });
  }
  return out;
}

/**
 * R4 A7-03: the writes that replace an entity whole, by the spec type of what they replace: a field LegendKeeper returns
 * that the spec does not define (API drift) is carried into them, or the write would reset it.
 */
const WHOLE: Readonly<Record<string, SpecObjectType>> = {
  updateCalendar: 'Calendar',
  replaceBoardContent: 'BoardContent',
};

/** R4 A7-03: the fields of API drift a whole-entity write's body carries (its own body's fields aside). */
function carried(opId: string, params: OpParams): string[] {
  const body = params.body;
  if (!WHOLE[opId] || !isObj(body)) return [];
  const fields = bodyFields(opId);
  return fields.size > 0 ? Object.keys(body).filter((k) => !fields.has(k)) : [];
}

/**
 * The body a create takes, from what the entity was (its schema's fields; a union body: all but the server's). R4 A7-03:
 * a write that replaces the entity whole (`updateCalendar`) also carries what it holds that the spec does not define.
 */
function createBody(def: EntityDef, opId: string, was: Obj): Obj {
  const fields = bodyFields(opId);
  const drop = new Set([...SERVER.filter((k) => k !== 'id'), ...(def.serverFields ?? [])]);
  const out: Obj = {};
  for (const [k, v] of Object.entries(was)) {
    if (v === undefined || v === null || drop.has(k)) continue;
    if (fields.size > 0 ? fields.has(k) : k !== 'id') out[k] = v;
  }
  const whole = WHOLE[opId];
  return whole ? { ...out, ...unknownFields(was, whole) } : out;
}

/**
 * A board's content as `replaceBoardContent` takes it: its body's fields of the content read (no version, no pages).
 * R4 A7-03: and what the content held that the spec does not define (API drift), so the replace keeps it.
 */
function boardBody(was: Obj): Obj {
  const fields = bodyFields('replaceBoardContent');
  const out: Obj = {};
  for (const [k, v] of Object.entries(was))
    if (v !== undefined && v !== null && (fields.size > 0 ? fields.has(k) : k !== 'version' && k !== 'pages'))
      out[k] = v;
  return { ...out, ...unknownFields(was, 'BoardContent') };
}

/** Whether the registry takes these params for the operation (null), or why not. */
function invalid(opId: string, params: OpParams): string | null {
  // R4 A7-03: the fields of API drift a whole-entity write carries are checked by LegendKeeper, not the vendored spec.
  const drift = carried(opId, params);
  if (drift.length > 0 && isObj(params.body))
    params = {
      ...params,
      body: Object.fromEntries(Object.entries(params.body).filter(([k]) => !drift.includes(k))),
    };
  // A versioned write takes the If-Match the job adds when it runs; an unversioned one takes none.
  const schema = operationInputSchema(opId);
  const r = schema.safeParse({ ...params, ifMatch: 'v' });
  if (r.success) return null;
  if (r.error.issues.some((i) => i.path[0] === 'ifMatch' || /ifMatch/.test(i.message))) {
    const bare = schema.safeParse(params);
    if (bare.success) return null;
  }
  const first = r.error.issues[0];
  return first ? `${first.path.join('.')}: ${first.message}` : 'not valid';
}

interface Outcome {
  readonly state: 'ready' | 'changed' | 'gone' | 'nothing_to_do' | 'not_revertible';
  readonly detail: string;
  readonly differences?: readonly Difference[];
  readonly writes?: readonly StepSpec[];
  /** The bridge-side follow-up once the revert job has run (a page made again from its copy, an asset uploaded again). */
  readonly followUp?: EntityFollowUp;
}

/**
 * What the revert does after its job, for a deletion LegendKeeper can no longer undo itself. R4 A1-21: `label` names what
 * it brings back (the page, document or asset), for the Review card when it is not back.
 */
export type EntityFollowUp = { readonly label?: string } & (
  | {
      /** LegendKeeper's restore of the page (with the pages deleted with it), else made again from the copy. */
      readonly kind: 'recreate_pages';
      /** The copy kept before the delete ('' for a delete from before F12: LegendKeeper's restore only). */
      readonly snapshotId: string;
      readonly rootId: string;
    }
  | {
      readonly kind: 'restore_document';
      readonly resourceId: string;
      readonly documentId: string;
      readonly snapshotId: string | null;
    }
  | { readonly kind: 'reupload_asset'; readonly assetId: string; readonly before: Obj }
);

/** R4 A1-21: the name of what a delete took, from its pre-image (a page's own, or the tool's `resource`), else its id. */
function deletedName(u: EntityUndo, id: string): string {
  const b = u.before;
  const nested = b && isObj(b.resource) ? b.resource : null;
  return str(b?.name) ?? str(nested?.name) ?? id;
}

/** Plans one generic undo (see the module comment). */
export async function planEntityUndo(u: EntityUndo, io: PlanIo, journalOperation: Obj): Promise<Outcome> {
  const def = ENTITIES[u.entity];
  const now = await live(u, io);
  const label = def.label;
  const w = (op: string, params: OpParams, what: string): StepSpec => {
    // R4 A7-03: the fields of API drift a whole-entity write carries (the engine checks the write without them).
    const drift = carried(op, params);
    return {
      op,
      params,
      journalOperation: { ...journalOperation, write: what },
      ...(drift.length > 0 ? { apiDrift: drift } : {}),
    };
  };
  // ---- an update: back to the pre-image, only while it holds what the job wrote
  if (u.action === 'update') {
    if (now.state !== 'present') return { state: 'gone', detail: `${label} is gone` };
    if (!u.before || !u.left)
      return {
        state: 'not_revertible',
        detail: `${label} was changed, but the journal holds no pre-image of it`,
      };
    if (u.entity === 'boardShapes') return planShapesBack(u, now.entity, label, w);
    if (u.entity === 'board') {
      const have = now.entity ?? {};
      const d =
        comparable(have.shapes) === comparable(u.left.shapes)
          ? []
          : [{ path: label, expected: 'as the job left it', actual: 'changed since' }];
      if (d.length > 0) return { state: 'changed', detail: `${label} changed since the job`, differences: d };
      const params: OpParams = { path: pathOf(def, u.path, false), body: boardBody(u.before) };
      const why = invalid(def.update!, params);
      if (why)
        return {
          state: 'not_revertible',
          detail: `${label}: its old content is not one LegendKeeper takes (${why})`,
        };
      return {
        state: 'ready',
        detail: `${label} back as it was`,
        writes: [w(def.update!, params, `${label} back`)],
      };
    }
    const d = fieldDiffs(label, u.left, now.entity ?? {});
    if (d.length > 0) return { state: 'changed', detail: `${label} changed since the job`, differences: d };
    if (Object.keys(u.before).every((k) => comparable(u.before![k]) === comparable(now.entity?.[k])))
      return { state: 'nothing_to_do', detail: `${label} is already as it was before the job` };
    const body =
      u.op === 'updateCalendar'
        ? // A whole calendar: what it was, and where the pre-image holds no value for a field, what it holds now.
          createBody(def, 'updateCalendar', {
            ...now.entity,
            ...Object.fromEntries(Object.entries(u.before).filter(([, v]) => v !== null && v !== undefined)),
          })
        : u.before;
    const params: OpParams = { path: pathOf(def, u.path, true), body };
    const why = invalid(def.update!, params);
    if (why)
      return {
        state: 'not_revertible',
        detail: `${label}: its old fields are not ones LegendKeeper takes (${why})`,
      };
    return {
      state: 'ready',
      detail: `${label}: ${Object.keys(u.before).join(', ')} back`,
      writes: [w(def.update!, params, `${label} back`)],
    };
  }
  // ---- a creation (or an agent's restore): deleted again, only while it is as the job left it
  if (u.action === 'create' || u.action === 'restore') {
    if (u.entity === 'boardShapes') {
      const ids = u.shapeIds ?? [];
      const have = shapesOf(now.entity, ids);
      if (have.size === 0) return { state: 'gone', detail: `${label} are gone` };
      // R4 A1-24: each shape holds what the job made it with (the fields it sent, `props` and `meta` key by key).
      const d: Difference[] = [];
      for (const [id, made] of Object.entries(u.left ?? {}))
        if (isObj(made)) d.push(...shapeDiffs(`${label}: ${id}`, made, have.get(id)));
      if (d.length > 0) return { state: 'changed', detail: `${label} changed since the job`, differences: d };
      return {
        state: 'ready',
        detail: `${label} the job made deleted again`,
        writes: [
          w(
            'deleteBoardShapes',
            { path: pathOf(def, u.path, false), body: { ids: [...have.keys()] } },
            label,
          ),
        ],
      };
    }
    if (now.state !== 'present') return { state: 'gone', detail: `${label} is gone already` };
    const d = u.left ? fieldDiffs(label, u.left, now.entity ?? {}) : [];
    if (u.entity === 'resource') {
      // A page: its documents at the versions the job left, and nothing put under it since but the job's own pages.
      for (const doc of u.documents ?? []) {
        const r = await io.read('getDocument', {
          path: { resourceId: u.path.resourceId!, documentId: doc.id },
        });
        const v = isObj(r.body) ? str(r.body.version) : undefined;
        if (r.exists && v !== undefined && v !== doc.version)
          d.push({
            path: `${label}: document ${doc.id}`,
            expected: `version ${doc.version}`,
            actual: `version ${v}`,
          });
      }
      const kids = await io.read('listResources', { query: { parentId: u.path.resourceId!, limit: 100 } });
      const madeWith = new Set(u.madeWith ?? []);
      for (const k of isObj(kids.body) && Array.isArray(kids.body.data) ? kids.body.data : [])
        if (isObj(k) && typeof k.id === 'string' && !madeWith.has(k.id))
          d.push({ path: `${label}: a page under it`, expected: '(none)', actual: str(k.name) ?? k.id });
    }
    // R4 A1-26: untouched since also means its version and what depends on it, as the job left them.
    d.push(...(await dependantDiffs(u, now.entity, io, label)));
    // R4 A1-22: an asset folder the job made goes only while nothing but what the job itself put in it is in it (the
    // job's own are deleted first); its delete is judged again when it runs (`onlyIfEmpty`: anything in it then, and it
    // stays). An image the job uploaded goes with its bytes kept first, as before every asset delete.
    const folder = u.entity === 'asset' && isObj(now.entity) && isFolderAsset(now.entity);
    if (folder) {
      const inside = await io.read('listAssets', { query: { folderId: u.path.assetId!, limit: 100 } });
      const mine = new Set(u.madeWith ?? []);
      for (const k of isObj(inside.body) && Array.isArray(inside.body.data) ? inside.body.data : [])
        if (isObj(k) && typeof k.id === 'string' && !mine.has(k.id))
          d.push({ path: `${label}: inside it`, expected: '(nothing)', actual: str(k.name) ?? k.id });
    }
    if (d.length > 0)
      return {
        state: 'changed',
        detail: `${label} changed since the job made it (it is kept: delete it yourself if it should go)`,
        differences: d,
      };
    const params: OpParams = { path: pathOf(def, u.path, true) };
    const made = `${label} the job ${u.action === 'restore' ? 'restored' : 'made'}`;
    return {
      state: 'ready',
      detail:
        u.entity === 'resource'
          ? `${made}, untouched since: deleted (a copy is kept first)`
          : u.entity === 'asset'
            ? `${made}, untouched since: deleted (${folder ? 'only while it is empty' : 'its bytes kept first'})`
            : `${made}, untouched since: deleted`,
      writes: [{ ...w(def.remove!, params, made), ...(folder ? { onlyIfEmpty: true } : {}) }],
    };
  }
  // ---- a deletion (D3): back from LegendKeeper's own restore, the pre-image, or the copy
  if (u.entity === 'boardShapes') {
    // R4 A1-24: every shape and binding the delete took (LegendKeeper's answer lists the shapes the named ones
    // contained, and the bindings to any of them), made again from the board's pre-image, containers first.
    const ids = u.shapeIds ?? [];
    const have = shapesOf(now.entity, ids);
    if (have.size > 0)
      return { state: 'changed', detail: `${label}: some are back already`, differences: [] };
    // A binding the board still holds (one LegendKeeper's answer did not list as deleted) stays as it is.
    const liveBindings = new Set(
      (isObj(now.entity) && Array.isArray(now.entity.bindings) ? now.entity.bindings : [])
        .filter(isObj)
        .map((b) => b.id),
    );
    const bindings = (u.bindings ?? []).filter((b) => !liveBindings.has(b.id));
    const was = containersFirst(u.before ? Object.values(u.before).filter(isObj) : []);
    if (was.length === 0)
      return { state: 'not_revertible', detail: `${label}: the journal holds no copy of them` };
    const params: OpParams = {
      path: pathOf(def, u.path, false),
      body: { shapes: was, ...(bindings.length > 0 ? { bindings: [...bindings] } : {}) },
    };
    const why = invalid('createBoardShapes', params);
    if (why)
      return {
        state: 'not_revertible',
        detail: `${label}: their copy is not one LegendKeeper takes (${why})`,
      };
    return { state: 'ready', detail: `${label} made again`, writes: [w('createBoardShapes', params, label)] };
  }
  if (now.state === 'present') return { state: 'nothing_to_do', detail: `${label} is back already` };
  if (u.entity === 'resource' || u.entity === 'document') {
    // LegendKeeper's own restore first (a soft delete it may still hold, whether or not a read shows it), then, for a
    // page, the copy kept before the delete: a follow-up once the revert job has checked the page is still gone. R4
    // A1-21: the copy only while it is still kept (DELETE_COPY_RETENTION_DAYS; the pruner then forgets its record).
    const copy =
      u.copy?.snapshotId && (io.copyKept?.(u.copy.snapshotId, u.path.resourceId!) ?? true) ? u.copy : null;
    const pruned = Boolean(u.copy?.snapshotId) && copy === null;
    const gone = pruned
      ? ' (the copy kept before the delete is gone: copies are kept for DELETE_COPY_RETENTION_DAYS days)'
      : '';
    if (u.entity === 'document' && now.state === 'soft')
      return {
        state: 'ready',
        detail: `${label} restored by LegendKeeper's own restore`,
        writes: [w(def.restore!, { path: pathOf(def, u.path, true) }, `${label} restored`)],
      };
    if (u.entity === 'resource' && (copy || now.state === 'soft'))
      return {
        state: 'ready',
        detail: copy
          ? `${label}${copy.pages > 1 ? ` and the ${copy.pages - 1} pages under it` : ''} restored by LegendKeeper's own restore; if it no longer holds them, made again from the copy kept before the delete (snapshot ${copy.snapshotId}), with new ids`
          : `${label} restored by LegendKeeper's own restore${gone}`,
        writes: [],
        followUp: {
          kind: 'recreate_pages',
          snapshotId: copy?.snapshotId ?? '',
          rootId: u.path.resourceId!,
          label: deletedName(u, u.path.resourceId!),
        },
      };
    if (u.entity === 'document')
      return {
        state: 'ready',
        detail: `${label} restored by LegendKeeper's own restore${copy ? ` (its copy: snapshot ${copy.snapshotId})` : gone}`,
        writes: [],
        followUp: {
          kind: 'restore_document',
          resourceId: u.path.resourceId!,
          documentId: u.path.documentId!,
          snapshotId: copy?.snapshotId ?? null,
          label: `the document ${u.path.documentId!}`,
        },
      };
    return {
      state: 'not_revertible',
      detail: pruned
        ? `LegendKeeper no longer shows ${label}, and the copy kept before the delete is gone (copies are kept for DELETE_COPY_RETENTION_DAYS days): restore it in the LegendKeeper app if it still holds it, or from an older snapshot`
        : `LegendKeeper no longer holds ${label}, and no copy was kept (a delete from before F12)`,
    };
  }
  if (u.entity === 'asset') {
    if (!u.before) return { state: 'not_revertible', detail: `${label}: the journal holds no record of it` };
    // R4 A1-20: a folder has no bytes of its own. LegendKeeper deleted everything inside it, whose bytes were kept under
    // each child's own id: the folder is made again (with the folders that were inside it), and each child kept is
    // uploaded again into it; a child whose bytes were not kept is listed as not back.
    if (isFolderAsset(u.before)) {
      const kids = folderChildren(u.before);
      const inner = kids.filter(isFolderAsset).length;
      const files = kids.filter((c) => !isFolderAsset(c));
      const lost = files.filter((c) => !isObj(c.keptBytes)).map((c) => str(c.name) ?? String(c.id));
      const kept = files.length - lost.length;
      const name = str(u.before.name) ?? u.path.assetId!;
      return {
        state: 'ready',
        detail:
          `the folder “${name}” made again in its old place under its old name` +
          (inner > 0
            ? `, with the ${inner} folder${inner === 1 ? '' : 's'} that ${inner === 1 ? 'was' : 'were'} inside it`
            : '') +
          (kept > 0
            ? `; its ${kept} image${kept === 1 ? '' : 's'} uploaded again into it from the bytes kept before its delete, as new assets under the same names (pages that showed them relinked where unchanged)`
            : '') +
          (lost.length > 0 ? `; not back (no bytes were kept): ${lost.join(', ')}` : ''),
        writes: [],
        followUp: { kind: 'reupload_asset', assetId: u.path.assetId!, before: u.before, label: name },
      };
    }
    return {
      state: 'ready',
      detail: `${label} uploaded again from the bytes kept before its delete, as a new asset in the same folder under the same name (pages that showed it relinked where unchanged)`,
      writes: [],
      followUp: {
        kind: 'reupload_asset',
        assetId: u.path.assetId!,
        before: u.before,
        label: deletedName(u, u.path.assetId!),
      },
    };
  }
  if (!u.before) return { state: 'not_revertible', detail: `${label}: the journal holds no copy of it` };
  // An entity with a client-chosen id (lanes, events, features) comes back under its old id; the rest under a new one.
  const body = createBody(def, def.create!, u.before);
  if (u.entity === 'lane' || u.entity === 'event' || u.entity === 'feature')
    body.id = str(u.before.id) ?? mintClientId();
  const params: OpParams = { path: pathOf(def, u.path, false), body };
  const why = invalid(def.create!, params);
  if (why)
    return { state: 'not_revertible', detail: `${label}: its copy is not one LegendKeeper takes (${why})` };
  const writes: StepSpec[] = [w(def.create!, params, `${label} made again`)];
  // A lane takes its events with it: each made again in it.
  if (u.entity === 'lane' && Array.isArray(u.before.events)) {
    const ev = ENTITIES.event;
    for (const e of u.before.events) {
      if (!isObj(e)) continue;
      const eb = createBody(ev, 'createEvent', { ...e, laneId: body.id });
      eb.id = str(e.id) ?? mintClientId();
      writes.push(
        w('createEvent', { path: pathOf(ev, u.path, false), body: eb }, `an event of the lane made again`),
      );
    }
  }
  return {
    state: 'ready',
    detail: `${label} made again from its copy${writes.length > 1 ? ` (with its ${writes.length - 1} events)` : ''}`,
    writes,
  };
}

/** The check a generic undo's part of the revert job starts with (inside the job's locks; `review.revert`). */
export function entityCheck(u: EntityUndo, label: string, checker: string): StepSpec {
  return {
    op: EXPECT_STEP,
    params: {
      body: {
        checks: [
          {
            label,
            kind: 'registered',
            checker,
            ...(u.path.resourceId ? { resourceId: u.path.resourceId } : {}),
            input: { kind: 'entity', undo: u },
          },
        ],
      },
    },
  };
}

/** The checker's judgement: the entity is still as the plan read it (the plan's state, made again inside the lock). */
export async function entityStillAsPlanned(u: EntityUndo, io: PlanIo): Promise<readonly Difference[]> {
  const out = await planEntityUndo(u, io, {});
  if (out.state === 'ready') return [];
  return out.differences && out.differences.length > 0
    ? out.differences
    : [{ path: ENTITIES[u.entity].label, expected: 'as the revert planned', actual: out.detail }];
}

/** A plan's TargetPlan parts for a generic undo (the check first, then its writes). */
export function entityPlanParts(
  u: EntityUndo,
  out: Outcome,
  label: string,
  checker: string,
): Pick<TargetPlan, 'steps' | 'resources' | 'documents' | 'assets'> {
  if (out.state !== 'ready' || !out.writes || out.writes.length === 0) return {};
  return {
    steps: [entityCheck(u, label, checker), ...out.writes],
    ...(u.path.resourceId ? { resources: [u.path.resourceId] } : {}),
    ...(u.path.documentId ? { documents: [u.path.documentId] } : {}),
    // R4 A1-22: an asset the job made, deleted again, held for the revert job's whole run (as every write is held).
    ...(u.entity === 'asset' && u.path.assetId ? { assets: [u.path.assetId] } : {}),
  };
}

export { AGENT_REFUSED, REVERT_PATHS } from './write-kinds.js';
