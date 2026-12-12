/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- parsed JSON */
/**
 * I1.2 (ADR 0097) against the REAL stack on the mock LegendKeeper (test/consistency/world.ts; never the live bridge,
 * never LegendKeeper):
 *
 * - Part 1: never-values (Unestablished, Unknown, punctuation) are no subject name or key; subjects untouched by one
 *   keep their digests.
 * - Part 2: a passage's changedAt from the snapshots (null with the earliest snapshot when they do not reach back);
 *   each date valid, invalid or legacy; identity through aliases.
 * - Part 3: kinds and bases checked (newer, valid, consensus, owner), SAME_PERSON, POSSIBLE_TOTAL, the question cap,
 *   flip and answer.
 * - Part 4: an agent's declaration (the stoplist; origin recorded) and the candidates from an earlier snapshot.
 * - Part 5: the queue's order (put at the front, authority changed, never checked, changed elsewhere).
 * - Part 6: the legacy-date scan over current canon (claim and provenance; a reclassification kept).
 * - Part 8: the clean-up's detection ("former Caliph" is not design history), the accounting refusal, a small edit as
 *   one job with If-Match under its workstream, proposals and their flags, a rejection remembered, the lint.
 * - On I1.1's cache: an agent's declaration starts a new generation; a store filled under the old digest scheme is
 *   worked out again (precompute and queue alike), never served.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DIGEST_SCHEME, Inconsistencies } from '../../src/inconsistencies/service.js';
import { CLEANUP_WORKSTREAM } from '../../src/cleanup/write.js';
import { IDENTITY_KEYS } from '../packs/world.js';
import { SidebarModel } from '../resources/world.js';
import { C, f4bWorld, K, ownerClient, P, PROJECT, type F4bWorld } from '../consistency/world.js';

vi.setConfig({ testTimeout: 120_000 });

const X = {
  siege: 'siegqad1',
  dhuqar: 'dhuqar01',
  shuelat: 'shuelat1',
  plain: 'plainpg1',
} as const;
const HARUN = `page:${K.harun}`;
const KATSU = `page:${K.katsu}`;
const RASHAD = `page:${K.rashad}`;

const para = (id: string, text: string) => ({ id, kind: 'paragraph', content: [{ text }] });
const heading = (id: string, text: string, level = 2) => ({
  id,
  kind: 'heading',
  level,
  content: [{ text }],
});
const canon = {
  Status: 'Authoritative',
  'Continuity Type': 'CANON',
  Continuity: 'Main',
  Inheritance: 'None',
};

let w: F4bWorld;
let owner: ReturnType<typeof ownerClient>;
const svc = () => w.stack.runtime.inconsistencies;
const edit = (id: string, blocks: unknown[]) => {
  const d = w.repo.blocks.get(w.mainOf(id)) as { version: number };
  w.repo.blocks.set(w.mainOf(id), { version: d.version + 1, blocks });
};

beforeAll(async () => {
  w = await f4bWorld({
    toolModes: 'seed',
    seed: (world) => {
      const r = world.repo;
      const source = (id: string, name: string) =>
        r.seed({ id, name, parentId: C.humans, referenceType: 'General Source', tags: ['CANON'] });
      source(X.siege, '[BSRC] Siege of Qadir');
      source(X.dhuqar, '[BSRC] Battle of Dhu-Qar');
      source(X.shuelat, '[BSRC] Shuelat');
      source(X.plain, '[BSRC] Qadir Wells');
    },
  });
  const props = (id: string, subject: string) =>
    w.sidebars.page(id, [
      SidebarModel.kv(
        `kv${id}`.slice(0, 8),
        'PROPERTIES',
        IDENTITY_KEYS.map(
          (k) =>
            [k, ({ ...canon, Subject: subject, 'Reference Type': 'General Source' } as any)[k] ?? ''] as [
              string,
              string,
            ],
        ),
      ),
      SidebarModel.links(`dp${id}`.slice(0, 8), 'Dependencies', []),
      SidebarModel.links(`rl${id}`.slice(0, 8), 'Related Sources', []),
      { id: `tg${id}`.slice(0, 8), kind: 'unsupported' as const, title: 'TAGS' },
    ]);
  props(X.siege, 'Siege of Qadir');
  props(X.dhuqar, 'Battle of Dhu-Qar');
  props(X.shuelat, 'Shuelat');
  props(X.plain, 'Qadir Wells');
  w.setBody(K.harun, [
    para('hc1', 'Harun al-Saffar commanded 24,000 men at Qadir.'),
    para('hc2', 'Harun al-Saffar was silver-haired in his last years.'),
  ]);
  w.setBody(X.siege, [
    para('sq1', 'Harun al-Saffar led 48,000 men to the walls.'),
    para('sq2', 'Harun al-Saffar wore a green cloak at Qadir.'),
  ]);
  w.setBody(X.dhuqar, [
    heading('dq1', 'The battle'),
    para('dq2', 'The Caliph Harun led the charge; the former Caliph watched from the walls.'),
    para('dq3', 'The battle ended at dusk; the former date 3A 14 was not adopted by the court.'),
    heading('dq4', 'Design history'),
    para('dq5', 'Originally the battle was set at the Ashen Ford in 3A 12.'),
    heading('dq6', 'Pre-rewrite notes', 3),
    para('dq7', 'The Ashen Ford draft named Qasim as the victor.'),
    heading('dq8', 'Aftermath'),
    para('dq9', 'The tribes kept the field.'),
  ]);
  w.setBody(X.shuelat, [
    para('sh1', 'Shuelat was founded in 1E 160 by the river clans.'),
    para('sh2', 'The old chronology dated the first wall to 3E 588.'),
  ]);
  w.setBody(X.plain, [para('pw1', 'The wells of Qadir never run dry.')]);
  w.setBody(P.legacyPage, [para('lg1', 'Originally the battle was set at the Ashen Ford in 3A 12.')]);
  w.rebuildTree();
  await w.snapshot();
  owner = ownerClient(w);
}, 240_000);
afterAll(async () => {
  await w?.close();
});

const passageOf = async (subject: string, excerpt: RegExp): Promise<any> => {
  const ctx: any = await svc().context(PROJECT, subject, { limit: 500, offset: 0 });
  const p = ctx.passages.find((x: any) => excerpt.test(x.excerpt));
  expect(
    p,
    `${subject}: ${String(excerpt)} in ${ctx.passages.map((x: any) => x.excerpt).join(' | ')}`,
  ).toBeTruthy();
  return p;
};
const who = { principalId: 'prn_sweeper', label: 'sweeper' };
const code = async (f: () => Promise<unknown>): Promise<string> => {
  try {
    await f();
    return 'ok';
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
};

describe('Part 1: never-values are no names', () => {
  it('an Unestablished surname makes no name or key; the subjects it does not touch keep their digests', async () => {
    const world = await w.stack.runtime.consistency.world(PROJECT);
    const decls = svc().store.declarations(PROJECT);
    const now = svc().subjects(world, decls);
    for (const s of now) {
      expect(s.name).not.toMatch(/unestablished/iu);
      for (const n of s.names) expect(n).not.toMatch(/unestablished|^\W*$/iu);
    }
    const soraya = now.find((s) => s.name === 'Soraya bint al-Noor')!;
    expect(soraya).toBeTruthy();
    // The behaviour before I1.2: only an empty value was no name.
    const before = svc().subjects({ ...world, nameValue: (v: string) => v.trim() !== '' }, decls);
    const oldSoraya = before.find((s) => s.key === soraya.key)!;
    expect(oldSoraya.names.some((n) => /unestablished/iu.test(n))).toBe(true);
    let same = 0;
    for (const s of now) {
      const old = before.find((b) => b.key === s.key);
      if (!old || [...old.names].sort().join('|') !== [...s.names].sort().join('|')) continue;
      same++;
      expect(Inconsistencies.digestOf(svc().passagesOfSubject(world, s))).toBe(
        Inconsistencies.digestOf(svc().passagesOfSubject(world, old)),
      );
    }
    expect(same).toBeGreaterThan(3);
  });
});

describe('Part 2: the context’s evidence', () => {
  it('dates are marked valid or invalid; identity reads aliases', async () => {
    const bio = await passageOf(RASHAD, /Camue 51st/u);
    expect(bio.dates.some((d: any) => d.status === 'invalid')).toBe(true);
    const ctx: any = await svc().context(PROJECT, KATSU, { limit: 500, offset: 0 });
    expect(ctx.subject.identity.some((i: any) => /rita von katzen/iu.test(i.key))).toBe(true);
    expect(ctx.rules).toMatch(/identity .* valid dates .* established over legacy .* newer .* consensus/u);
  });

  it('changedAt: the snapshot that first held the words; null with the earliest snapshot when they reach no further', async () => {
    edit(X.siege, [
      para('sq1', 'Harun al-Saffar led 48,000 men to the walls.'),
      para('sq2', 'Harun al-Saffar wore a green cloak at Qadir.'),
      para('sq3', 'Harun al-Saffar commanded 30,000 men at the river crossing.'),
    ]);
    await w.snapshot();
    const fresh = await passageOf(HARUN, /30,000 men at the river/u);
    expect(typeof fresh.changedAt).toBe('string');
    const old = await passageOf(HARUN, /green cloak/u);
    expect(old.changedAt).toBeNull();
    expect(typeof old.earliestSnapshot).toBe('string');
  });
});

describe('Part 3: report kinds and bases', () => {
  it('newer is checked against the snapshots', async () => {
    const fresh = await passageOf(HARUN, /30,000 men at the river/u);
    const core = await passageOf(HARUN, /commanded 24,000/u);
    const base = {
      subject: HARUN,
      aspect: 'troops at Qadir',
      conflict: '30,000 against 24,000',
      reasoning: 'The siege page was rewritten after the core.',
      kind: 'authority_outdated' as const,
      notATotal: true,
      run: 'r-newer',
    };
    expect(
      await code(() =>
        svc().report(PROJECT, who, {
          ...base,
          kind: 'stale',
          authorityPageId: K.harun,
          basis: 'newer',
          passages: [
            { passageId: core.passageId, role: 'decided' },
            {
              passageId: fresh.passageId,
              role: 'losing',
              correction: 'Harun al-Saffar commanded 24,000 men at the river crossing.',
            },
          ],
        }),
      ),
    ).toBe('NEWER_UNPROVEN');
    const r = await svc().report(PROJECT, who, {
      ...base,
      basis: 'newer',
      passages: [
        { passageId: fresh.passageId, role: 'decided' },
        {
          passageId: core.passageId,
          role: 'losing',
          correction: 'Harun al-Saffar commanded 30,000 men at Qadir.',
        },
      ],
    });
    expect(r.kind).toBe('authority_outdated');
    expect(r.basis).toBe('newer');
  });

  it('POSSIBLE_TOTAL: 48,000 = 2 × 24,000 is refused until notATotal', async () => {
    const siege = await passageOf(HARUN, /48,000 men/u);
    const core = await passageOf(HARUN, /commanded 24,000/u);
    const input = {
      subject: HARUN,
      aspect: 'army size',
      conflict: '48,000 against 24,000',
      reasoning: 'The core is the authority.',
      authorityPageId: K.harun,
      run: 'r-total',
      passages: [
        { passageId: core.passageId, role: 'authority' as const },
        {
          passageId: siege.passageId,
          role: 'stale' as const,
          correction: 'Harun al-Saffar led 24,000 men to the walls.',
        },
      ],
    };
    expect(await code(() => svc().report(PROJECT, who, input))).toBe('POSSIBLE_TOTAL');
    const r = await svc().report(PROJECT, who, { ...input, notATotal: true });
    expect(r.basis).toBe('owner');
    // The pane still warns.
    const item = svc()
      .items(PROJECT, { subject: HARUN, limit: 100, offset: 0 })
      .items.find((i) => i.reportId === r.id)!;
    expect(item.sums).toMatch(/48,000 = 2 × 24,000/u);
    expect(item.passages[0]!.role).toBe('authority');
  });

  it('valid: the decided side’s dates are all valid, the losing side holds an invalid one', async () => {
    const ctx: any = await svc().context(PROJECT, RASHAD, { limit: 500, offset: 0 });
    const scope = ctx.passages.find(
      (p: any) => p.field === 'Temporal Scope' && /Camue 44th/u.test(p.excerpt),
    );
    const bio = ctx.passages.find((p: any) => /Camue 51st/u.test(p.excerpt));
    expect(scope && bio).toBeTruthy();
    const base = {
      subject: RASHAD,
      aspect: 'birth day',
      conflict: 'Camue 44th against Camue 51st',
      reasoning: 'Camue has no 51st.',
      kind: 'stale' as const,
      authorityPageId: K.rashad,
      run: 'r-valid',
    };
    expect(
      await code(() =>
        svc().report(PROJECT, who, {
          ...base,
          kind: 'authority_outdated',
          basis: 'valid',
          passages: [
            { passageId: bio.passageId, role: 'decided' },
            { passageId: scope.passageId, role: 'losing', correction: 'Born Camue 51st, 4A 360' },
          ],
        }),
      ),
    ).toBe('VALID_UNPROVEN');
    const r = await svc().report(PROJECT, who, {
      ...base,
      basis: 'valid',
      passages: [
        { passageId: scope.passageId, role: 'decided' },
        {
          passageId: bio.passageId,
          role: 'losing',
          correction: 'Rashad al-Khalid was born on Camue 44th, 4A 360, the tale says.',
        },
      ],
    });
    expect(r.basis).toBe('valid');
  });

  it('consensus needs two Authoritative pages; owner needs the authority page', async () => {
    const cloak = await passageOf(HARUN, /green cloak/u);
    const silver = await passageOf(HARUN, /silver-haired/u);
    expect(
      await code(() =>
        svc().report(PROJECT, who, {
          subject: HARUN,
          aspect: 'appearance',
          conflict: 'cloak against hair',
          reasoning: 'One page says so.',
          kind: 'authority_outdated',
          basis: 'consensus',
          run: 'r-cons',
          passages: [
            { passageId: cloak.passageId, role: 'decided' },
            {
              passageId: silver.passageId,
              role: 'losing',
              correction: 'Harun al-Saffar was dark-haired in his last years.',
            },
          ],
        }),
      ),
    ).toBe('CONSENSUS_UNPROVEN');
    expect(
      await code(() =>
        svc().report(PROJECT, who, {
          subject: HARUN,
          aspect: 'appearance',
          conflict: 'cloak against hair',
          reasoning: 'The siege page decides.',
          kind: 'authority_outdated',
          basis: 'owner',
          run: 'r-cons',
          passages: [
            { passageId: cloak.passageId, role: 'decided' },
            {
              passageId: silver.passageId,
              role: 'losing',
              correction: 'Harun al-Saffar was dark-haired in his last years.',
            },
          ],
        }),
      ),
    ).toBe('OWNER_UNPROVEN');
  });

  it('SAME_PERSON: Rita von Katzen and Katsuragi Yamato are one person', async () => {
    const ctx: any = await svc().context(PROJECT, KATSU, { limit: 500, offset: 0 });
    const rita = ctx.passages.find((p: any) => /Rita von Katzen was born/u.test(p.excerpt));
    const scope = ctx.passages.find((p: any) => p.field === 'Temporal Scope');
    expect(rita && scope).toBeTruthy();
    expect(
      await code(() =>
        svc().report(PROJECT, who, {
          subject: KATSU,
          aspect: 'birth year',
          conflict: 'two people born in different years',
          reasoning: 'Rita and Yamato differ.',
          authorityPageId: K.katsu,
          names: ['Rita von Katzen', 'Katsuragi Yamato'],
          run: 'r-same',
          passages: [
            { passageId: scope.passageId, role: 'authority' },
            { passageId: rita.passageId, role: 'stale', correction: 'Rita von Katzen was born in 4A 300.' },
          ],
        }),
      ),
    ).toBe('SAME_PERSON');
  });

  it('a question: capped per run, answered by the owner (the answer is the decided side), and a report flips', async () => {
    const cloak = await passageOf(HARUN, /green cloak/u);
    const silver = await passageOf(HARUN, /silver-haired/u);
    const ask = (n: number) =>
      svc().report(PROJECT, who, {
        subject: HARUN,
        aspect: `question ${n}`,
        conflict: 'which is current',
        reasoning: 'Neither page decides.',
        kind: 'question',
        question: `Is the cloak or the hair current (${n})?`,
        run: 'r-questions',
        passages: [
          { passageId: cloak.passageId, role: 'side' },
          { passageId: silver.passageId, role: 'side' },
        ],
      });
    const first = await ask(0);
    for (let n = 1; n < 10; n++) await ask(n);
    expect(await code(() => ask(10))).toBe('QUESTION_CAP_REACHED');
    const key = `ir:${first.id}`;
    expect(svc().item(PROJECT, key).fix).toBeNull();
    const answered = await owner.post(`/inconsistencies/answer?project=${PROJECT}`, {
      key,
      decided: [cloak.passageId],
      note: 'The cloak is current.',
    });
    expect(answered.status, JSON.stringify(answered.json)).toBe(200);
    expect(answered.json.item.fix).toBe('fix');
    expect(answered.json.item.passages[0].passageId).toBe(cloak.passageId);
    expect(answered.json.item.basis).toBe('owner');
    // An answered question is read by agents in the context.
    const ctx: any = await svc().context(PROJECT, HARUN, { limit: 500, offset: 0 });
    expect(ctx.reports.find((r: any) => r.id === first.id).answer.note).toBe('The cloak is current.');
    const second = `ir:${(await ask(11).catch(() => null))?.id ?? ''}`;
    void second;
    // Flip a stale report: the other side is decided, basis owner.
    const stale = svc()
      .store.reports(PROJECT, { subjectKey: HARUN })
      .find((r) => r.aspect === 'army size')!;
    const flipped = await owner.post(`/inconsistencies/flip?project=${PROJECT}`, { key: `ir:${stale.id}` });
    expect(flipped.status, JSON.stringify(flipped.json)).toBe(200);
    expect(flipped.json.item.flipped).toBe(true);
    expect(flipped.json.item.passages[0].excerpt).toMatch(/48,000/u);
  });
});

describe('Part 4: agents’ declarations', () => {
  it('refuses a stoplisted or short term; records the agent and its basis', async () => {
    // I1.1 reconciliation: a declaration changes the subject's passages, so it starts a new generation of the cache.
    const generationKey = async () => {
      await svc().queue(PROJECT, { limit: 1 });
      return (svc() as any).generations.get(PROJECT)?.key as string;
    };
    const before = await generationKey();
    expect(before).toBeTruthy();
    const bad = await w.call('inconsistency_declare_retired', {
      project: PROJECT,
      subject: HARUN,
      terms: ['the'],
      replacement: 'x',
      basis: { pages: [K.harun], change: 'rewrite' },
    });
    expect(bad.isError).toBe(true);
    const ok = await w.call('inconsistency_declare_retired', {
      project: PROJECT,
      subject: HARUN,
      terms: ['silver-haired'],
      replacement: 'dark-haired',
      basis: { pages: [K.harun], change: 'The core page now gives him dark hair.' },
    });
    expect(ok.isError, ok.text).toBe(false);
    const d = svc()
      .store.declarations(PROJECT)
      .find((x) => x.terms.includes('silver-haired'))!;
    expect(d.origin).toBe('agent');
    expect(d.basis).toMatchObject({ change: 'The core page now gives him dark hair.' });
    expect(await generationKey()).not.toBe(before);
    const list = await owner.get(`/inconsistencies/declarations?project=${PROJECT}`);
    expect(list.json.declarations.some((x: any) => x.origin === 'agent')).toBe(true);
  });

  it('the candidates: words an earlier snapshot of the authority page held that it no longer does', async () => {
    edit(K.harun, [
      para('hc1', 'Harun al-Saffar commanded 24,000 men at Qadir.'),
      para('hc2', 'Harun al-Saffar was dark-haired and wore a falcon ring in his last years.'),
    ]);
    await w.snapshot();
    const r = await w.callRead('inconsistency_retired_candidates', { project: PROJECT, subject: HARUN });
    expect(r.isError, r.text).toBe(false);
    expect(JSON.stringify(r.body)).toMatch(/silver-haired/u);
  });
});

describe('Part 5: the queue’s order', () => {
  it('put at the front first, then authority changed, then never checked', async () => {
    const q0: any = await svc().queue(PROJECT, { limit: 200 });
    const digests = new Map(q0.subjects.map((s: any) => [s.key, s.digest]));
    await svc().markChecked(PROJECT, who, [
      { subject: HARUN, digest: digests.get(HARUN) as string },
      { subject: KATSU, digest: digests.get(KATSU) as string },
    ]);
    edit(K.harun, [
      para('hc1', 'Harun al-Saffar commanded 26,000 men at Qadir.'),
      para('hc2', 'Harun al-Saffar was dark-haired and wore a falcon ring in his last years.'),
    ]);
    await w.snapshot();
    const r = await w.call('inconsistency_prioritise', {
      project: PROJECT,
      subjects: [KATSU],
      reason: 'renamed',
    });
    expect(r.isError, r.text).toBe(false);
    const q: any = await svc().queue(PROJECT, { limit: 200 });
    expect(q.subjects[0].key).toBe(KATSU);
    expect(q.subjects[0].why).toMatch(/put at the front/u);
    expect(q.subjects[1].key).toBe(HARUN);
    expect(q.subjects[1].why).toMatch(/authority pages changed/u);
    expect(q.subjects[2].why).toBe('never checked');
  });
});

describe('Part 6: legacy era dates in current canon', () => {
  it('scans Authoritative pages: a claim converted, provenance told apart; a reclassification is kept', async () => {
    const r = await w.callRead('legacy_dates', { project: PROJECT, state: 'all', limit: 200 });
    expect(r.isError, r.text).toBe(false);
    const dates = r.body.dates as any[];
    const claim = dates.find((d) => d.expression === '1E 160');
    const prov = dates.find((d) => d.expression === '3E 588');
    expect(claim.kind).toBe('claim');
    expect(claim.conversion.converted).toMatch(/^2A /u);
    expect(prov.kind).toBe('provenance');
    expect(prov.conversion.converted).toBe('4A 588');
    expect(dates.every((d) => d.page.id !== P.legacyPage)).toBe(true);
    const re = await w.call('legacy_date_set_kind', {
      project: PROJECT,
      key: claim.key,
      kind: 'provenance',
      reason: 'The clans’ own reckoning, quoted.',
    });
    expect(re.isError, re.text).toBe(false);
    await w.stack.runtime.legacyDates.scan(PROJECT);
    expect(w.stack.runtime.legacyDates.row(PROJECT, claim.key).kind).toBe('provenance');
  });
});

describe('Part 8: the current-canon clean-up', () => {
  it('detects sections (nested too) and phrases, never “the former Caliph”; legacy provenance arrives as findings', async () => {
    await w.stack.runtime.legacyDates.scan(PROJECT);
    await w.stack.runtime.cleanup.scan(PROJECT);
    const f = w.stack.runtime.cleanup.findings(PROJECT, X.dhuqar);
    expect(f.some((x) => x.kind === 'section' && x.heading === 'Design history')).toBe(true);
    expect(f.some((x) => /not adopted/u.test(x.text))).toBe(true);
    expect(f.some((x) => /former Caliph/u.test(x.text))).toBe(false);
    const sec = f.find((x) => x.kind === 'section' && x.heading === 'Design history')!;
    expect(sec.blockIds).toEqual(expect.arrayContaining(['dq4', 'dq5', 'dq6', 'dq7']));
    expect(sec.blockIds).not.toContain('dq8');
    const sh = w.stack.runtime.cleanup.findings(PROJECT, X.shuelat);
    expect(sh.some((x) => x.kind === 'legacy_date' && /3E 588/u.test(x.text))).toBe(true);
    expect(w.stack.runtime.cleanup.findings(PROJECT, X.plain)).toHaveLength(0);
  });

  it('a small edit: refused unaccounted; then one job with If-Match under its workstream', async () => {
    const ctx = await w.callRead('cleanup_context', { project: PROJECT, page: X.dhuqar });
    expect(ctx.isError, ctx.text).toBe(false);
    const finding = (ctx.body.findings as any[]).find((x) => /not adopted/u.test(x.text));
    expect(finding).toBeTruthy();
    const refused = await w.call('cleanup_apply', {
      project: PROJECT,
      page: X.dhuqar,
      findings: [finding.key],
      accounting: [],
    });
    const items = ((ctx.body.findings as any[]).find((x) => x.key === finding.key).items ?? []) as any[];
    expect(items.map((i) => i.text)).toContain('3A 14');
    expect(refused.body.error.code, refused.text).toBe('UNACCOUNTED');
    const before = w.stack.mock.calls.length;
    const r = await w.call('cleanup_apply', {
      project: PROJECT,
      page: X.dhuqar,
      findings: [finding.key],
      accounting: items.map((i) => ({ item: i.text, as: 'superseded', note: 'design history' })),
      run: 'clean-1',
    });
    expect(r.isError, r.text).toBe(false);
    const jobId = r.body.jobId as string;
    for (let i = 0; i < 500; i++) {
      const job = w.stack.runtime.engine.queries.getJob(PROJECT, jobId);
      if (job && ['succeeded', 'failed', 'cancelled'].includes(job.status)) {
        expect(job.status, JSON.stringify(job.lastError)).toBe('succeeded');
        break;
      }
      await new Promise((res) => setTimeout(res, 20));
    }
    const writes = w.stack.mock.calls.slice(before).filter((c) => c.method !== 'GET');
    expect(writes.length).toBeGreaterThan(0);
    for (const c of writes) expect(c.ifMatch, JSON.stringify(c)).toBeTruthy();
    const body = JSON.stringify(w.repo.blocks.get(w.mainOf(X.dhuqar))!.blocks);
    expect(body).not.toMatch(/not adopted/u);
    expect(body).toContain('The battle ended at dusk.');
    expect(body).toContain('the former Caliph watched from the walls');
    const ws = w.stack.runtime.engine.queries.getJob(PROJECT, jobId) as any;
    expect(JSON.stringify(ws)).toContain(CLEANUP_WORKSTREAM);
    const edits = await owner.get(`/cleanup/edits?project=${PROJECT}`);
    expect(edits.json.edits[0].jobId).toBe(jobId);
  });

  it('a section is a proposal: flagged, accepted by the owner as one job; a rejection is remembered', async () => {
    await w.snapshot();
    await w.stack.runtime.cleanup.scan(PROJECT);
    const ctx = await w.callRead('cleanup_context', { project: PROJECT, page: X.dhuqar });
    const sec = (ctx.body.findings as any[]).find((x) => x.heading === 'Design history');
    expect(sec).toBeTruthy();
    const direct = await w.call('cleanup_apply', {
      project: PROJECT,
      page: X.dhuqar,
      findings: [sec.key],
      accounting: [],
    });
    expect(direct.isError).toBe(true);
    const items = (sec.items ?? []) as any[];
    const p = await w.call('cleanup_propose', {
      project: PROJECT,
      page: X.dhuqar,
      findings: [sec.key],
      accounting: items.map((i) => ({ item: i.text, as: 'superseded', note: 'the Dhu-Qar rewrite' })),
      reason: 'Design history of the battle.',
      run: 'clean-1',
    });
    expect(p.isError, p.text).toBe(false);
    const listed = await owner.get(`/cleanup/proposals?project=${PROJECT}`);
    const prop = (listed.json.proposals as any[]).find((x) => x.headings.includes('Design history'));
    expect(prop.flags).toContain('section');
    const rejected = await owner.post(`/cleanup/proposals/${prop.id}/reject?project=${PROJECT}`, {
      note: 'Keep it.',
    });
    expect(rejected.status).toBe(200);
    const again = await w.call('cleanup_propose', {
      project: PROJECT,
      page: X.dhuqar,
      findings: [sec.key],
      accounting: items.map((i) => ({ item: i.text, as: 'superseded', note: 'the Dhu-Qar rewrite' })),
      run: 'clean-2',
    });
    expect(again.isError).toBe(true);
    expect(again.body.error.code).toMatch(/REJECTED_BY_OWNER|FINDING_NOT_FOUND/u);
  });

  it('CANON_ONLY_LINT (warn): a write adding design history to current canon carries the warning', async () => {
    const r = await w.call('write_page', {
      project: PROJECT,
      page: X.plain,
      mode: 'append',
      markdown: 'This is the superseded account of the wells.',
    });
    expect(r.isError, r.text).toBe(false);
    expect(JSON.stringify(r.body)).toMatch(/canonOnly/u);
  });
});

describe('I1.1 reconciliation: the digest scheme', () => {
  it('a store filled under the old digest scheme yields the new digests after the upgrade (never served)', async () => {
    const inc = svc();
    // A placeholder that was a name on its own under the old scheme: Titania's given name "Unknown", which matched every
    // "unknown" in prose; and such a sentence. (Last in this file: no other test sees them.)
    w.sidebars.outside(K.titania, (sb) => {
      const props = sb.props.find((p) => p.title === 'PROPERTIES')!;
      props.rows!.find((r) => r.key === 'Personal / Given Name')!.content = [{ text: 'Unknown' }];
    });
    edit(X.plain, [
      para('pw1', 'The wells of Qadir never run dry.'),
      para('pw2', 'Who dug the first well is unknown.'),
    ]);
    w.rebuildTree();
    await w.snapshot();

    const world = await w.stack.runtime.consistency.world(PROJECT);
    const decls = inc.store.declarations(PROJECT);
    const now = inc.subjects(world, decls);
    const old = inc.subjects({ ...world, nameValue: (v: string) => v.trim() !== '' }, decls);
    const fresh = new Map(now.map((s) => [s.key, Inconsistencies.digestOf(inc.passagesOfSubject(world, s))]));
    const TITANIA = now.find((s) => s.name === 'Titania')!.key;
    expect(old.find((s) => s.key === TITANIA)!.names).toContain('Unknown');
    expect(now.find((s) => s.key === TITANIA)!.names).not.toContain('Unknown');

    // The store as I1.1 left it: every subject's digest worked out the old way, the rows as migration 5730 leaves them
    // (scheme 1, no authority digest). The worst case: each at the generation and the fingerprint the upgraded bridge
    // looks it up by, so only the scheme keeps it from being served.
    const plantOld = async (): Promise<Map<string, string>> => {
      await inc.precompute(PROJECT);
      const was = new Map<string, string>();
      for (const row of inc.store.digests(PROJECT).values()) {
        const o = old.find((s) => s.key === row.subjectKey);
        if (!o) continue;
        const passages = inc.passagesOfSubject(world, o);
        const digest = Inconsistencies.digestOf(passages);
        was.set(row.subjectKey, digest);
        inc.store.saveDigest(PROJECT, {
          ...row,
          digest,
          passages: passages.length,
          scheme: 1,
          authorityDigest: null,
        });
      }
      // A restart: nothing kept in memory.
      (inc as any).generations.clear();
      (inc as any).results.clear();
      return was;
    };
    const noOldRows = () => [...inc.store.digests(PROJECT).values()].every((r) => r.scheme === DIGEST_SCHEME);

    const was = await plantOld();
    expect(was.get(TITANIA)).toBeTruthy();
    expect(was.get(TITANIA)).not.toBe(fresh.get(TITANIA));
    expect([...inc.store.digests(PROJECT).values()].every((r) => r.scheme === 1)).toBe(true);

    // The background precompute works every old row out again, under the new scheme.
    const pre = await inc.precompute(PROJECT);
    expect(pre?.computed).toBe(now.length);
    const after = inc.store.digests(PROJECT);
    for (const s of now) {
      const row = after.get(s.key)!;
      expect(row.scheme, s.name).toBe(DIGEST_SCHEME);
      expect(row.authorityDigest, s.name).not.toBeNull();
      expect(row.digest, s.name).toBe(fresh.get(s.key));
    }
    expect(after.get(TITANIA)!.digest).not.toBe(was.get(TITANIA));

    // The queue, asked before the precompute has run, never serves an old row either.
    await plantOld();
    const due: any[] = [];
    let cursor: string | undefined;
    do {
      const page: any = await inc.queue(PROJECT, { limit: 200, ...(cursor ? { cursor } : {}) });
      due.push(...page.subjects);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    for (const s of due) if (fresh.has(s.key)) expect(s.digest, s.subject).toBe(fresh.get(s.key));
    expect(inc.store.digests(PROJECT).get(TITANIA)).toMatchObject({
      scheme: DIGEST_SCHEME,
      digest: fresh.get(TITANIA),
    });
    expect(noOldRows()).toBe(true);
  });
});
