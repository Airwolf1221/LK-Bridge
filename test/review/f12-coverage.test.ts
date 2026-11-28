/**
 * v3 F12 (ADR 0081, D2): the Revert coverage test. Every write kind an agent can cause, through the high-level tools,
 * `lk_api_write`, `lk_api_batch` or the `lk_op_*` tools, comes down to the registry's write operations and the bridge's
 * own steps. Each write operation has a Revert path (`REVERT_PATHS`) or is refused for agents with why
 * (`AGENT_REFUSED`); this test fails the moment one has neither (a new LegendKeeper operation included), so nothing is
 * ever written directly with no way back. The generic undo's table (`ENTITY_OPS`) only names operations with a path,
 * each kind it names can be read, and every refused operation is refused by the policy gate at scope `write`.
 */
import { describe, expect, it } from 'vitest';
import { operations } from '../../src/lk/registry.js';
import { jobTargets, type JobRecord } from '../../src/review/targets.js';
import { BATCH_UPLOAD_STEPS, INTERNAL_STEPS } from '../../src/jobs/internal-steps.js';
import { ENTITIES, ENTITY_OPS } from '../../src/review/entity-undo.js';
import { AGENT_REFUSED, REVERT_PATHS } from '../../src/review/write-kinds.js';
import { createPolicyGate } from '../../src/policy/gate.js';
import { policyOpMeta } from '../../src/jobs/policy.js';
import { requireOperation } from '../../src/lk/registry.js';
import type { PolicyStore } from '../../src/policy/store.js';

const writes = operations.filter((o) => o.kind !== 'read').map((o) => o.operationId);

describe('every write kind an agent can cause has a Revert path, or is refused for agents', () => {
  it('each write operation of the registry is in exactly one of the two tables', () => {
    const missing = writes.filter((op) => !(op in REVERT_PATHS) && !(op in AGENT_REFUSED));
    expect(missing, `write operations with no Revert path and no refusal: ${missing.join(', ')}`).toEqual([]);
    const both = writes.filter((op) => op in REVERT_PATHS && op in AGENT_REFUSED);
    expect(both).toEqual([]);
  });

  it('the tables name only real write operations, each with its path in words', () => {
    for (const op of [...Object.keys(REVERT_PATHS), ...Object.keys(AGENT_REFUSED)]) {
      expect(writes, op).toContain(op);
      expect((REVERT_PATHS[op] ?? AGENT_REFUSED[op])!.length, op).toBeGreaterThan(10);
    }
  });

  it('the generic undo handles only operations with a path, and can read every kind it names', () => {
    for (const [op, e] of Object.entries(ENTITY_OPS)) {
      expect(REVERT_PATHS, op).toHaveProperty(op);
      const def = ENTITIES[e.entity];
      expect(def.get ?? def.list, `${e.entity} has a read`).toBeDefined();
      requireOperation((def.get ?? def.list)!);
      if (e.action === 'create' || e.action === 'restore')
        expect(def.remove, `${op}: undone by a delete`).toBeDefined();
      if (e.action === 'update') expect(def.update, op).toBe(op);
      if (e.action === 'delete' && e.entity !== 'resource' && e.entity !== 'document' && e.entity !== 'asset')
        expect(def.create, `${op}: undone by making it again`).toBeDefined();
      for (const step of [def.create, def.update, def.remove, def.restore].filter((x): x is string => !!x))
        requireOperation(step);
    }
  });

  it('the bridge’s own steps write nothing to LegendKeeper but an upload, which a placement’s Revert covers', () => {
    // Checks, verifies, records and Last Major Revision decisions: the bridge's own database (a record goes back with the
    // target it records, a chronology change's or a lifecycle change's). The upload's PUT and check: `createImageAsset`.
    expect([...INTERNAL_STEPS].sort()).toEqual([
      'bridge.expect',
      'bridge.lmr',
      'bridge.record',
      'bridge.verify',
    ]);
    expect([...BATCH_UPLOAD_STEPS].sort()).toEqual(['upload_image.put', 'upload_image.verify']);
    expect(REVERT_PATHS.createImageAsset).toMatch(/placement|upload/);
  });

  it('every refused operation is refused by the policy gate for an agent at scope write, naming why', () => {
    const store = {
      version: 1,
      now: () => 0,
      lookupPrincipal: (id: string) => ({
        principal: { principalId: id, profile: 'agent', label: 'agent' },
        profileId: 'p1',
        scope: 'write' as const,
        showLowLevelTools: false,
        active: true,
      }),
    } as unknown as PolicyStore;
    const gate = createPolicyGate({ store, allowMemberAdmin: true, proposalState: () => undefined });
    const principal = { principalId: 'pat_agent', profile: 'agent', label: 'agent' };
    for (const op of Object.keys(AGENT_REFUSED)) {
      const d = gate.authorize(
        principal,
        policyOpMeta(requireOperation(op), {}),
        {},
        {
          origin: { kind: 'mcp', tool: 'lk_api_write', principal },
          project: 'p',
          jobKind: 'single_op',
        },
      );
      expect(d.decision, op).toBe('deny');
      expect(d.decision === 'deny' ? d.reason : '', op).toContain('member administration');
    }
    // An ordinary write at scope write: allowed (direct).
    const ok = gate.authorize(
      principal,
      policyOpMeta(requireOperation('deleteResource'), {}),
      {},
      {
        origin: { kind: 'mcp', tool: 'delete_resource', principal },
        project: 'p',
        jobKind: 'single_op',
      },
    );
    expect(ok).toEqual({ decision: 'allow' });
  });
});

