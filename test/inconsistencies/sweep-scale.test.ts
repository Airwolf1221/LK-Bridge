/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- the service's JSON answers */
/**
 * I1.1 (ADR 0096): the inconsistency sweeps at scale, on a synthetic world (./scale-world.ts: 300 characters and a
 * retired-description subject; the hero named in 1,834 passages over 1,200 lore pages). Never LegendKeeper, never the
 * live bridge.
 *
 * - **The same answers**: the queue, the paged context, the digests and the retired-description findings hash to what
 *   the code before I1.1 gave for this world (recorded below), so the agents' existing checks stay valid;
 * - **no long stretch**: the queue, a paged context and the background precompute never hold the event loop much past
 *   SLICE_MS (far under the watchdog's EVENT_LOOP_LAG_WARN_MS); eight parallel contexts wait their turn;
 * - **the caches**: paging and the queue reuse them; a page's change or a declaration's invalidates what depends on it;
 *   the stored digests answer the queue after a restart; the bound holds.
 * - I1.2 (ADR 0097): the legacy-date and clean-up scans on the same world (with its legacy dates and design history)
 *   use the sweeps' cached generation, hold the lock a page at a time and stay within the same bound.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SLICE_MS } from '../../src/observability/slices.js';
import { Inconsistencies } from '../../src/inconsistencies/service.js';
import { LegacyDates } from '../../src/inconsistencies/legacy-scan.js';
import { Cleanup } from '../../src/cleanup/service.js';
import {
  DEFAULT_CLEANUP_HEADING_PATTERNS,
  DEFAULT_CLEANUP_PHRASE_PATTERNS,
  DEFAULT_LEGACY_ERA_MAP,
} from '../../src/config/canon-defaults.js';
import { longestStretch, PROJECT, scaleWorld, type ScaleWorld } from './scale-world.js';

vi.setConfig({ testTimeout: 120_000 });

/**
 * A stretch the sweeps must stay under (CPU time between two turns of the event loop): a dozen slices, far under the
 * watchdog's EVENT_LOOP_LAG_WARN_MS (2 s). Before I1.1 the same world held the loop for 400–900 ms.
 */
const MAX_STRETCH_MS = 12 * SLICE_MS;

/** The answers of the code before I1.1 for this world (declaration ids, random, left out). */
const RECORDED = {
  queue: 'ebff3e84dfbbbd35',
  context: '38f83c0fcb5a496e',
  digests: '3cc190f7cbe95f97',
  retired: '5cd7471c9a56a859',
  include: '58d2cfc4fea8324d',
  heroDigest: '26d74094f8f8d485',
  heroPassages: 1834,
};

const hash = (x: unknown) =>
  createHash('sha1')
    .update(JSON.stringify(x).replace(/rd_[A-Za-z0-9_-]+/g, 'rd_X'))
    .digest('hex')
    .slice(0, 16);

async function wholeQueue(inc: Inconsistencies): Promise<any[]> {
  const out: any[] = [];
  let cursor: string | undefined;
  for (;;) {
    const r = (await inc.queue(PROJECT, { limit: 50, ...(cursor ? { cursor } : {}) })) as any;
    out.push(...r.subjects);
    cursor = r.nextCursor ?? undefined;
    if (!cursor) return out;
  }
}

/** The context's rules line before I1.2 (the recorded answers hold it). */
const RULES_BEFORE_I12 =
  'Report only what these passages show: a stale passage against an authority passage. Never edit pages; mark the subject checked with this digest when done.';

/**
 * I1.2 (ADR 0097) added evidence to the context (the subject's identity, each passage's dates and the people it names,
 * the reports' kind, basis and answer) and the deciding rules: taken out again, the context must be exactly the recorded
 * one, so every passage, id, digest and count is as before. The scale world has no snapshots, so no changedAt.
 */
function asBefore(ctx: any): any {
  const { identity: _identity, ...subject } = ctx.subject;
  return {
    ...ctx,
    subject,
    passages: ctx.passages.map(({ dates: _d, people: _p, ...p }: any) => p),
    reports: ctx.reports.map(({ kind: _k, basis: _b, answer: _a, ...r }: any) => r),
    rules: RULES_BEFORE_I12,
    // I1.4 (ADR 0103, part 1): a declaration's replacement is now its drop-in term and its explanation.
    retiredDescriptions: ctx.retiredDescriptions.map((d: any) => ({
      id: d.id,
      terms: d.terms,
      replacement: d.replacementTerm || d.explanation,
      authorityPageIds: d.authorityPageIds,
      note: d.note,
    })),
  };
}

