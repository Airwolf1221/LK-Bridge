/**
 * R4 A7-03: a snapshot the day LegendKeeper returns a field the vendored spec does not define on a resource and on a
 * document. Their pieces (an allow-list of the spec's fields) would never record it, and putting it in them would make
 * every piece new: it is kept beside the piece in the manifest (`extra`), outside the hash, so the pieces are the very
 * same ones and the field is not lost.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PROJECT } from '../tools/helpers.js';
import { S, snapshotsWorld, type SnapshotsWorld } from './world.js';

vi.setConfig({ testTimeout: 90_000 });

let w: SnapshotsWorld;
beforeAll(async () => {
  w = await snapshotsWorld();
});
afterAll(async () => w?.close());

describe('R4 A7-03: fields the spec lacks on a resource and a document', () => {
  it('are kept beside their pieces, outside the hash: the pieces stay the same, nothing is lost', async () => {
    const snaps = w.stack.runtime.snapshots;
    const atlasOf = async (id: string) => (await snaps.manifest(id))!.pages.find((p) => p.id === S.atlas)!;
    const before = await atlasOf((await snaps.full(PROJECT, 'manual')).snapshotId!);
    expect(before.resource!.extra).toBeUndefined();
    w.stack.mock.drift = { Resource: { pos: 4 }, Document: { theme: 'dusk' } };
    try {
      const after = await atlasOf((await snaps.full(PROJECT, 'manual')).snapshotId!);
      expect(after.resource!.sha256).toBe(before.resource!.sha256);
      expect(after.resource!.extra).toEqual({ pos: 4 });
      const main = (p: typeof before) => p.documents!.find((d) => d.name === 'Main')!;
      expect(main(after).sha256).toBe(main(before).sha256);
      expect(main(after).extra).toEqual({ theme: 'dusk' });
    } finally {
      w.stack.mock.drift = undefined;
    }
  });
});
