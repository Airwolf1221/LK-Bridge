/**
 * T1 (ADR 0091): the Skill Tree Builder's editing operations on the dashboard (pure functions over a draft), and the
 * canvas's geometry. The cross-check at the end runs the bridge's own check on drafts the operations made: moving,
 * grouping, snapping, labelling and colouring change the layout only, so the definition's digest never moves.
 */
import { describe, expect, it } from 'vitest';
import { checkDraft } from '../../src/skilltrees/check';
import { draftShape } from '../../src/skilltrees/model';
import {
  addGroup,
  addNode,
  addRoot,
  applyStat,
  approve,
  arcOf,
  clearContent,
  connect,
  copy,
  deleteElements,
  deleteGroup,
  disconnect,
  moveElements,
  moveGroup,
  nearestSlot,
  newId,
  paste,
  placeElement,
  renameElement,
  search,
  setOrbits,
  setRegion,
  slotPosition,
  stamp,
  statFor,
  statLabel,
  statOf,
  statProblem,
  updateGroup,
  type Draft,
  type DraftNode,
} from '../../ui/src/skilltree/model';
import {
  buildScene,
  elementsIn,
  fitView,
  hitEdge,
  hitElement,
  hitGroup,
  minimapFrame,
  toScreen,
  toWorld,
  zoomAt,
} from '../../ui/src/skilltree/render';

const NOW = 1_800_000_000_000;

const node = (nodeId: string, o: Partial<DraftNode> = {}): DraftNode => ({
  nodeId,
  category: 'minor',
  region: 'STR',
  price: '1',
  transit: true,
  hiddenOffer: false,
  lkRef: null,
  status: 'approved',
  intent: '',
  content: { effects: [{ target: 'STR', stackGroup: 'skill', kind: 'flat', value: '1', applicability: [] }] },
  author: 'owner',
  contentAt: NOW,
  approvedBy: null,
  approvedAt: null,
  ...o,
});

/** A centre, a STR class entry, two stat nodes and a blank ability, all reachable. */
function base(): Draft {
  return {
    graphId: 'combat',
    version: 'v1',
    title: 'Combat',
    kind: 'combat',
    currency: 'ordinary',
    raceId: null,
    conditionId: null,
    achievement: null,
    domains: [],
    ruleVersion: 'skills-v2',
    regions: [
      { id: 'STR', label: 'STR', colour: '#c0392b' },
      { id: 'AGI', label: 'AGI', colour: '#27ae60' },
    ],
    roots: [
      {
        rootId: 'centre',
        mode: 'continuing',
        qualification: { type: 'centre', adeptClass: 'a', firstPillar: 'p' },
        region: null,
      },
      {
        rootId: 'str-entry',
        mode: 'continuing',
        qualification: { type: 'class', classId: 'str' },
        region: 'STR',
      },
    ],
    nodes: [
      node('str-1'),
      node('str-2'),
      node('str-ability', {
        category: 'ability',
        status: 'blank',
        content: null,
        author: null,
        contentAt: null,
        price: '3',
      }),
    ],
    edges: [
      ['centre', 'str-1'],
      ['str-1', 'str-2'],
      ['str-2', 'str-entry'],
      ['str-2', 'str-ability'],
    ],
    layout: {
      nodes: {
        centre: { x: 0, y: 0, group: null, orbit: null, slot: null, label: 'Centre', colour: null },
        'str-entry': { x: 400, y: 0, group: null, orbit: null, slot: null, label: 'STR entry', colour: null },
        'str-1': { x: 100, y: 0, group: null, orbit: null, slot: null, label: '+1 STR', colour: null },
        'str-2': { x: 200, y: 0, group: null, orbit: null, slot: null, label: '+1 STR', colour: null },
        'str-ability': {
          x: 300,
          y: 100,
          group: null,
          orbit: null,
          slot: null,
          label: 'Strike',
          colour: null,
        },
      },
      groups: [],
    },
  };
}

/** The bridge's check of a dashboard draft (parsed as the bridge parses a save). */
const check = (d: Draft) => checkDraft(draftShape.parse(d));

