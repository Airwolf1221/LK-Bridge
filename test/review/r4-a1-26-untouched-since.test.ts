/**
 * R4 A1-26 (ADR 0081, D2): Revert of a creation deletes what the job made only while it is untouched since. Only pages
 * were checked for a new version and new children, so a document whose content moved on, a lane with events added since
 * and a property with rows added since were deleted as untouched. Now the check also compares the entity's version and
 * what depends on it: a document's content (its version, or that it is still empty), a lane's events, a property's rows,
 * a map folder's features.
 */
import { describe, expect, it } from 'vitest';
import { planEntityUndo } from '../../src/review/entity-undo.js';
import type { PlanIo } from '../../src/review/revert-plan.js';
import { jobTargets, type JobRecord } from '../../src/review/targets.js';
import type { OpParams } from '../../src/jobs/types.js';

type Obj = Record<string, unknown>;

const step = (stepNo: number, opId: string, params: Obj, result: unknown) => ({
  stepNo,
  opId,
  opKind: 'write',
  status: 'succeeded',
  maybeSent: false,
  params,
  options: {},
  result,
});
/** The generic undo of the job's first target (an agent's lk_api_batch). */
function undoOf(steps: ReturnType<typeof step>[]) {
  const rec = {
    job: {
      id: 'j1',
      projectId: 'p',
      principalId: 'pat_agent',
      approvedBy: null,
      origin: { kind: 'mcp', tool: 'lk_api_batch' },
    },
    chronology: null,
    steps,
    journal: [],
  } as unknown as JobRecord;
  const t = jobTargets(rec).find((x) => x.kind === 'entity' && x.undo.action === 'create');
  if (t?.kind !== 'entity') throw new Error('no creation target');
  return t.undo;
}
/** LegendKeeper as it is now: an answer per read. */
const io = (answers: Record<string, unknown>): PlanIo => ({
  jobId: 'j1',
  read: (op: string, _params: OpParams) =>
    Promise.resolve(op in answers ? { exists: true, body: answers[op] } : { exists: false, body: null }),
});
const plan = (steps: ReturnType<typeof step>[], answers: Record<string, unknown>) =>
  planEntityUndo(undoOf(steps), io(answers), {});

const doc = { id: 'doc00001', name: 'Notes', type: 'page', rank: 'a0', isHidden: false };
const docPath = { path: { resourceId: 'r1' }, body: { name: 'Notes', type: 'page' } };

describe('a document the job made', () => {
  it('whose content has moved on since the version the job left is kept', async () => {
    const out = await plan([step(1, 'createDocument', docPath, { ...doc, version: 'v1' })], {
      getDocument: doc,
      getDocumentBlocks: {
        id: doc.id,
        version: 'v57',
        blocks: [{ id: 'p1', kind: 'paragraph', content: [] }],
      },
    });
    expect(out.state, out.detail).toBe('changed');
  });

  it('written since, when the job left it empty, is kept; still empty, it is deleted again', async () => {
    const made = [step(1, 'createDocument', docPath, doc)];
    const written = await plan(made, {
      getDocument: doc,
      getDocumentBlocks: {
        id: doc.id,
        version: 'v3',
        blocks: [{ id: 'p1', kind: 'paragraph', content: [{ text: 'x' }] }],
      },
    });
    expect(written.state, written.detail).toBe('changed');
    const empty = await plan(made, {
      getDocument: doc,
      getDocumentBlocks: { id: doc.id, version: 'v1', blocks: [] },
    });
    expect(empty.state, empty.detail).toBe('ready');
  });

  it('at the version the job left it (its own text written after it made it) is deleted again', async () => {
    const out = await plan(
      [
        step(1, 'createDocument', docPath, doc),
        step(
          2,
          'replaceDocumentBlocks',
          {
            path: { resourceId: 'r1', documentId: doc.id },
            body: { blocks: [{ id: 'p1', kind: 'paragraph', content: [] }] },
          },
          { id: doc.id, version: 'v2' },
        ),
      ],
      {
        getDocument: doc,
        getDocumentBlocks: {
          id: doc.id,
          version: 'v2',
          blocks: [{ id: 'p1', kind: 'paragraph', content: [] }],
        },
      },
    );
    expect(out.state, out.detail).toBe('ready');
  });
});

describe('what depends on a creation', () => {
  const where = { resourceId: 'r1', documentId: 'd1' };

  it('a lane with an event added since is kept; with only the job’s own events it goes', async () => {
    const lane = { id: 'lane0009', name: 'Rumours', rank: 'a', size: 'sm' };
    const steps = [
      step(1, 'createLane', { path: where, body: { id: lane.id, name: lane.name } }, lane),
      step(
        2,
        'createEvent',
        { path: where, body: { id: 'evt00009', laneId: lane.id, name: 'Mine', start: 1 } },
        {},
      ),
    ];
    const mine = { id: 'evt00009', laneId: lane.id, name: 'Mine', start: 1 };
    const kept = await plan(steps, {
      getLane: lane,
      listEvents: { data: [mine, { id: 'evt00010', laneId: lane.id, name: 'Added since', start: 2 }] },
    });
    expect(kept.state, kept.detail).toBe('changed');
    const goes = await plan(steps, { getLane: lane, listEvents: { data: [mine] } });
    expect(goes.state, goes.detail).toBe('ready');
  });

  it('a property with a row added since is kept', async () => {
    const prop = { id: 'prop0009', kind: 'keyValue', title: 'Notes', rank: 'a9', display: 'list', rows: [] };
    const steps = [
      step(
        1,
        'createProperty',
        { path: { resourceId: 'r1' }, body: { kind: 'keyValue', title: 'Notes' } },
        prop,
      ),
    ];
    const out = await plan(steps, {
      getProperty: { ...prop, rows: [{ id: 'row9', rank: 'a0', key: 'Added', content: [], text: '' }] },
    });
    expect(out.state, out.detail).toBe('changed');
    const untouched = await plan(steps, { getProperty: prop });
    expect(untouched.state, untouched.detail).toBe('ready');
  });

  it('a map folder with a feature put in it since is kept', async () => {
    const folder = { id: 'fold0009', type: 'folder', name: 'Shrines', rank: 'a0' };
    const steps = [
      step(
        1,
        'createFeature',
        { path: where, body: { id: folder.id, type: 'folder', name: 'Shrines' } },
        folder,
      ),
    ];
    const out = await plan(steps, {
      getFeature: folder,
      listFeatures: { data: [folder, { id: 'pinn0009', type: 'pin', name: 'Torii', parentId: folder.id }] },
    });
    expect(out.state, out.detail).toBe('changed');
  });

  it('an entity whose own version moved on since the job made it (a calendar) is kept', async () => {
    const cal = { id: 'cal00009', name: 'Moons', version: 'c1' };
    const out = await plan([step(1, 'createCalendar', { body: { name: 'Moons' } }, cal)], {
      listCalendars: { data: [{ ...cal, version: 'c4' }] },
    });
    expect(out.state, out.detail).toBe('changed');
  });
});
