/**
 * R4 A1-25 (ADR 0081, D2): a low-level row update sent as plain `{ text }` (updatePropertyRow, updateBlockRow,
 * updateBlockPropertyRow) was reverted with the pre-image's plain text, which drops the row's runs (a mention, a link,
 * marks). The Revert now writes the pre-image's `content`.
 */
import { describe, expect, it } from 'vitest';
import { planEntityUndo } from '../../src/review/entity-undo.js';
import { jobTargets, type JobRecord } from '../../src/review/targets.js';

type Obj = Record<string, unknown>;

const before = {
  id: 'row1',
  rank: 'a0',
  key: 'Ruler',
  content: [{ mention: { resourceId: 'page0001', name: 'Asagiri' } }, { text: ' (regent)', bold: true }],
  text: 'Asagiri (regent)',
};
const after = { id: 'row1', rank: 'a0', key: 'Ruler', content: [{ text: 'Nobody' }], text: 'Nobody' };

const CASES: readonly { op: string; path: Obj }[] = [
  { op: 'updatePropertyRow', path: { resourceId: 'r1', propertyId: 'pp1', rowId: 'row1' } },
  { op: 'updateBlockRow', path: { resourceId: 'r1', documentId: 'd1', blockId: 'kv1', rowId: 'row1' } },
  {
    op: 'updateBlockPropertyRow',
    path: { resourceId: 'r1', documentId: 'd1', blockId: 'ib1', propertyId: 'pp1', rowId: 'row1' },
  },
];

describe('a row written as plain text goes back with its runs', () => {
  for (const c of CASES)
    it(`${c.op}: the Revert writes the pre-image's content (its mention and its bold run)`, async () => {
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
            opId: c.op,
            opKind: 'write',
            status: 'succeeded',
            maybeSent: false,
            params: { path: c.path, body: { text: 'Nobody' } },
            options: {},
            result: after,
          },
        ],
        journal: [{ id: 1, stepNo: 1, opId: c.op, preImage: before, targetId: null }],
      } as unknown as JobRecord;
      const t = jobTargets(rec)[0]!;
      expect(t.kind).toBe('entity');
      if (t.kind !== 'entity') return;
      const out = await planEntityUndo(
        t.undo,
        { jobId: 'j1', read: () => Promise.resolve({ exists: true, body: { data: [after] } }) },
        {},
      );
      expect(out.state, JSON.stringify(out)).toBe('ready');
      const body = out.writes![0]!.params?.body as Obj;
      expect(body).toEqual({ content: before.content });
    });

  it('a row changed since the job (its runs, not only its words) is not overwritten', async () => {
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
          opId: 'updatePropertyRow',
          opKind: 'write',
          status: 'succeeded',
          maybeSent: false,
          params: { path: CASES[0]!.path, body: { text: 'Nobody' } },
          options: {},
          result: after,
        },
      ],
      journal: [{ id: 1, stepNo: 1, opId: 'updatePropertyRow', preImage: before, targetId: null }],
    } as unknown as JobRecord;
    const t = jobTargets(rec)[0]!;
    if (t.kind !== 'entity') throw new Error('not an entity target');
    const linked = { ...after, content: [{ text: 'Nobody', link: 'https://example.test' }] };
    const out = await planEntityUndo(
      t.undo,
      { jobId: 'j1', read: () => Promise.resolve({ exists: true, body: { data: [linked] } }) },
      {},
    );
    expect(out.state).toBe('changed');
  });
});