describe('the builder’s editing operations', () => {
  it('adds nodes and roots with fresh ids, a stat node with its region’s stat already set', () => {
    const d = base();
    const a = addNode(d, { category: 'minor', x: 10, y: 20, region: 'AGI', now: NOW });
    const n = a.draft.nodes.find((x) => x.nodeId === a.id)!;
    expect(a.id).toMatch(/^agi-/);
    expect(statOf(n)).toEqual({ target: 'AGI', kind: 'flat', value: '1', stackGroup: 'skill', price: '1' });
    expect(n.status).toBe('approved');
    expect(a.draft.layout.nodes[a.id]).toMatchObject({ x: 10, y: 20, label: '+1 AGI' });
    const b = addNode(a.draft, { category: 'signature', x: 0, y: 0, region: null, now: NOW });
    const blank = b.draft.nodes.find((x) => x.nodeId === b.id)!;
    expect(blank).toMatchObject({ category: 'signature', status: 'blank', content: null });
    const r = addRoot(b.draft, { type: 'mirror', x: 5, y: 5, region: 'STR' });
    expect(r.draft.roots.at(-1)).toMatchObject({
      rootId: r.id,
      qualification: { type: 'mirror' },
      region: 'STR',
    });
    expect(d.nodes).toHaveLength(3); // the old draft is never changed (undo keeps it)
    expect(newId(d, 'str')).not.toBe('str-1');
  });

  it('configures stat nodes on the spot, for one or a whole selection, and refuses a bad value or price', () => {
    const d = applyStat(
      base(),
      new Set(['str-1', 'str-2', 'str-ability']),
      { target: 'END', kind: 'percent', value: '2.5', stackGroup: 'mastery', price: '2' },
      NOW,
    );
    for (const id of ['str-1', 'str-2']) {
      const n = d.nodes.find((x) => x.nodeId === id)!;
      expect(statOf(n)).toEqual({
        target: 'END',
        kind: 'percent',
        value: '2.5',
        stackGroup: 'mastery',
        price: '2',
      });
      expect(n.price).toBe('2');
      expect(d.layout.nodes[id]!.label).toBe(statLabel(statOf(n)));
    }
    // Only stat nodes are configured; the ability is left as it was.
    expect(d.nodes.find((x) => x.nodeId === 'str-ability')!.content).toBeNull();
    expect(statProblem({ ...statFor('STR'), value: 'x' })).toMatch(/number/i);
    expect(statProblem({ ...statFor('STR'), price: '0' })).toMatch(/price/i);
    expect(statFor('INT').target).toBe('INT');
    expect(statFor('somewhere').target).toBe('STR');
  });

  it('links, unlinks, deletes (with links and layout) and renames everywhere', () => {
    let d = connect(base(), 'str-1', 'str-ability');
    expect(d.edges).toContainEqual(['str-1', 'str-ability']);
    expect(connect(d, 'str-ability', 'str-1')).toBe(d); // already linked, either way round
    expect(connect(d, 'str-1', 'str-1')).toBe(d);
    d = disconnect(d, 'str-ability', 'str-1');
    expect(d.edges).not.toContainEqual(['str-1', 'str-ability']);
    const gone = deleteElements(d, new Set(['str-2']));
    expect(gone.nodes.map((n) => n.nodeId)).toEqual(['str-1', 'str-ability']);
    expect(gone.edges).toEqual([['centre', 'str-1']]);
    expect(gone.layout.nodes['str-2']).toBeUndefined();
    const renamed = renameElement(d, 'str-2', 'str-two')!;
    expect(renamed.edges).toContainEqual(['str-1', 'str-two']);
    expect(renamed.layout.nodes['str-two']).toEqual(d.layout.nodes['str-2']);
    expect(renameElement(d, 'str-2', 'str-1')).toBeNull(); // taken
    expect(renameElement(d, 'str-2', '  ')).toBeNull();
  });

  it('sets regions, approves drafted content, and clears content back to a blank', () => {
    let d = setRegion(base(), new Set(['str-1', 'str-entry']), 'AGI');
    expect(d.nodes[0]!.region).toBe('AGI');
    expect(d.roots[1]!.region).toBe('AGI');
    d = {
      ...d,
      nodes: d.nodes.map((n) =>
        n.nodeId === 'str-ability'
          ? { ...n, status: 'drafted', content: { name: 'Strike' }, author: 'agent' }
          : n,
      ),
    };
    d = approve(d, new Set(['str-ability', 'str-1']), NOW);
    expect(d.nodes.find((n) => n.nodeId === 'str-ability')).toMatchObject({
      status: 'approved',
      approvedBy: 'owner',
      approvedAt: NOW,
    });
    expect(d.nodes.find((n) => n.nodeId === 'str-1')!.approvedAt).toBeNull(); // was not drafted
    d = clearContent(d, new Set(['str-ability']));
    expect(d.nodes.find((n) => n.nodeId === 'str-ability')).toMatchObject({
      status: 'blank',
      content: null,
      author: null,
    });
  });

  it('groups with concentric orbits: snapping to the nearest slot, moving the cluster, changing the orbits', () => {
    const g = addGroup(base(), 1000, 1000, 'STR');
    expect(g.draft.layout.groups[0]).toMatchObject({ id: g.id, x: 1000, y: 1000, colour: '#c0392b' });
    const group = g.draft.layout.groups[0]!;
    const top = slotPosition(group, 1, 0);
    expect(top.x).toBeCloseTo(1000);
    expect(top.y).toBeCloseTo(1000 - group.orbits[1]!.radius);
    const near = nearestSlot(g.draft, top.x + 5, top.y + 4, 36)!;
    expect(near).toMatchObject({ group: g.id, orbit: 1, slot: 0 });
    expect(nearestSlot(g.draft, 0, 0, 36)).toBeNull();
    let d = placeElement(g.draft, 'str-1', { x: near.x, y: near.y, group: g.id, orbit: 1, slot: 0 });
    d = moveGroup(d, g.id, 50, -20);
    expect(d.layout.nodes['str-1']!.x).toBeCloseTo(top.x + 50);
    expect(d.layout.groups[0]!.x).toBe(1050);
    // Fewer slots on that orbit: the node keeps its slot number (wrapped) and moves to where that slot now is.
    d = setOrbits(d, g.id, [
      { radius: 45, slots: 6 },
      { radius: 120, slots: 4 },
    ]);
    expect(d.layout.nodes['str-1']).toMatchObject({ orbit: 1, slot: 0 });
    expect(d.layout.nodes['str-1']!.y).toBeCloseTo(980 - 120);
    // Removing the orbit takes the node off it; deleting the group keeps the node where it is.
    d = setOrbits(d, g.id, [{ radius: 45, slots: 6 }]);
    expect(d.layout.nodes['str-1']).toMatchObject({ group: g.id, orbit: null, slot: null });
    d = deleteGroup(updateGroup(d, g.id, { label: 'Cluster' }), g.id);
    expect(d.layout.groups).toEqual([]);
    expect(d.layout.nodes['str-1']!.group).toBeNull();
    // A free move takes a node off its slot.
    const moved = moveElements(
      placeElement(d, 'str-2', { group: 'x', orbit: 0, slot: 1 }),
      new Set(['str-2']),
      10,
      0,
    );
    expect(moved.layout.nodes['str-2']).toMatchObject({ x: 210, orbit: null, slot: null });
  });

  it('stamps N identical nodes along an orbit, linked, skipping taken slots, and refuses what does not fit', () => {
    const g = addGroup(base(), 0, 500, 'STR');
    const s = {
      count: 4,
      category: 'minor' as const,
      stat: { ...statFor('STR'), value: '3' },
      region: 'STR',
      group: g.id,
      orbit: 1,
      startSlot: 0,
      step: 3,
      links: 'ring' as const,
    };
    const made = stamp(g.draft, s, NOW);
    if ('error' in made) throw new Error(made.error);
    expect(made.ids).toHaveLength(4);
    expect(made.ids.map((id) => made.draft.layout.nodes[id]!.slot)).toEqual([0, 3, 6, 9]);
    expect(
      made.ids.every((id) => statOf(made.draft.nodes.find((n) => n.nodeId === id)!)!.value === '3'),
    ).toBe(true);
    expect(made.draft.edges.slice(-4)).toEqual([
      [made.ids[0], made.ids[1]],
      [made.ids[1], made.ids[2]],
      [made.ids[2], made.ids[3]],
      [made.ids[3], made.ids[0]],
    ]);
    // Same-orbit links are drawn as arcs.
    expect(arcOf(made.draft, made.ids[0]!, made.ids[1]!)).toMatchObject({ radius: 100 });
    expect(arcOf(made.draft, 'str-1', 'str-2')).toBeNull();
    // Again from slot 0: the taken slots are skipped.
    const again = stamp(made.draft, { ...s, count: 2, step: 1, links: 'none' }, NOW);
    if ('error' in again) throw new Error(again.error);
    expect(again.ids.map((id) => again.draft.layout.nodes[id]!.slot)).toEqual([1, 2]);
    const full = stamp(made.draft, { ...s, count: 20, step: 1 }, NOW);
    expect('error' in full && full.error).toMatch(/room for 8/);
    expect('error' in stamp(made.draft, { ...s, orbit: 9 }, NOW)).toBe(true);
  });

  it('copies and pastes a cluster (links among it, its group) with fresh ids; search finds by id or label', () => {
    const g = addGroup(base(), 0, 0, null);
    const d = placeElement(placeElement(g.draft, 'str-1', { group: g.id }), 'str-2', { group: g.id });
    const clip = copy(d, new Set(['str-1', 'str-2']));
    expect(clip.edges).toEqual([['str-1', 'str-2']]);
    expect(clip.groups.map((x) => x.id)).toEqual([g.id]);
    const p = paste(d, clip, 40, 40);
    expect(p.ids).toHaveLength(2);
    expect(p.ids.some((id) => ['str-1', 'str-2'].includes(id))).toBe(false);
    expect(p.draft.edges.at(-1)).toEqual([p.ids[0], p.ids[1]]);
    expect(p.draft.layout.groups).toHaveLength(2);
    const newGroup = p.draft.layout.groups[1]!.id;
    expect(p.ids.every((id) => p.draft.layout.nodes[id]!.group === newGroup)).toBe(true);
    expect(p.draft.layout.nodes[p.ids[0]!]!.x).toBe(d.layout.nodes['str-1']!.x + 40);
    expect(search(d, 'STR-')).toEqual(['str-entry', 'str-1', 'str-2', 'str-ability']);
    expect(search(d, 'strike')).toEqual(['str-ability']);
    expect(search(d, '  ')).toEqual([]);
  });
});

