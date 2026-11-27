/**
 * R4 A1-14 (ADR 0079 D4: the index codes act only on rows the owner approved), against the mock LegendKeeper (the retag
 * world, never fetched). As F6a's and F6c's fixes check their decisions live, `index_prefix` and `index_tags` look up the
 * owner's Index Classification decision when the fix is asked for, and are `FIX_STALE` (nothing proposed) when it no
 * longer holds the role, or the subject, the finding acted on:
 *
 * - the reviewer's case: "[INDEX] Zarvia Regions" approved as nav (the prefix fix proposes "[NAV] Zarvia Regions"), then
 *   changed to a subject index; then left undecided; approved as nav again, the fix is proposed;
 * - `index_tags`: a [NAV] approved as nav changed to a subject index; a subject index whose subject changed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PROJECT, retagWorld, type RetagWorld } from '../packs/retag-world.js';
import { PINNED } from '../packs/owners-world.js';
import { ROOT } from '../discover/world.js';
import { indexTagSectionText } from '../../src/packs/indextax/rules.js';
import { ARKONA_PACK } from '../../src/packs/arkona.js';

vi.setConfig({ testTimeout: 180_000 });

const D = {
  continents: 'a114cnt1',
  zarvia: 'a114zar1', // [INDEX] Zarvia: a continent (subject, place)
  regions: 'a114reg1', // [INDEX] Zarvia Regions: a continent category (nav) under the wrong prefix
  cultures: 'a114cul1', // [NAV] Zarvia Cultures: nav, tagged Navigation and Culture
  peoples: 'a114peo1', // [INDEX] Zarvish Peoples: a culture family (subject, culture), tagged Culture and Lore
} as const;

let w: RetagWorld;
const rt = () => w.stack.runtime;
const classify = () => rt().indexClassify;
const finding = (code: string, pageId: string) =>
  rt()
    .audits.store.list(PROJECT, { code: [code as never], state: 'open', limit: 500 })
    .findings.find((f) => f.pageId === pageId)!;
const proposals = () => rt().policy.proposals.list({ project: PROJECT, limit: 500 }).length;

beforeAll(async () => {
  w = await retagWorld({
    seed: (world) => {
      const r = world.repo;
      r.seed({ id: D.continents, name: '[NAV] Arkona’s Continents', parentId: ROOT, tags: ['Navigation'] });
      r.seed({ id: D.zarvia, name: '[INDEX] Zarvia', parentId: D.continents, tags: ['Place'] });
      r.seed({ id: D.regions, name: '[INDEX] Zarvia Regions', parentId: D.zarvia, tags: ['Navigation'] });
      r.seed({
        id: D.cultures,
        name: '[NAV] Zarvia Cultures',
        parentId: D.zarvia,
        tags: ['Navigation', 'Culture'],
      });
      r.seed({
        id: D.peoples,
        name: '[INDEX] Zarvish Peoples',
        parentId: D.cultures,
        tags: ['Culture', 'Lore'],
      });
    },
  });
  // The Tagging Standard's "Navigation and Subject Index Tags", pinned and then published, so index_tags is in force.
  const packs = rt().packs;
  const tagging = () => packs.get('arkona')!.governance.find((g) => g.key === 'tagging-standard')!;
  packs.store.setGovernance(
    'arkona',
    packs
      .get('arkona')!
      .governance.map((g) =>
        g.key === 'tagging-standard'
          ? { ...g, sections: [...PINNED.tagging, 'Navigation and Subject Index Tags'] }
          : g,
      ),
  );
  await packs.commands.approve('owner', 'arkona');
  const doc = w.repo.blocks.get(tagging().documentId)!;
  doc.blocks.push(
    { id: 'a114tg00', kind: 'heading', level: 2, content: [{ text: 'Navigation and Subject Index Tags' }] },
    ...indexTagSectionText(ARKONA_PACK.rules.indexTaxonomy!).map((text, i) => ({
      id: `a114tg${String(i + 1).padStart(2, '0')}`,
      kind: 'paragraph',
      content: [{ text }],
    })),
  );
  doc.version++;
  await packs.governance('arkona');
  await packs.commands
    .approve('owner', 'arkona')
    .catch(async () => packs.commands.approve('owner', 'arkona'));
  expect(classify().auditInput(PROJECT)).toMatchObject({ tagsInForce: true });
  await w.snapshot();
  await classify().prepare(PROJECT);
  for (const id of [D.zarvia, D.regions, D.cultures, D.peoples])
    classify().decide('owner', PROJECT, { pageId: id, action: 'approve' });
  await w.snapshot();
});
afterAll(async () => w?.close());

describe('index_prefix and the owner’s classification as it stands', () => {
  it('the reviewer’s case: approved as nav, the prefix fix proposes [NAV]', () => {
    expect(classify().row(PROJECT, D.regions)).toMatchObject({ proposed: 'nav', approvedRole: 'nav' });
    expect(finding('index_prefix', D.regions).fix).toMatchObject({
      kind: 'index_prefix',
      args: { name: '[INDEX] Zarvia Regions', to: '[NAV] Zarvia Regions', role: 'nav' },
    });
  });

  it('changed to a subject index since the finding: FIX_STALE, nothing proposed', async () => {
    const f = finding('index_prefix', D.regions);
    classify().decide('owner', PROJECT, {
      pageId: D.regions,
      action: 'change',
      role: 'subject',
      subject: 'place',
    });
    const before = proposals();
    await expect(rt().audits.proposeFix('owner', PROJECT, f.id, {})).rejects.toMatchObject({
      code: 'FIX_STALE',
    });
    expect(proposals()).toBe(before);
  });

  it('left undecided since the finding: FIX_STALE too', async () => {
    const f = finding('index_prefix', D.regions);
    classify().decide('owner', PROJECT, { pageId: D.regions, action: 'undecided' });
    await expect(rt().audits.proposeFix('owner', PROJECT, f.id, {})).rejects.toMatchObject({
      code: 'FIX_STALE',
    });
  });

  it('approved as nav again: the fix is proposed', async () => {
    const f = finding('index_prefix', D.regions);
    classify().decide('owner', PROJECT, { pageId: D.regions, action: 'approve' });
    const r = await rt().audits.proposeFix('owner', PROJECT, f.id, {});
    expect(r.status).toBe('proposal_captured');
  });
});

describe('index_tags and the owner’s classification as it stands', () => {
  it('a [NAV] approved as nav, then changed to a subject index: FIX_STALE', async () => {
    const f = finding('index_tags', D.cultures);
    expect(f.fix?.args).toMatchObject({ current: ['Navigation', 'Culture'], proposed: ['Navigation'] });
    classify().decide('owner', PROJECT, {
      pageId: D.cultures,
      action: 'change',
      role: 'subject',
      subject: 'culture',
    });
    const before = proposals();
    await expect(rt().audits.proposeFix('owner', PROJECT, f.id, {})).rejects.toMatchObject({
      code: 'FIX_STALE',
    });
    expect(proposals()).toBe(before);
  });

  it('a subject index whose subject changed since the finding: FIX_STALE', async () => {
    const f = finding('index_tags', D.peoples);
    expect(f.fix?.args).toMatchObject({ current: ['Culture', 'Lore'], proposed: ['Culture'] });
    classify().decide('owner', PROJECT, {
      pageId: D.peoples,
      action: 'change',
      role: 'subject',
      subject: 'religion',
    });
    await expect(rt().audits.proposeFix('owner', PROJECT, f.id, {})).rejects.toMatchObject({
      code: 'FIX_STALE',
    });
    // As it was: the fix is proposed.
    classify().decide('owner', PROJECT, { pageId: D.peoples, action: 'approve' });
    expect((await rt().audits.proposeFix('owner', PROJECT, f.id, {})).status).toBe('proposal_captured');
  });
});
