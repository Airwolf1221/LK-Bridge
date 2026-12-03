/**
 * The Skill Tree Builder's draft on the dashboard (T1, ADR 0090), and every edit the canvas makes to it, as pure
 * functions: each takes a draft and returns a new one, never changing the old (undo keeps the old ones). The shape is
 * the bridge's (`src/skilltrees/model.ts`); the rules are checked by the bridge, by the engine's own code.
 */

export const NODE_CATEGORIES = ['minor', 'ability', 'improvement', 'signature', 'mastery', 'system'] as const;
export const ROOT_TYPES = ['class', 'mirror', 'centre', 'fact', 'tree'] as const;
export const STAT_TARGETS = [
  'STR',
  'AGI',
  'END',
  'INT',
  'MND',
  'SKL_HP',
  'SKL_AP',
  'SKL_STA',
  'apRate',
  'staRate',
] as const;
export const STACK_GROUPS = ['skill', 'system', 'mastery'] as const;
export const TREE_KINDS = ['combat', 'profession', 'racial', 'condition', 'ascendant', 'divine'] as const;
export const FACT_KINDS = [
  'vocation',
  'pillar',
  'achievement',
  'subrace',
  'stage',
  'faculty',
  'domain',
  'ability',
  'discipline',
] as const;

export type NodeCategory = (typeof NODE_CATEGORIES)[number];
export type RootType = (typeof ROOT_TYPES)[number];
export type NodeStatus = 'blank' | 'drafted' | 'approved';
export type TreeKind = (typeof TREE_KINDS)[number];

export const CATEGORY_LABEL: Record<NodeCategory, string> = {
  minor: 'Stat node',
  ability: 'Ability',
  improvement: 'Improvement',
  signature: 'Signature',
  mastery: 'Mastery',
  system: 'System node',
};
export const ROOT_LABEL: Record<RootType, string> = {
  class: 'Class entry',
  mirror: 'Mirror entry',
  centre: 'Centre (Xiulian)',
  fact: 'Fact entry',
  tree: 'Tree entry',
};

export interface Effect {
  target: string | Record<string, unknown>;
  stackGroup: string;
  kind: 'flat' | 'percent';
  value: string;
  applicability: unknown[];
}
export interface NodeContent {
  name?: string;
  description?: string;
  effects?: Effect[];
  mastery?: { options: unknown[] };
  purchasePredicates?: unknown[];
  continuingPredicates?: unknown[];
  domains?: string[];
  [k: string]: unknown;
}
export type Qualification =
  | { type: 'class'; classId: string }
  | { type: 'mirror'; classId: string; vocation: string }
  | { type: 'centre'; adeptClass: string; firstPillar: string }
  | { type: 'fact'; fact: { kind: string; id: string; raceId?: string } }
  | { type: 'tree' };
export interface DraftRoot {
  rootId: string;
  mode: 'continuing' | 'purchase-only';
  qualification: Qualification;
  region: string | null;
}
export interface DraftNode {
  nodeId: string;
  category: NodeCategory;
  region: string | null;
  price: string;
  transit: boolean;
  hiddenOffer: boolean;
  lkRef: string | null;
  status: NodeStatus;
  intent: string;
  content: NodeContent | null;
  author: string | null;
  contentAt: number | null;
  approvedBy: string | null;
  approvedAt: number | null;
}
export interface LayoutNode {
  x: number;
  y: number;
  group: string | null;
  orbit: number | null;
  slot: number | null;
  label: string;
  colour: string | null;
}
export interface Orbit {
  radius: number;
  slots: number;
}
export interface Group {
  id: string;
  x: number;
  y: number;
  orbits: Orbit[];
  label: string;
  colour: string | null;
}
export interface Region {
  id: string;
  label: string;
  colour: string;
}
export interface Draft {
  graphId: string;
  version: string;
  title: string;
  kind: TreeKind;
  currency: string;
  raceId: string | null;
  conditionId: string | null;
  achievement: { id: string; mode: 'continuing' | 'purchase-only' } | null;
  domains: string[];
  ruleVersion: string;
  regions: Region[];
  roots: DraftRoot[];
  nodes: DraftNode[];
  edges: [string, string][];
  layout: { nodes: Record<string, LayoutNode>; groups: Group[] };
}

