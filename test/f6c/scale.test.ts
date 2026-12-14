/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-explicit-any -- parsed JSON replies */
/**
 * v3 F6c (ADR 0080) at Arkona's scale (about 1,500 pages, 15 nations with 75 children, 60 of them matched), against the
 * mock LegendKeeper:
 *
 * - **"Accept all matched"** at 60 rows: ONE request, batched with yields, one rebuild at the end; under 500 ms, the loop
 *   never held for 100 ms (250 ms in the suite, ADR 0122), the heap and RSS back near where they started after ten reloads (F6a.1's lesson);
 * - **the 10% rule**: an audit run with the three territory and nation checks on takes at most 10% more than the same run
 *   with them switched off (the median of seven interleaved runs each, so one slow or fast run of the machine does not decide it;
 *   since R4 B18 the main thread's CPU time, pair by pair, with more pairs while too close to call:
 *   test/f6a1/overhead.ts);
 * - **the report**: the Nation Subindexes page driven as the dashboard drives it (load, a filter, ten reloads), each GET
 *   under 500 ms and the event loop never held for 100 ms (250 ms in the suite, ADR 0122; F11's limits); the base built in chunks that yield.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT } from '../discover/world.js';
import { PROJECT, retagWorld, type RetagWorld } from '../packs/retag-world.js';
import { ownerHttp, type OwnerHttp } from '../automation/helpers.js';
import { LOOP_HELD_MS, measure, type Sample } from '../f6a1/world.js';
import { overhead } from '../f6a1/overhead.js';

const NATIONS = 15;
const CHILDREN = [
  'Government & Institutions',
  'Institutions',
  'Military & Naval Affairs',
  'Cultures',
  'Settlements & Locations',
];
const PAGES = 1500;
const CATEGORIES = [
  'Polities',
  'Cultures',
  'Historical Events',
  'Institutions',
  'Regions',
  'Settlements & Locations',
];

let w: RetagWorld;
let http: OwnerHttp;
const rt = () => w.stack.runtime;
const SWITCHES = ['checkNationSubindexNames', 'checkTerritoryCategories', 'checkCategoryHomes'];

beforeAll(async () => {
  const big = { 'key-min': 100_000, 'key-hour': 1_000_000, 'key-day': 10_000_000, 'project-hour': 1_000_000 };
  w = await retagWorld({
    bulk: 0,
    env: { LK_TIER_LIMITS: JSON.stringify(big) },
    limits: big,
    seed: (world) => {
      const r = world.repo;
      const cont = r.seed({
        id: 'f6scnts0',
        name: '[NAV] Arkona’s Continents',
        parentId: ROOT,
        tags: ['Navigation'],
      });
      // Where each kind of source lives: Culture sources in a Cultures index, Institution sources in an Institutions
      // index (the territory's or a nation's), as on Arkona; one in 50 is misplaced (the check's findings).
      const homes: Record<'Culture' | 'Institution', string[]> = { Culture: [], Institution: [] };
      const anywhere: string[] = [];
      for (let t = 0; t < 3; t++) {
        const terr = r.seed({
          id: `f6sterr${t}`,
          name: `[INDEX] Land ${t}`,
          parentId: cont.id,
          tags: ['Place'],
        });
        const cats = CATEGORIES.map((c, i) =>
          r.seed({
            id: `f6sc${t}${i}00`,
            name: `[NAV] Land ${t} ${c}`,
            parentId: terr.id,
            tags: ['Navigation'],
          }),
        );
        homes.Culture.push(cats[1]!.id);
        homes.Institution.push(cats[3]!.id);
        anywhere.push(...cats.map((c) => c.id));
        for (let n = 0; n < NATIONS / 3; n++) {
          const nat = r.seed({
            id: `f6sn${t}${n}00`,
            name: `[INDEX] Nation ${t}-${n}`,
            parentId: cats[0]!.id,
            tags: ['Polity'],
          });
          CHILDREN.forEach((c, i) => {
            const ch = r.seed({
              id: `f6sk${t}${n}${i}0`,
              name: `[NAV] ${c}`,
              parentId: nat.id,
              tags: ['Navigation'],
            });
            if (c === 'Cultures') homes.Culture.push(ch.id);
            if (c === 'Institutions') homes.Institution.push(ch.id);
          });
        }
      }
      for (let p = 0; p < PAGES; p++) {
        const kind = p % 3 === 0 ? 'Culture' : 'Institution';
        const list = p % 50 === 49 ? anywhere : homes[kind];
        r.seed({
          id: `f6sp${p.toString(36).padStart(4, '0')}`,
          name: `[BSRC] Source ${p} - ${kind} Reference`,
          parentId: list[p % list.length]!,
          tags: ['CANON', kind],
        });
      }
    },
  });
  await rt().packs.commands.approve('owner', 'arkona');
  await w.snapshot();
  // The owner's classification and seed, as the dashboard would make them.
  await rt().indexClassify.prepare(PROJECT);
  const ids = rt().indexClassify.approvable(PROJECT, {});
  rt().indexClassify.bulkApprove('owner', PROJECT, { ids: ids.slice(0, 500) });
  await rt().indexClassify.prepare(PROJECT);
  rt().nationTaxonomy.seed('owner', PROJECT, 'territory', 'seed');
  rt().nationTaxonomy.seed('owner', PROJECT, 'nation', 'seed');
  await rt().nationTaxonomy.prepare(PROJECT);
  http = ownerHttp(w);
  http.stepUp();
}, 900_000);
afterAll(async () => w?.close());

const audit = async (): Promise<void> => {
  const r = await rt().audits.run(PROJECT, 'manual');
  expect(r.state).toBe('succeeded');
};

describe('territories and nations at Arkona’s scale', () => {
  it('Accept all matched at 60 rows: one request, under 500 ms, the loop never held for long, memory flat', async () => {
    const load = await measure('load', () => http.get('/nation-subindexes?limit=100'));
    expect(load.status).toBe(200);
    const ids: string[] = load.json.acceptable.ids;
    const ours = ids.filter((id) => id.startsWith('f6sk'));
    expect(ours).toHaveLength(NATIONS * 4);
    const accept = await measure('accept all', () =>
      http.post('/nation-subindexes/accept-all', { ids, confirm: true }),
    );
    expect(accept.status, JSON.stringify(accept.json).slice(0, 300)).toBe(200);
    expect(accept.json.accepted).toBe(ids.length);
    expect(accept.ms, `accept all took ${accept.ms} ms`).toBeLessThan(500);
    expect(accept.lagMaxMs, `accept all held the loop ${accept.lagMaxMs} ms`).toBeLessThan(LOOP_HELD_MS);
    const after: Sample[] = [];
    for (let i = 0; i < 10; i++)
      after.push(await measure(`reload ${i}`, () => http.get('/nation-subindexes?limit=100')));
    const last = after.at(-1)!;
    expect(last.heapMb - load.heapMb, `heap ${load.heapMb} → ${last.heapMb} MB`).toBeLessThan(64);
    expect(last.rssMb - load.rssMb, `RSS ${load.rssMb} → ${last.rssMb} MB`).toBeLessThan(128);
    for (const x of after) expect(x.ms, `${x.step} took ${x.ms} ms`).toBeLessThan(500);
    // Idempotent: nothing left to accept.
    const again = await http.get('/nation-subindexes?limit=1');
    expect(again.json.acceptable.ids.filter((id: string) => id.startsWith('f6sk'))).toEqual([]);
  }, 300_000);

  it('the three checks add at most 10% to an audit run', async () => {
    // Warm both paths once (the model's first build, the caches).
    for (const k of SWITCHES) rt().projects.setSetting(PROJECT, k, true);
    await audit();
    // R4 B18: the main thread's CPU time, pair by pair over interleaved runs, more pairs while the result is within two
    // standard errors of the limit (test/f6a1/overhead.ts). The limit is the rule's: 10%.
    const r = await overhead({
      label: 'f6c territory checks',
      limit: 1.1,
      setOff: () => {
        for (const k of SWITCHES) rt().projects.setSetting(PROJECT, k, false);
      },
      setOn: () => {
        for (const k of SWITCHES) rt().projects.setSetting(PROJECT, k, true);
      },
      run: audit,
    });
    const f = rt().audits.store.list(PROJECT, {
      code: ['nation_subindex_nonstandard'],
      state: 'open',
      limit: 5,
    });
    expect(f.findings.length).toBeGreaterThan(0);
    console.log(
      `audit run (CPU): with the checks ${Math.round(r.on)} ms, without ${Math.round(r.off)} ms, ${r.pairs} pairs`,
    );
    expect(r.ratio, r.detail).toBeLessThanOrEqual(1.1);
  }, 900_000);

  it('the Nation Subindexes page: each GET under 500 ms, the loop never held for long', async () => {
    const samples: (Sample & { json: any })[] = [];
    const ourRows = (json: any): number =>
      (json.report.rows as { nation: { id: string } }[]).filter((r) => r.nation.id.startsWith('f6sn')).length;
    // A new tree version: the base is rebuilt on the first load, in chunks that yield.
    w.repo.res.get('f6sk0000')!.name = '[NAV] Government & Administration';
    await rt().tree.sweep(PROJECT, 'manual');
    await rt().tree.whenIdle();
    const first = await measure('first load', () => http.get('/nation-subindexes?limit=100'));
    expect(first.status, JSON.stringify(first.json).slice(0, 300)).toBe(200);
    // The world's own nations (Salahad's) have children too: only this fixture's are counted.
    const ours = await http.get('/nation-subindexes?limit=500');
    expect(ourRows(ours.json)).toBe(NATIONS * CHILDREN.length);
    samples.push(first);
    samples.push(await measure('unmatched', () => http.get('/nation-subindexes?status=unmatched&limit=100')));
    for (let i = 0; i < 10; i++)
      samples.push(await measure(`reload ${i}`, () => http.get('/nation-subindexes?limit=100')));
    for (const x of samples) {
      expect(x.status).toBe(200);
      expect(x.ms, `${x.step} took ${x.ms} ms`).toBeLessThan(500);
      expect(x.lagMaxMs, `${x.step} held the loop ${x.lagMaxMs} ms`).toBeLessThan(LOOP_HELD_MS);
    }
    expect(ourRows(samples[1]!.json)).toBe(NATIONS); // Military & Naval Affairs
  }, 300_000);
});
