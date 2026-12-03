/**
 * A sample Combat tree for the Skill Tree Builder's tests, its performance measurement and its screenshots (T1): the
 * Xiulian centre, five attribute regions each with its class entry, and clusters laid out Path of Exile-style (a group
 * with a notable at its centre, a ring of stat nodes on its orbit, a Mastery beside the notable). Nothing here is canon:
 * the ids are placeholders.
 */
import type { Draft, DraftInput, DraftNodeInput } from '../../src/skilltrees/model.js';
import { ATTRIBUTE_REGIONS, draftShape } from '../../src/skilltrees/model.js';

export interface SampleOptions {
  /** Clusters per region (each: one notable, `ring` stat nodes, one Mastery). */
  readonly clusters?: number;
  /** Stat nodes on each cluster's orbit. */
  readonly ring?: number;
  /** Extra links (chords, a second link from the notable, links two clusters along), to reach 4,000 edges at scale. */
  readonly dense?: boolean;
}

const NOTABLES = ['ability', 'improvement', 'signature'] as const;

export function sampleTree(o: SampleOptions = {}): Draft {
  const clusters = o.clusters ?? 3;
  const ring = o.ring ?? 8;
  const nodes: DraftInput['nodes'] = [];
  const edges: [string, string][] = [];
  const layout: Record<
    string,
    { x: number; y: number; group?: string; orbit?: number; slot?: number; label?: string }
  > = {};
  const groups: { id: string; x: number; y: number; orbits: { radius: number; slots: number }[] }[] = [];
  const roots: DraftInput['roots'] = [
    {
      rootId: 'xiulian',
      mode: 'continuing',
      qualification: { type: 'centre', adeptClass: 'xiulian-adept', firstPillar: 'first-pillar' },
      region: null,
    },
  ];
  layout.xiulian = { x: 0, y: 0, label: 'Xiulian' };

  ATTRIBUTE_REGIONS.forEach((region, ri) => {
    const angle = -Math.PI / 2 + (ri * 2 * Math.PI) / 5;
    const dir = { x: Math.cos(angle), y: Math.sin(angle) };
    const side = { x: -dir.y, y: dir.x };
    const entry = `${region.id.toLowerCase()}-entry`;
    roots.push({
      rootId: entry,
      mode: 'continuing',
      qualification: { type: 'class', classId: `${region.id.toLowerCase()}-vocation` },
      region: region.id,
    });
    layout[entry] = { x: Math.round(dir.x * 520), y: Math.round(dir.y * 520), label: `${region.id} entry` };
    // A path of stat nodes from the centre out to the region.
    let previous = 'xiulian';
    for (let i = 1; i <= 3; i++) {
      const id = `${region.id.toLowerCase()}-path-${i}`;
      nodes.push(stat(id, region.id));
      layout[id] = {
        x: Math.round(dir.x * 130 * i),
        y: Math.round(dir.y * 130 * i),
        label: `+1 ${region.id}`,
      };
      edges.push([previous, id]);
      previous = id;
    }
    edges.push([previous, entry]);
    let lastNotable = entry;
    const notables: string[] = [];
    for (let c = 0; c < clusters; c++) {
      const g = `${region.id.toLowerCase()}-g${c}`;
      const along = 760 + Math.floor(c / 3) * 300;
      const across = ((c % 3) - 1) * 300 + (Math.floor(c / 3) % 2) * 150;
      const cx = Math.round(dir.x * along + side.x * across);
      const cy = Math.round(dir.y * along + side.y * across);
      groups.push({
        id: g,
        x: cx,
        y: cy,
        orbits: [
          { radius: 30, slots: 4 },
          { radius: 110, slots: ring },
        ],
      });
      const notable = `${g}-notable`;
      nodes.push({
        nodeId: notable,
        category: NOTABLES[c % NOTABLES.length]!,
        region: region.id,
        transit: true,
        status: 'blank',
        intent: `A ${region.id} notable for cluster ${c + 1}.`,
      });
      layout[notable] = { x: cx, y: cy, group: g, label: `${region.id} notable ${c + 1}` };
      const mastery = `${g}-mastery`;
      nodes.push({
        nodeId: mastery,
        category: 'mastery',
        region: region.id,
        transit: false,
        status: 'blank',
      });
      layout[mastery] = { x: cx + 30, y: cy, group: g, orbit: 0, slot: 1, label: 'Mastery' };
      edges.push([notable, mastery]);
      const minors: string[] = [];
      for (let s = 0; s < ring; s++) {
        const id = `${g}-m${s}`;
        const a = (2 * Math.PI * s) / ring;
        nodes.push(stat(id, region.id));
        layout[id] = {
          x: Math.round(cx + 110 * Math.sin(a)),
          y: Math.round(cy - 110 * Math.cos(a)),
          group: g,
          orbit: 1,
          slot: s,
          label: `+1 ${region.id}`,
        };
        if (s > 0) edges.push([minors[s - 1]!, id]);
        minors.push(id);
      }
      edges.push([minors[ring - 1]!, minors[0]!]);
      edges.push([notable, minors[0]!]);
      edges.push([lastNotable, minors[Math.floor(ring / 2)]!]);
      if (o.dense) {
        edges.push([minors[1]!, minors[Math.floor(ring / 2) + 1]!]);
        edges.push([notable, minors[Math.floor(ring / 2)]!]);
        if (notables.length >= 2) edges.push([notables[notables.length - 2]!, minors[2]!]);
      }
      notables.push(notable);
      lastNotable = notable;
    }
    const system = `${region.id.toLowerCase()}-system`;
    nodes.push({ nodeId: system, category: 'system', region: region.id, transit: false, status: 'blank' });
    layout[system] = {
      x: Math.round(dir.x * 600 + side.x * 160),
      y: Math.round(dir.y * 600 + side.y * 160),
      label: 'System',
    };
  });

  return draftShape.parse({
    graphId: 'combat-sample',
    version: 'v1',
    title: 'Sample Combat tree',
    kind: 'combat',
    currency: 'ordinary',
    regions: ATTRIBUTE_REGIONS,
    roots,
    nodes,
    edges,
    layout: { nodes: layout, groups },
  });
}

function stat(nodeId: string, region: string): DraftNodeInput {
  return {
    nodeId,
    category: 'minor',
    region,
    transit: true,
    status: 'approved',
    author: 'owner',
    content: {
      effects: [{ target: region, stackGroup: 'skill', kind: 'flat', value: '1', applicability: [] }],
    },
  };
}
