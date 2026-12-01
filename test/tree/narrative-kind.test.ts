import { afterEach, expect, it } from 'vitest';
import type { OpParams } from '../../src/jobs/index.js';
import type { TreeServiceOptions } from '../../src/tree/index.js';
import { build, origin, treeRig, type TreeRig } from './helpers.js';

const narrativeRoots: NonNullable<TreeServiceOptions['narrativeRoots']> = (projectId, indexes) =>
  indexes.indexIdsNamed(projectId, 'Narratives');

let rig: TreeRig;
afterEach(async () => rig?.close());

async function seed() {
  const { id: projectId, model } = rig.p.alpha!;
  const root = model.seed({ name: 'AI REPOSITORY', parentId: null });
  const narratives = model.seed({ name: '[INDEX] Narratives', parentId: root.id });
  const story = model.seed({ name: '[INDEX] Story', parentId: root.id });
  const map = model.seed({ name: 'Story Map', parentId: story.id });
  const chapter = model.seed({ name: 'Chapter 1 Plan', parentId: map.id });
  rig.setRoot('alpha', root.id);
  await build(rig, 'alpha');
  return { projectId, model, root, narratives, story, map, chapter };
}

it('reclassifies moved descendants and responds to renames with the same display name', async () => {
  rig = await treeRig({ tree: { narrativeRoots } });
  const { projectId, model, root, narratives, story, map, chapter } = await seed();
  const kind = (id: string) => rig.i.tree.queries.node(projectId, id).data?.kind;
  const run = (op: string, params: OpParams) =>
    rig.settle(rig.i.engine.run(op, params, { project: projectId, origin }));
  const move = (resourceId: string, parentId: string) =>
    run('moveResource', { path: { resourceId }, body: { parentId } });
  const rename = (resourceId: string, name: string) =>
    run('updateResource', { path: { resourceId }, body: { name } });

  expect(kind(map.id)).toBe('unclassified');
  await move(story.id, narratives.id);
  expect([kind(story.id), kind(map.id), kind(chapter.id)]).toEqual(['index', 'narrative', 'narrative']);
  await rename(map.id, '[BSRC] Story Map');
  expect([kind(map.id), kind(chapter.id)]).toEqual(['bsrc', 'narrative']);
  await rename(map.id, 'Story Map');
  expect(kind(map.id)).toBe('narrative');
  await move(story.id, root.id);
  expect([kind(map.id), kind(chapter.id)]).toEqual(['unclassified', 'unclassified']);

  model.outside.move(story.id, narratives.id);
  await rig.settle(rig.i.tree.sweep(projectId));
  expect(kind(chapter.id)).toBe('narrative');
  model.outside.move(story.id, root.id);
  await rig.settle(rig.i.tree.sweep(projectId));
  expect(kind(chapter.id)).toBe('unclassified');

  model.outside.move(story.id, narratives.id);
  model.outside.rename(narratives.id, 'Narratives');
  await rig.settle(rig.i.tree.sweep(projectId));
  expect(kind(chapter.id)).toBe('unclassified');
  await rename(narratives.id, '[NAV] Narratives');
  expect([kind(narratives.id), kind(chapter.id)]).toEqual(['index', 'narrative']);
});

it('reclassifies existing rows at start-up using only the stored tree', async () => {
  rig = await treeRig();
  const { projectId, model, narratives, story, map } = await seed();
  model.outside.move(story.id, narratives.id);
  await rig.settle(rig.i.tree.sweep(projectId));
  expect(rig.i.tree.store.node(projectId, map.id)?.kind).toBe('unclassified');
  await rig.stopInstance();

  const { sent, tree } = rig.start({ narrativeRoots });
  expect(tree.store.node(projectId, map.id)?.kind).toBe('narrative');
  expect(sent).toEqual([]);
});