export interface Problem {
  severity: 'error' | 'warning' | 'incomplete';
  code: string;
  message: string;
  elements: string[];
  edge?: [string, string];
}
export interface RegionTotals {
  total: number;
  blank: number;
  drafted: number;
  approved: number;
}
export interface CheckResult {
  problems: Problem[];
  counts: { errors: number; warnings: number; incomplete: number };
  totals: {
    nodes: number;
    roots: number;
    edges: number;
    byStatus: Record<string, number>;
    byCategory: Record<string, number>;
    byRegion: Record<string, RegionTotals>;
  };
  complete: boolean;
  digest: string | null;
}

// ------------------------------------------------------------------------------------------------ lookups

export const DEFAULT_LAYOUT: LayoutNode = {
  x: 0,
  y: 0,
  group: null,
  orbit: null,
  slot: null,
  label: '',
  colour: null,
};

export const elementIds = (d: Draft): string[] => [
  ...d.roots.map((r) => r.rootId),
  ...d.nodes.map((n) => n.nodeId),
];
export const layoutOf = (d: Draft, id: string): LayoutNode => d.layout.nodes[id] ?? DEFAULT_LAYOUT;
export const isRoot = (d: Draft, id: string): boolean => d.roots.some((r) => r.rootId === id);
export const sameEdge = (e: readonly [string, string], a: string, b: string): boolean =>
  (e[0] === a && e[1] === b) || (e[0] === b && e[1] === a);

/** A new id not used yet: `<prefix>-<n>`. */
export function newId(d: Draft, prefix: string, taken: ReadonlySet<string> = new Set()): string {
  const used = new Set([...elementIds(d), ...taken]);
  const base =
    prefix
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-|-$/g, '') || 'node';
  for (let n = used.size + 1; ; n++) {
    const id = `${base}-${n.toString(36)}`;
    if (!used.has(id)) return id;
  }
}

// ---------------------------------------------------------------------------------------- stat nodes

export interface StatConfig {
  target: string;
  kind: 'flat' | 'percent';
  value: string;
  stackGroup: string;
  price: string;
}
export const DEFAULT_STAT: StatConfig = {
  target: 'STR',
  kind: 'flat',
  value: '1',
  stackGroup: 'skill',
  price: '1',
};

/** The default stat for a region: its own attribute when the region is one. */
export const statFor = (region: string | null): StatConfig => ({
  ...DEFAULT_STAT,
  target: region && (STAT_TARGETS as readonly string[]).includes(region) ? region : DEFAULT_STAT.target,
});

/** A stat node's configuration, read from its first effect (null when it has none, or it is not a plain stat). */
export function statOf(n: DraftNode): StatConfig | null {
  const e = n.content?.effects?.[0];
  if (!e || typeof e.target !== 'string') return null;
  return { target: e.target, kind: e.kind, value: e.value, stackGroup: e.stackGroup, price: n.price };
}

export const VALUE_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d{1,12})?$/;
export const PRICE_PATTERN = /^[1-9]\d{0,8}$/;

/** What is wrong with a stat configuration, if anything (the engine also checks it; this is for the form). */
export function statProblem(c: StatConfig): string | null {
  if (!VALUE_PATTERN.test(c.value)) return 'The value must be a number, such as 1, -2 or 0.5.';
  if (c.kind === 'flat' && !c.target.endsWith('Rate') && c.value.includes('.'))
    return 'A flat effect on an attribute or pool must be a whole number.';
  if (!PRICE_PATTERN.test(c.price)) return 'The price must be a whole number of points, 1 or more.';
  return null;
}

