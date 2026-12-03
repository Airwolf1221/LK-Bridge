/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any -- parsed JSON replies in tests */
/**
 * T1 (ADR 0091): the Skill Tree Builder's admin API, through the real server: create, load with its check, autosave
 * with the revision lock, the unsaved check, path costs, history and restore, export and import, delete. No
 * LegendKeeper request is made by any of it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startAdminStack, type AdminStack } from '../admin/helpers.js';
import { sampleTree } from './sample.js';

let stack: AdminStack;
const lkRequests: string[] = [];
beforeAll(async () => {
  stack = await startAdminStack();
  stack.hold((method, url) => {
    lkRequests.push(`${method} ${url}`);
    return false;
  });
});
afterAll(() => stack.close());

describe('the Skill Tree Builder API', () => {
  it('creates, saves, checks, costs, keeps history, exports, imports and deletes', async () => {
    const before = lkRequests.length;
    const made = await stack.post('/api/admin/skill-trees', {
      graphId: 'combat-sample',
      kind: 'combat',
      title: 'Combat',
    });
    expect(made.status).toBe(201);
    const id = made.json.id as string;

    const loaded = await stack.get(`/api/admin/skill-trees/${id}`);
    expect(loaded.json).toMatchObject({
      revision: 1,
      draft: { kind: 'combat' },
      check: { counts: { errors: 2 } },
    });

    const sample = sampleTree({ clusters: 2, ring: 4 });
    const saved = await stack.put(`/api/admin/skill-trees/${id}`, { baseRevision: 1, draft: sample });
    expect(saved.status).toBe(200);
    expect(saved.json.revision).toBe(2);
    expect(saved.json.check.counts).toMatchObject({ errors: 0, warnings: 0 });
    expect(saved.json.check.totals.byRegion.STR.total).toBeGreaterThan(0);

    const stale = await stack.put(`/api/admin/skill-trees/${id}`, { baseRevision: 1, draft: sample });
    expect(stale.status).toBe(409);
    expect(stale.json.error.code).toBe('REVISION_CONFLICT');

    const unsaved = await stack.post('/api/admin/skill-trees/check', {
      draft: {
        ...sample,
        nodes: [...sample.nodes, { nodeId: 'lost', category: 'minor', transit: true, status: 'blank' }],
      },
    });
    expect(
      unsaved.json.check.problems.some((p: any) => p.code === 'unreachable' && p.elements[0] === 'lost'),
    ).toBe(true);

    const paths = await stack.post(`/api/admin/skill-trees/${id}/paths`, { node: 'str-g0-m2' });
    expect(paths.json.paths[0]).toMatchObject({ rootId: 'str-entry' });

    const cp = await stack.post(`/api/admin/skill-trees/${id}/checkpoint`, { note: 'sample' });
    expect(cp.json.entry).toMatchObject({ reason: 'checkpoint', note: 'sample' });
    const history = await stack.get(`/api/admin/skill-trees/${id}/history`);
    expect(history.json.history.map((h: any) => h.reason)).toContain('created');
    const old = await stack.get(`/api/admin/skill-trees/${id}/history/${history.json.history.at(-1).id}`);
    expect(old.json.draft.nodes).toEqual([]);
    expect(
      (await stack.post(`/api/admin/skill-trees/${id}/restore`, { revisionId: cp.json.entry.id })).status,
    ).toBe(400);
    const restored = await stack.post(`/api/admin/skill-trees/${id}/restore`, {
      revisionId: cp.json.entry.id,
      confirm: true,
    });
    expect(restored.json.revision).toBe(3);

    const exported = await stack.get(`/api/admin/skill-trees/${id}/export`);
    expect(exported.headers.get('content-disposition')).toMatch(/combat-sample-v1\.skill-tree\.json/);
    const doc = exported.json;
    const copy = await stack.post('/api/admin/skill-trees/import', {
      document: JSON.stringify({ ...doc, definition: { ...doc.definition, version: 'v2' } }),
    });
    expect(copy.status).toBe(201);
    // The preview before replacing a tree: the file's tree and check, nothing saved; a file that is not JSON refused.
    const preview = await stack.post('/api/admin/skill-trees/import/preview', {
      document: JSON.stringify(doc),
    });
    expect(preview.json.tree).toMatchObject({ graphId: 'combat-sample', version: 'v1' });
    expect(preview.json.check.counts.errors).toBe(0);
    const bad = await stack.post('/api/admin/skill-trees/import/preview', { document: '{not json' });
    expect([bad.status, bad.json.error.code]).toEqual([400, 'INVALID_IMPORT']);
    expect((await stack.post('/api/admin/skill-trees/import', { document: doc, into: id })).status).toBe(400);
    expect(
      (await stack.post('/api/admin/skill-trees/import', { document: doc, into: id, confirm: true })).status,
    ).toBe(200);

    const list = await stack.get('/api/admin/skill-trees');
    expect(list.json.trees.map((t: any) => t.version).sort()).toEqual(['v1', 'v2']);
    expect(
      (await stack.post(`/api/admin/skill-trees/${copy.json.id}/delete`, { confirm: true })).json,
    ).toEqual({ ok: true });
    expect((await stack.get(`/api/admin/skill-trees/${copy.json.id}`)).status).toBe(404);
    expect(stack.audit().map((a) => a.action)).toEqual(
      expect.arrayContaining([
        'skilltree.create',
        'skilltree.restore',
        'skilltree.import',
        'skilltree.delete',
      ]),
    );
    expect(lkRequests.slice(before)).toEqual([]);
  });
});

describe('T2 (ADR 0092): agents’ suggestions on the owner’s side', () => {
  it('lists the review, rejects with a note, answers, reopens; the owner’s autosave is never refused for an agent', async () => {
    const before = lkRequests.length;
    const made = await stack.post('/api/admin/skill-trees', { graphId: 'review-sample', kind: 'combat' });
    const id = made.json.id as string;
    const sample = { ...sampleTree({ clusters: 1, ring: 3 }), graphId: 'review-sample' };
    expect((await stack.put(`/api/admin/skill-trees/${id}`, { baseRevision: 1, draft: sample })).status).toBe(
      200,
    );
    const project = (
      stack.db.prepare('SELECT project_id FROM skill_trees WHERE id = ?').get(id) as {
        project_id: string;
      }
    ).project_id;
    const s = stack.runtime.skillTreeSuggestions;
    const draft = stack.runtime.skillTrees.get(project, id).draft;
    const [a, q] = s.submit(
      { id, draft },
      [
        {
          node: 'str-g0-notable',
          rationale: 'Fits.',
          content: {
            effects: [
              {
                target: { type: 'grant', abilityId: 'iron-fist' },
                stackGroup: 'skill',
                kind: 'flat',
                value: '1',
              },
            ],
            ability: { name: 'Iron Fist', description: 'A blow.' },
          },
        },
        { node: 'agi-system', question: 'When is this granted?' },
      ],
      { principalId: 'client_x', label: 'Claude' },
    );

    const review = await stack.get(`/api/admin/skill-trees/review?tree=${id}`);
    expect(review.json.items.map((i: any) => [i.nodeId, i.kind, i.region])).toEqual(
      expect.arrayContaining([
        ['str-g0-notable', 'content', 'STR'],
        ['agi-system', 'question', 'AGI'],
      ]),
    );
    expect(review.json.agents).toEqual([{ id: 'client_x', label: 'Claude' }]);
    expect((await stack.get(`/api/admin/skill-trees/review?region=STR`)).json.items).toHaveLength(1);
    expect((await stack.get(`/api/admin/skill-trees/review?agent=nobody`)).json.items).toHaveLength(0);
    const list = await stack.get('/api/admin/skill-trees');
    expect(list.json.trees.find((t: any) => t.id === id).open).toEqual({ suggestions: 1, questions: 1 });

    // The autosave the owner sends after the agent wrote is the ordinary one: not refused.
    const saved = await stack.put(`/api/admin/skill-trees/${id}`, { baseRevision: 2, draft: sample });
    expect(saved.status).toBe(200);

    const noNote = await stack.post(`/api/admin/skill-trees/${id}/suggestions/${a!.id}/reject`, {});
    expect([noNote.status, noNote.json.error.code]).toEqual([400, 'NOTE_REQUIRED']);
    const rejected = await stack.post(`/api/admin/skill-trees/${id}/suggestions/${a!.id}/reject`, {
      note: 'Too plain.',
    });
    expect(rejected.json.suggestion).toMatchObject({ status: 'rejected', note: 'Too plain.' });
    const answered = await stack.post(`/api/admin/skill-trees/${id}/suggestions/${q!.id}/answer`, {
      note: 'At the first Pillar.',
    });
    expect(answered.json.suggestion).toMatchObject({ status: 'answered', note: 'At the first Pillar.' });
    const reopened = await stack.post(`/api/admin/skill-trees/${id}/suggestions/${a!.id}/reopen`, {});
    expect(reopened.json.suggestion.status).toBe('open');
    const forNode = await stack.get(
      `/api/admin/skill-trees/${id}/suggestions?status=open,answered&node=agi-system`,
    );
    expect(forNode.json.suggestions.map((x: any) => x.status)).toEqual(['answered']);
    expect((await stack.get(`/api/admin/skill-trees/${id}/suggestions?status=maybe`)).status).toBe(400);
    expect((await stack.get(`/api/admin/skill-trees/st_nothing/suggestions`)).status).toBe(404);
    expect(stack.audit().map((x) => x.action)).toEqual(
      expect.arrayContaining(['skilltree.suggestion.reject', 'skilltree.suggestion.answer']),
    );
    expect(lkRequests.slice(before)).toEqual([]);
  });
});
