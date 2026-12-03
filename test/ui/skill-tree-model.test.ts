/**
 * T1 (ADR 0091): the Skill Tree Builder's editing operations on the dashboard (pure functions over a draft), and the
 * canvas's geometry. The cross-check at the end runs the bridge's own check on drafts the operations made: moving,
 * grouping, snapping, labelling and colouring change the layout only, so the definition's digest never moves.
 */
import { describe, expect, it } from 'vitest';
import { checkDraft } from '../../src/skilltrees/check';
import { draftShape } from '../../src/skilltrees/model';
import {
  applySuggestion,
  contentSummary,
  addGroup,
  addNode,
  addRoot,
  anchorToCentre,
  applyStat,
  approve,
  arcOf,
  centreHolder,
  centreOf,
  detach,
  duplicateGroup,
  membersOf,
  nearestAnchor,
  placeOnSlot,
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
  statProblems,
  hasOtherEffects,
  nextEffect,
  targetName,
  updateGroup,
  type Draft,
  type DraftNode,
  type StatConfig,
  type StatEffect,
  type Suggestion,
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

const effect = (target: string, o: Partial<StatEffect> = {}): StatEffect => ({
  target,
  kind: 'flat',
  value: '1',
  stackGroup: 'skill',
  applicability: [],
  ...o,
});
/** A configuration with its first effect changed. */
const withEffect = (c: StatConfig, patch: Partial<StatEffect>): StatConfig => ({
  ...c,
  effects: c.effects.map((e, i) => (i === 0 ? { ...e, ...patch } : e)),
});
/** +1 INT and +10% apRate: the owner's own example of a node with two effects. */
const TWO: StatConfig = {
  effects: [effect('INT'), effect('apRate', { kind: 'percent', value: '10' })],
  price: '2',
};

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
        centre: {
          x: 0,
          y: 0,
          group: null,
          orbit: null,
          slot: null,
          centre: false,
          label: 'Centre',
          colour: null,
        },
        'str-entry': {
          x: 400,
          y: 0,
          group: null,
          orbit: null,
          slot: null,
          centre: false,
          label: 'STR entry',
          colour: null,
        },
        'str-1': {
          x: 100,
          y: 0,
          group: null,
          orbit: null,
          slot: null,
          centre: false,
          label: '+1 STR',
          colour: null,
        },
        'str-2': {
          x: 200,
          y: 0,
          group: null,
          orbit: null,
          slot: null,
          centre: false,
          label: '+1 STR',
          colour: null,
        },
        'str-ability': {
          x: 300,
          y: 100,
          group: null,
          orbit: null,
          slot: null,
          centre: false,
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
    expect(statOf(n)).toEqual({ effects: [effect('AGI')], price: '1' });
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
      { effects: [effect('END', { kind: 'percent', value: '2.5', stackGroup: 'mastery' })], price: '2' },
      NOW,
    );
    for (const id of ['str-1', 'str-2']) {
      const n = d.nodes.find((x) => x.nodeId === id)!;
      expect(statOf(n)).toEqual({
        effects: [effect('END', { kind: 'percent', value: '2.5', stackGroup: 'mastery' })],
        price: '2',
      });
      expect(n.price).toBe('2');
      expect(d.layout.nodes[id]!.label).toBe(statLabel(statOf(n)));
    }
    // Only stat nodes are configured; the ability is left as it was.
    expect(d.nodes.find((x) => x.nodeId === 'str-ability')!.content).toBeNull();
    expect(statProblem(withEffect(statFor('STR'), { value: 'x' }))).toMatch(/number/i);
    expect(statProblem({ ...statFor('STR'), price: '0' })).toMatch(/price/i);
    expect(statFor('INT').effects[0]!.target).toBe('INT');
    expect(statFor('somewhere').effects[0]!.target).toBe('STR');
  });

  it('configures a node with several effects, labels it with all of them, and reads them back', () => {
    const d = applyStat(base(), new Set(['str-1']), TWO, NOW);
    const n = d.nodes.find((x) => x.nodeId === 'str-1')!;
    expect(statOf(n)).toEqual(TWO);
    expect(n.price).toBe('2');
    expect(n.content!.effects).toEqual([
      { target: 'INT', stackGroup: 'skill', kind: 'flat', value: '1', applicability: [] },
      { target: 'apRate', stackGroup: 'skill', kind: 'percent', value: '10', applicability: [] },
    ]);
    // The automatic label joins the effects, with readable names for the rates and pools; the ids are what is stored.
    expect(d.layout.nodes['str-1']!.label).toBe('+1 INT, +10% AP recovery');
    expect(statLabel(withEffect(statFor('STR'), { target: 'SKL_HP', value: '-5' }))).toBe('-5 max HP');
    expect(statLabel(null)).toBe('');
    expect(targetName('apRate')).toBe('AP recovery rate');
    expect(targetName('staRate')).toBe('STA recovery rate');
    expect(['SKL_HP', 'SKL_AP', 'SKL_STA'].map(targetName)).toEqual([
      'HP maximum',
      'AP maximum',
      'STA maximum',
    ]);
    expect(targetName('INT')).toBe('INT');
    // The label follows a change to the effects while it is automatic (also as the first version wrote it) ...
    const again = applyStat(d, new Set(['str-1']), { ...TWO, effects: [TWO.effects[0]!] }, NOW);
    expect(again.layout.nodes['str-1']!.label).toBe('+1 INT');
    const legacy = placeElement(base(), 'str-1', { label: '+1 STR' });
    expect(applyStat(legacy, new Set(['str-1']), TWO, NOW).layout.nodes['str-1']!.label).toBe(
      '+1 INT, +10% AP recovery',
    );
    const rawIds = applyStat(base(), new Set(['str-2']), TWO, NOW);
    const oldWords = placeElement(rawIds, 'str-2', { label: '+1 INT, +10% apRate' });
    expect(
      applyStat(oldWords, new Set(['str-2']), withEffect(TWO, { value: '3' }), NOW).layout.nodes['str-2']!
        .label,
    ).toBe('+3 INT, +10% AP recovery');
    // ... and a label the owner wrote is kept.
    const written = placeElement(d, 'str-1', { label: 'Mind and rhythm' });
    expect(
      applyStat(written, new Set(['str-1']), withEffect(TWO, { value: '4' }), NOW).layout.nodes['str-1']!
        .label,
    ).toBe('Mind and rhythm');
  });

  it('checks every effect and the list, naming the effect when there are several', () => {
    expect(statProblem(TWO)).toBeNull();
    const bad: StatConfig = { ...TWO, effects: [TWO.effects[0]!, { ...TWO.effects[1]!, value: 'ten' }] };
    expect(statProblem(bad)).toMatch(/^Effect 2: The value must be a number/);
    expect(statProblems(bad).effects).toEqual([null, expect.stringMatching(/number/)]);
    expect(statProblem(withEffect(statFor('STR'), { value: 'ten' }))).not.toMatch(/^Effect/);
    // A flat effect on an attribute is whole; on a rate it may be fractional (the engine's own rule).
    expect(statProblem(withEffect(statFor('STR'), { value: '0.5' }))).toMatch(/whole number/);
    expect(statProblem(withEffect(statFor('apRate'), { target: 'apRate', value: '0.5' }))).toBeNull();
    expect(statProblem({ ...TWO, effects: [] })).toMatch(/at least one effect/);
    expect(statProblem({ ...TWO, effects: Array.from({ length: 65 }, () => effect('STR')) })).toMatch(
      /At most 64/,
    );
    // A new effect starts on an attribute the node does not use yet.
    expect(nextEffect(TWO).target).toBe('STR');
    expect(nextEffect({ ...TWO, effects: [effect('STR'), effect('AGI')] }).target).toBe('END');
  });

  it('applies the whole effect list to a selection, keeping other nodes and effects it cannot show as they were', () => {
    const grant = {
      target: { type: 'grant', abilityId: 'a' },
      stackGroup: 'skill',
      kind: 'flat' as const,
      value: '1',
      applicability: [],
    };
    const d0 = base();
    const odd = node('str-odd', { content: { effects: [effect('STR'), grant] } });
    const d = { ...d0, nodes: [...d0.nodes, odd] };
    expect(statOf(odd)).toBeNull();
    expect(hasOtherEffects(odd)).toBe(true);
    expect(hasOtherEffects(node('x', { content: null }))).toBe(false);
    const out = applyStat(d, new Set(['str-1', 'str-2', 'str-odd', 'str-ability']), TWO, NOW);
    for (const id of ['str-1', 'str-2']) expect(statOf(out.nodes.find((n) => n.nodeId === id)!)).toEqual(TWO);
    expect(out.nodes.find((n) => n.nodeId === 'str-odd')).toBe(odd); // not overwritten
    expect(out.nodes.find((n) => n.nodeId === 'str-ability')!.content).toBeNull();
    // Other content (and an effect's applicability) is not lost when the stat is edited.
    const kept = node('k', {
      content: {
        name: 'Named',
        effects: [{ ...effect('STR'), applicability: [{ kind: 'fact' }] }],
      },
    });
    const edited = applyStat({ ...d0, nodes: [kept] }, new Set(['k']), { ...statOf(kept)!, price: '3' }, NOW)
      .nodes[0]!;
    expect(edited.content).toMatchObject({ name: 'Named' });
    expect(edited.content!.effects![0]!.applicability).toEqual([{ kind: 'fact' }]);
  });

  it('stamps nodes that each carry the whole effect list, labelled with all of it', () => {
    const g = addGroup(base(), 0, 500, 'STR');
    const made = stamp(
      g.draft,
      {
        count: 3,
        category: 'minor',
        stat: TWO,
        region: 'INT',
        group: g.id,
        orbit: 1,
        startSlot: 0,
        step: 1,
        links: 'chain',
      },
      NOW,
    );
    if ('error' in made) throw new Error(made.error);
    for (const id of made.ids) {
      expect(statOf(made.draft.nodes.find((n) => n.nodeId === id)!)).toEqual(TWO);
      expect(made.draft.layout.nodes[id]!.label).toBe('+1 INT, +10% AP recovery');
    }
    const refused = stamp(
      g.draft,
      {
        count: 1,
        category: 'minor',
        stat: { ...TWO, effects: [{ ...TWO.effects[1]!, value: 'x' }] },
        region: null,
        group: g.id,
        orbit: 1,
        startSlot: 0,
        step: 1,
        links: 'none',
      },
      NOW,
    );
    expect('error' in refused && refused.error).toMatch(/number/);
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

  describe('a group’s centre anchor', () => {
    /** A group at (1000, 1000) with the Xiulian-style centre root anchored to it, and two nodes on its orbits. */
    function cluster() {
      const g = addGroup(base(), 1000, 1000, 'STR');
      const placed = anchorToCentre(g.draft, 'centre', g.id);
      if ('error' in placed) throw new Error(placed.error);
      const d = placeOnSlot(placed.draft, 'str-1', g.id, 1, 0);
      if ('error' in d) throw new Error(d.error);
      const second = placeOnSlot(d.draft, 'str-2', g.id, 0, 2);
      if ('error' in second) throw new Error(second.error);
      return { draft: second.draft, group: g.id };
    }

    it('anchors to the group’s centre, at most one element per group, roots included; detaching leaves it standing', () => {
      const g = addGroup(base(), 1000, 1000, 'STR');
      const a = anchorToCentre(g.draft, 'centre', g.id); // a root: the Xiulian centre
      if ('error' in a) throw new Error(a.error);
      expect(a.draft.layout.nodes.centre).toMatchObject({
        x: 1000,
        y: 1000,
        group: g.id,
        orbit: null,
        slot: null,
        centre: true,
      });
      expect(centreHolder(a.draft, g.id)).toBe('centre');
      expect(centreOf(a.draft, 'centre')).toBe(g.id);
      expect(centreOf(a.draft, 'str-1')).toBeNull();
      expect(centreHolder(g.draft, g.id)).toBeNull();
      // A second element cannot take it; the same one can anchor again.
      expect(anchorToCentre(a.draft, 'str-1', g.id)).toEqual({
        error: `The centre of ${g.id} is already held by centre.`,
      });
      expect('draft' in anchorToCentre(a.draft, 'centre', g.id)).toBe(true);
      expect(anchorToCentre(a.draft, 'str-1', 'nowhere')).toEqual({ error: 'Choose a group.' });
      // A group of its own each.
      const h = addGroup(a.draft, 0, 0, null);
      expect('draft' in anchorToCentre(h.draft, 'str-1', h.id)).toBe(true);
      // Detaching keeps it where it is, in no group and no longer a centre; the group is untouched.
      const out = detach(a.draft, new Set(['centre']));
      expect(out.layout.nodes.centre).toMatchObject({ x: 1000, y: 1000, group: null, centre: false });
      expect(centreHolder(out, g.id)).toBeNull();
      expect(out.layout.groups).toEqual(a.draft.layout.groups);
      expect(detach(out, new Set(['centre']))).toBe(out); // nothing to do
      // Putting it on an orbit slot instead releases the centre.
      const slot = placeOnSlot(a.draft, 'centre', g.id, 1, 3);
      expect('draft' in slot && slot.draft.layout.nodes.centre).toMatchObject({
        orbit: 1,
        slot: 3,
        centre: false,
      });
    });

    it('refuses a slot that is not there or is taken', () => {
      const { draft, group } = cluster();
      expect(placeOnSlot(draft, 'str-ability', group, 1, 0)).toEqual({
        error: 'That slot is taken by str-1.',
      });
      expect(placeOnSlot(draft, 'str-ability', group, 0, 6)).toEqual({ error: 'Orbit 0 has slots 0 to 5.' });
      const nowhere = placeOnSlot(draft, 'str-ability', group, 9, 0);
      expect('error' in nowhere && nowhere.error).toMatch(/orbit/);
      expect('draft' in placeOnSlot(draft, 'str-1', group, 1, 0)).toBe(true); // its own slot
    });

    it('snaps to the centre within the same reach as an orbit slot, only while it is free', () => {
      const g = addGroup(base(), 1000, 1000, null);
      expect(nearestAnchor(g.draft, 1010, 1020, 36)).toMatchObject({
        group: g.id,
        centre: true,
        orbit: null,
        x: 1000,
        y: 1000,
      });
      // The same reach as a slot, to the point (a group without orbits shows the edge of it).
      const bare = setOrbits(g.draft, g.id, []);
      expect(nearestAnchor(bare, 1000 + 36, 1000, 36)).toMatchObject({ centre: true });
      expect(nearestAnchor(bare, 1000 + 37, 1000, 36)).toBeNull();
      // The nearer of the two wins: a point by the first orbit's slot is that slot, not the centre.
      const slot = slotPosition(g.draft.layout.groups[0]!, 0, 0);
      expect(nearestAnchor(g.draft, slot.x, slot.y + 2, 36)).toMatchObject({
        centre: false,
        orbit: 0,
        slot: 0,
      });
      expect(nearestAnchor(g.draft, 1000, 1000 - 22, 36)).toMatchObject({ centre: true }); // 22 from it, 23 from the slot
      // Taken by another element: not offered; the holder itself may be dragged back onto it.
      const held = anchorToCentre(g.draft, 'str-1', g.id);
      if ('error' in held) throw new Error(held.error);
      expect(nearestAnchor(held.draft, 1005, 1000, 36)).toBeNull();
      expect(nearestAnchor(held.draft, 1005, 1000, 36, new Set(['str-1']))).toMatchObject({ centre: true });
      expect(nearestAnchor(g.draft, 0, 0, 36)).toBeNull();
    });

    it('editing the orbits leaves the centre node where it is; orbit nodes follow their slots', () => {
      const { draft, group } = cluster();
      const centreBefore = draft.layout.nodes.centre;
      let d = setOrbits(draft, group, [
        { radius: 60, slots: 8 },
        { radius: 150, slots: 4 },
        { radius: 220, slots: 12 },
      ]);
      expect(d.layout.nodes.centre).toEqual(centreBefore);
      expect(d.layout.nodes['str-1']!.y).toBeCloseTo(1000 - 150);
      expect(d.layout.nodes['str-2']).toMatchObject({ orbit: 0, slot: 2 });
      expect(d.layout.nodes['str-2']!.x).toBeCloseTo(1000 + 60);
      // Removing every orbit takes the orbit nodes off, and still leaves the centre alone.
      d = setOrbits(d, group, []);
      expect(d.layout.nodes.centre).toEqual(centreBefore);
      expect(d.layout.nodes['str-1']).toMatchObject({ group, orbit: null, slot: null });
      // Adding an orbit back is no different.
      expect(setOrbits(d, group, [{ radius: 45, slots: 6 }]).layout.nodes.centre).toEqual(centreBefore);
    });

    it('moving the group moves its centre node with it, and the node stays on the centre', () => {
      const { draft, group } = cluster();
      const d = moveGroup(draft, group, 30, -45);
      expect(d.layout.groups[0]).toMatchObject({ x: 1030, y: 955 });
      expect(d.layout.nodes.centre).toMatchObject({ x: 1030, y: 955, group, centre: true });
      expect(d.layout.nodes['str-1']!.y).toBeCloseTo(955 - 100);
      // The canvas moves a centre node alone as a move of its whole group: the same function.
      expect(new Set(membersOf(draft, group))).toEqual(new Set(['centre', 'str-1', 'str-2']));
      // Moving elements by hand (a selection that includes it) takes it off the centre, as it takes a slot node off its slot.
      const free = moveElements(draft, new Set(['centre', 'str-1']), 5, 5);
      expect(free.layout.nodes.centre).toMatchObject({ x: 5 + 1000, centre: false, group });
      expect(centreHolder(free, group)).toBeNull();
    });

    it('duplicating the group or a cluster brings its centre node along, as the centre of the new group', () => {
      const { draft, group } = cluster();
      const dup = duplicateGroup(draft, group, 200, 0)!;
      expect(dup.ids).toHaveLength(3);
      expect(dup.group).not.toBe(group);
      expect(dup.draft.layout.groups).toHaveLength(2);
      const holder = centreHolder(dup.draft, dup.group)!;
      expect(dup.ids).toContain(holder);
      expect(dup.draft.layout.nodes[holder]).toMatchObject({
        x: 1200,
        y: 1000,
        centre: true,
        group: dup.group,
      });
      expect(centreHolder(dup.draft, group)).toBe('centre'); // the original keeps its own
      // Duplicating the elements (a cluster selected on the canvas) is the same.
      const copyOf = paste(draft, copy(draft, new Set(['centre', 'str-1'])), 100, 100);
      const newGroup = copyOf.draft.layout.groups.at(-1)!.id;
      expect(centreHolder(copyOf.draft, newGroup)).not.toBeNull();
      expect(centreHolder(copyOf.draft, group)).toBe('centre');
      // An empty group duplicates too; an unknown one does not.
      const empty = addGroup(base(), 0, 0, null);
      expect(duplicateGroup(empty.draft, empty.id, 10, 10)).toMatchObject({ ids: [] });
      expect(duplicateGroup(empty.draft, 'nowhere', 10, 10)).toBeNull();
      // A centre node pasted without its group's... always has one: the clip carries the group.
      for (const id of copyOf.ids) {
        const l = copyOf.draft.layout.nodes[id]!;
        expect(!l.centre || l.group !== null).toBe(true);
      }
    });

    it('deleting the centre node leaves the group and its orbits; removing the group detaches it', () => {
      const { draft, group } = cluster();
      const gone = deleteElements(draft, new Set(['centre']));
      expect(gone.layout.groups).toEqual(draft.layout.groups);
      expect(gone.layout.nodes['str-1']).toEqual(draft.layout.nodes['str-1']);
      expect(centreHolder(gone, group)).toBeNull();
      expect(gone.layout.nodes.centre).toBeUndefined();
      // The group can take another centre afterwards.
      expect('draft' in anchorToCentre(gone, 'str-ability', group)).toBe(true);
      const removed = deleteGroup(draft, group);
      expect(removed.layout.nodes.centre).toMatchObject({
        x: 1000,
        y: 1000,
        group: null,
        orbit: null,
        centre: false,
      });
      expect(removed.layout.nodes['str-1']).toMatchObject({ group: null, orbit: null, slot: null });
    });

    it('is layout only: anchoring, detaching and moving never change the digest, and the bridge accepts the result', () => {
      const d = deleteElements(base(), new Set(['str-ability']));
      const before = check(d);
      const g = addGroup(d, 500, 500, 'STR');
      const a = anchorToCentre(g.draft, 'centre', g.id);
      if ('error' in a) throw new Error(a.error);
      const second = anchorToCentre(addGroup(a.draft, 900, 0, null).draft, 'str-entry', 'group-2');
      if ('error' in second) throw new Error(second.error);
      for (const laid of [
        a.draft,
        second.draft,
        moveGroup(second.draft, g.id, 70, 70),
        setOrbits(second.draft, g.id, [{ radius: 99, slots: 5 }]),
        detach(second.draft, new Set(['centre', 'str-entry'])),
        deleteGroup(second.draft, g.id),
      ]) {
        const result = check(laid); // parsed as the bridge parses a save, so the one-per-group rule holds too
        expect(result.counts.errors).toBe(0);
        expect(result.digest).toBe(before.digest);
      }
    });
  });

  it('stamps N identical nodes along an orbit, linked, skipping taken slots, and refuses what does not fit', () => {
    const g = addGroup(base(), 0, 500, 'STR');
    const s = {
      count: 4,
      category: 'minor' as const,
      stat: withEffect(statFor('STR'), { value: '3' }),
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
      made.ids.every(
        (id) => statOf(made.draft.nodes.find((n) => n.nodeId === id)!)!.effects[0]!.value === '3',
      ),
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
    expect(
      check(applyStat(d, new Set(['str-1']), withEffect(statFor('STR'), { value: '2' }), NOW)).digest,
    ).not.toBe(before.digest);
    expect(check(connect(d, 'str-1', 'str-entry')).digest).not.toBe(before.digest);
  });

  it('a node with two effects is accepted by the engine, and each effect is part of the digest', () => {
    const d = deleteElements(base(), new Set(['str-ability']));
    const one = check(d);
    const two = check(applyStat(d, new Set(['str-1']), TWO, NOW));
    expect(two.counts.errors).toBe(0);
    expect(two.complete).toBe(true);
    expect(two.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(two.digest).not.toBe(one.digest);
    // Changing, dropping or restacking either effect moves the digest; a layout-only change does not.
    const tweak = (c: StatConfig) => check(applyStat(d, new Set(['str-1']), c, NOW)).digest;
    expect(tweak(withEffect(TWO, { value: '2' }))).not.toBe(two.digest);
    expect(tweak({ ...TWO, effects: [TWO.effects[0]!] })).not.toBe(two.digest);
    expect(
      tweak({ ...TWO, effects: [TWO.effects[0]!, { ...TWO.effects[1]!, stackGroup: 'system' }] }),
    ).not.toBe(two.digest);
    const relabelled = placeElement(applyStat(d, new Set(['str-1']), TWO, NOW), 'str-1', { label: 'Mind' });
    expect(check(relabelled).digest).toBe(two.digest);
  });

  it('an element added on the canvas and linked to nothing is reported unreachable; a link fixes it', () => {
    const a = addNode(base(), { category: 'minor', x: 0, y: 300, region: 'STR', now: NOW });
    const lonely = check(a.draft);
    expect(lonely.problems.find((p) => p.code === 'unreachable')?.elements).toEqual([a.id]);
    expect(check(connect(a.draft, 'str-2', a.id)).counts.errors).toBe(0);
  });
});

describe('approving an agent’s suggestion (T2, ADR 0092)', () => {
  const s: Pick<Suggestion, 'id' | 'nodeId' | 'agent' | 'createdAt' | 'content'> = {
    id: 'sg_1',
    nodeId: 'str-ability',
    agent: { id: 'pr_claude', label: 'Claude writer (PAT)' },
    createdAt: NOW - 1000,
    content: {
      effects: [
        {
          target: { type: 'grant', abilityId: 'iron-fist' },
          stackGroup: 'skill',
          kind: 'flat',
          value: '1',
          applicability: [],
        },
      ],
      ability: { abilityId: 'iron-fist', name: 'Iron Fist', description: 'A hammer blow.' },
      name: 'Iron Fist',
      description: 'A hammer blow.',
    },
  };

  it('copies the content into the node, approved, with the agent as author and the suggestion named', () => {
    const d = applySuggestion(base(), s, NOW);
    expect(d.nodes.find((n) => n.nodeId === 'str-ability')).toMatchObject({
      status: 'approved',
      content: s.content,
      author: 'Claude writer (PAT)',
      contentAt: NOW - 1000,
      approvedBy: 'owner',
      approvedAt: NOW,
      suggestion: 'sg_1',
    });
    // Nothing else changes, and the bridge accepts the draft: complete now, a digest of its own.
    expect(d.nodes.filter((n) => n.nodeId !== 'str-ability')).toEqual(base().nodes.slice(0, 2));
    expect(draftShape.parse(d).nodes[2]!.suggestion).toBe('sg_1');
    const c = check(d);
    expect(c.counts).toEqual({ errors: 0, warnings: 0, incomplete: 0 });
    expect(c.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(contentSummary(d.nodes[2]!.content)).toBe('Iron Fist: grants iron-fist');
  });

  it('takes the owner’s edit instead of the agent’s content; the suggestion annotation never moves the digest', () => {
    const edited = { ...s.content!, description: 'A heavier hammer blow.' };
    const d = applySuggestion(base(), s, NOW, edited);
    expect(d.nodes[2]!.content).toEqual(edited);
    const same = { ...d, nodes: d.nodes.map((n) => ({ ...n, suggestion: null })) };
    expect(check(same).digest).toBe(check(d).digest);
  });

  it('clearing the node lets the suggestion go with its content', () => {
    const d = clearContent(applySuggestion(base(), s, NOW), new Set(['str-ability']));
    expect(d.nodes[2]).toMatchObject({ status: 'blank', content: null, suggestion: null });
  });
});
