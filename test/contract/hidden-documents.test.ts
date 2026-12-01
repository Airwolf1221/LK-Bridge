import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildModels } from '../discover/world.js';
import { K } from '../consistency/world.js';
import { f14World, heading, K14, para, PROJECT, t, type F14World } from '../f14/world.js';

const marker = 'umbrachronicle';
let world: F14World;
let secretDoc: string;
let snapshotId: string;

beforeAll(async () => {
  world = await f14World();
  const { repo, stack, assets } = world;
  secretDoc = world.mainOf(K14.twoDocs);
  repo.docs.get(secretDoc)!.name = 'Hidden - Chronology';
  repo.blocks.set(secretDoc, {
    version: 1,
    blocks: [
      heading('hp001', 'Source Boundaries'),
      para('hp002', t(`${marker} was founded on Azah 1st, 4A 900 (1,251,000 KCY).`)),
    ],
  });
  const id = world.mainOf(K.yasminBio);
  repo.docs.get(id)!.name = 'Hidden';
  repo.blocks.set(id, {
    version: 1,
    blocks: [
      heading('hb001', 'Unresolved Material'),
      para('hb002', t(`Yasmin was born on Camue 1st, 4A 103 near the ${marker}.`)),
      heading('hb003', marker),
    ],
  });
  buildModels(stack, repo, assets);
  await world.snapshot();
  snapshotId = stack.runtime.snapshots.index.snapshots(PROJECT, { kind: 'full', limit: 1 })[0]!.id;
}, 120_000);

afterAll(async () => world?.close());

it('excludes hidden text from full-text terms and snippets while retaining snapshot bytes', async () => {
  const { appraisal, snapshots } = world.stack.runtime;
  expect(appraisal.fullText.search(PROJECT, [{ value: marker, phrase: true }])).toEqual([]);
  const searched = await world.callRead('search', { query: marker, content: true, project: PROJECT });
  expect(searched.isError, searched.text).toBe(false);
  expect(searched.body).toMatchObject({ total: 0 });
  const manifest = await snapshots.manifest(snapshotId);
  const document = manifest?.pages
    .find((p) => p.id === K14.twoDocs)
    ?.documents?.find((d) => d.id === secretDoc);
  expect(document?.name).toBe('Hidden - Chronology');
  expect(JSON.stringify(await snapshots.store.getJson(document!.sha256))).toContain(marker);
  const diff = await world.callRead('snapshot_diff', {
    page: K14.twoDocs,
    piece: secretDoc,
    from: snapshotId,
    project: PROJECT,
  });
  expect(diff.body).toMatchObject({ error: { code: 'HIDDEN_DOCUMENT' } });
  expect(diff.text).not.toContain(marker);
});

it('lists a hidden document as metadata only in the subject brief', async () => {
  const result = await world.callRead('arkona_brief', { subject: K14.twoDocs, project: PROJECT });
  expect(result.isError, result.text).toBe(false);
  const owner = (result.body as { owners: { id: string; documents: unknown[] }[] }).owners.find(
    (entry) => entry.id === K14.twoDocs,
  );
  expect(owner?.documents).toContainEqual({
    id: secretDoc,
    name: 'Hidden - Chronology',
    type: 'page',
    hidden: true,
  });
  expect(result.text).not.toContain(marker);
});

it.each([
  ['arkona_brief', { subject: K14.twoDocs }],
  ['arkona_character_brief', { character: 'Yasmin al-Naim' }],
  ['arkona_appraise_owner', { page: K14.twoDocs, detail: 'full' }],
  ['arkona_consistency', { subject: 'Yasmin al-Naim', detail: 'full' }],
  ['audit_findings', { page: K14.twoDocs, detail: 'full' }],
])('keeps hidden snippets and evidence out of %s', async (tool, args) => {
  const result = await world.callRead(tool, { ...args, project: PROJECT });
  expect(result.isError, result.text).toBe(false);
  expect(result.text).not.toContain(marker);
});

it('runs the chronology prose check without producing evidence from hidden documents', async () => {
  const result = await world.stack.runtime.chronologyProse.compute(PROJECT);
  expect(result.coverage.units).toBeGreaterThan(0);
  expect(result.items.some((item) => item.unit.documentId === secretDoc)).toBe(false);
  expect(JSON.stringify(result)).not.toContain(marker);
});
