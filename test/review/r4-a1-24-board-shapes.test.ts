/**
 * R4 A1-24 (ADR 0081, D2): Revert of board shapes.
 *
 * - `updateBoardShapes` sends a patch; "untouched since" compared that patch with the whole live shape, so an untouched
 *   board read as changed. Now the patch is merged over the shape's pre-image (`props` and `meta` one level deep, as
 *   LegendKeeper merges them) and the result compared with the live shape; the revert body leaves out the fields
 *   LegendKeeper sets itself (`typeName`), which a shape patch refuses.
 * - `deleteBoardShapes`: LegendKeeper also deletes the shapes the named ones contained and the bindings to any of them
 *   (its answer, BoardShapesDeleted, lists them). Revert made again only the named ids; now it makes again every shape
 *   and binding the answer lists, from the board's pre-image, containers first.
 */
import { describe, expect, it } from 'vitest';
import { planEntityUndo, type EntityUndo } from '../../src/review/entity-undo.js';
import type { PlanIo } from '../../src/review/revert-plan.js';
import { jobTargets, type JobRecord } from '../../src/review/targets.js';

type Obj = Record<string, unknown>;

const shape = (id: string, over: Obj = {}): Obj => ({
  id,
  typeName: 'shape',
  type: 'geo',
  x: 0,
  y: 0,
  rotation: 0,
  index: 'a1',
  parentId: 'page:page',
  isLocked: false,
  opacity: 1,
  props: { w: 100, h: 100, geo: 'rectangle', text: 'Miyabi' },
  meta: {},
  ...over,
});
const binding = (id: string, fromId: string, toId: string): Obj => ({
  id,
  typeName: 'binding',
  type: 'arrow',
  fromId,
  toId,
  props: { terminal: 'end' },
  meta: {},
});

const board = (shapes: Obj[], bindings: Obj[] = [], version = 'v1'): Obj => ({
  schema: { schemaVersion: 2 },
  pages: [{ id: 'page:page', name: 'Page 1', index: 'a1' }],
  shapes,
  bindings,
  assets: [],
  version,
});

/** The undo the job's record gives (an agent's lk_api_write of one board write). */
function undoOf(opId: string, body: Obj, pre: Obj, result: Obj = {}): EntityUndo {
  const rec = {
    job: {
      id: 'j1',
      projectId: 'p',
      principalId: 'pat_agent',
      approvedBy: null,
      origin: { kind: 'mcp', tool: 'lk_api_write' },
    },
    chronology: null,
    steps: [
      {
        stepNo: 1,
        opId,
        opKind: 'write',
        status: 'succeeded',
        maybeSent: false,
        params: { path: { resourceId: 'r1', documentId: 'd1' }, ifMatch: 'v1', body },
        options: {},
        result,
      },
    ],
    journal: [{ id: 1, stepNo: 1, opId, preImage: pre, targetId: null }],
  } as unknown as JobRecord;
  const t = jobTargets(rec)[0]!;
  if (t.kind !== 'entity') throw new Error(`not an entity target: ${JSON.stringify(t)}`);
  return t.undo;
}
const io = (now: Obj | null): PlanIo => ({
  jobId: 'j1',
  read: () => Promise.resolve(now ? { exists: true, body: now } : { exists: false, body: null }),
});

describe('updateBoardShapes', () => {
  const before = board([shape('shape:a'), shape('shape:b', { x: 50 })]);
  const patch = { shapes: [{ id: 'shape:a', x: 10, props: { text: 'Kaede' } }] };
  const left = board(
    [
      shape('shape:a', { x: 10, props: { w: 100, h: 100, geo: 'rectangle', text: 'Kaede' } }),
      shape('shape:b', { x: 50 }),
    ],
    [],
    'v2',
  );

  it('an untouched board is put back: the shapes as they were, without the fields LegendKeeper sets', async () => {
    const out = await planEntityUndo(
      undoOf('updateBoardShapes', patch, before, { version: 'v2' }),
      io(left),
      {},
    );
    expect(out.state, JSON.stringify(out)).toBe('ready');
    const body = out.writes![0]!.params?.body as { shapes: Obj[] };
    expect(out.writes![0]!.op).toBe('updateBoardShapes');
    expect(body.shapes).toHaveLength(1);
    expect(body.shapes[0]).toMatchObject({ id: 'shape:a', x: 0, props: { text: 'Miyabi' } });
    expect(body.shapes[0]).not.toHaveProperty('typeName');
  });

  it('a shape changed since the job (moved again) is not overwritten', async () => {
    const moved = board([
      shape('shape:a', { x: 99, props: { w: 100, h: 100, geo: 'rectangle', text: 'Kaede' } }),
    ]);
    const out = await planEntityUndo(undoOf('updateBoardShapes', patch, before), io(moved), {});
    expect(out.state).toBe('changed');
  });

  it('a board already as it was is nothing to do', async () => {
    const out = await planEntityUndo(undoOf('updateBoardShapes', patch, before), io(before), {});
    expect(out.state).toBe('nothing_to_do');
  });
});

describe('deleteBoardShapes', () => {
  it('makes again every shape and binding LegendKeeper’s answer lists, from the pre-image, the frame first', async () => {
    const frame = shape('shape:f', { type: 'frame', props: { w: 400, h: 300, name: 'Clan' } });
    const inFrame = shape('shape:in', { parentId: 'shape:f' });
    const arrow = shape('shape:arrow', { type: 'arrow', props: { text: 'sisters' } });
    const before = board(
      [frame, inFrame, arrow, shape('shape:other', { x: 300 })],
      [binding('binding:1', 'shape:arrow', 'shape:in')],
    );
    const undo = undoOf('deleteBoardShapes', { ids: ['shape:f'] }, before, {
      shapeIds: ['shape:in', 'shape:f'],
      bindingIds: ['binding:1'],
      version: 'v2',
    });
    const after = board([arrow, shape('shape:other', { x: 300 })], [], 'v2');
    const out = await planEntityUndo(undo, io(after), {});
    expect(out.state, JSON.stringify(out)).toBe('ready');
    const body = out.writes![0]!.params?.body as { shapes: Obj[]; bindings?: Obj[] };
    expect(out.writes![0]!.op).toBe('createBoardShapes');
    expect(body.shapes.map((s) => s.id)).toEqual(['shape:f', 'shape:in']);
    expect(body.bindings?.map((b) => b.id)).toEqual(['binding:1']);
  });

  it('a binding the board still holds (not in the answer) is left as it is; the shapes are made again', async () => {
    const a = shape('shape:a');
    const arrow = shape('shape:arrow', { type: 'arrow', props: { text: 'sisters' } });
    const kept = binding('binding:kept', 'shape:arrow', 'shape:a');
    const before = board([a, arrow], [kept]);
    // An answer that does not say which bindings went: those to the deleted shapes are worked out from the pre-image.
    const undo = undoOf('deleteBoardShapes', { ids: ['shape:a'] }, before, { version: 'v2' });
    const out = await planEntityUndo(undo, io(board([arrow], [kept], 'v2')), {});
    expect(out.state, JSON.stringify(out)).toBe('ready');
    const body = out.writes![0]!.params?.body as { shapes: Obj[]; bindings?: Obj[] };
    expect(body.shapes.map((x) => x.id)).toEqual(['shape:a']);
    expect(body.bindings).toBeUndefined();
  });
});
