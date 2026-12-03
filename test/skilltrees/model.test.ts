/**
 * T1 (ADR 0091): the Skill Tree Builder's model. The draft becomes the engine's definition (layout never enters it, so
 * moving a node keeps the digest); the live check reports every engine rule broken at once, by the engine's own code,
 * plus unreachable nodes, and blanks and drafts as incomplete rather than as errors; path costs follow the engine's
 * path rules.
 */
import { describe, expect, it } from 'vitest';
import { skillsV2 } from '../../src/progression/core/skill-rules.js';
import { inspectGraph, loadGraph } from '../../src/progression/skills/definitions.js';
import { checkDraft, pathsTo, toDefinition } from '../../src/skilltrees/check.js';
import {
  draftShape,
  emptyDraft,
  type Draft,
  type DraftInput,
  type DraftNodeInput,
} from '../../src/skilltrees/model.js';
import { sampleTree } from './sample.js';

const stat = (nodeId: string, extra: Partial<DraftNodeInput> = {}): DraftNodeInput => ({
  nodeId,
  category: 'minor',
  transit: true,
  status: 'approved',
  author: 'owner',
  content: { effects: [{ target: 'STR', stackGroup: 'skill', kind: 'flat', value: '1', applicability: [] }] },
  ...extra,
});
function small(extra: Partial<DraftInput> = {}): Draft {
  return draftShape.parse({
    graphId: 'grid',
    version: 'v1',
    kind: 'combat',
    currency: 'ordinary',
    roots: [{ rootId: 'entry', mode: 'continuing', qualification: { type: 'class', classId: 'track' } }],
    nodes: [stat('a', { price: '2' }), stat('b'), stat('c')],
    edges: [
      ['entry', 'a'],
      ['a', 'b'],
      ['b', 'c'],
    ],
    ...extra,
  });
}
const codes = (d: Draft) =>
  checkDraft(d).problems.map((p) => `${p.severity}:${p.code}:${p.elements.join(',')}`);