/** Sets the stat of every stat node among `ids` (other nodes are left alone): approved, written by the owner. */
export function applyStat(d: Draft, ids: ReadonlySet<string>, c: StatConfig, now: number): Draft {
  const label = statLabel(c);
  const layout = { ...d.layout.nodes };
  const nodes = d.nodes.map((n) => {
    if (!ids.has(n.nodeId) || n.category !== 'minor') return n;
    // A label that only said what the stat was (or nothing) follows the new stat; one the owner wrote is kept.
    const l = layout[n.nodeId];
    if (l && (!l.label || l.label === statLabel(statOf(n)))) layout[n.nodeId] = { ...l, label };
    return {
      ...n,
      price: c.price,
      status: 'approved' as const,
      author: 'owner',
      contentAt: now,
      approvedBy: 'owner',
      approvedAt: now,
      content: {
        ...(n.content ?? {}),
        effects: [
          { target: c.target, stackGroup: c.stackGroup, kind: c.kind, value: c.value, applicability: [] },
        ],
      },
    };
  });
  return { ...d, nodes, layout: { ...d.layout, nodes: layout } };
}

export function statLabel(c: StatConfig | null): string {
  if (!c) return '';
  const sign = c.value.startsWith('-') ? '' : '+';
  return c.kind === 'percent' ? `${sign}${c.value}% ${c.target}` : `${sign}${c.value} ${c.target}`;
}

// ------------------------------------------------------------------------------------------ placing

/** A new node of a category: a stat node comes configured; every other category is a typed blank. */
export function makeNode(
  category: NodeCategory,
  id: string,
  region: string | null,
  now: number,
  stat: StatConfig = statFor(region),
): DraftNode {
  const base: DraftNode = {
    nodeId: id,
    category,
    region,
    price: '1',
    transit: category !== 'mastery' && category !== 'system',
    hiddenOffer: false,
    lkRef: null,
    status: 'blank',
    intent: '',
    content: null,
    author: null,
    contentAt: null,
    approvedBy: null,
    approvedAt: null,
  };
  return category === 'minor'
    ? (applyStat(
        { nodes: [base], layout: { nodes: {}, groups: [] } } as unknown as Draft,
        new Set([id]),
        stat,
        now,
      ).nodes[0] ?? base)
    : base;
}

export function makeRoot(type: RootType, id: string, region: string | null): DraftRoot {
  const slug = region ? region.toLowerCase() : 'entry';
  const qualification: Qualification =
    type === 'class'
      ? { type, classId: `${slug}-class` }
      : type === 'mirror'
        ? { type, classId: `${slug}-class`, vocation: `${slug}-vocation` }
        : type === 'centre'
          ? { type, adeptClass: 'adept-class', firstPillar: 'first-pillar' }
          : type === 'fact'
            ? { type, fact: { kind: 'vocation', id: `${slug}-fact` } }
            : { type };
  return { rootId: id, mode: 'continuing', qualification, region };
}

export function addNode(
  d: Draft,
  o: {
    category: NodeCategory;
    x: number;
    y: number;
    region: string | null;
    now: number;
    place?: Partial<LayoutNode>;
  },
): { draft: Draft; id: string } {
  const id = newId(d, o.category === 'minor' ? `${o.region ?? 'stat'}` : o.category);
  const node = makeNode(o.category, id, o.region, o.now);
  const label = o.category === 'minor' ? statLabel(statOf(node)) : '';
  return {
    id,
    draft: {
      ...d,
      nodes: [...d.nodes, node],
      layout: {
        ...d.layout,
        nodes: { ...d.layout.nodes, [id]: { ...DEFAULT_LAYOUT, x: o.x, y: o.y, label, ...o.place } },
      },
    },
  };
}

export function addRoot(
  d: Draft,
  o: { type: RootType; x: number; y: number; region: string | null },
): { draft: Draft; id: string } {
  const id = newId(d, o.type === 'centre' ? 'centre' : `${o.region ?? o.type}-entry`);
  return {
    id,
    draft: {
      ...d,
      roots: [...d.roots, makeRoot(o.type, id, o.region)],
      layout: {
        ...d.layout,
        nodes: { ...d.layout.nodes, [id]: { ...DEFAULT_LAYOUT, x: o.x, y: o.y, label: ROOT_LABEL[o.type] } },
      },
    },
  };
}