describe('the canvas’s geometry', () => {
  it('converts between screen and world, zooms about the pointer, and fits everything in view', () => {
    const v = { x: 100, y: 50, scale: 2 };
    const w = toWorld(v, 800, 600, 500, 400);
    expect(toScreen(v, 800, 600, w)).toEqual({ x: 500, y: 400 });
    const z = zoomAt(v, 800, 600, 500, 400, 1.5);
    expect(z.scale).toBe(3);
    const after = toWorld(z, 800, 600, 500, 400);
    expect(after.x).toBeCloseTo(w.x);
    expect(after.y).toBeCloseTo(w.y);
    expect(zoomAt(v, 800, 600, 0, 0, 1e9).scale).toBe(4); // clamped
    const scene = buildScene(base());
    const f = fitView(scene, 800, 600);
    expect(f.x).toBe(200);
    expect(f.y).toBe(50);
  });

  it('the minimap always shows the whole view rectangle, however far out or away the canvas is', () => {
    const bounds = { minX: -100, minY: -50, maxX: 100, maxY: 50 };
    const inside = (view: { x: number; y: number; scale: number }) => {
      const { k, ox, oy } = minimapFrame(bounds, view, 800, 600, 200, 140);
      const left = (view.x - 400 / view.scale) * k + ox,
        right = (view.x + 400 / view.scale) * k + ox;
      const top = (view.y - 300 / view.scale) * k + oy,
        bottom = (view.y + 300 / view.scale) * k + oy;
      for (const [a, b] of [
        [left, right],
        [top, bottom],
      ] as const)
        expect(a).toBeLessThan(b);
      expect(left).toBeGreaterThanOrEqual(0);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(right).toBeLessThanOrEqual(200);
      expect(bottom).toBeLessThanOrEqual(140);
      // The tree is inside too.
      expect(bounds.minX * k + ox).toBeGreaterThanOrEqual(0);
      expect(bounds.maxX * k + ox).toBeLessThanOrEqual(200);
    };
    inside({ x: 0, y: 0, scale: 1 }); // zoomed in: the tree is the frame
    inside({ x: 0, y: 0, scale: 0.03 }); // zoomed far out: the view is larger than the tree (was clipped)
    inside({ x: 5000, y: -3000, scale: 0.5 }); // panned well away from it
  });

  it('hits the nearest element, a link, a group centre, and everything inside a marquee', () => {
    const g = addGroup(base(), 0, 400, null);
    const scene = buildScene(g.draft);
    expect(hitElement(scene, { x: 103, y: 2 }, 2)).toBe('str-1');
    expect(hitElement(scene, { x: 150, y: 60 }, 2)).toBeNull();
    expect(hitEdge(scene, { x: 150, y: 1 }, 4)).toEqual(['str-1', 'str-2']);
    expect(hitGroup(scene, { x: 3, y: 398 }, 10)).toBe(g.id);
    expect(elementsIn(scene, { x: 50, y: -10 }, { x: 250, y: 10 }).sort()).toEqual(['str-1', 'str-2']);
  });
});