async function pagedContext(inc: Inconsistencies, key: string): Promise<any[]> {
  const pages: any[] = [];
  let offset = 0;
  for (;;) {
    const r = (await inc.context(PROJECT, key, { limit: 500, offset })) as any;
    pages.push(asBefore(r));
    if (r.nextOffset === null) return pages;
    offset = r.nextOffset;
  }
}

describe('the same answers as before, at scale', () => {
  let s: ScaleWorld;
  beforeAll(() => {
    s = scaleWorld();
  });
  afterAll(() => s.close());

  it('the queue (cold), with no stretch past a few slices', async () => {
    const q = await longestStretch(() => wholeQueue(s.inc));
    expect(q.value).toHaveLength(s.subjectCount);
    expect(hash(q.value)).toBe(RECORDED.queue);
    expect(hash(q.value.map((x) => [x.key, x.digest, x.passages]))).toBe(RECORDED.digests);
    const hero = q.value.find((x) => x.key === s.hero.key);
    expect(hero).toMatchObject({ digest: RECORDED.heroDigest, passages: RECORDED.heroPassages });
    expect(q.maxCpuMs).toBeLessThan(MAX_STRETCH_MS);
    // The world was built once for the whole queue (seven calls).
    expect(s.worlds()).toBe(1);
  });

  it('the queue again: a lookup', async () => {
    const cached = s.inc.cacheStats();
    expect(hash(await wholeQueue(s.inc))).toBe(RECORDED.queue);
    // Nothing worked out again, and the world not built again.
    expect(s.inc.cacheStats()).toEqual(cached);
    expect(s.worlds()).toBe(1);
  });

  it('the paged context, the wider scope and the retired-description findings', async () => {
    expect(hash(await pagedContext(s.inc, s.hero.key))).toBe(RECORDED.context);
    const wide: unknown[] = [];
    for (const key of ['page:cid00001', 'page:cid00002', 'name:the white mane', s.hero.key])
      wide.push(
        asBefore(
          await s.inc.context(PROJECT, key, { limit: 500, offset: 0, include: ['archived', 'pre-rewrite'] }),
        ),
      );
    expect(hash(wide)).toBe(RECORDED.include);
    const retired = await longestStretch(() => s.inc.retiredItems(PROJECT));
    // I1.2 (ADR 0097, 0b) adds each finding's match key (the decision by the passage's words): taken out, as recorded.
    // I1.4 (ADR 0103, part 1): its drop-in term and explanation, in the recorded shape.
    const recorded = retired.value!.map(
      ({
        evidence: { matchKey: _m, replacementTerm, explanation, onAuthorityPage, ...evidence },
        ...x
      }: any) => ({
        ...x,
        evidence: { ...evidence, replacement: replacementTerm || explanation, onAuthorityPage },
      }),
    );
    expect(hash(recorded)).toBe(RECORDED.retired);
    expect(retired.maxCpuMs).toBeLessThan(MAX_STRETCH_MS);
  });

  it('mark_checked takes the same digest: the subject leaves the queue', async () => {
    const who = { principalId: 'sweeper', label: 'Sweeper' };
    const ctx = (await s.inc.context(PROJECT, s.hero.key, { limit: 1, offset: 0 })) as any;
    expect(ctx.digest).toBe(RECORDED.heroDigest);
    const [m] = await s.inc.markChecked(PROJECT, who, [{ subject: s.hero.key, digest: ctx.digest }], 'r1');
    expect(m).not.toHaveProperty('dueAgain');
    expect((await wholeQueue(s.inc)).map((x) => x.key)).not.toContain(s.hero.key);
  });
});

