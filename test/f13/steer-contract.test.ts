/* eslint-disable @typescript-eslint/no-unsafe-member-access -- parsed JSON tool results */
/**
 * v3 F13 (ADR 0083, C2, C2b) against the mock LegendKeeper (the owners world, never fetched): on a project with the
 * approved Arkona pack, `create_many_resources` and `create_resource` refuse substantive owners (USE_ARKONA_CREATE_OWNER)
 * with ready-made `owners` entries, and the same owners are then made with the suggested batch; index items stay
 * allowed; `plainCreate` lets one through, its reason on the Review page. The low-level route (`lk_api_write`,
 * `lk_api_batch`) refuses an owner and an index, and places every create still allowed in its parent's order.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { O, OTPL, ownerText, ownersWorld, PROJECT, type OwnersWorld } from '../packs/owners-world.js';

vi.setConfig({ testTimeout: 180_000 });

let w: OwnersWorld;
beforeAll(async () => {
  w = await ownersWorld({ toolModes: 'seed' });
});
afterAll(async () => w?.close());

const rt = () => w.stack.runtime;
const writes = (from: number) => w.seen.slice(from).filter((l) => !l.startsWith('GET'));
const item = (key: string, name: string) => ({
  key,
  name: `${name} - Institution Reference`,
  template: OTPL.polity,
  parent: 'Salahad Institutions',
  status: 'authoritative',
  facts: { 'Reference Type': 'Institution Reference', Scope: `The ${name}`, 'Temporal Scope': '4A 100' },
});

describe('the generic tools (C2)', () => {
  it('create_many_resources is refused for owners, with ONE ready-made batch; the batch then makes them', async () => {
    const before = w.seen.length;
    const r = await w.call('create_many_resources', {
      items: [item('salt', 'Salahad Salt Board'), item('wells', 'Salahad Wells Office')],
      project: 'test',
    });
    expect(r.isError).toBe(true);
    const e = r.body.error as {
      code: string;
      refused: { key: string }[];
      suggestion: { tool: string; args: { owners: Record<string, unknown>[] } }[];
    };
    expect(e.code).toBe('USE_ARKONA_CREATE_OWNER');
    expect(e.refused.map((x) => x.key)).toEqual(['salt', 'wells']);
    expect(writes(before)).toEqual([]);
    const batch = e.suggestion.find((s) => s.tool === 'arkona_create_owner')!;
    expect(batch.args.owners).toHaveLength(2);
    // The agent switches tools: the ready-made entries, each with its text.
    const owners = batch.args.owners.map((o) => ({ ...o, markdown: ownerText(`The ${String(o.name)}.`) }));
    const made = await w.call('arkona_create_owner', { owners, project: 'test' });
    expect(made.isError, made.text).toBe(false);
    const job = await rt().engine.wait(PROJECT, String(made.body.jobId), 60_000);
    expect(job.status, JSON.stringify(job.lastError)).toBe('succeeded');
    const names = w.repo.children(O.salahadInstitutions).map((x) => x.name);
    expect(names).toEqual(
      expect.arrayContaining([
        '[BSRC] Salahad Salt Board - Institution Reference',
        '[BSRC] Salahad Wells Office - Institution Reference',
      ]),
    );
  });

  it('an index item is still allowed in create_many_resources', async () => {
    const r = await w.call('create_many_resources', {
      items: [{ key: 'routes', name: '[INDEX] Salahad Caravan Routes', parent: 'Salahad' }],
      project: 'test',
    });
    expect(r.isError, r.text).toBe(false);
  });

  it('create_resource refuses an owner; plainCreate lets it through, its reason on the Review page', async () => {
    const one = {
      name: 'Salahad Lamp Guild - Institution Reference',
      template: OTPL.polity,
      parent: 'Salahad Institutions',
      status: 'authoritative',
      project: 'test',
    };
    const r = await w.call('create_resource', one);
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('USE_ARKONA_CREATE_OWNER');
    expect(r.body.error.suggestion.tool).toBe('arkona_create_owner');
    const plain = await w.call('create_resource', {
      ...one,
      plainCreate: { reason: 'The owner wants a bare page.' },
    });
    expect(plain.isError, plain.text).toBe(false);
    const job = await rt().engine.wait(PROJECT, String(plain.body.jobId), 60_000);
    expect(job.status, JSON.stringify(job.lastError)).toBe('succeeded');
    let card = rt()
      .review.list(PROJECT, { state: 'all', limit: 500 })
      .find((i) => i.jobId === job.id);
    for (let i = 0; i < 100 && !card; i++) {
      await new Promise((res) => setTimeout(res, 20));
      card = rt()
        .review.list(PROJECT, { state: 'all', limit: 500 })
        .find((x) => x.jobId === job.id);
    }
    expect(card?.summary).toMatch(/plain create: The owner wants a bare page\./);
  });
});

describe('the low-level route (C2b)', () => {
  it('createResourceFromTemplate of an owner and createResource of an index are refused, with the ready-made call', async () => {
    const before = w.seen.length;
    const owner = await w.call('lk_api_write', {
      operationId: 'createResourceFromTemplate',
      params: {
        body: {
          templateId: OTPL.polity,
          name: '[BSRC] Salahad Kiln Office - Institution Reference',
          parentId: O.salahadInstitutions,
        },
      },
      project: 'test',
    });
    expect(owner.body.error.code).toBe('USE_ARKONA_CREATE_OWNER');
    const index = await w.call('lk_api_batch', {
      calls: [
        {
          operationId: 'createResource',
          params: { body: { name: '[NAV] Salahad Oases', parentId: O.salahad } },
        },
      ],
      project: 'test',
    });
    expect(index.body.error.code).toBe('USE_CREATE_INDEX');
    expect(index.body.error.message).toMatch(/nothing was queued/);
    expect(writes(before)).toEqual([]);
  });

  it('an allowed low-level create is placed in its parent’s order, not at the default place', async () => {
    const r = await w.call('lk_api_batch', {
      calls: ['Zeta Notes', 'Alpha Notes'].map((n) => ({
        operationId: 'createResource',
        params: { body: { name: `[BSRC] ${n}`, parentId: O.salahadRegions } },
        plainCreate: { reason: 'The owner’s scratch pages.' },
      })),
      project: 'test',
    });
    expect(r.isError, r.text).toBe(false);
    const job = await rt().engine.wait(PROJECT, String(r.body.jobId), 60_000);
    expect(job.status, JSON.stringify(job.lastError)).toBe('succeeded');
    const names = w.repo.children(O.salahadRegions).map((x) => x.name);
    const ours = names.filter((n) => n.endsWith(' Notes'));
    expect(ours).toEqual(['[BSRC] Alpha Notes', '[BSRC] Zeta Notes']);
    expect(job.title).toMatch(/plain create/);
  });
});

describe('the generic create_character (C2)', () => {
  it('is refused with USE_ARKONA_CREATE_CHARACTER and a ready-made call; plainCreate lets it through', async () => {
    const before = w.seen.length;
    const r = await w.call('create_character', {
      kind: 'compact',
      name: 'Asagiri Kaede',
      race: 'Foxian',
      project: 'test',
    });
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('USE_ARKONA_CREATE_CHARACTER');
    expect(r.body.error.suggestion).toMatchObject({
      tool: 'arkona_create_character',
      args: { name: 'Asagiri Kaede', depth: 'compact', identity: { race: 'Foxian' }, dryRun: true },
    });
    expect(writes(before)).toEqual([]);
    const plain = await w.call('create_character', {
      kind: 'compact',
      name: 'Asagiri Kaede',
      race: 'Foxian',
      plainCreate: { reason: 'The owner wants a bare character page.' },
      dryRun: true,
      project: 'test',
    });
    expect(plain.isError, plain.text).toBe(false);
  });
});
