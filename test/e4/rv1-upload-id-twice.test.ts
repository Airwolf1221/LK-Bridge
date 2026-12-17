/**
 * RV1-2: "A received file is consumed once (received → consumed)" (ADR 0041, threat review: Replay). FB-072 (ADR 0149):
 * `wiki_image import` takes the received file. Two imports with the same upload id that arrive together must not both
 * take it: the first holds it while it reads, and the other is told the upload id was used.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { auth, codeOf, fixture, wikiUploadWorld, type WikiUploadWorld } from '../images/wiki-world.js';

let w: WikiUploadWorld | undefined;
afterEach(async () => {
  await w?.close();
  w = undefined;
});

describe('RV1-2: one upload id, two wiki_image imports at once', () => {
  it('imports the received file once; the other call is told the upload id was used', async () => {
    w = await wikiUploadWorld();
    const file = fixture('alpha.png');
    const before = w.images();
    const p = await w.prepare(file);
    expect((await w.post(`/uploads/${p.upload}`, { body: file, headers: auth(p.capability) })).status).toBe(
      201,
    );

    const call = () => w!.call({ import: { images: [{ upload: p.upload }] } });
    const [a, b] = await Promise.all([call(), call()]);

    const codes = [a, b].map((r) => codeOf(r) ?? 'ok').sort();
    expect({ made: w.images() - before, codes }).toEqual({ made: 1, codes: ['UPLOAD_ID_USED', 'ok'] });
    expect(w.stack.runtime.images.store.slot(p.upload)!.state).toBe('consumed');
  });
});
