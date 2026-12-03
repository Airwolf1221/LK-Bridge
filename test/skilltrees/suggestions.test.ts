/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any -- matchers and parsed content in tests */
/**
 * T2 (ADR 0092): agents' suggestions for a skill tree's nodes. They are checked (the category's format, then the
 * engine on the whole tree with the node filled), recorded beside the draft and never change it; the owner's save
 * approves one by copying it into its node (and an undo reopens it); rejections carry the owner's note; questions take
 * answers; and a node's context gives an agent what it needs to fit its surroundings.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase, type Db } from '../../src/db/open.js';
import { checkDraft } from '../../src/skilltrees/check.js';
import { SkillTreeAgents } from '../../src/skilltrees/agents.js';
import type { Draft } from '../../src/skilltrees/model.js';
import { SkillTreeStore } from '../../src/skilltrees/store.js';
import {
  SkillTreeSuggestions,
  type SubmissionItem,
  type SuggestionSettings,
} from '../../src/skilltrees/suggestions.js';
import { SkillTreeError } from '../../src/skilltrees/errors.js';
import { sampleTree } from './sample.js';

const P = 'proj_a';
const CLAUDE = { principalId: 'client_claude', label: 'Claude' };
const GPT = { principalId: 'client_gpt', label: 'ChatGPT' };

let db: Db;
let clock: number;
let limits: SuggestionSettings;
let store: SkillTreeStore;
let sugg: SkillTreeSuggestions;
let agents: SkillTreeAgents;
let id: string;

beforeEach(() => {
  db = openDatabase(':memory:');
  runMigrations(db);
  clock = 1_000_000;
  limits = { openMax: 5_000 };
  store = new SkillTreeStore(
    db,
    () => clock,
    () => ({ historyIntervalMs: 0, historyMax: 50, maxElements: 20_000 }),
  );
  sugg = new SkillTreeSuggestions(
    db,
    () => clock,
    () => limits,
  );
  agents = new SkillTreeAgents(db, store, sugg);
  id = store.create(P, { graphId: 'combat-sample', kind: 'combat' }, 'owner').id;
  const d = sampleTree({ clusters: 3, ring: 4 });
  d.description = 'The Combat tree: every way of fighting, around the Xiulian centre.';
  d.regions = d.regions.map((r) => (r.id === 'STR' ? { ...r, note: 'Brute strength, heavy weapons.' } : r));
  store.save(P, id, 1, d, 'owner');
});
afterEach(() => db.close());

const tree = () => ({ id, draft: store.get(P, id).draft });
const grant = (abilityId: string) => ({
  target: { type: 'grant', abilityId },
  stackGroup: 'skill',
  kind: 'flat',
  value: '1',
  applicability: [],
});
const ability = (node = 'str-g0-notable', abilityId = 'iron-fist'): SubmissionItem => ({
  node,
  rationale: 'The owner asks for a brute-force opener here.',
  content: {
    effects: [grant(abilityId)],
    ability: {
      name: 'Iron Fist',
      description: 'A blow that lands like a hammer.',
      cost: '10 AP',
      cooldown: '6 s',
    },
  },
});
const refusals = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(SkillTreeError);
    const err = e as SkillTreeError;
    expect(err.code).toBe('SUGGESTION_REFUSED');
    return err.extra.refusals as { node: string; code: string; message: string }[];
  }
  throw new Error('not refused');
};

describe('submitting', () => {
  it('records a valid suggestion beside the tree, leaving the draft, its revision, history and digest as they were', () => {
    const before = store.get(P, id);
    const history = store.history(P, id).length;
    const made = sugg.submit(tree(), [ability()], CLAUDE);
    expect(made).toEqual([
      { node: 'str-g0-notable', id: expect.stringMatching(/^sg_/), kind: 'content', replaced: null },
    ]);
    const after = store.get(P, id);
    expect(after.revision).toBe(before.revision);
    expect(after.draft).toEqual(before.draft);
    expect(checkDraft(after.draft).digest).toBe(checkDraft(before.draft).digest);
    expect(store.history(P, id)).toHaveLength(history);
    const [s] = sugg.list(id);
    expect(s).toMatchObject({
      nodeId: 'str-g0-notable',
      status: 'open',
      agent: { id: 'client_claude', label: 'Claude' },
      category: 'ability',
      baseStatus: 'blank',
      rationale: 'The owner asks for a brute-force opener here.',
      content: {
        name: 'Iron Fist',
        description: 'A blow that lands like a hammer.',
        ability: { abilityId: 'iron-fist', name: 'Iron Fist', cost: '10 AP', cooldown: '6 s' },
      },
    });
  });

  it('refuses content that does not have its category’s parts', () => {
    const r = refusals(() =>
      sugg.submit(
        tree(),
        [
          { node: 'str-g0-notable', rationale: 'x', content: { effects: [grant('a')] } },
          { node: 'str-g1-notable', rationale: 'x', content: { effects: [grant('a')] } },
          {
            node: 'str-g0-mastery',
            rationale: 'x',
            content: { effects: [grant('a')], mastery: { options: [] } },
          },
          { node: 'str-system', rationale: 'x', content: { effects: [] } },
        ],
        CLAUDE,
      ),
    );
    expect(r.map((x) => [x.node, x.code])).toEqual([
      ['str-g0-notable', 'CONTENT_FORMAT'],
      ['str-g1-notable', 'CONTENT_FORMAT'],
      ['str-g0-mastery', 'CONTENT_FORMAT'],
      ['str-system', 'CONTENT_FORMAT'],
    ]);
    expect(r[0]!.message).toMatch(/ability specification/);
    expect(r[1]!.message).toMatch(/improving abilities/);
    expect(r[2]!.message).toMatch(/no effects of its own/);
    expect(r[3]!.message).toMatch(/needs a description/);
    expect(sugg.list(id)).toEqual([]);
  });

  it('refuses what the engine refuses, with the engine’s reason, and stores none of the batch', () => {
    const r = refusals(() =>
      sugg.submit(
        tree(),
        [
          ability(),
          {
            node: 'str-g2-notable',
            rationale: 'A signature of raw strength.',
            content: {
              description: 'Half a point of strength.',
              effects: [{ target: 'STR', stackGroup: 'skill', kind: 'flat', value: '1.5' }],
            },
          },
          {
            node: 'str-g0-mastery',
            rationale: 'Two choices.',
            content: {
              mastery: {
                options: [
                  { id: 'same', effect: { target: 'STR', stackGroup: 'mastery', kind: 'flat', value: '1' } },
                  { id: 'same', effect: { target: 'AGI', stackGroup: 'mastery', kind: 'flat', value: '1' } },
                ],
              },
            },
          },
          {
            node: 'str-g2-notable',
            rationale: 'Bad target.',
            content: {
              description: 'x',
              effects: [{ target: 'LUCK', stackGroup: 'skill', kind: 'flat', value: '1' }],
            },
          },
        ],
        CLAUDE,
      ),
    );
    expect(r.map((x) => x.code)).toEqual(['ENGINE_REFUSED', 'ENGINE_REFUSED', 'ENGINE_REFUSED']);
    expect(r[0]!.message).toMatch(/^integral flat required: /);
    expect(r[1]!.message).toMatch(/^duplicate id: /);
    expect(r[2]!.message).toMatch(/the engine refuses the shape at effects\.0\.target/);
    expect(sugg.list(id)).toEqual([]);
  });

  it('checks under the tree’s own rule set (skills-v1 has no rounding rule for pool percentages)', () => {
    const pct = {
      node: 'str-g2-notable',
      rationale: 'More health.',
      content: {
        description: 'A tenth more health.',
        effects: [{ target: 'SKL_HP', stackGroup: 'skill', kind: 'percent', value: '10' }],
      },
    };
    expect(sugg.submit(tree(), [pct], CLAUDE)).toHaveLength(1);
    const g = store.get(P, id);
    store.save(P, id, g.revision, { ...g.draft, ruleVersion: 'skills-v1' }, 'owner');
    const r = refusals(() => sugg.submit(tree(), [pct], CLAUDE));
    expect(r[0]!.message).toMatch(/^no approved rounding rule: /);
  });

  it('refuses a suggestion on an approved node unless it says it is a revision', () => {
    const r = refusals(() =>
      sugg.submit(
        tree(),
        [
          {
            node: 'str-g0-m1',
            rationale: 'More.',
            content: { effects: [{ target: 'STR', stackGroup: 'skill', kind: 'flat', value: 2 }] },
          },
        ],
        CLAUDE,
      ),
    );
    expect(r[0]!.code).toBe('NODE_APPROVED');
    const made = sugg.submit(
      tree(),
      [
        {
          node: 'str-g0-m1',
          rationale: 'More.',
          revision: true,
          content: { effects: [{ target: 'STR', stackGroup: 'skill', kind: 'flat', value: 2 }] },
        },
      ],
      CLAUDE,
    );
    expect(sugg.get(id, made[0]!.id)).toMatchObject({
      revision: true,
      baseStatus: 'approved',
      content: {
        effects: [{ target: 'STR', stackGroup: 'skill', kind: 'flat', value: '2', applicability: [] }],
      },
    });
  });

  it('needs a rationale, a node (not a root), and replaces only the agent’s own open suggestion', () => {
    const r = refusals(() =>
      sugg.submit(
        tree(),
        [
          { ...ability(), rationale: ' ' },
          { ...ability('xiulian'), node: 'xiulian' },
          { ...ability('nowhere'), node: 'nowhere' },
        ],
        CLAUDE,
      ),
    );
    expect(r.map((x) => x.code)).toEqual(['RATIONALE_REQUIRED', 'ROOT_NOT_SUGGESTABLE', 'NODE_NOT_FOUND']);
    const first = sugg.submit(tree(), [ability()], CLAUDE)[0]!;
    expect(refusals(() => sugg.submit(tree(), [{ ...ability(), replaces: first.id }], GPT))[0]!.code).toBe(
      'REPLACES_INVALID',
    );
    const second = sugg.submit(
      tree(),
      [{ ...ability('str-g0-notable', 'iron-palm'), replaces: first.id }],
      CLAUDE,
    )[0]!;
    expect(second.replaced).toBe(first.id);
    expect(sugg.get(id, first.id).status).toBe('superseded');
    // Several agents may suggest for one node.
    sugg.submit(tree(), [ability()], GPT);
    expect(
      sugg
        .list(id, { status: ['open'], node: 'str-g0-notable' })
        .map((s) => s.agent.label)
        .sort(),
    ).toEqual(['ChatGPT', 'Claude']);
  });

  it('takes questions, which the owner answers', () => {
    const q = sugg.submit(
      tree(),
      [{ node: 'str-system', question: 'Is this granted at the first Pillar?' }],
      CLAUDE,
    )[0]!;
    expect(q.kind).toBe('question');
    expect(() => sugg.reject(id, q.id, 'no', 'owner')).toThrow(/a question/);
    const answered = sugg.answer(id, q.id, 'Yes, at the first Pillar.', 'owner');
    expect(answered).toMatchObject({
      status: 'answered',
      note: 'Yes, at the first Pillar.',
      decidedBy: 'owner',
    });
  });

  it('records a rejection with its note (required), and can reopen it', () => {
    const s = sugg.submit(tree(), [ability()], CLAUDE)[0]!;
    expect(() => sugg.reject(id, s.id, '  ', 'owner')).toThrow(/note/);
    expect(sugg.reject(id, s.id, 'Too close to Iron Palm in INT.', 'owner')).toMatchObject({
      status: 'rejected',
      note: 'Too close to Iron Palm in INT.',
    });
    expect(() => sugg.reject(id, s.id, 'again', 'owner')).toThrow(/rejected already/);
    expect(sugg.reopen(id, s.id, 'owner')).toMatchObject({ status: 'open', note: '', decidedAt: null });
  });

  it('stops a runaway agent at SKILL_TREE_OPEN_SUGGESTIONS_MAX open items per tree', () => {
    limits = { openMax: 2 };
    sugg.submit(tree(), [ability()], CLAUDE);
    sugg.submit(tree(), [{ node: 'str-system', question: 'Why?' }], CLAUDE);
    expect(() => sugg.submit(tree(), [ability()], CLAUDE)).toThrow(/SKILL_TREE_OPEN_SUGGESTIONS_MAX/);
  });
});

describe('the owner’s approval, through the ordinary save', () => {
  const approveInto = (
    d: Draft,
    node: string,
    s: { id: string; content: unknown },
    edit?: (c: any) => unknown,
  ): Draft => ({
    ...d,
    nodes: d.nodes.map((n) =>
      n.nodeId === node
        ? {
            ...n,
            content: (edit
              ? edit(structuredClone(s.content))
              : s.content) as Draft['nodes'][number]['content'],
            status: 'approved',
            author: 'Claude',
            contentAt: clock,
            approvedBy: 'owner',
            approvedAt: clock,
            suggestion: s.id,
          }
        : n,
    ),
  });

  it('is approved when a saved node takes it up, open again when an undo drops it, superseded when replaced', () => {
    const a = sugg.get(id, sugg.submit(tree(), [ability()], CLAUDE)[0]!.id);
    const b = sugg.get(id, sugg.submit(tree(), [ability('str-g0-notable', 'iron-palm')], GPT)[0]!.id);
    const start = store.get(P, id);
    // An agent wrote after the owner loaded: the owner's save is not refused.
    const one = store.save(P, id, start.revision, approveInto(start.draft, 'str-g0-notable', a), 'owner');
    expect(one.revision).toBe(start.revision + 1);
    expect(sugg.get(id, a.id)).toMatchObject({ status: 'approved', decidedBy: 'owner', edited: false });
    expect(store.get(P, id).draft.nodes.find((n) => n.nodeId === 'str-g0-notable')).toMatchObject({
      status: 'approved',
      author: 'Claude',
      approvedBy: 'owner',
      suggestion: a.id,
      content: { ability: { name: 'Iron Fist' } },
    });
    // Approving another for the same node supersedes the first; going back (undo) reverses both.
    const replaced = approveInto(store.get(P, id).draft, 'str-g0-notable', b, (c) => ({
      ...c,
      name: 'Iron Palm!',
    }));
    store.save(P, id, one.revision, replaced, 'owner');
    expect(sugg.get(id, a.id).status).toBe('superseded');
    expect(sugg.get(id, b.id)).toMatchObject({ status: 'approved', edited: true });
    store.save(P, id, one.revision + 1, approveInto(start.draft, 'str-g0-notable', a), 'owner');
    expect(sugg.get(id, a.id).status).toBe('approved');
    expect(sugg.get(id, b.id).status).toBe('open');
    store.save(P, id, one.revision + 2, start.draft, 'owner');
    expect(sugg.get(id, a.id).status).toBe('open');
  });

  it('carries the approval through export and import, history and restore', () => {
    const a = sugg.get(id, sugg.submit(tree(), [ability()], CLAUDE)[0]!.id);
    const g = store.get(P, id);
    store.save(P, id, g.revision, approveInto(g.draft, 'str-g0-notable', a), 'owner');
    const doc = store.export(P, id);
    expect(doc.annotations.nodes['str-g0-notable']).toMatchObject({ suggestion: a.id, author: 'Claude' });
    expect(doc.annotations.description).toMatch(/Combat tree/);
    const cp = store.checkpoint(P, id, 'approved', 'owner');
    store.save(P, id, g.revision + 1, g.draft, 'owner');
    expect(sugg.get(id, a.id).status).toBe('open');
    store.restore(P, id, cp.id, 'owner');
    expect(sugg.get(id, a.id).status).toBe('approved');
  });
});

describe('what agents read', () => {
  it('lists the trees with counts by category and status, and open work', () => {
    sugg.submit(tree(), [ability(), { node: 'str-system', question: 'When?' }], CLAUDE);
    const [t] = agents.list(P);
    expect(t).toMatchObject({
      id,
      graphId: 'combat-sample',
      kind: 'combat',
      currency: 'ordinary',
      ruleVersion: 'skills-v2',
      description: expect.stringMatching(/Combat tree/),
      openSuggestions: 1,
      openQuestions: 1,
    });
    expect(t!.byCategory.ability).toMatchObject({ blank: 5 });
    expect(t!.byCategory.minor!.approved).toBeGreaterThan(0);
    // Per region: three notables, three Masteries and a System node, all blank.
    expect(t!.byStatus.blank).toBe(5 * (3 + 3 + 1));
  });

  it('lists nodes filtered and paged, and resolves a tree by its graph id', () => {
    const page1 = agents.nodes(P, 'combat-sample', { status: 'blank', limit: 10, offset: 0 });
    expect(page1.total).toBe(35);
    expect(page1.nodes).toHaveLength(10);
    expect(page1.nextOffset).toBe(10);
    const last = agents.nodes(P, 'combat-sample@v1', { status: 'blank', limit: 10, offset: 30 });
    expect(last.nextOffset).toBeNull();
    expect(agents.nodes(P, id, { region: 'STR', category: 'ability', limit: 50, offset: 0 }).nodes).toEqual([
      expect.objectContaining({
        id: 'str-g0-notable',
        intent: 'A STR notable for cluster 1.',
        label: 'STR notable 1',
        status: 'blank',
      }),
    ]);
    const s = sugg.submit(tree(), [ability()], CLAUDE)[0]!;
    sugg.reject(id, s.id, 'Not this.', 'owner');
    sugg.submit(tree(), [{ node: 'agi-g0-notable', question: 'Q?' }], CLAUDE);
    expect(agents.nodes(P, id, { hasRejections: true, limit: 50, offset: 0 }).nodes.map((n) => n.id)).toEqual(
      ['str-g0-notable'],
    );
    expect(agents.nodes(P, id, { hasQuestions: true, limit: 50, offset: 0 }).nodes.map((n) => n.id)).toEqual([
      'agi-g0-notable',
    ]);
    expect(agents.nodes(P, id, { hasSuggestions: true, limit: 50, offset: 0 }).total).toBe(0);
    expect(() => agents.resolve(P, 'nothing')).toThrow(/No skill tree/);
  });

  it('gives a node’s whole context', () => {
    // An approved ability two steps away, and a rejected suggestion with its note.
    const g = store.get(P, id);
    store.save(
      P,
      id,
      g.revision,
      {
        ...g.draft,
        nodes: g.draft.nodes.map((n) =>
          n.nodeId === 'str-g1-notable'
            ? {
                ...n,
                category: 'ability',
                status: 'approved',
                content: {
                  name: 'Stone Skin',
                  effects: [grant('stone-skin')],
                  ability: { name: 'Stone Skin' },
                },
              }
            : n,
        ),
      },
      'owner',
    );
    const s = sugg.submit(tree(), [ability()], CLAUDE)[0]!;
    sugg.reject(id, s.id, 'Too close to Stone Skin.', 'owner');
    const q = sugg.submit(tree(), [{ node: 'str-g0-notable', question: 'Fist or palm?' }], GPT)[0]!;
    sugg.answer(id, q.id, 'Fist.', 'owner');

    const c = agents.node(P, 'combat-sample', 'str-g0-notable', 2);
    expect(c.tree).toMatchObject({
      ruleVersion: 'skills-v2',
      description: expect.stringMatching(/Combat tree/),
    });
    expect(c.node).toMatchObject({
      id: 'str-g0-notable',
      category: 'ability',
      intent: 'A STR notable for cluster 1.',
    });
    expect(c.region).toEqual({ id: 'STR', label: 'STR', note: 'Brute strength, heavy weapons.' });
    expect(c.format).toMatch(/type: "grant"/);
    expect(c.rules.join(' ')).toMatch(/D63/);
    expect(c.rules.join(' ')).toMatch(/D64/);
    expect(c.rules.join(' ')).toMatch(/belongs to the ability/);
    expect(c.neighbours.map((n) => n.id)).toEqual(expect.arrayContaining(['str-g0-mastery', 'str-g0-m0']));
    expect(c.within.elements.every((e) => e.distance === 2)).toBe(true);
    expect(c.roots[0]).toMatchObject({ rootId: expect.any(String), cost: expect.stringMatching(/^\d+$/) });
    expect(c.roots.map((r) => r.rootId)).toContain('str-entry');
    expect(c.nearbyApproved).toEqual([
      expect.objectContaining({
        id: 'str-g1-notable',
        kind: 'ability',
        summary: 'Stone Skin: grants stone-skin',
      }),
    ]);
    expect(c.suggestions).toEqual([
      expect.objectContaining({
        status: 'rejected',
        agent: 'Claude',
        rejectionNote: 'Too close to Stone Skin.',
      }),
    ]);
    expect(c.questions).toEqual([
      expect.objectContaining({ question: 'Fist or palm?', answer: 'Fist.', agent: 'ChatGPT' }),
    ]);
    expect(() => agents.node(P, id, 'xiulian')).toThrow(/root/);
  });
});