/**
 * R4 A1-22: what each write leaves in the journal and its step (as the engine keeps them for an agent's `lk_api_write`):
 * its body, LegendKeeper's answer and the pre-image. Every operation with a Revert path has one here, so a path the table
 * claims must really plan.
 */
const para = (id: string) => ({ id, kind: 'paragraph', content: [{ text: id }] });
const PAGE = [para('b0'), para('b1')];
const FIXTURES: Readonly<Record<string, { body?: unknown; result?: unknown; pre?: unknown }>> = {
  replaceDocumentBlocks: { body: { blocks: [para('b1')] }, pre: { blocks: PAGE } },
  insertBlock: { body: { block: para('b9'), after: 'b1' } },
  replaceBlock: { body: { kind: 'paragraph', content: [] }, pre: para('b1') },
  updateBlock: { body: { content: [] }, pre: para('b1') },
  deleteBlock: { pre: { ...para('b1'), documentBlocks: PAGE } },
  moveBlock: { body: { before: 'b0' }, pre: { documentBlocks: PAGE } },
  assignBlockIds: {},
  createPropertyRow: { body: { key: 'k', text: 'v' }, result: { id: 'row2' } },
  updatePropertyRow: {
    body: { text: 'v2' },
    pre: { id: 'row1', key: 'k', text: 'v', content: [{ text: 'v' }] },
  },
  deletePropertyRow: { pre: { id: 'row1', key: 'k', text: 'v', content: [{ text: 'v' }] } },
  createProperty: { body: { kind: 'keyValue', title: 'T' }, result: { id: 'pp2' } },
  updateProperty: { body: { title: 'T2' }, pre: { id: 'pp1', title: 'T' } },
  deleteProperty: { pre: { id: 'pp1', kind: 'keyValue', title: 'T', rows: [] } },
  createBlockRow: { body: { key: 'k', text: 'v' }, result: { id: 'row2' } },
  updateBlockRow: {
    body: { text: 'v2' },
    pre: { id: 'row1', key: 'k', text: 'v', content: [{ text: 'v' }] },
  },
  deleteBlockRow: { pre: { id: 'row1', key: 'k', text: 'v', content: [{ text: 'v' }] } },
  createBlockProperty: { body: { kind: 'keyValue', title: 'T' }, result: { id: 'pp2' } },
  updateBlockProperty: { body: { title: 'T2' }, pre: { id: 'pp1', title: 'T' } },
  deleteBlockProperty: { pre: { id: 'pp1', kind: 'keyValue', title: 'T', rows: [] } },
  createBlockPropertyRow: { body: { key: 'k', text: 'v' }, result: { id: 'row2' } },
  updateBlockPropertyRow: {
    body: { text: 'v2' },
    pre: { id: 'row1', key: 'k', text: 'v', content: [{ text: 'v' }] },
  },
  deleteBlockPropertyRow: { pre: { id: 'row1', key: 'k', text: 'v', content: [{ text: 'v' }] } },
  createResource: { body: { id: 'newpage1', name: 'X', parentId: 'r0' }, result: { id: 'newpage1' } },
  createManyResources: { body: { resources: [{ id: 'newpage1', name: 'X' }] } },
  createResourceFromTemplate: { body: { id: 'newpage1', templateId: 't1', parentId: 'r0' } },
  saveResourceAsTemplate: { body: { id: 'tpl00001', name: 'T' }, result: { id: 'tpl00001' } },
  updateResource: { body: { name: 'Y' }, pre: { id: 'r1', name: 'X', tags: [] } },
  moveResource: { body: { parentId: 'r9' }, pre: { id: 'r1', parentId: 'r0', rank: 'a' } },
  deleteResource: { pre: { id: 'r1', name: 'X', copy: { snapshotId: 's1', pages: 1 } } },
  restoreResource: { result: { id: 'r1' } },
  createDocument: { body: { name: 'D', type: 'page' }, result: { id: 'd2' } },
  updateDocument: { body: { name: 'D2' }, pre: { id: 'd1', name: 'D' } },
  deleteDocument: { pre: { copy: { snapshotId: 's1', pages: 1 } } },
  restoreDocument: { result: { id: 'd1' } },
  createLane: { body: { id: 'lane0002', name: 'L' } },
  updateLane: { body: { name: 'L2' }, pre: { id: 'lane1', name: 'L' } },
  deleteLane: { pre: { id: 'lane1', name: 'L', events: [] } },
  createEvent: { body: { id: 'evt00002', name: 'E', laneId: 'lane1', start: 1 } },
  updateEvent: { body: { name: 'E2' }, pre: { id: 'ev1', name: 'E' } },
  deleteEvent: { pre: { id: 'ev1', name: 'E', laneId: 'lane1', start: 1 } },
  createFeature: { body: { id: 'feat0002', type: 'pin', pos: [0, 0] } },
  updateFeature: { body: { name: 'F2' }, pre: { id: 'f1', name: 'F' } },
  deleteFeature: { pre: { id: 'f1', name: 'F', type: 'pin' } },
  replaceBoardContent: { body: { shapes: [] }, pre: { version: 'v1', shapes: [] } },
  createBoardShapes: { body: { shapes: [{ id: 'shape:n', type: 'geo' }] } },
  updateBoardShapes: {
    body: { shapes: [{ id: 'shape:a', x: 10 }] },
    pre: { version: 'v1', shapes: [{ id: 'shape:a', typeName: 'shape', type: 'geo', x: 0 }] },
  },
  deleteBoardShapes: {
    body: { ids: ['shape:a'] },
    pre: { version: 'v1', shapes: [{ id: 'shape:a', typeName: 'shape', type: 'geo', x: 0 }] },
  },
  createAssetFolder: { body: { name: 'Folder' }, result: { id: 'fold2', type: 'FOLDER' } },
  createImageUpload: { body: { contentType: 'image/png', contentLength: 1, contentHash: 'x' } },
  createImageAsset: {
    body: { uploadKey: 'k', name: 'img', folderId: 'fold1' },
    result: { id: 'a2', folderId: 'fold1', type: 'IMAGE' },
  },
  updateAsset: {
    body: { name: 'renamed' },
    pre: { id: 'a1', name: 'a', folderId: 'fold1', isHidden: false },
  },
  deleteAsset: { pre: { id: 'a1', name: 'a', type: 'IMAGE', folderId: 'fold1', keptBytes: { sha256: 'x' } } },
  createCalendar: { body: { name: 'C' }, result: { id: 'c2' } },
  updateCalendar: { body: { name: 'C2' }, pre: { id: 'c1', name: 'C' } },
  deleteCalendar: { pre: { id: 'c1', name: 'C' } },
};

