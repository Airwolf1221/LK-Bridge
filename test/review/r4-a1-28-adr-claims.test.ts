/**
 * R4 A1-28: the tests ADR 0081 claims ("Tests": "a propose verdict on a direct request denied", "delete copies with the
 * refusal"), which did not exist:
 *
 * - D1: a stub guard that proposes on a direct request is denied, by `combineGuards` and by the engine itself (fail
 *   closed: a guard that still says "propose" is a bridge fault, reported, never a silent proposal);
 * - D3: a copier that cannot take the copy refuses the delete (`DELETE_COPY_FAILED`), and nothing is deleted;
 * - D3: a cascade past `DELETE_COPY_MAX_PAGES` is refused, naming the limit, before any page is copied.
 */
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';
import type { DeleteCopier } from '../../src/jobs/index.js';
import { combineGuards, type WriteGuard, type WriteGuardEntry } from '../../src/jobs/write-guard.js';
import { createDeleteCopier, DELETE_COPY_MAX_PAGES } from '../../src/snapshots/delete-copy.js';
import type { SnapshotService } from '../../src/snapshots/service.js';
import { PROJECT } from '../tools/helpers.js';
import { S, snapshotsWorld, type SnapshotsWorld } from '../snapshots/world.js';

type Obj = Record<string, unknown>;

/** A guard that asks for a proposal whatever it is shown (a bridge fault once a request is direct). */
const proposing = (decision: 'propose' | 'propose_canonical'): WriteGuard => ({
  entry: () => ({ decision, reason: 'a stub that always proposes', changes: [] }),
});
const entry = (direct: boolean): WriteGuardEntry => ({
  project: 'p',
  principal: { principalId: 'pat_agent', profile: 'agent', label: 'agent' },
  origin: { kind: 'mcp', tool: 'lk_api_write' },
  jobKind: 'single_op',
  items: [{ op: 'updateResource', params: { path: { resourceId: 'r1' }, body: { name: 'X' } }, options: {} }],
  gate: 'allow',
  ...(direct ? { direct: true } : {}),
});

describe('D1: a propose verdict on a direct request is denied', () => {
  it('by combineGuards: a direct request is answered allow or deny, never a proposal', async () => {
    for (const decision of ['propose', 'propose_canonical'] as const) {
      const g = combineGuards({ entry: () => ({ decision: 'allow' }) }, proposing(decision));
      const v = await g.entry(entry(true));
      expect(v.decision, decision).toBe('deny');
      expect(v.decision === 'deny' ? v.reason : '', decision).toMatch(/bridge fault/);
      // Not direct (scope propose, or the bridge's own forced proposal): the proposal stands.
      expect((await g.entry(entry(false))).decision, decision).toBe(decision);
    }
  });
});

let w: SnapshotsWorld;
let agent: Client;

beforeAll(async () => {
  w = await snapshotsWorld({
    seed: (world) => {
      world.repo.seed({ id: 'a28guard', name: 'Guarded Page', parentId: S.locations, tags: ['test'] });
      world.repo.seed({ id: 'a28copy1', name: 'Copy Refused', parentId: S.locations, tags: ['test'] });
    },
  });
  const t = w.stack.newToken('r4-a1-28-agent', 'write');
  w.stack.runtime.policy.commands.setShowLowLevelTools('owner', t.profileId, true);
  agent = await w.stack.connect(t.token);
});
afterAll(async () => w?.close());

const rt = () => w.stack.runtime;
const proposals = () => (w.stack.db.prepare('SELECT COUNT(*) AS n FROM proposals').get() as { n: number }).n;

describe('D1, in the engine', () => {
  it('an agent’s direct write a guard asks to propose is refused (POLICY_DENIED), and no proposal is made', async () => {
    const engine = rt().engine as unknown as {
      writeGuard?: WriteGuard;
      setWriteGuard(g: WriteGuard): () => void;
    };
    const guard = engine.writeGuard;
    for (const decision of ['propose', 'propose_canonical'] as const) {
      engine.setWriteGuard(proposing(decision));
      try {
        const before = proposals();
        const r = await w.stack.call(agent, 'lk_api_write', {
          project: 'test',
          operationId: 'updateResource',
          params: { path: { resourceId: 'a28guard' }, body: { name: 'Renamed by a stub' } },
        });
        expect(r.isError, `${decision}: ${r.text}`).toBe(true);
        expect(r.text, decision).toMatch(/POLICY_DENIED/);
        expect(r.text, decision).toMatch(/bridge fault/);
        expect(proposals(), decision).toBe(before);
        expect(w.repo.live('a28guard')!.name).toBe('Guarded Page');
      } finally {
        if (guard) engine.setWriteGuard(guard);
      }
    }
  });
});

