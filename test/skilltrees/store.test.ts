/**
 * T1 (ADR 0091): the Skill Tree Builder's storage. A save names the revision it read (a stale one is refused); the
 * history keeps the autosave at most once per interval, every checkpoint, and the state before a restore or an import;
 * export and import round-trip the definition, annotations and layout as separate parts; the tables are in the
 * bridge's database, so its backups carry them.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../../src/db/migrate.js';
import { openDatabase, type Db } from '../../src/db/open.js';
import { skillsV2 } from '../../src/progression/core/skill-rules.js';
import { loadGraph } from '../../src/progression/skills/definitions.js';
import { checkDraft, toDefinition } from '../../src/skilltrees/check.js';
import { EXCHANGE_FORMAT, importDocument } from '../../src/skilltrees/exchange.js';
import type { Draft } from '../../src/skilltrees/model.js';
import { SkillTreeStore, type SkillTreeSettings } from '../../src/skilltrees/store.js';
import { sampleTree } from './sample.js';

let db: Db;
let clock = 1_000_000;
let settings: SkillTreeSettings;
let store: SkillTreeStore;
beforeEach(() => {
  db = openDatabase(':memory:');
  runMigrations(db);
  clock = 1_000_000;
  settings = { historyIntervalMs: 60_000, historyMax: 50, maxElements: 20_000 };
  store = new SkillTreeStore(
    db,
    () => clock,
    () => settings,
  );
});
afterEach(() => db.close());

const P = 'proj_a';
const byKey =
  <T>(key: (t: T) => string) =>
  (a: T, b: T) =>
    key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
const ordered = (d: Draft): Draft => ({
  ...d,
  roots: [...d.roots].sort(byKey((r) => r.rootId)),
  nodes: [...d.nodes].sort(byKey((n) => n.nodeId)),
  edges: d.edges
    .map(([a, b]): [string, string] => (a <= b ? [a, b] : [b, a]))
    .sort(byKey((e) => e.join(' '))),
});

describe('drafts', () => {
  it('creates an empty draft of its kind: a Combat tree with its five attribute regions', () => {
    const { id, revision } = store.create(P, { graphId: 'combat', kind: 'combat', title: 'Combat' }, 'owner');
    expect(revision).toBe(1);
    const got = store.get(P, id);
    expect(got.draft).toMatchObject({
      graphId: 'combat',
      version: 'v1',
      currency: 'ordinary',
      ruleVersion: 'skills-v2',
    });
    expect(got.draft.regions.map((r) => r.id)).toEqual(['STR', 'AGI', 'END', 'INT', 'MND']);
    expect(store.create(P, { graphId: 'racial', kind: 'racial' }, 'owner').revision).toBe(1);
    // Listed by title (the untitled first).
    expect(store.list(P).map((t) => t.graphId)).toEqual(['racial', 'combat']);
    expect(store.list('proj_b')).toEqual([]);
  });

  it('refuses a second tree of the same id and version in a project, and another project’s ids are not found', () => {
    store.create(P, { graphId: 'combat', kind: 'combat' }, 'owner');
    expect(() => store.create(P, { graphId: 'combat', kind: 'combat' }, 'owner')).toThrow(
      /already has a tree/,
    );
    const { id } = store.create('proj_b', { graphId: 'combat', kind: 'combat' }, 'owner');
    expect(() => store.get(P, id)).toThrow(/No such skill tree/);
  });

  it('saves the whole draft as it was sent, and reads it back the same', () => {
    const { id } = store.create(P, { graphId: 'combat-sample', kind: 'combat' }, 'owner');
    const sample = sampleTree();
    const { revision, check } = store.save(P, id, 1, sample, 'owner');
    expect(revision).toBe(2);
    expect(check.counts.errors).toBe(0);
    const back = store.get(P, id).draft;
    expect(back).toEqual(sample);
    expect(store.list(P)[0]).toMatchObject({ nodes: sample.nodes.length, edges: sample.edges.length });
  });

  it('refuses a save based on a stale revision, and changes nothing', () => {
    const { id } = store.create(P, { graphId: 'c', kind: 'combat' }, 'owner');
    store.save(P, id, 1, { ...store.get(P, id).draft, title: 'First' }, 'owner');
    expect(() => store.save(P, id, 1, { ...store.get(P, id).draft, title: 'Second' }, 'agent')).toThrow(
      /changed since it was loaded/,
    );
    expect(store.get(P, id)).toMatchObject({ revision: 2, draft: { title: 'First' } });
  });

  it('refuses duplicate ids and an oversized tree before writing', () => {
    const { id } = store.create(P, { graphId: 'c', kind: 'combat' }, 'owner');
    const d = sampleTree({ clusters: 1, ring: 3 });
    expect(() => store.save(P, id, 1, { ...d, nodes: [...d.nodes, d.nodes[0]] }, 'owner')).toThrow(
      /used twice/,
    );
    settings = { ...settings, maxElements: 10 };
    expect(() => store.save(P, id, 1, d, 'owner')).toThrow(/at most 10/);
    expect(store.get(P, id).revision).toBe(1);
  });
});

describe('history', () => {
  it('keeps an autosave at most once per interval, and every checkpoint', () => {
    const { id } = store.create(P, { graphId: 'c', kind: 'combat' }, 'owner');
    const d = store.get(P, id).draft;
    let rev = 1;
    for (let i = 0; i < 5; i++) {
      clock += 10_000;
      rev = store.save(P, id, rev, { ...d, title: `t${i}` }, 'owner').revision;
    }
    // Five saves within 50 seconds of the tree's creation: no autosave yet.
    expect(store.history(P, id).map((h) => h.reason)).toEqual(['created']);
    clock += 60_000;
    rev = store.save(P, id, rev, { ...d, title: 'later' }, 'owner').revision;
    store.checkpoint(P, id, 'Before the INT region', 'owner');
    const h = store.history(P, id);
    expect(h.map((x) => x.reason)).toEqual(['checkpoint', 'autosave', 'created']);
    expect(h[0]).toMatchObject({ note: 'Before the INT region', revision: rev });
  });

  it('goes back to a saved state, keeping the current one first so the restore can be undone', () => {
    const { id } = store.create(P, { graphId: 'c', kind: 'combat' }, 'owner');
    const sample = sampleTree({ clusters: 1, ring: 3 });
    store.save(P, id, 1, sample, 'owner');
    const before = store.checkpoint(P, id, 'sample', 'owner');
    const changed = { ...sample, nodes: sample.nodes.slice(0, 5), edges: [] };
    clock += 1;
    store.save(P, id, 2, changed, 'owner');
    clock += 1;
    const { revision } = store.restore(P, id, before.id, 'owner');
    expect(revision).toBe(4);
    expect(store.get(P, id).draft).toEqual(sample);
    const h = store.history(P, id);
    expect(h.slice(0, 2).map((x) => x.reason)).toEqual(['restore', 'before_restore']);
    expect(store.revision(P, id, h[1]!.id).nodes).toHaveLength(5);
  });

  it('keeps at most the configured number, autosaves removed first', () => {
    settings = { ...settings, historyIntervalMs: 0, historyMax: 10 };
    const { id } = store.create(P, { graphId: 'c', kind: 'combat' }, 'owner');
    store.checkpoint(P, id, 'keep me', 'owner');
    let rev = 1;
    const d = store.get(P, id).draft;
    for (let i = 0; i < 20; i++) {
      clock += 1;
      rev = store.save(P, id, rev, { ...d, title: `t${i}` }, 'owner').revision;
    }
    const h = store.history(P, id);
    expect(h).toHaveLength(10);
    expect(h.map((x) => x.reason)).toContain('checkpoint');
    expect(h.map((x) => x.reason)).toContain('created');
  });
});

describe('export and import', () => {
  it('exports the definition, annotations and layout as separate parts; a complete definition loads as it is', () => {
    const { id } = store.create(P, { graphId: 'combat-sample', kind: 'combat' }, 'owner');
    const sample = sampleTree({ clusters: 1, ring: 3 });
    // Fill the blanks, so the tree is complete.
    const filled = {
      ...sample,
      nodes: sample.nodes.map((n) =>
        n.status !== 'blank'
          ? n
          : {
              ...n,
              status: 'approved' as const,
              author: 'owner',
              content:
                n.category === 'mastery'
                  ? {
                      mastery: {
                        options: [
                          {
                            id: 'o',
                            effect: {
                              target: 'END',
                              stackGroup: 'mastery',
                              kind: 'flat',
                              value: '1',
                              applicability: [],
                            },
                          },
                        ],
                      },
                    }
                  : { name: 'Named' },
            },
      ),
    };
    store.save(P, id, 1, filled, 'owner');
    const doc = store.export(P, id);
    expect(doc.format).toBe(EXCHANGE_FORMAT);
    expect(doc.complete).toBe(true);
    expect(loadGraph(doc.definition, skillsV2).digest).toBe(doc.digest);
    expect(Object.keys(doc)).toEqual(expect.arrayContaining(['definition', 'annotations', 'layout']));
    expect(JSON.stringify(doc.definition)).not.toMatch(/"x":|"label"|"intent"|"status"|Named/);
    // A round trip gives the same draft (in the definition's canonical order).
    expect(ordered(importDocument(JSON.parse(JSON.stringify(doc))))).toEqual(ordered(store.get(P, id).draft));
  });

  it('carries a stat node with several effects through save, history, export and import, and the engine loads it', () => {
    const { id } = store.create(P, { graphId: 'combat-sample', kind: 'combat' }, 'owner');
    const sample = sampleTree({ clusters: 1, ring: 3 });
    const target = sample.nodes.find((n) => n.category === 'minor')!;
    const two = [
      { target: 'INT', stackGroup: 'skill', kind: 'flat', value: '1', applicability: [] },
      { target: 'apRate', stackGroup: 'skill', kind: 'percent', value: '10', applicability: [] },
    ];
    const withTwo: Draft = {
      ...sample,
      nodes: sample.nodes.map((n) =>
        n.nodeId === target.nodeId ? { ...n, content: { ...n.content, effects: two } } : n,
      ),
    };
    const filled: Draft = {
      ...withTwo,
      nodes: withTwo.nodes.map((n) =>
        n.status !== 'blank'
          ? n
          : {
              ...n,
              status: 'approved' as const,
              author: 'owner',
              content:
                n.category === 'mastery'
                  ? {
                      mastery: {
                        options: [
                          {
                            id: 'o',
                            effect: {
                              target: 'END',
                              stackGroup: 'mastery',
                              kind: 'flat',
                              value: '1',
                              applicability: [],
                            },
                          },
                        ],
                      },
                    }
                  : { name: 'Named' },
            },
      ),
    };
    const saved = store.save(P, id, 1, filled, 'owner');
    expect(saved.check.counts.errors).toBe(0);
    expect(saved.check.complete).toBe(true);
    const effectsOf = (d: Draft) => d.nodes.find((n) => n.nodeId === target.nodeId)!.content!.effects;
    expect(effectsOf(store.get(P, id).draft)).toEqual(two);
    // The engine's own loader accepts the exported definition, with both effects, and agrees on the digest.
    const doc = JSON.parse(JSON.stringify(store.export(P, id))) as {
      definition: { nodes: { nodeId: string; effects: unknown[] }[] };
      digest: string;
    };
    expect(doc.definition.nodes.find((n) => n.nodeId === target.nodeId)!.effects).toEqual(two);
    expect(loadGraph(doc.definition, skillsV2).digest).toBe(doc.digest);
    // Re-import gives the same two effects; so does going back to a checkpoint taken with them.
    expect(effectsOf(importDocument(doc))).toEqual(two);
    const before = store.checkpoint(P, id, 'two effects', 'owner');
    clock += 1;
    store.save(
      P,
      id,
      saved.revision,
      {
        ...filled,
        nodes: filled.nodes.map((n) =>
          n.nodeId === target.nodeId ? { ...n, content: { ...n.content, effects: [two[0]!] } } : n,
        ),
      },
      'owner',
    );
    expect(effectsOf(store.get(P, id).draft)).toHaveLength(1);
    clock += 1;
    store.restore(P, id, before.id, 'owner');
    expect(effectsOf(store.get(P, id).draft)).toEqual(two);
    expect(effectsOf(store.revision(P, id, before.id))).toEqual(two);
  });

  it('carries a node on a group’s centre through save, history, export and import, and older layouts without it', () => {
    const { id } = store.create(P, { graphId: 'combat-sample', kind: 'combat' }, 'owner');
    const sample = sampleTree({ clusters: 1, ring: 3 });
    const group = sample.layout.groups[0]!;
    // The Xiulian centre root held at the centre of a group, and a stat node on an orbit of the same group.
    const anchored: Draft = {
      ...sample,
      layout: {
        ...sample.layout,
        nodes: {
          ...sample.layout.nodes,
          xiulian: {
            ...sample.layout.nodes.xiulian!,
            x: group.x,
            y: group.y,
            group: group.id,
            orbit: null,
            slot: null,
            centre: true,
          },
        },
      },
    };
    const saved = store.save(P, id, 1, anchored, 'owner');
    const before = store.checkpoint(P, id, 'anchored', 'owner');
    expect(store.get(P, id).draft.layout.nodes.xiulian).toMatchObject({
      group: group.id,
      orbit: null,
      slot: null,
      centre: true,
    });
    expect(store.get(P, id).draft).toEqual(anchored);
    // Layout only: the same tree without the anchor has the same check and digest.
    expect(saved.check.counts.errors).toBe(0);
    const plain = store.create(P, { graphId: 'combat-plain', kind: 'combat' }, 'owner');
    expect(store.save(P, plain.id, 1, { ...sample, graphId: 'combat-plain' }, 'owner').check.digest).toBe(
      checkDraft({ ...anchored, graphId: 'combat-plain' }).digest,
    );

    // History: going back to the checkpoint brings the anchor back.
    clock += 1;
    store.save(
      P,
      id,
      saved.revision,
      { ...anchored, layout: { ...anchored.layout, nodes: sample.layout.nodes } },
      'owner',
    );
    expect(store.get(P, id).draft.layout.nodes.xiulian!.centre).toBe(false);
    clock += 1;
    store.restore(P, id, before.id, 'owner');
    expect(store.get(P, id).draft).toEqual(anchored);

    // Export and import: the layout part carries it, and it comes back as it was.
    const doc = JSON.parse(JSON.stringify(store.export(P, id))) as {
      layout: { nodes: Record<string, { centre?: boolean }> };
      definition: Record<string, unknown>;
    };
    expect(doc.layout.nodes.xiulian!.centre).toBe(true);
    expect(JSON.stringify(doc.definition)).not.toMatch(/centre":true/);
    expect(ordered(importDocument(doc))).toEqual(ordered(anchored));
    const copy = store.import(P, { ...doc, definition: { ...doc.definition, version: 'v9' } }, 'owner');
    expect(store.get(P, copy.id).draft.layout.nodes.xiulian).toMatchObject({ group: group.id, centre: true });

    // A file or a draft from before the anchor existed has no marker, and needs no migration.
    for (const l of Object.values(doc.layout.nodes)) delete l.centre;
    const older = importDocument(doc);
    expect(older.layout.nodes.xiulian).toMatchObject({ group: group.id, centre: false });
    // Two elements on one group's centre are refused when saved or imported.
    const twice = JSON.parse(JSON.stringify(anchored)) as Draft;
    twice.layout.nodes[twice.nodes[0]!.nodeId] = { ...twice.layout.nodes.xiulian! };
    expect(() => store.save(P, id, store.get(P, id).revision, twice, 'owner')).toThrow(/already held by/);
  });

  it('imports as a new tree, or over a tree (keeping its state first), and takes a bare engine definition', () => {
    const { id } = store.create(P, { graphId: 'combat-sample', kind: 'combat' }, 'owner');
    store.save(P, id, 1, sampleTree({ clusters: 1, ring: 3 }), 'owner');
    const doc = JSON.parse(JSON.stringify(store.export(P, id))) as { definition: Record<string, unknown> };
    const copy = store.import(P, { ...doc, definition: { ...doc.definition, version: 'v2' } }, 'owner');
    expect(store.get(P, copy.id).draft.version).toBe('v2');
    store.import(P, doc, 'owner', id);
    expect(
      store
        .history(P, id)
        .slice(0, 2)
        .map((h) => h.reason),
    ).toEqual(['import', 'before_restore']);

    const bare = toDefinition(sampleTree({ clusters: 1, ring: 3 }));
    const fresh = store.import(P, { ...bare, version: 'bare' }, 'owner');
    const draft = store.get(P, fresh.id).draft;
    expect(draft.nodes.find((n) => n.category === 'minor')).toMatchObject({
      status: 'approved',
      author: 'owner',
    });
    expect(draft.nodes.find((n) => n.category === 'ability')).toMatchObject({
      status: 'blank',
      content: null,
    });
    expect(Object.keys(draft.layout.nodes)).toHaveLength(draft.nodes.length + draft.roots.length);
    expect(() => store.import(P, { hello: 'world' }, 'owner')).toThrow(/Neither a Skill Tree Builder export/);
  });

  it('previews a file as an import would read it, with its check, and saves nothing', () => {
    const { id } = store.create(P, { graphId: 'combat-sample', kind: 'combat' }, 'owner');
    const sample = sampleTree({ clusters: 1, ring: 3 });
    store.save(P, id, 1, sample, 'owner');
    const doc = JSON.parse(JSON.stringify(store.export(P, id))) as {
      definition: { nodes: { nodeId: string }[] };
    };
    // A node no root reaches: an error in the file, reported before anything is replaced.
    const lonely = toDefinition({
      ...sample,
      nodes: [...sample.nodes, { ...sample.nodes[0]!, nodeId: 'lonely' }],
    });
    const before = { list: store.list(P), history: store.history(P, id) };
    const p = store.preview({ ...lonely, version: 'v9' });
    expect(p.tree).toEqual({
      graphId: 'combat-sample',
      version: 'v9',
      title: '',
      kind: 'combat',
      roots: sample.roots.length,
      nodes: sample.nodes.length + 1,
      edges: sample.edges.length,
    });
    expect(p.check.counts.errors).toBe(1);
    expect(p.check.problems.find((x) => x.severity === 'error')).toMatchObject({
      code: 'unreachable',
      elements: ['lonely'],
    });
    expect(p.check.counts.incomplete).toBeGreaterThan(0); // the sample's blank notables and Masteries
    expect(store.preview(doc).check.counts.errors).toBe(0);
    expect({ list: store.list(P), history: store.history(P, id) }).toEqual(before);
    expect(() => store.preview({ hello: 'world' })).toThrow(/Neither a Skill Tree Builder export/);
  });
});

describe('backups', () => {
  it('are of the whole database, so a copy carries every skill tree table and its rows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'skilltrees-'));
    try {
      const file = openDatabase(join(dir, 'bridge.db'));
      runMigrations(file);
      const s = new SkillTreeStore(
        file,
        () => clock,
        () => settings,
      );
      const { id } = s.create(P, { graphId: 'combat-sample', kind: 'combat' }, 'owner');
      s.save(P, id, 1, sampleTree({ clusters: 1, ring: 3 }), 'owner');
      // What deploy/backup.sh does with `sqlite3 .backup`: SQLite's online backup of the whole database.
      await file.backup(join(dir, 'copy.db'));
      file.close();
      const copy = new Database(join(dir, 'copy.db'), { readonly: true });
      const tables = (
        copy
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'skill_tree%'")
          .all() as {
          name: string;
        }[]
      ).map((t) => t.name);
      expect(tables.sort()).toEqual(
        [
          'skill_tree_edges',
          'skill_tree_layout',
          'skill_tree_nodes',
          'skill_tree_regions',
          'skill_tree_revisions',
          'skill_tree_roots',
          'skill_tree_suggestions', // T2 (ADR 0092): agents' suggestions, in the same backups
          'skill_trees',
        ].sort(),
      );
      const restored = new SkillTreeStore(
        copy,
        () => clock,
        () => settings,
      );
      expect(restored.get(P, id).draft).toEqual(sampleTree({ clusters: 1, ring: 3 }));
      copy.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