// ------------------------------------------------------------------------------------------- editing

/** Moves elements; a moved element leaves its orbit slot unless `place` puts it in one. */
export function moveElements(d: Draft, ids: ReadonlySet<string>, dx: number, dy: number): Draft {
  if (!ids.size || (dx === 0 && dy === 0)) return d;
  const nodes = { ...d.layout.nodes };
  for (const id of ids) {
    const l = nodes[id];
    if (l) nodes[id] = { ...l, x: l.x + dx, y: l.y + dy, orbit: null, slot: null };
  }
  return { ...d, layout: { ...d.layout, nodes } };
}

export function placeElement(d: Draft, id: string, place: Partial<LayoutNode>): Draft {
  const l = layoutOf(d, id);
  return { ...d, layout: { ...d.layout, nodes: { ...d.layout.nodes, [id]: { ...l, ...place } } } };
}

/** Links two elements (unchanged if they are the same element or already linked). */
export function connect(d: Draft, a: string, b: string): Draft {
  if (a === b || d.edges.some((e) => sameEdge(e, a, b))) return d;
  return { ...d, edges: [...d.edges, [a, b]] };
}
export function disconnect(d: Draft, a: string, b: string): Draft {
  return { ...d, edges: d.edges.filter((e) => !sameEdge(e, a, b)) };
}

/** Removes elements, their links and their layout. */
export function deleteElements(d: Draft, ids: ReadonlySet<string>): Draft {
  if (!ids.size) return d;
  const nodes = { ...d.layout.nodes };
  for (const id of ids) delete nodes[id];
  return {
    ...d,
    roots: d.roots.filter((r) => !ids.has(r.rootId)),
    nodes: d.nodes.filter((n) => !ids.has(n.nodeId)),
    edges: d.edges.filter(([a, b]) => !ids.has(a) && !ids.has(b)),
    layout: { ...d.layout, nodes },
  };
}

/** Gives an element a new id everywhere (links, layout). Returns null when the id is empty or taken. */
export function renameElement(d: Draft, from: string, to: string): Draft | null {
  const id = to.trim();
  if (!id || id.length > 120 || (id !== from && elementIds(d).includes(id))) return null;
  if (id === from) return d;
  const swap = (x: string) => (x === from ? id : x);
  const nodes = { ...d.layout.nodes };
  if (nodes[from]) {
    nodes[id] = nodes[from];
    delete nodes[from];
  }
  return {
    ...d,
    roots: d.roots.map((r) => (r.rootId === from ? { ...r, rootId: id } : r)),
    nodes: d.nodes.map((n) => (n.nodeId === from ? { ...n, nodeId: id } : n)),
    edges: d.edges.map(([a, b]) => [swap(a), swap(b)]),
    layout: { ...d.layout, nodes },
  };
}

export function updateNodes(d: Draft, ids: ReadonlySet<string>, patch: (n: DraftNode) => DraftNode): Draft {
  return { ...d, nodes: d.nodes.map((n) => (ids.has(n.nodeId) ? patch(n) : n)) };
}
export function updateRoot(d: Draft, id: string, patch: (r: DraftRoot) => DraftRoot): Draft {
  return { ...d, roots: d.roots.map((r) => (r.rootId === id ? patch(r) : r)) };
}
export function setRegion(d: Draft, ids: ReadonlySet<string>, region: string | null): Draft {
  return {
    ...d,
    roots: d.roots.map((r) => (ids.has(r.rootId) ? { ...r, region } : r)),
    nodes: d.nodes.map((n) => (ids.has(n.nodeId) ? { ...n, region } : n)),
  };
}

/** The owner's approval of a drafted node (T2's agents draft; the owner approves). */
export function approve(d: Draft, ids: ReadonlySet<string>, now: number): Draft {
  return updateNodes(d, ids, (n) =>
    n.status === 'drafted' ? { ...n, status: 'approved', approvedBy: 'owner', approvedAt: now } : n,
  );
}
/** Empties a node's content: back to a blank (its intent kept). */
export function clearContent(d: Draft, ids: ReadonlySet<string>): Draft {
  return updateNodes(d, ids, (n) => ({
    ...n,
    status: 'blank',
    content: null,
    author: null,
    contentAt: null,
    approvedBy: null,
    approvedAt: null,
  }));
}

