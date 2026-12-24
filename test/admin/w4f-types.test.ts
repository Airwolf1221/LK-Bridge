/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-argument -- route JSON */
/**
 * W4f (ADR 0135): the reader's Types page endpoints through the real admin stack. `GET /wiki/read/types` gives every
 * type with its fields and the counts of the entities and facts using each; `POST /wiki/types/change` makes one type
 * change as one revision by the owner (on Review, with Revert). Removing a field facts use is refused with the counts;
 * while the wiki is a shadow a change is refused in words. FB-145: each type gives its finished pages, and a change says
 * whether it made any due (only the tick box, `enrichAgain`, does for a new field). No route makes a LegendKeeper request.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dueIndex } from '../../src/wiki/enrichment-due.js';
import { Enrichment } from '../../src/wiki/enrichment.js';
import { WikiService } from '../../src/wiki/service.js';
import { buildReaderWorld } from '../wiki/reader-world.js';
import { startAdminStack } from './helpers.js';

async function stackIn(mode: 'shadow' | 'primary') {
  const stack = await startAdminStack({ env: { WIKI_ENABLED: 'true', WIKI_MODE: mode } });
  const name = stack.runtime.projects.agentDefault().name;
  const live = WikiService.open(':memory:');
  buildReaderWorld(live, name);
  stack.runtime.wiki.attach(live);
  return {
    stack,
    live,
    name,
    close: async () => {
      stack.runtime.wiki.attach(null);
      live.close();
      await stack.close();
    },
  };
}

const ADD = {
  op: 'add_field',
  type: 'character',
  field: { key: 'motto', label: 'Motto', value: 'text', level: 'person', about: 'The words they live by.' },
};

describe('the Types page, the wiki primary', () => {
  let s: Awaited<ReturnType<typeof stackIn>>;
  beforeAll(async () => {
    s = await stackIn('primary');
  });
  afterAll(async () => s.close());

  it('lists every type with its fields and what uses each', async () => {
    const r = await s.stack.get('/api/admin/wiki/read/types');
    expect(r.status, r.text).toBe(200);
    expect(r.json.writable).toBe(true);
    const character = r.json.types.find((t: any) => t.key === 'character');
    expect(character).toMatchObject({ lives: true, entities: expect.any(Number) });
    expect(character.entities).toBeGreaterThan(0);
    const name = character.fields.find((f: any) => f.key === 'name');
    expect(name).toMatchObject({ common: true });
    expect(name.facts).toBeGreaterThan(0);
  });

  it('sets a type’s enrichment checklist and lists it (E1, ADR 0146)', async () => {
    const r = await s.stack.post('/api/admin/wiki/types/change', {
      operation: { op: 'change_type', type: 'polity', checklist: '- Names, dated.\n- Capitals, dated.' },
    });
    expect(r.status, r.text).toBe(200);
    expect(r.json.message).toMatch(/^Done: changes the type polity: its enrichment checklist/);
    const after = await s.stack.get('/api/admin/wiki/read/types');
    expect(after.json.types.find((t: any) => t.key === 'polity').checklist).toBe(
      '- Names, dated.\n- Capitals, dated.',
    );
    const long = await s.stack.post('/api/admin/wiki/types/change', {
      operation: { op: 'change_type', type: 'polity', checklist: 'x'.repeat(1201) },
    });
    expect(long.status).toBe(400);
    expect(long.json.error.message).toMatch(/at most 1,200 characters/);
  });

  it('makes a change as one revision by the owner, on Review with Revert', async () => {
    const lk = s.stack.mock.calls.length;
    const r = await s.stack.post('/api/admin/wiki/types/change', { operation: ADD });
    expect(r.status, r.text).toBe(200);
    expect(r.json.message).toMatch(/^Done: adds the field motto “Motto”.*on Review with Revert/);
    expect(s.live.revisionOf(s.name, r.json.revision).author).toBe('owner');
    const after = await s.stack.get('/api/admin/wiki/read/types');
    const character = after.json.types.find((t: any) => t.key === 'character');
    expect(character.fields.find((f: any) => f.key === 'motto')).toMatchObject({
      label: 'Motto',
      kind: 'text',
      level: 'person',
      about: 'The words they live by.',
      facts: 0,
    });
    // Reverted like any revision.
    s.live.revert(s.name, r.json.revision, { author: 'owner' });
    const back = await s.stack.get('/api/admin/wiki/read/types');
    expect(
      back.json.types.find((t: any) => t.key === 'character').fields.some((f: any) => f.key === 'motto'),
    ).toBe(false);
    expect(s.stack.mock.calls.length).toBe(lk);
  });

  it('refuses to remove a field facts use, with the counts', async () => {
    const types = (await s.stack.get('/api/admin/wiki/read/types')).json.types as any[];
    const used = types
      .flatMap((t) => t.fields.map((f: any) => ({ type: t.key, ...f })))
      .find((f) => !f.common && f.facts > 0);
    expect(used).toBeDefined();
    const r = await s.stack.post('/api/admin/wiki/types/change', {
      operation: { op: 'remove_field', type: used.type, field: used.key },
    });
    expect(r.status).toBe(400);
    expect(r.json.error.code).toBe('TYPE_IN_USE');
    expect(r.json.error.message).toContain(`${used.facts} fact`);
    expect(r.json.error.message).toMatch(/a type change never deletes facts/);
  });

  it('FB-145 says whether a change made pages due, and keeps the tick box’s answer with it', async () => {
    // Every place finished.
    const q = new Enrichment(s.live, s.name, 'mcp:Claude desktop/writer', 'grant_1');
    await dueIndex(s.live).drain();
    for (const h of q.next({ type: 'place', limit: 20 }).entities)
      await q.record({ handout: h.handout, outcome: 'enriched' });
    const place = (await s.stack.get('/api/admin/wiki/read/types')).json.types.find(
      (t: any) => t.key === 'place',
    );
    expect(place.enriched).toBeGreaterThan(0);
    expect(place.enriched).toBe(place.entities);
    const field = (key: string) => ({ key, label: key, value: 'text', about: `The ${key}.` });

    // Unticked: nothing due, and the answer says so.
    const quiet = await s.stack.post('/api/admin/wiki/types/change', {
      operation: { op: 'add_field', type: 'place', field: field('quay') },
    });
    expect(quiet.status, quiet.text).toBe(200);
    expect(quiet.json.message).toMatch(/on Review with Revert\)\. No pages were made due\.$/);
    await dueIndex(s.live).drain();
    expect(q.status('place').due).toBe(0);

    // Ticked: every finished place is due, the answer says how many, and the change keeps the answer.
    const asked = await s.stack.post('/api/admin/wiki/types/change', {
      operation: { op: 'add_field', type: 'place', field: field('wharf'), enrichAgain: true },
    });
    expect(asked.status, asked.text).toBe(200);
    expect(asked.json.message).toMatch(/^Done: adds the field wharf .*, every place to be enriched again/);
    expect(asked.json.enrichment).toBe(`${place.enriched} places are due again.`);
    await dueIndex(s.live).drain();
    expect(q.status('place').due).toBe(place.enriched);
    expect(
      s.live.db
        .prepare('SELECT enrich_again FROM type_changes WHERE revision_id = ?')
        .get(s.live.revisionOf(s.name, asked.json.revision).id),
    ).toEqual({ enrich_again: 1 });
  });

  it('refuses a change it cannot read, in words', async () => {
    const r = await s.stack.post('/api/admin/wiki/types/change', {
      operation: { op: 'add_field', type: 'character' },
    });
    expect(r.status).toBe(400);
    expect(r.json.error.message).toMatch(/^The change: field/);
  });
});

describe('the Types page, the wiki a shadow', () => {
  let s: Awaited<ReturnType<typeof stackIn>>;
  beforeAll(async () => {
    s = await stackIn('shadow');
  });
  afterAll(async () => s.close());

  it('reads, but refuses a change in words', async () => {
    const r = await s.stack.get('/api/admin/wiki/read/types');
    expect(r.status).toBe(200);
    expect(r.json.writable).toBe(false);
    const c = await s.stack.post('/api/admin/wiki/types/change', { operation: ADD });
    expect(c.status).toBe(409);
    expect(c.json.error.code).toBe('WIKI_SHADOW');
  });
});
