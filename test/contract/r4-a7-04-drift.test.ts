/* eslint-disable @typescript-eslint/no-unsafe-member-access -- the mock's JSON answers */
/**
 * R4 A7-04: the mock LegendKeeper can be told to return fields the vendored spec does not define (`drift`), as live
 * LegendKeeper does the day it adds one. The fields go on every object of the named spec schema in every 2xx answer,
 * found by walking the body along its operation's response schema (a block by its `kind`, at any depth; a run inside a
 * block), whether the state model or the mock's generic body answered; never on the model's own objects, never on an
 * error. A test may turn it on between requests. The tree model's `pos` (#108) is now the option's `LIVE_DRIFT`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { systemClock } from '../../src/lk/index.js';
import { LIVE_DRIFT, TreeModel } from '../tree/model.js';
import { MockLk, type Drift } from './mock-lk.js';

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- the mock's JSON
const KEY = 'mock-key-not-real';
const BASE = '/api/v3/projects/proj_mock';
let mock: MockLk | undefined;
afterEach(async () => {
  await mock?.stop();
  mock = undefined;
});

async function start(drift?: Drift) {
  const repo = new TreeModel(() => Date.now());
  const page = repo.seed({ id: 'page0001', name: 'A page' });
  const doc = page.docs[0]!;
  repo.blocks.set(doc, {
    version: 1,
    blocks: [
      { id: 'p1', kind: 'paragraph', content: [{ text: 'One ' }, { mention: { resourceId: 'page0001' } }] },
      { id: 'h1', kind: 'heading', level: 2, content: [{ text: 'Two' }] },
      {
        id: 't1',
        kind: 'table',
        children: [
          {
            id: 'tr1',
            kind: 'tableRow',
            children: [
              { id: 'tc1', kind: 'tableCell', children: [{ id: 'p2', kind: 'paragraph', content: [] }] },
            ],
          },
        ],
      },
    ],
  });
  mock = new MockLk({ clock: systemClock, apiKey: KEY, respond: repo.respond, ...(drift ? { drift } : {}) });
  const url = await mock.start();
  const call = async (method: string, path: string, body?: unknown, headers: Obj = {}) => {
    const r = await fetch(`${url}${BASE}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${KEY}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    return { status: r.status, body: (text ? JSON.parse(text) : undefined) as Obj };
  };
  return { repo, doc, call, m: mock };
}

describe('R4 A7-04: the mock returns the extra fields it is told to', () => {
  it('a resource, a block kind at any depth and every text run carry them; the model holds none', async () => {
    let seen = 0;
    const { repo, doc, call } = await start({
      Resource: { pos: 7, shape: (r) => `of ${String(r.name)}` },
      ParagraphBlock: { textAlign: 'start', n: () => ++seen },
      Run: { color: null },
    });
    const res = await call('GET', '/resources/page0001');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: 'page0001', pos: 7, shape: 'of A page' });
    // The resource's own documents (ListedDocument) and properties are other schemas: untouched.
    expect(res.body.documents[0]).not.toHaveProperty('pos');

    const blocks = (await call('GET', `/resources/page0001/docs/${doc}/blocks`)).body.blocks as Obj[];
    expect(blocks[0]).toMatchObject({ id: 'p1', textAlign: 'start' });
    expect(blocks[0]!.content).toEqual([
      { text: 'One ', color: null },
      { mention: { resourceId: 'page0001' }, color: null },
    ]);
    // A heading is not a paragraph; its run is a run.
    expect(blocks[1]).not.toHaveProperty('textAlign');
    expect(blocks[1]!.content).toEqual([{ text: 'Two', color: null }]);
    // A paragraph inside a table cell, at the fourth level.
    const deep = blocks[2]!.children[0].children[0].children[0] as Obj;
    expect(deep).toMatchObject({ id: 'p2', kind: 'paragraph', textAlign: 'start' });
    expect(seen).toBe(2);

    // The single-block route answers the versioned form, which takes the plain form's fields.
    const one = (await call('GET', `/resources/page0001/docs/${doc}/blocks/p1`)).body;
    expect(one).toMatchObject({ id: 'p1', textAlign: 'start', version: 'v1' });

    // The model's own state holds what was written: no extra field anywhere.
    expect(JSON.stringify(repo.blocks.get(doc))).not.toMatch(/textAlign|color/);
    expect(repo.resourceView(repo.res.get('page0001')!)).not.toHaveProperty('pos');
  });

  it('a write answers with them too, the stored blocks stay as sent, and an error carries none', async () => {
    const { repo, doc, call } = await start({ ParagraphBlock: { textAlign: 'start' } });
    const put = await call(
      'PUT',
      `/resources/page0001/docs/${doc}/blocks`,
      { blocks: [{ id: 'p9', kind: 'paragraph', content: [{ text: 'New' }] }] },
      { 'if-match': 'v1' },
    );
    expect(put.status).toBe(200);
    expect(put.body.blocks).toEqual([
      { id: 'p9', kind: 'paragraph', content: [{ text: 'New' }], textAlign: 'start' },
    ]);
    expect(repo.blocks.get(doc)!.blocks).toEqual([
      { id: 'p9', kind: 'paragraph', content: [{ text: 'New' }] },
    ]);
    const stale = await call(
      'PUT',
      `/resources/page0001/docs/${doc}/blocks`,
      { blocks: [] },
      { 'if-match': 'v1' },
    );
    expect(stale.status).toBe(412);
    expect(stale.body).not.toHaveProperty('textAlign');
  });

  it('the generic answer of an unmodelled route is walked as well, and drift can be turned on later', async () => {
    const { m, call } = await start();
    // No drift yet.
    expect((await call('GET', '/resources/page0001')).body).not.toHaveProperty('pos');
    m.drift = { Asset: { checksum: 'abc' } };
    // getAsset is not modelled: the mock's generic body, an Asset by the spec.
    const asset = await call('GET', '/assets/asset001');
    expect(asset.status).toBe(200);
    expect(asset.body).toMatchObject({ checksum: 'abc' });
    m.drift = undefined;
    expect((await call('GET', '/assets/asset001')).body).not.toHaveProperty('checksum');
  });

  it('LIVE_DRIFT: `pos` beside `rank` on a resource, moving with it (#108)', async () => {
    const { repo, call } = await start(LIVE_DRIFT);
    repo.seed({ id: 'page0002', name: 'B page' });
    const a = (await call('GET', '/resources/page0001')).body;
    const b = (await call('GET', '/resources/page0002')).body;
    expect(typeof a.pos).toBe('number');
    expect(b.pos).toBeGreaterThan(a.pos as number);
    const moved = await call('POST', '/resources/page0002/move', { before: 'page0001' });
    expect(moved.status).toBe(200);
    expect(moved.body.pos).toBeLessThan(a.pos as number);
  });
});