// ------------------------------------------------------------------------------------------- groups

export const DEFAULT_ORBITS: Orbit[] = [
  { radius: 45, slots: 6 },
  { radius: 100, slots: 12 },
  { radius: 170, slots: 16 },
];

/** Where a slot of an orbit is: slot 0 at the top, clockwise. */
export function slotPosition(
  g: Pick<Group, 'x' | 'y' | 'orbits'>,
  orbit: number,
  slot: number,
): { x: number; y: number } {
  const o = g.orbits[orbit];
  if (!o) return { x: g.x, y: g.y };
  const a = (2 * Math.PI * slot) / o.slots - Math.PI / 2;
  return { x: g.x + o.radius * Math.cos(a), y: g.y + o.radius * Math.sin(a) };
}

/** The nearest orbit slot within `max` of a point, if any. */
export function nearestSlot(
  d: Draft,
  x: number,
  y: number,
  max: number,
): { group: string; orbit: number; slot: number; x: number; y: number } | null {
  let best: { group: string; orbit: number; slot: number; x: number; y: number } | null = null;
  let bestDistance = max;
  for (const g of d.layout.groups) {
    const r = Math.hypot(x - g.x, y - g.y);
    g.orbits.forEach((o, orbit) => {
      if (Math.abs(r - o.radius) > max) return;
      const angle = Math.atan2(y - g.y, x - g.x) + Math.PI / 2;
      const slot = ((Math.round((angle / (2 * Math.PI)) * o.slots) % o.slots) + o.slots) % o.slots;
      const p = slotPosition(g, orbit, slot);
      const dist = Math.hypot(p.x - x, p.y - y);
      if (dist <= bestDistance) {
        bestDistance = dist;
        best = { group: g.id, orbit, slot, ...p };
      }
    });
  }
  return best;
}

export function addGroup(
  d: Draft,
  x: number,
  y: number,
  region: string | null,
): { draft: Draft; id: string } {
  const taken = new Set(d.layout.groups.map((g) => g.id));
  let n = d.layout.groups.length + 1;
  while (taken.has(`group-${n}`)) n++;
  const id = `group-${n}`;
  const colour = d.regions.find((r) => r.id === region)?.colour ?? null;
  return {
    id,
    draft: {
      ...d,
      layout: {
        ...d.layout,
        groups: [...d.layout.groups, { id, x, y, orbits: DEFAULT_ORBITS, label: '', colour }],
      },
    },
  };
}

/** Moves a group and everything placed in it. */
export function moveGroup(d: Draft, id: string, dx: number, dy: number): Draft {
  const nodes = { ...d.layout.nodes };
  for (const [el, l] of Object.entries(nodes))
    if (l.group === id) nodes[el] = { ...l, x: l.x + dx, y: l.y + dy };
  return {
    ...d,
    layout: {
      nodes,
      groups: d.layout.groups.map((g) => (g.id === id ? { ...g, x: g.x + dx, y: g.y + dy } : g)),
    },
  };
}

/** Changes a group's orbits; elements on its orbits move to their slots' new places (or leave a removed orbit). */
export function setOrbits(d: Draft, id: string, orbits: Orbit[]): Draft {
  const group = d.layout.groups.find((g) => g.id === id);
  if (!group) return d;
  const next = { ...group, orbits };
  const nodes = { ...d.layout.nodes };
  for (const [el, l] of Object.entries(nodes)) {
    if (l.group !== id || l.orbit === null || l.slot === null) continue;
    const o = orbits[l.orbit];
    if (!o) nodes[el] = { ...l, orbit: null, slot: null };
    else {
      const slot = l.slot % o.slots;
      nodes[el] = { ...l, slot, ...slotPosition(next, l.orbit, slot) };
    }
  }
  return { ...d, layout: { nodes, groups: d.layout.groups.map((g) => (g.id === id ? next : g)) } };
}