describe('D3: no delete without its copy', () => {
  it('a copier that cannot take the copy refuses the delete (DELETE_COPY_FAILED): nothing is deleted', async () => {
    const svc = rt().snapshots;
    const spy = vi.spyOn(svc, 'captureNodes').mockRejectedValueOnce(new Error('the store refused the copy'));
    try {
      const r = await w.stack.call(agent, 'delete_resource', {
        project: 'test',
        page: 'a28copy1',
        confirm: true,
      });
      expect(r.isError, r.text).toBe(true);
      const err = (r.body.error ?? {}) as Record<string, unknown>;
      expect(err.code, r.text).toBe('DELETE_COPY_FAILED');
      const job = await rt().engine.wait(PROJECT, String(err.jobId), 25_000);
      expect(job.status, r.text).toBe('failed');
      expect(job.lastError?.code, JSON.stringify(job.lastError)).toBe('DELETE_COPY_FAILED');
      expect(job.lastError?.message).toMatch(/the store refused the copy/);
    } finally {
      spy.mockRestore();
    }
    expect(w.repo.live('a28copy1'), 'the page is still there').toBeTruthy();
    expect(
      (
        w.stack.db
          .prepare('SELECT COUNT(*) AS n FROM delete_copies WHERE resource_id = ?')
          .get('a28copy1') as {
          n: number;
        }
      ).n,
    ).toBe(0);
  });

  it(`a cascade of more than ${DELETE_COPY_MAX_PAGES} pages is refused, naming the limit, before anything is copied`, async () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    const captured: unknown[] = [];
    const copier: DeleteCopier = createDeleteCopier({
      db,
      snapshots: () =>
        ({
          captureNodes: (...a: unknown[]) => {
            captured.push(a);
            return Promise.resolve({ changed: true, snapshotId: 's1', reads: 0, summary: '' });
          },
        }) as unknown as SnapshotService,
      now: () => 0,
    });
    // One page with more children than the bridge copies before one delete, listed 100 at a time.
    const kids = Array.from({ length: DELETE_COPY_MAX_PAGES + 1 }, (_, i) => ({
      id: `kid${String(i).padStart(5, '0')}`,
      name: `Page ${i}`,
      parentId: 'root0001',
    }));
    let listings = 0;
    const read = (op: string, params: { query?: Obj }): Promise<unknown> => {
      if (op === 'getResource') return Promise.resolve({ id: 'root0001', name: 'Root', parentId: null });
      if (op !== 'listResources') return Promise.resolve({ data: [] });
      if (params.query?.parentId !== 'root0001') return Promise.resolve({ data: [], hasMore: false });
      listings++;
      const at = Number(params.query.cursor ?? 0);
      const more = at + 100 < kids.length;
      return Promise.resolve({
        data: kids.slice(at, at + 100),
        hasMore: more,
        nextCursor: more ? String(at + 100) : null,
      });
    };
    await expect(
      copier({
        job: {
          id: 'j1',
          projectId: 'p',
          principalId: 'pat_agent',
          origin: { kind: 'mcp', tool: 'delete_resource' },
        },
        step: { stepNo: 1 },
        opId: 'deleteResource',
        params: { path: { resourceId: 'root0001' }, query: { cascade: true } },
        read: read as never,
      } as unknown as Parameters<DeleteCopier>[0]),
    ).rejects.toMatchObject({
      code: 'DELETE_COPY_FAILED',
      message: expect.stringContaining(`more than ${DELETE_COPY_MAX_PAGES} pages`) as unknown,
    });
    expect(listings).toBeGreaterThan(9);
    expect(captured, 'nothing copied').toHaveLength(0);
    db.close();
  });
});
