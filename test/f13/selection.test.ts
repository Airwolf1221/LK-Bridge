/**
 * v3 F13 (ADR 0083, C3): the selection of a multi-item plan's items, as pure functions (src/jobs/selection.ts): stable
 * ids across two plans whose new pages got different minted ids; `planVersion` the same on the same state and
 * different once a page changed; `only` and `exclude` (never both); unknown ids; a dependency missing from `only`;
 * dependants dropped with what they need, and listed.
 */
import { describe, expect, it } from 'vitest';
import { applySelection, selectionOf } from '../../src/jobs/selection.js';
import type { PlanItem } from '../../src/jobs/items.js';
import type { StepSpec } from '../../src/jobs/types.js';

/** A plan: a new index (minted id `idx`), a page under it (`pg`), and an edit of an existing page at `version`. */
function plan(idx: string, pg: string, version = 'v1') {
  const steps: StepSpec[] = [
    { op: 'bridge.expect', params: { body: { checks: [] } } },
    {
      op: 'createResourceFromTemplate',
      params: { body: { id: idx, name: '[INDEX] Moravia', templateId: 't1', parentId: 'root0001' } },
      items: [`page:${idx}`],
    },
    {
      op: 'createResourceFromTemplate',
      params: { body: { id: pg, name: '[BSRC] Moravia - Continent', templateId: 't2', parentId: idx } },
      items: [`page:${pg}`],
    },
    {
      op: 'replaceDocumentBlocks',
      params: {
        path: { resourceId: 'exist001', documentId: 'doc00001' },
        ifMatch: version,
        body: { blocks: [] },
      },
      items: ['existing:exist001'],
    },
  ];
  const items: PlanItem[] = [
    {
      id: `page:${idx}`,
      kind: 'new_index',
      group: 'New pages',
      label: `New page [INDEX] Moravia`,
      dependsOn: [],
      selected: true,
    },
    {
      id: `page:${pg}`,
      kind: 'new_page',
      group: 'New pages',
      label: 'New page [BSRC] Moravia - Continent',
      diff: { after: `see lk://resources/${idx}` },
      dependsOn: [`page:${idx}`],
      selected: true,
    },
    {
      id: 'existing:exist001',
      kind: 'page_change',
      group: 'Changes',
      label: 'Arkona: a routing line',
      dependsOn: [],
      selected: true,
    },
  ];
  return { steps, items };
}

describe('stable ids and planVersion', () => {
  it('two plans with different minted ids: the same ids and planVersion', () => {
    const a = plan('aaaaaaa1', 'aaaaaaa2');
    const b = plan('bbbbbbb1', 'bbbbbbb2');
    const va = selectionOf(a.items, a.steps).view;
    const vb = selectionOf(b.items, b.steps).view;
    expect(va.items.map((i) => i.id)).toEqual([
      'page:new:moravia',
      'page:new:moravia-continent',
      'existing:exist001',
    ]);
    expect(vb.items.map((i) => i.id)).toEqual(va.items.map((i) => i.id));
    expect(vb.planVersion).toBe(va.planVersion);
    expect(va.items[1]!.dependsOn).toEqual(['page:new:moravia']);
  });

  it('a page changed since: another planVersion, and the call is refused with PLAN_CHANGED', () => {
    const a = plan('aaaaaaa1', 'aaaaaaa2', 'v1');
    const b = plan('bbbbbbb1', 'bbbbbbb2', 'v2');
    const va = selectionOf(a.items, a.steps).view;
    expect(selectionOf(b.items, b.steps).view.planVersion).not.toBe(va.planVersion);
    const r = applySelection('t', b.items, b.steps, {
      exclude: ['existing:exist001'],
      planVersion: va.planVersion,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe('PLAN_CHANGED');
      expect(r.error.planVersion).toBe(selectionOf(b.items, b.steps).view.planVersion);
    }
  });
});

describe('only and exclude', () => {
  const p = plan('ccccccc1', 'ccccccc2');
  const v = selectionOf(p.items, p.steps).view;

  it('exclude takes the dependants with it, and lists them; the kept steps only', () => {
    const r = applySelection('t', p.items, p.steps, {
      exclude: ['page:new:moravia'],
      planVersion: v.planVersion,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.items.map((i) => i.id)).toEqual(['existing:exist001']);
    expect(r.leftOut.map((x) => x.id)).toEqual(['page:new:moravia', 'page:new:moravia-continent']);
    expect(r.leftOut[1]!.because).toMatch(/needs page:new:moravia/);
    expect(r.steps.map((s) => s.op)).toEqual(['bridge.expect', 'replaceDocumentBlocks']);
  });

  it('only without what an item needs is refused, naming it; with it, exactly those run', () => {
    const short = applySelection('t', p.items, p.steps, {
      only: ['page:new:moravia-continent'],
      planVersion: v.planVersion,
    });
    expect(short.ok).toBe(false);
    if (!short.ok) {
      expect(short.error.code).toBe('ITEM_NEEDS');
      expect(short.error.message).toContain('page:new:moravia-continent needs page:new:moravia');
    }
    const r = applySelection('t', p.items, p.steps, {
      only: ['page:new:moravia', 'page:new:moravia-continent'],
      planVersion: v.planVersion,
    });
    expect(r.ok).toBe(true);
    if (r.ok)
      expect(r.steps.map((s) => s.op)).toEqual([
        'bridge.expect',
        'createResourceFromTemplate',
        'createResourceFromTemplate',
      ]);
  });

  it('refused: both, neither version, an unknown id, a plan with no items, nothing left', () => {
    const codes = [
      applySelection('t', p.items, p.steps, {
        only: ['existing:exist001'],
        exclude: ['page:new:moravia'],
        planVersion: v.planVersion,
      }),
      applySelection('t', p.items, p.steps, { exclude: ['existing:exist001'] }),
      applySelection('t', p.items, p.steps, { exclude: ['nope'], planVersion: v.planVersion }),
      applySelection('t', null, p.steps, { exclude: ['nope'], planVersion: v.planVersion }),
      applySelection('t', p.items, p.steps, {
        exclude: ['page:new:moravia', 'existing:exist001'],
        planVersion: v.planVersion,
      }),
    ].map((r) => (r.ok ? 'ok' : r.error.code));
    expect(codes).toEqual([
      'INVALID_PARAMS',
      'PLAN_VERSION_REQUIRED',
      'ITEM_UNKNOWN',
      'ITEMS_UNAVAILABLE',
      'NOTHING_SELECTED',
    ]);
  });
});