export function updateGroup(d: Draft, id: string, patch: Partial<Pick<Group, 'label' | 'colour'>>): Draft {
  return {
    ...d,
    layout: { ...d.layout, groups: d.layout.groups.map((g) => (g.id === id ? { ...g, ...patch } : g)) },
  };
}

/** Removes a group; its elements stay where they are, no longer in it. */
export function deleteGroup(d: Draft, id: string): Draft {
  const nodes = { ...d.layout.nodes };
  for (const [el, l] of Object.entries(nodes))
    if (l.group === id) nodes[el] = { ...l, group: null, orbit: null, slot: null };
  return { ...d, layout: { nodes, groups: d.layout.groups.filter((g) => g.id !== id) } };
}

// -------------------------------------------------------------------------------------------- stamping

export interface Stamp {
  count: number;
  category: NodeCategory;
  stat: StatConfig;
  region: string | null;
  group: string;
  orbit: number;
  startSlot: number;
  /** `chain`: each linked to the next; `ring`: and the last to the first; `none`: no links. */
  links: 'chain' | 'ring' | 'none';
  /** Every how many slots one is placed (1: next to each other). */
  step: number;
}

/** Places `count` identical nodes on a group's orbit, already linked. Slots already taken are skipped. */
export function stamp(d: Draft, s: Stamp, now: number): { draft: Draft; ids: string[] } | { error: string } {
  const group = d.layout.groups.find((g) => g.id === s.group);
  const orbit = group?.orbits[s.orbit];
  if (!group || !orbit) return { error: 'Choose a group and one of its orbits.' };
  if (s.count < 1 || s.count > 360) return { error: 'Place between 1 and 360 nodes.' };
  if (s.category === 'minor') {
    const p = statProblem(s.stat);
    if (p) return { error: p };
  }
  const taken = new Set(
    Object.values(d.layout.nodes)
      .filter((l) => l.group === s.group && l.orbit === s.orbit && l.slot !== null)
      .map((l) => l.slot),
  );
  const slots: number[] = [];
  for (
    let i = 0, slot = s.startSlot;
    slots.length < s.count && i < orbit.slots;
    i++, slot += Math.max(1, s.step)
  ) {
    const at = slot % orbit.slots;
    if (!taken.has(at) && !slots.includes(at)) slots.push(at);
  }
  if (slots.length < s.count)
    return {
      error: `That orbit has room for ${slots.length} more at that spacing; add slots or choose another orbit.`,
    };
  let draft = d;
  const ids: string[] = [];
  const made = new Set<string>();
  for (const slot of slots) {
    const id = newId(draft, s.category === 'minor' ? `${s.region ?? 'stat'}` : s.category, made);
    made.add(id);
    const node = makeNode(s.category, id, s.region, now, s.stat);
    const p = slotPosition(group, s.orbit, slot);
    draft = {
      ...draft,
      nodes: [...draft.nodes, node],
      layout: {
        ...draft.layout,
        nodes: {
          ...draft.layout.nodes,
          [id]: {
            ...DEFAULT_LAYOUT,
            ...p,
            group: s.group,
            orbit: s.orbit,
            slot,
            label: s.category === 'minor' ? statLabel(statOf(node)) : '',
          },
        },
      },
    };
    ids.push(id);
  }
  if (s.links !== 'none') {
    const edges: [string, string][] = ids.slice(1).map((id, i) => [ids[i]!, id]);
    if (s.links === 'ring' && ids.length > 2) edges.push([ids[ids.length - 1]!, ids[0]!]);
    draft = { ...draft, edges: [...draft.edges, ...edges] };
  }
  return { draft, ids };
}

// ------------------------------------------------------------------------------------ copy and paste

export interface Clip {
  roots: DraftRoot[];
  nodes: DraftNode[];
  edges: [string, string][];
  layout: Record<string, LayoutNode>;
  groups: Group[];
}