describe('no long stretch, cold', () => {
  it('a paged context of 1,834 passages: worked out once, each page read from the cache', async () => {
    const s = scaleWorld();
    try {
      const r = await longestStretch(() => pagedContext(s.inc, s.hero.key));
      expect(r.value.map((p) => p.passages.length)).toEqual([500, 500, 500, 334]);
      expect(hash(r.value)).toBe(RECORDED.context);
      expect(r.maxCpuMs).toBeLessThan(MAX_STRETCH_MS);
      expect(s.worlds()).toBe(1);
    } finally {
      s.close();
    }
  });

  it('eight parallel contexts wait their turn (never stacked), and agree with one at a time', async () => {
    const s = scaleWorld();
    try {
      const keys = ['page:cid00000', 'page:cid00001', 'page:cid00002', 'page:cid00003'];
      const asked = [...keys, ...keys];
      const par = await longestStretch(() =>
        Promise.all(asked.map((k) => s.inc.context(PROJECT, k, { limit: 500, offset: 0 }))),
      );
      expect(par.maxCpuMs).toBeLessThan(MAX_STRETCH_MS);
      expect(s.worlds()).toBe(1);
      // The second asker of a subject got the first one's answer.
      for (let i = 0; i < keys.length; i++) expect(par.value[i + keys.length]).toEqual(par.value[i]);
      const one = scaleWorld();
      try {
        for (let i = 0; i < keys.length; i++)
          expect(hash(await one.inc.context(PROJECT, keys[i]!, { limit: 500, offset: 0 }))).toBe(
            hash(par.value[i]),
          );
      } finally {
        one.close();
      }
    } finally {
      s.close();
    }
  });

  it('the background precompute, then the queue is a lookup; a restart keeps the stored digests', async () => {
    const s = scaleWorld();
    try {
      const pre = await longestStretch(() => s.inc.precompute(PROJECT));
      expect(pre.value).toMatchObject({ subjects: s.subjectCount, computed: s.subjectCount });
      expect(pre.maxCpuMs).toBeLessThan(MAX_STRETCH_MS);
      const cached = s.inc.cacheStats();
      expect(hash(await wholeQueue(s.inc))).toBe(RECORDED.queue);
      expect(s.inc.cacheStats()).toEqual(cached);
      // A restart: a new service on the same database, nothing in memory. The stored digests answer the queue.
      const again = new Inconsistencies(s.deps);
      const q2 = await wholeQueue(again);
      expect(hash(q2)).toBe(RECORDED.queue);
      expect(again.cacheStats().results).toBe(0);
      expect(await again.precompute(PROJECT)).toMatchObject({ computed: 0 });
    } finally {
      s.close();
    }
  });
});

describe('I1.2 (ADR 0097): the legacy-date and clean-up scans on the cached world', () => {
  it('build no world of their own, hold the lock a page at a time, and stay within the same bound', async () => {
    const s = scaleWorld({ canonScans: true });
    try {
      const legacy = new LegacyDates({
        db: s.db,
        inconsistencies: s.inc,
        eraMap: () => DEFAULT_LEGACY_ERA_MAP,
        now: s.deps.now,
      });
      const cleanup = new Cleanup({
        db: s.db,
        inconsistencies: s.inc,
        legacy,
        headingPatterns: () => DEFAULT_CLEANUP_HEADING_PATTERNS,
        phrasePatterns: () => DEFAULT_CLEANUP_PHRASE_PATTERNS,
        smallEditMaxWords: () => 60,
        editsPerRunMax: () => 30,
        proposalsPerRunMax: () => 15,
        now: s.deps.now,
      });
      // The lore pages given legacy dates and design history that are current canon (scale-world.ts: every third, less
      // the Archived, Working, Legacy Canon Archive, Design References, other-continuity and narrative ones).
      const dated = s.lore.filter((_, i) => i % 3 === 0 && ![1, 2, 3, 4, 5, 6].includes(i % 50)).length;

      const before = s.worlds();
      const l = await longestStretch(() => legacy.scan(PROJECT));
      // The sweeps' generation, built once (cold) and then kept: the scan builds no world of its own.
      expect(s.worlds() - before).toBe(1);
      expect(l.value).toMatchObject({ pages: dated, dates: 4 * dated });
      expect(l.value.claims + l.value.provenance).toBe(4 * dated);
      expect(l.value.provenance).toBeGreaterThanOrEqual(dated);
      expect(l.maxCpuMs).toBeLessThan(MAX_STRETCH_MS);

      const c = await longestStretch(() => cleanup.scan(PROJECT));
      expect(s.worlds() - before).toBe(1);
      // Every current-canon page is read; the dated lore pages are those with design history: each with its section,
      // its clause, its bracket and its provenance.
      expect(c.value.pages).toBe(dated);
      expect(c.value.findings).toBeGreaterThanOrEqual(4 * dated);
      expect(
        cleanup
          .findings(PROJECT, s.lore[0])
          .map((f) => f.kind)
          .sort(),
      ).toEqual(expect.arrayContaining(['section', 'legacy_date']));
      expect(c.maxCpuMs).toBeLessThan(MAX_STRETCH_MS);

      // The lock is taken a page at a time: a sweep call made while a scan runs is answered before the scan ends.
      let scanDone = false;
      const scan = cleanup.scan(PROJECT).then((r) => {
        scanDone = true;
        return r;
      });
      await s.inc.queue(PROJECT, { limit: 5 });
      expect(scanDone).toBe(false);
      expect((await scan).findings).toBe(c.value.findings);
      expect(s.worlds() - before).toBe(1);
    } finally {
      s.close();
    }
  });
});