describe('layout is not definition (checked by the bridge)', () => {
  it('moving, grouping, snapping, stamping nothing, labelling and colouring never change the digest', () => {
    expect(check(base()).counts).toEqual({ errors: 0, warnings: 0, incomplete: 1 }); // the blank ability
    expect(check(base()).digest).toBeNull(); // a digest only once complete
    const d = deleteElements(base(), new Set(['str-ability']));
    const before = check(d);
    expect(before.complete).toBe(true);
    expect(before.digest).toMatch(/^[0-9a-f]{64}$/);
    const g = addGroup(d, 500, 500, 'STR');
    let laid = moveElements(g.draft, new Set(['str-1', 'centre']), 77, -13);
    laid = placeElement(laid, 'str-2', {
      group: g.id,
      orbit: 1,
      slot: 3,
      ...slotPosition(g.draft.layout.groups[0]!, 1, 3),
    });
    laid = moveGroup(laid, g.id, 10, 10);
    laid = updateGroup(laid, g.id, { label: 'Cluster', colour: '#123456' });
    laid = placeElement(laid, 'str-entry', { label: 'Somewhere else', colour: '#abcdef' });
    laid = setOrbits(laid, g.id, [
      { radius: 60, slots: 8 },
      { radius: 130, slots: 24 },
    ]);
    expect(check(laid).digest).toBe(before.digest);
    // A definition change does move it.
    expect(check(applyStat(d, new Set(['str-1']), { ...statFor('STR'), value: '2' }, NOW)).digest).not.toBe(
      before.digest,
    );
    expect(check(connect(d, 'str-1', 'str-entry')).digest).not.toBe(before.digest);
  });

  it('an element added on the canvas and linked to nothing is reported unreachable; a link fixes it', () => {
    const a = addNode(base(), { category: 'minor', x: 0, y: 300, region: 'STR', now: NOW });
    const lonely = check(a.draft);
    expect(lonely.problems.find((p) => p.code === 'unreachable')?.elements).toEqual([a.id]);
    expect(check(connect(a.draft, 'str-2', a.id)).counts.errors).toBe(0);
  });
});