/** The selection, with the links among it and the groups it sits in. */
export function copy(d: Draft, ids: ReadonlySet<string>): Clip {
  const layout: Record<string, LayoutNode> = {};
  for (const id of ids) {
    const l = d.layout.nodes[id];
    if (l) layout[id] = l;
  }
  const groupIds = new Set(
    Object.values(layout)
      .map((l) => l.group)
      .filter((g): g is string => g !== null),
  );
  return {
    roots: d.roots.filter((r) => ids.has(r.rootId)),
    nodes: d.nodes.filter((n) => ids.has(n.nodeId)),
    edges: d.edges.filter(([a, b]) => ids.has(a) && ids.has(b)),
    layout,
    groups: d.layout.groups.filter((g) => groupIds.has(g.id)),
  };
}

/**
 * Pastes a clip, moved by (dx, dy), with new ids for everything; its groups come as new groups, so a whole cluster is
 * duplicated with its orbits. Returns the new elements' ids.
 */
export function paste(d: Draft, clip: Clip, dx: number, dy: number): { draft: Draft; ids: string[] } {
  const rename = new Map<string, string>();
  const made = new Set<string>();
  for (const id of [...clip.roots.map((r) => r.rootId), ...clip.nodes.map((n) => n.nodeId)]) {
    const fresh = newId(d, id.replace(/-[0-9a-z]+$/, ''), made);
    made.add(fresh);
    rename.set(id, fresh);
  }
  const groupIds = new Set(d.layout.groups.map((g) => g.id));
  const regroup = new Map<string, string>();
  const groups = clip.groups.map((g) => {
    let n = groupIds.size + 1;
    while (groupIds.has(`group-${n}`)) n++;
    const id = `group-${n}`;
    groupIds.add(id);
    regroup.set(g.id, id);
    return { ...g, id, x: g.x + dx, y: g.y + dy };
  });
  const to = (id: string) => rename.get(id) ?? id;
  const layout = { ...d.layout.nodes };
  for (const [id, l] of Object.entries(clip.layout))
    layout[to(id)] = {
      ...l,
      x: l.x + dx,
      y: l.y + dy,
      group: l.group ? (regroup.get(l.group) ?? null) : null,
    };
  return {
    ids: [...rename.values()],
    draft: {
      ...d,
      roots: [...d.roots, ...clip.roots.map((r) => ({ ...r, rootId: to(r.rootId) }))],
      nodes: [...d.nodes, ...clip.nodes.map((n) => ({ ...n, nodeId: to(n.nodeId) }))],
      edges: [...d.edges, ...clip.edges.map(([a, b]) => [to(a), to(b)] as [string, string])],
      layout: { nodes: layout, groups: [...d.layout.groups, ...groups] },
    },
  };
}

// ---------------------------------------------------------------------------------------------- search

/** Elements whose id or label contains the text (case ignored), ids first. */
export function search(d: Draft, text: string, limit = 50): string[] {
  const q = text.trim().toLowerCase();
  if (!q) return [];
  const byId: string[] = [];
  const byLabel: string[] = [];
  for (const id of elementIds(d)) {
    if (id.toLowerCase().includes(q)) byId.push(id);
    else if (layoutOf(d, id).label.toLowerCase().includes(q)) byLabel.push(id);
    else {
      const name = d.nodes.find((n) => n.nodeId === id)?.content?.name;
      if (typeof name === 'string' && name.toLowerCase().includes(q)) byLabel.push(id);
    }
    if (byId.length >= limit) break;
  }
  return [...byId, ...byLabel].slice(0, limit);
}

/** The edge drawn as an arc: both ends on the same orbit of the same group. */
export function arcOf(d: Draft, a: string, b: string): { group: Group; radius: number } | null {
  const la = d.layout.nodes[a];
  const lb = d.layout.nodes[b];
  if (!la || !lb || la.group === null || la.group !== lb.group || la.orbit === null || la.orbit !== lb.orbit)
    return null;
  const group = d.layout.groups.find((g) => g.id === la.group);
  const orbit = group?.orbits[la.orbit];
  return group && orbit ? { group, radius: orbit.radius } : null;
}