describe('the definition', () => {
  it('is the engine’s format, and a complete draft loads with loadGraph to the digest the check reports', () => {
    const d = small();
    const check = checkDraft(d);
    expect(check.problems).toEqual([]);
    expect(check.complete).toBe(true);
    expect(loadGraph(toDefinition(d), skillsV2).digest).toBe(check.digest);
  });

  it('never carries the layout: moving, relabelling, recolouring and regrouping keep the digest', () => {
    const d = small();
    const before = checkDraft(d).digest;
    const moved: Draft = {
      ...d,
      layout: {
        nodes: {
          a: {
            x: 999,
            y: -5,
            group: 'g',
            orbit: 1,
            slot: 3,
            centre: false,
            label: 'Moved',
            colour: '#ffffff',
          },
          // Anchored to the centre of its group: layout like the rest.
          entry: {
            x: 1,
            y: 2,
            group: 'g',
            orbit: null,
            slot: null,
            centre: true,
            label: 'Hub',
            colour: null,
          },
        },
        groups: [{ id: 'g', x: 1, y: 2, orbits: [{ radius: 50, slots: 6 }], label: 'G', colour: null }],
      },
    };
    expect(toDefinition(moved)).toEqual(toDefinition(d));
    expect(checkDraft(moved).digest).toBe(before);
    expect(JSON.stringify(toDefinition(moved))).not.toMatch(/999|Moved|layout|#ffffff|centre|Hub/);
  });

  it('holds a group’s centre for at most one element of that group, with no orbit or slot', () => {
    const g = { id: 'g', x: 0, y: 0, orbits: [{ radius: 50, slots: 6 }], label: '', colour: null };
    const at = (id: string, o: Record<string, unknown>) => ({ [id]: { x: 0, y: 0, ...o } });
    const parse = (nodes: Record<string, unknown>, groups: unknown[] = [g]) =>
      draftShape.safeParse({ ...small(), layout: { nodes, groups } });
    expect(parse(at('entry', { group: 'g', centre: true })).success).toBe(true);
    // Older drafts have no marker at all.
    const old = parse(at('entry', { group: 'g', orbit: 0, slot: 1 }));
    expect(old.success && old.data.layout.nodes.entry).toMatchObject({ centre: false });
    const two = parse({
      ...at('entry', { group: 'g', centre: true }),
      ...at('a', { group: 'g', centre: true }),
    });
    expect(two.success).toBe(false);
    expect(!two.success && two.error.issues[0]!.message).toMatch(/already held by “entry”/);
    expect(parse(at('entry', { centre: true })).success).toBe(false); // no group
    expect(parse(at('entry', { group: 'nowhere', centre: true })).success).toBe(false);
    expect(parse(at('entry', { group: 'g', orbit: 0, slot: 1, centre: true })).success).toBe(false);
    // Two groups can each have one.
    const second = { ...g, id: 'h' };
    expect(
      parse({ ...at('entry', { group: 'g', centre: true }), ...at('a', { group: 'h', centre: true }) }, [
        g,
        second,
      ]).success,
    ).toBe(true);
  });

  it('neither does the order things were placed in, nor the builder’s annotations', () => {
    const d = small();
    const shuffled: Draft = {
      ...d,
      title: 'Another title',
      // T2: the tree's description, a region's note and a node's suggestion are annotations too.
      description: 'For agents: a sword-and-qi tree.',
      regions: [{ id: 'STR', label: 'Strong', colour: '#123456', note: 'Brute force.' }],
      nodes: [...d.nodes]
        .reverse()
        .map((n) => ({ ...n, intent: 'a note', region: 'STR', suggestion: 'sg_somewhere' })),
      edges: d.edges.map(([a, b]) => [b, a] as [string, string]).reverse(),
    };
    expect(checkDraft(shuffled).digest).toBe(checkDraft(d).digest);
  });

  it('makes a Mastery’s qualifiers from its links', () => {
    const d = small({
      nodes: [
        stat('a'),
        stat('b'),
        {
          nodeId: 'm',
          category: 'mastery',
          transit: false,
          status: 'approved',
          content: {
            mastery: {
              options: [
                {
                  id: 'one',
                  effect: {
                    target: 'AGI',
                    stackGroup: 'mastery',
                    kind: 'flat',
                    value: '2',
                    applicability: [],
                  },
                },
              ],
            },
          },
        },
      ],
      edges: [
        ['entry', 'a'],
        ['a', 'b'],
        ['m', 'b'],
        ['a', 'm'],
      ],
    });
    const m = toDefinition(d).nodes.find((n) => n.nodeId === 'm');
    expect(m?.mastery?.qualifiers).toEqual(['a', 'b']);
    expect(checkDraft(d).problems).toEqual([]);
  });
});

describe('the live check', () => {
  it('reports every broken engine rule at once, on the elements concerned', () => {
    const d = small({
      kind: 'racial',
      raceId: null,
      currency: 'ordinary',
      roots: [{ rootId: 'entry', mode: 'purchase-only', qualification: { type: 'class', classId: 'track' } }],
      nodes: [
        stat('a'),
        { nodeId: 's', category: 'system', transit: true, status: 'blank' },
        { nodeId: 'm', category: 'mastery', transit: true, price: '2', status: 'blank' },
      ],
      edges: [
        ['entry', 'a'],
        ['a', 's'],
        ['a', 'm'],
      ],
    });
    const found = codes(d);
    expect(found).toEqual(
      expect.arrayContaining([
        'error:graph currency mismatch:',
        'error:invalid tree scope:',
        'error:purchase-only entry needs an attested fact:entry',
        'error:invalid system node:s',
        'error:invalid mastery:m',
        'error:invalid terminal edge:s,a',
        'incomplete:blank:s',
        'incomplete:blank:m',
      ]),
    );
    // Each message is the owner's wording of the engine's rule.
    expect(checkDraft(d).problems.find((p) => p.code === 'invalid system node')?.message).toMatch(
      /never transit/,
    );
  });

  it('agrees with loadGraph: the first problem it reports is the error loadGraph throws', () => {
    const d = small({
      nodes: [stat('a'), { nodeId: 's', category: 'system', transit: true, status: 'blank' }],
    });
    expect(() => loadGraph(toDefinition(d, { check: true }), skillsV2)).toThrow('invalid system node');
    expect(inspectGraph(toDefinition(d, { check: true }), skillsV2).issues[0]?.rule).toBe(
      'invalid system node',
    );
  });

  it('reports duplicate ids, duplicate links and links to nothing', () => {
    const d = small({
      nodes: [stat('a'), stat('entry')],
      edges: [
        ['entry', 'a'],
        ['a', 'entry'],
        ['a', 'ghost'],
      ],
    });
    expect(codes(d)).toEqual(
      expect.arrayContaining([
        'error:duplicate id:entry',
        'error:duplicate edge:a,entry',
        'error:invalid local edge:a,ghost',
      ]),
    );
  });

  it('reports a node no root reaches, judged by the engine’s path rules (a non-transit node does not carry a path)', () => {
    const d = small({
      nodes: [stat('a', { transit: false }), stat('b'), stat('c')],
    });
    // a is the root’s own neighbour, so it is reached; nothing passes through it, as it is not transit.
    expect(codes(d)).toEqual(['error:unreachable:b', 'error:unreachable:c']);
    expect(checkDraft(small()).problems).toEqual([]);
  });

  it('does not ask a System node to be reached (it is granted, and takes no links)', () => {
    const d = small({
      nodes: [
        stat('a'),
        stat('b'),
        stat('c'),
        { nodeId: 's', category: 'system', transit: false, status: 'approved' },
      ],
    });
    expect(codes(d)).toEqual([]);
  });

  it('reports blanks and drafts as incomplete, not as errors, and blanks still count for connectivity', () => {
    const d = small({
      nodes: [
        stat('a'),
        { nodeId: 'b', category: 'ability', transit: true, status: 'blank', intent: 'A strike' },
        stat('c'),
        {
          nodeId: 'd',
          category: 'improvement',
          transit: true,
          status: 'drafted',
          author: 'agent-1',
          content: { effects: [] },
        },
      ],
      edges: [
        ['entry', 'a'],
        ['a', 'b'],
        ['b', 'c'],
        ['c', 'd'],
      ],
    });
    const check = checkDraft(d);
    expect(check.counts).toEqual({ errors: 0, warnings: 0, incomplete: 2 });
    expect(check.problems.map((p) => p.message)).toEqual([
      'A blank Ability, waiting for its content.',
      'A drafted Improvement by agent-1, waiting for the owner’s approval.',
    ]);
    expect(check.complete).toBe(false);
    expect(check.digest).toBeNull();
  });

  it('checks a blank Mastery’s other rules with a placeholder option that never reaches the export', () => {
    const d = small({
      nodes: [stat('a'), { nodeId: 'm', category: 'mastery', transit: false, status: 'blank' }],
      edges: [
        ['entry', 'a'],
        ['a', 'm'],
      ],
    });
    expect(codes(d)).toEqual(['incomplete:blank:m']);
    expect(toDefinition(d).nodes.find((n) => n.nodeId === 'm')?.mastery?.options).toEqual([]);
  });

  it('keeps checking the rest when the schema refuses one node', () => {
    const d = small({
      nodes: [
        stat('a'),
        stat('b', { content: { effects: [{ target: 'NOPE' }] } }),
        stat('c', { transit: false }),
        stat('z'),
      ],
      edges: [
        ['entry', 'a'],
        ['a', 'b'],
        ['a', 'c'],
        ['c', 'z'],
      ],
    });
    const found = codes(d);
    expect(found.filter((c) => c.startsWith('error:schema:b'))).not.toHaveLength(0);
    expect(found).toContain('error:unreachable:z');
  });

  it('enforces currency and scope for the smaller kinds', () => {
    const racial = draftShape.parse({ ...emptyDraft({ graphId: 'r', kind: 'racial' }), raceId: 'some-race' });
    const ok = {
      ...racial,
      roots: [
        { rootId: 'e', mode: 'continuing' as const, qualification: { type: 'tree' as const }, region: null },
      ],
      nodes: small().nodes.slice(0, 1),
      edges: [['e', 'a']] as [string, string][],
    };
    expect(codes(ok)).toEqual([]);
    expect(codes({ ...ok, raceId: null })).toContain('error:invalid tree scope:');
    expect(codes({ ...ok, currency: 'ordinary' })).toContain('error:graph currency mismatch:');
  });

  it('gives totals by region and status', () => {
    const t = checkDraft(sampleTree({ clusters: 2, ring: 4 })).totals;
    expect(t.byRegion.STR).toEqual({
      total: 3 + 2 * 6 + 1,
      blank: 2 * 2 + 1,
      drafted: 0,
      approved: 3 + 2 * 4,
    });
    expect(t.byStatus).toEqual({ blank: 25, drafted: 0, approved: 55 });
    expect(t.roots).toBe(6);
  });

  it('checks the sample Combat tree with no errors: only its blanks are outstanding', () => {
    const check = checkDraft(sampleTree());
    expect(check.counts.errors).toBe(0);
    expect(check.counts.warnings).toBe(0);
    expect(check.problems.every((p) => p.code === 'blank')).toBe(true);
  });
});

describe('path costs', () => {
  it('give the cheapest cost from each root that reaches the node, the node included', () => {
    const d = small({
      roots: [
        { rootId: 'entry', mode: 'continuing', qualification: { type: 'class', classId: 'track' } },
        { rootId: 'other', mode: 'continuing', qualification: { type: 'class', classId: 'other' } },
      ],
      edges: [
        ['entry', 'a'],
        ['a', 'b'],
        ['b', 'c'],
        ['other', 'c'],
      ],
    });
    expect(pathsTo(d, 'b')).toEqual([
      { rootId: 'other', cost: '2', path: ['other', 'c', 'b'] },
      { rootId: 'entry', cost: '3', path: ['entry', 'a', 'b'] },
    ]);
  });

  it('never pass through a non-transit node, though it still reaches its own Mastery', () => {
    const mastery: DraftNodeInput = { nodeId: 'm', category: 'mastery', transit: false, status: 'blank' };
    const d = small({
      nodes: [stat('a', { transit: false }), stat('b'), stat('c'), mastery],
      edges: [
        ['entry', 'a'],
        ['a', 'b'],
        ['b', 'c'],
        ['a', 'm'],
      ],
    });
    expect(pathsTo(d, 'a')).toEqual([{ rootId: 'entry', cost: '1', path: ['entry', 'a'] }]);
    expect(pathsTo(d, 'b')).toEqual([]);
    expect(pathsTo(d, 'm')).toEqual([{ rootId: 'entry', cost: '2', path: ['entry', 'a', 'm'] }]);
  });
});
