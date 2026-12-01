/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool and dashboard responses are JSON */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ROOT } from '../discover/world.js';
import { N, PROJECT, narrativeWorld, ownerClient, type NarrativeWorld } from './world.js';

let w: NarrativeWorld;
beforeAll(async () => {
  w = await narrativeWorld();
}, 180_000);
afterAll(async () => w?.close());

it('classifies the narrative page shapes by ancestry in the Tree, search and audit', async () => {
  const story = w.repo.seed({ id: 'nstory01', name: '[INDEX] The Turning Tide', parentId: N.main });
  const names = ['Story Map', 'Act 1 Map', 'Chapter 1 Plan', 'Leila Darvish - Life Map'];
  const inside = names.map((name, i) =>
    w.repo.seed({ id: `ninside${i}`, name, parentId: i === 3 ? N.main : story.id }),
  );
  const outside = names.map((name, i) => w.repo.seed({ id: `outside${i}`, name, parentId: ROOT }));
  const canon = w.repo.seed({ id: 'ncanon01', name: '[BSRC] Tide Reference', parentId: N.main });
  // Authority resolves all matching indexes by id when there is more than one.
  const second = w.repo.seed({ id: 'nsecond1', name: '[NAV] Narratives', parentId: ROOT });
  const secondMap = w.repo.seed({ id: 'nsecond2', name: 'Story Map', parentId: second.id });
  w.rebuildTree();

  const queries = w.stack.runtime.tree.queries;
  const kind = (id: string) => queries.node(PROJECT, id).data?.kind;
  expect(inside.map((p) => kind(p.id))).toEqual(names.map(() => 'narrative'));
  expect(outside.map((p) => kind(p.id))).toEqual(names.map(() => 'unclassified'));
  expect([kind(N.narratives), kind(story.id), kind(second.id), kind(canon.id), kind(secondMap.id)]).toEqual([
    'index',
    'index',
    'index',
    'bsrc',
    'narrative',
  ]);

  const page = await ownerClient(w).get('/tree');
  expect(page.status).toBe(200);
  expect(page.json.counts.byKind.narrative).toBe(5);
  const unclassified = ['loose001', ...outside.map((p) => p.id)].sort();
  expect((page.json.unclassified as { id: string }[]).map((p) => p.id).sort()).toEqual(unclassified);

  const search = async (query: string) => {
    const result = await w.tool('search', { query });
    return (result.results as { id: string }[]).map((p) => p.id).sort();
  };
  expect(await search('kind:narrative')).toEqual([...inside, secondMap].map((p) => p.id).sort());
  expect(await search('kind:unclassified')).toEqual(unclassified);

  await w.snapshot();
  const findings = w.stack.runtime.audits.list(PROJECT, { category: ['unclassified'], limit: 1000 }).findings;
  expect(findings.map((f) => f.pageId).sort()).toEqual(unclassified);
}, 120_000);
