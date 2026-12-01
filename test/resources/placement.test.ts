import type { Client } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { PROJECT } from '../tools/helpers.js';
import { childNames, resourcesWorld, type ResourcesWorld } from './world.js';

const PARENT = 'placeidx';
const CEDAR = 'cedar001';
const DELTA = 'delta001';

let world: ResourcesWorld;
let client: Client;

beforeEach(async () => {
  world = await resourcesWorld({
    seed: ({ repo }) => {
      repo.seed({ id: PARENT, name: '[INDEX] Placements', parentId: 'srcs0001' });
      repo.seed({ id: CEDAR, name: '[INDEX] Cedar', parentId: PARENT });
      repo.seed({ id: DELTA, name: '[INDEX] Delta', parentId: PARENT });
    },
  });
  client = await world.stack.connect();
});
afterEach(async () => world?.close());

const create = (name = 'Elm') =>
  world.stack.call(client, 'create_bare_resource', {
    project: 'test',
    name: `[INDEX] ${name}`,
    parent: PARENT,
  });

function watchCreates(reject?: (anchor: string) => boolean) {
  const sent: { id: string; after?: string; before?: string }[] = [];
  world.overrides.set(/\/resources$/, (req) => {
    if (req.method !== 'POST') return undefined;
    const body = req.body as (typeof sent)[number];
    sent.push(body);
    const anchor = body.after ?? body.before;
    return anchor && reject?.(anchor)
      ? {
          status: 404,
          body: {
            code: 'NOT_FOUND',
            message: `Resource ${anchor} not found (${body.after ? 'after' : 'before'})`,
          },
        }
      : undefined;
  });
  return sent;
}

it.each(['stale', 'properties pending'] as const)(
  'skips a %s sibling when anchoring a create',
  async (state) => {
    if (state === 'stale') world.stack.runtime.tree.store.markStale(PROJECT, [DELTA], 'could not read it');
    else
      world.stack.db
        .prepare('UPDATE tree_nodes SET props_observed_at = NULL WHERE project_id = ? AND id = ?')
        .run(PROJECT, DELTA);
    const sent = watchCreates();

    const result = await create();

    expect(result.body, result.text).toMatchObject({ status: 'written', verified: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ after: CEDAR });
    expect(childNames(world, PARENT)).toEqual(['[INDEX] Cedar', '[INDEX] Elm', '[INDEX] Delta']);
  },
);

it.each(['after', 'before'] as const)(
  're-plans exactly once after a missing %s anchor and verifies the new place',
  async (direction) => {
    const [rejected, replacement, name] =
      direction === 'after' ? [DELTA, CEDAR, 'Elm'] : [CEDAR, DELTA, 'Aster'];
    // The tree has a confirmed sibling from its last read, but the live mock has since purged it.
    world.repo.res.delete(rejected);
    const sent = watchCreates((anchor) => anchor === rejected);
    const from = world.seen.length;
    const firstCall = world.stack.mock.calls.length;

    const result = await create(name);

    expect(result.body, result.text).toMatchObject({
      status: 'written',
      verified: true,
      pages: [{ [direction]: replacement }],
    });
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ [direction]: rejected });
    expect(sent[1]).toMatchObject({ id: sent[0]!.id, [direction]: replacement });
    const keys = world.stack.mock.calls
      .slice(firstCall)
      .filter((call) => call.method === 'POST')
      .map((call) => call.idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys.every(Boolean)).toBe(true);
    expect(keys[1]).not.toBe(keys[0]);
    expect(world.stack.runtime.tree.queries.node(PROJECT, rejected).data).toMatchObject({ stale: true });
    const calls = world.seen
      .slice(from)
      .filter(
        (l) =>
          l === 'POST /resources' || (l.startsWith('GET /resources?') && l.includes(`parentId=${PARENT}`)),
      );
    expect(calls.map((l) => l.split('?')[0])).toEqual([
      'POST /resources',
      'GET /resources',
      'POST /resources',
      'GET /resources',
    ]);
  },
);

it('fails after a second missing anchor without a second re-plan', async () => {
  const sent = watchCreates(() => true);
  const from = world.seen.length;

  const result = await create();

  expect(result.body, result.text).toMatchObject({
    error: { code: 'LK_ERROR' },
  });
  expect(result.text).toContain(`Resource ${CEDAR} not found (after)`);
  expect(sent.map((body) => body.after)).toEqual([DELTA, CEDAR]);
  expect(
    world.seen.slice(from).filter((l) => l.startsWith('GET /resources?') && l.includes(`parentId=${PARENT}`)),
  ).toHaveLength(1);
  expect(world.stack.runtime.tree.queries.node(PROJECT, CEDAR).data).toMatchObject({ stale: true });
});

it('can use a newly listed sibling when running an approved create', async () => {
  const proposer = await world.stack.connect(world.stack.newToken('placement-propose', 'propose').token);
  const result = await world.stack.call(proposer, 'create_bare_resource', {
    project: 'test',
    name: '[INDEX] Elm',
    parent: PARENT,
  });
  expect(result.body).toMatchObject({ status: 'proposal_captured' });
  world.repo.res.delete(DELTA);
  const echo = world.repo.seed({ id: 'echo0001', name: '[INDEX] Echo', parentId: PARENT });
  const sent = watchCreates((anchor) => anchor === DELTA);

  const { policy, engine } = world.stack.runtime;
  const approved = await policy.commands.approve('owner', String(result.body.proposalId));
  expect(approved.jobId).toBeTruthy();
  const finished = await engine.wait(PROJECT, approved.jobId!, 5000);

  expect(finished).toMatchObject({ status: 'succeeded', result: { verified: true } });
  expect(sent.map((body) => body.after)).toEqual([DELTA, echo.id]);
});

it('appends when there are no confirmed siblings', async () => {
  world.stack.runtime.tree.store.markStale(PROJECT, [CEDAR, DELTA], 'could not read them');
  const sent = watchCreates();

  const result = await create('Aster');

  expect(result.body, result.text).toMatchObject({ status: 'written', verified: true });
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toHaveProperty('after');
  expect(sent[0]).not.toHaveProperty('before');
  expect(childNames(world, PARENT)).toEqual(['[INDEX] Cedar', '[INDEX] Delta', '[INDEX] Aster']);
});

it('preserves alphabetical order when a batch shares a replacement anchor', async () => {
  world.repo.res.delete(DELTA);
  const batches: { id: string; name: string; after?: string }[][] = [];
  world.overrides.set(/\/resources\/batch$/, (req) => {
    if (req.method !== 'POST') return undefined;
    const { resources } = req.body as { resources: (typeof batches)[number] };
    batches.push(resources);
    return resources.some((item) => item.after === DELTA)
      ? {
          status: 400,
          body: { code: 'VALIDATION_ERROR', message: `Resource ${DELTA} not found (after)` },
        }
      : undefined;
  });

  const result = await world.stack.call(client, 'create_many_resources', {
    project: 'test',
    items: [
      { key: 'elm', name: '[INDEX] Elm', parent: PARENT },
      { key: 'fir', name: '[INDEX] Fir', parent: PARENT },
    ],
  });

  expect(result.body, result.text).toMatchObject({ status: 'written', verified: true });
  expect(batches).toHaveLength(2);
  expect(batches[1]).toEqual(batches[0]!.map((item) => ({ ...item, after: CEDAR })));
  expect(childNames(world, PARENT)).toEqual(['[INDEX] Cedar', '[INDEX] Elm', '[INDEX] Fir']);
});
