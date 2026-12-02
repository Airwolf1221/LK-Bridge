/** K4.2: lifecycle read-back through the real job engine and a mock LegendKeeper. */
import type { Client } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { childNames, facts, T } from '../resources/world.js';
import { PROJECT } from '../tools/helpers.js';
import { lifecycleWorld, type LifecycleWorld } from './world.js';

let w: LifecycleWorld;
let client: Client;
let destination: string;

beforeEach(async () => {
  w = await lifecycleWorld({ bulk: 0 });
  client = await w.stack.connect();
  destination = w.repo.outside.create('[NAV] New Promotion Index', 'locs0001').id;
  await w.stack.runtime.tree.sweep(PROJECT, 'test');
});
afterEach(async () => w?.close());

const call = (tool: string, args: Record<string, unknown>) =>
  w.stack.call(client, tool, { project: 'test', ...args });
const promote = (page: string) => call('promote_page', { page, destination });

async function draft(name: string): Promise<string> {
  const r = await call('create_resource', { name, template: T.general, facts: { Scope: name } });
  expect(r.body, r.text).toMatchObject({ status: 'written', verified: true });
  return (r.body.pages as { id: string }[])[0]!.id;
}

type Listed = { id: string; name: string; tags: string[]; rank: string };
const listing = /\/resources$/;

function watchListing(change: (data: Listed[], read: number) => Listed[] = (data) => data): () => number {
  let reads = 0;
  w.overrides.set(listing, (req) => {
    if (req.method !== 'GET' || req.query.parentId !== destination) return;
    const r = w.repo.respond(req)!;
    const body = r.body as { data: Listed[] };
    return { ...r, body: { ...body, data: change(body.data, ++reads) } };
  });
  return () => reads;
}

it('verifies six sequential promotions under a new [NAV], including three transient listing mismatches', async () => {
  const names = ['Zebra', 'Amber', 'Meadow', 'Yarrow', 'Birch', 'Poppy'];
  const pages: string[] = [];
  for (const name of names) pages.push(await draft(name));
  expect(childNames(w, destination)).toEqual([]);

  for (const [i, name] of names.entries()) {
    const page = pages[i]!;
    const reads = watchListing((data, read) => {
      if (read !== 1) return data;
      if (i === 0) return data.filter((item) => item.id !== page);
      if (i === 1)
        return data.map((item) =>
          item.id === page ? { ...item, name: `[BWRK] ${name}`, tags: ['Working'] } : item,
        );
      if (i === 2) return data.map((item) => (item.id === page ? { ...item, rank: 'zzzz' } : item));
      return data;
    });
    const r = await promote(page);
    expect(w.repo.live(page)).toMatchObject({
      name: `[BSRC] ${name}`,
      parentId: destination,
      tags: ['CANON'],
    });
    expect(facts(w, page)).toContain('Status=Authoritative');
    expect(childNames(w, destination)).toEqual(
      names
        .slice(0, i + 1)
        .sort()
        .map((n) => `[BSRC] ${n}`),
    );
    expect(r.body, r.text).toMatchObject({ status: 'written', verified: true });
    expect(reads()).toBe(i < 3 ? 2 : 1);
  }
});

it('stops after one refresh if the page is still missing from the listing', async () => {
  const page = await draft('Absent from listing');
  const reads = watchListing((data) => data.filter((item) => item.id !== page));
  const r = await promote(page);
  expect(r.body, r.text).toMatchObject({
    status: 'written',
    verified: false,
    verification: {
      status: 'mismatch',
      differences: [
        {
          path: '[BSRC] Absent from listing parent',
          expected: destination,
          actual: '(not among its children)',
        },
      ],
    },
  });
  expect(reads()).toBe(2);
});

it('still reports a genuine sibling placement mismatch', async () => {
  const zebra = await draft('Zebra');
  const amber = await draft('Amber');
  const first = await promote(zebra);
  expect(first.body, first.text).toMatchObject({ status: 'written', verified: true });
  // The mock receives the correct anchor, but writes the move at the end instead.
  const route = new RegExp(`/resources/${amber}/move$`);
  w.overrides.set(route, (req) => {
    if (req.method !== 'POST') return;
    expect(req.body).toEqual({ parentId: destination, before: zebra });
    return w.repo.respond({ ...req, body: { parentId: destination } });
  });
  const reads = watchListing();
  const r = await promote(amber);
  expect(r.body, r.text).toMatchObject({
    status: 'written',
    verified: false,
    verification: {
      status: 'mismatch',
      differences: [
        { path: '[BSRC] Amber place (after)', expected: 'first', actual: zebra },
        { path: '[BSRC] Amber place (before)', expected: zebra, actual: 'last' },
      ],
    },
  });
  expect(reads()).toBe(1);
});