describe('R4 A1-22: every write operation with a Revert path really plans one', () => {
  it('each has a fixture of what the engine keeps for it', () => {
    expect(Object.keys(FIXTURES).sort()).toEqual(Object.keys(REVERT_PATHS).sort());
  });

  it('as an agent’s lk_api_write, jobTargets gives every one a way back (or says why there is nothing to put back)', () => {
    const job = {
      id: 'j1',
      projectId: 'p',
      principalId: 'pat_agent',
      approvedBy: null,
      origin: { kind: 'mcp', tool: 'lk_api_write' },
    } as unknown as JobRecord['job'];
    const ids: Record<string, string> = {
      resourceId: 'r1',
      documentId: 'd1',
      blockId: 'b1',
      propertyId: 'pp1',
      rowId: 'row1',
      laneId: 'lane1',
      eventId: 'ev1',
      featureId: 'f1',
      assetId: 'a1',
      calendarId: 'c1',
    };
    const none: string[] = [];
    for (const op of writes.filter((x) => x in REVERT_PATHS)) {
      const def = requireOperation(op);
      const f = FIXTURES[op] ?? {};
      const path = Object.fromEntries(
        [...def.pathTemplate.matchAll(/\{(\w+)\}/g)]
          .map((m) => m[1]!)
          .filter((n) => n !== 'projectId')
          .map((n) => [n, ids[n] ?? n]),
      );
      const rec = {
        job,
        steps: [
          {
            stepNo: 1,
            opId: op,
            opKind: def.kind,
            status: 'succeeded',
            maybeSent: false,
            params: { path, ...(f.body !== undefined ? { body: f.body } : {}) },
            options: {},
            result: f.result ?? {},
          },
        ],
        journal: [{ id: 1, stepNo: 1, opId: op, preImage: f.pre ?? null, targetId: null }],
        chronology: null,
      } as unknown as JobRecord;
      const targets = jobTargets(rec);
      const bad = targets.filter((t) => t.kind === 'none' && !t.coveredBy);
      // A write that changes nothing in LegendKeeper (a signed upload address) has nothing to revert at all.
      if (bad.length > 0 || (targets.length === 0 && !/^nothing to revert/.test(REVERT_PATHS[op]!)))
        none.push(
          `${op} (${REVERT_PATHS[op]}): ${bad.map((t) => (t.kind === 'none' ? t.reason : '')).join('; ')}`,
        );
    }
    expect(none, `claimed in REVERT_PATHS but not revertible:\n${none.join('\n')}`).toEqual([]);
  });
});