describe('invalidation: exactly what a change touches', () => {
  let s: ScaleWorld;
  let before: Map<string, string>;
  beforeAll(async () => {
    s = scaleWorld();
    await s.inc.precompute(PROJECT);
    before = new Map((await wholeQueue(s.inc)).map((x) => [x.key as string, x.digest as string]));
  });
  afterAll(() => s.close());

  it('a page naming the hero changes: her digest moves, a subject the page does not name keeps its own', async () => {
    const page = s.lore[7]!;
    const ctx0 = (await s.inc.context(PROJECT, s.hero.key, { limit: 2000, offset: 0 })) as any;
    expect(ctx0.passages.some((p: any) => p.page.id === page)).toBe(true);
    s.editPage(page, [
      ...s.unitsOf(page),
      {
        unit: 'text',
        text: 'Ayla Varesh rode north in the spring.',
        documentId: 'dnew',
        blockId: 'bnew',
        field: null,
        section: 'Coda',
      },
    ]);
    const pre = await s.inc.precompute(PROJECT);
    // Only the subjects the page may hold (by a name, or a given name it shares) were worked out again.
    expect(pre!.computed).toBeGreaterThan(0);
    expect(pre!.computed).toBeLessThan(s.subjectCount / 5);
    const after = new Map((await wholeQueue(s.inc)).map((x) => [x.key as string, x.digest as string]));
    expect(after.get(s.hero.key)).not.toBe(before.get(s.hero.key));
    const moved = [...after].filter(([k, d]) => before.get(k) !== d).map(([k]) => k);
    expect(moved).toContain(s.hero.key);
    expect(moved.length).toBeLessThan(10);
    const ctx = (await s.inc.context(PROJECT, s.hero.key, { limit: 2000, offset: 0 })) as any;
    expect(ctx.total).toBe(ctx0.total + 1);
    expect(ctx.digest).toBe(after.get(s.hero.key));
    // The answers equal a fresh service's (nothing stale kept).
    const fresh = new Inconsistencies(s.deps);
    s.db.prepare('DELETE FROM inconsistency_subject_digests WHERE project_id = ?').run(PROJECT);
    expect(hash(await wholeQueue(fresh))).toBe(hash([...(await wholeQueue(s.inc))]));
  });

  it('a sentence naming no one is added to a page: its subjects are looked at again, every digest stays', async () => {
    const q0 = await wholeQueue(s.inc);
    const page = s.lore[30]!;
    s.editPage(page, [
      ...s.unitsOf(page),
      { unit: 'text', text: 'Tide gates.', documentId: 'dt', blockId: 'bt', field: null, section: 'Coda' },
    ]);
    const worlds = s.worlds();
    expect(hash(await wholeQueue(s.inc))).toBe(hash(q0));
    // The world was built again (its stamp moved), the subjects' passages mostly were not.
    expect(s.worlds()).toBe(worlds + 1);
  });

  it('a declaration changes: the subjects are made again, and a new subject comes and goes', async () => {
    const keys = async () => (await wholeQueue(s.inc)).map((x) => x.key as string);
    expect(await keys()).not.toContain('name:the salt road');
    const worlds = s.worlds();
    const d = s.inc.store.addDeclaration(
      PROJECT,
      {
        subject: 'The Salt Road',
        identityPageId: null,
        authorityPageIds: [s.lore[20]!],
        terms: ['salt'],
        replacementTerm: 'brine',
        aliases: [],
      },
      'owner',
    );
    expect(await keys()).toContain('name:the salt road');
    expect(s.worlds()).toBe(worlds + 1);
    const ctx = (await s.inc.context(PROJECT, 'name:the salt road', { limit: 5, offset: 0 })) as any;
    expect(ctx.total).toBeGreaterThan(0);
    s.inc.store.deleteDeclaration(PROJECT, d.id);
    expect(await keys()).not.toContain('name:the salt road');
    // The stored digest of the subject that went is removed by the next precompute.
    await s.inc.precompute(PROJECT);
    expect(s.inc.store.digests(PROJECT).has('name:the salt road')).toBe(false);
  });
});

describe('the cache’s bound (INCONSISTENCY_CACHE_MAX_PASSAGES)', () => {
  it('holds to it, and keeps nothing at 0, with the same answers', async () => {
    const s = scaleWorld();
    try {
      let max = 2_000;
      const inc = new Inconsistencies({ ...s.deps, cacheMaxPassages: () => max });
      const r = await pagedContext(inc, s.hero.key);
      expect(hash(r)).toBe(RECORDED.context);
      expect(inc.cacheStats().passages).toBeLessThanOrEqual(2_000);
      max = 0;
      const none = new Inconsistencies({ ...s.deps, cacheMaxPassages: () => max });
      expect(hash(await pagedContext(none, s.hero.key))).toBe(RECORDED.context);
      expect(none.cacheStats()).toMatchObject({ results: 0, passages: 0 });
    } finally {
      s.close();
    }
  });
});
