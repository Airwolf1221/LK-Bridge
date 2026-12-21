/**
 * Performance review of December 2026 (docs/reviews/2026-12-performance-audit.md), "store it, don't
 * re-derive it": the identity vocabulary cached behind its inputs' stamp (finding 1), the sweep
 * ranking maintained on write (finding 3), the timeline scale keyed on the maintained maximum
 * dated position (finding 5), tile syncs only for map or image changes (finding 7), the render
 * cache's bound as a setting (finding 8) and the statement cache's bound and generated-SQL bypass
 * (finding 9). Finding 4's journal tests live in side-effects.test.ts.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { vocabulary } from '../../src/wiki/checks/live.js';
import { renderCacheStats, renderDocument } from '../../src/wiki/render.js';
import { createWikiRuntime, tilesMayConcern } from '../../src/wiki/runtime.js';
import { statementCacheSize } from '../../src/wiki/store.js';
import { LAST_APPLICATION, Sweeps, SWEEP_HOLD_MS } from '../../src/wiki/sweep.js';
import { timelineScale } from '../../src/wiki/timeline.js';
import { blocksToMarkdown } from '../../src/wiki/markdown.js';
import { freshWiki, importTypedWiki, WIKI, yearOf } from './helpers.js';
import { mapWorld } from './maps/map-world.js';

const owner = { author: 'owner' };

describe('finding 1: the identity vocabulary is cached behind its inputs', () => {
  it('rebuilds only when a fact or entity it reads changes', () => {
    const svc = importTypedWiki();
    const wikiId = svc.wiki(WIKI).id;
    const { refs } = svc.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$e', type: 'character', name: 'Magda', firstLife: '$life' },
      { op: 'set_fact', ref: '$c', subject: '$life', property: 'culture', value: { text: 'Menkheti' } },
    ]);
    const first = vocabulary(svc.store, wikiId);
    expect(first.phrases.get('menkheti')).toEqual([{ property: 'culture', value: 'Menkheti' }]);
    expect(vocabulary(svc.store, wikiId)).toBe(first);

    // Writes the vocabulary does not read leave it alone: another property's fact, and prose.
    svc.edit(WIKI, owner, [
      { op: 'set_fact', ref: '$t', subject: refs.$life!, property: 'title', value: { text: 'Sultana' } },
      { op: 'create_document', ref: '$d', entity: refs.$e!, name: 'Biography' },
      {
        op: 'insert_block',
        document: '$d',
        content: { type: 'paragraph', content: [{ type: 'text', text: 'Magda ruled.' }] },
      },
    ]);
    expect(vocabulary(svc.store, wikiId)).toBe(first);

    // An identity fact's change rebuilds it, with the new value.
    svc.edit(WIKI, owner, [{ op: 'set_fact', fact: refs.$c!, value: { text: 'Ashari' } }]);
    const second = vocabulary(svc.store, wikiId);
    expect(second).not.toBe(first);
    expect(second.phrases.get('ashari')).toEqual([{ property: 'culture', value: 'Ashari' }]);
    expect(second.phrases.get('menkheti')).toBeUndefined();

    // An alias fact (the name dictionary's input) rebuilds it too.
    svc.edit(WIKI, owner, [
      { op: 'set_fact', ref: '$a', subject: refs.$life!, property: 'alias', value: { text: 'The Fox' } },
    ]);
    expect(vocabulary(svc.store, wikiId)).not.toBe(second);
  });
});

describe('finding 3: the sweep queue reads the maintained ranking', () => {
  /** The queue as it stood before the ranking was stored: the reference the stored form must match. */
  function referenceQueue(svc: ReturnType<typeof freshWiki>, runId: number, limit: number) {
    const since = svc.store.now() - SWEEP_HOLD_MS;
    return svc.db
      .prepare<[number, number, number, number, number], { id: number; uid: string; last_seq: number }>(
        `WITH cand AS MATERIALIZED (
           SELECT e.id, r.reviewed_at, v.application_seq AS reviewed_seq,
                  CASE WHEN r.id IS NULL THEN 0
                       ELSE ${LAST_APPLICATION} > COALESCE(v.application_seq, 0) END AS changed
             FROM entities e
             LEFT JOIN sweep_reviews r ON r.id = (
               SELECT s.id FROM sweep_reviews s WHERE s.entity_id = e.id
                ORDER BY s.reviewed_at DESC, s.id DESC LIMIT 1)
             LEFT JOIN revisions v ON v.id = r.revision_id
            WHERE e.wiki_id = ? AND e.deleted = 0 AND e.person_id IS NULL
              AND e.type_key <> 'image'
              AND NOT EXISTS (SELECT 1 FROM sweep_handed h WHERE h.run_id = ? AND h.entity_id = e.id)
              AND NOT EXISTS (
                SELECT 1 FROM sweep_handed h JOIN sweep_runs o ON o.id = h.run_id
                 WHERE h.entity_id = e.id AND o.wiki_id = e.wiki_id AND o.id <> ? AND o.finished_at IS NULL
                   AND COALESCE(o.active_at, o.started_at) >= ?
                   AND NOT EXISTS (SELECT 1 FROM sweep_reviews r WHERE r.run_id = o.id AND r.entity_id = e.id))
            ORDER BY changed DESC, r.reviewed_at, e.id LIMIT ?)
         SELECT e.id, e.uid, ${LAST_APPLICATION} AS last_seq
           FROM cand c JOIN entities e ON e.id = c.id
          ORDER BY c.changed DESC, c.reviewed_at, e.id`,
      )
      .all(svc.wiki(WIKI).id, runId, runId, since, limit);
  }

  it('hands out exactly what the old query would, before and after reviews and edits', () => {
    const svc = freshWiki();
    const sweeps = new Sweeps(svc, WIKI, 'test');
    const made = svc.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$a', type: 'character', name: 'Ana', firstLife: '$alife' },
      { op: 'create_entity', ref: '$b', type: 'character', name: 'Bora', firstLife: '$blife' },
      { op: 'create_entity', ref: '$c', type: 'character', name: 'Cato', firstLife: '$clife' },
      { op: 'create_entity', ref: '$e', type: 'character', name: 'Elif', firstLife: '$life' },
      { op: 'set_fact', ref: '$bt', subject: '$blife', property: 'title', value: { text: 'Captain' } },
    ]);
    const run = sweeps.start(50);
    const runId = svc.db
      .prepare<[string], { id: number }>('SELECT id FROM sweep_runs WHERE uid = ?')
      .get(run.uid)!.id;

    const compare = (limit: number) => {
      const expected = referenceQueue(svc, runId, limit);
      const got = sweeps.next({ run: run.uid, limit, cap: 50 });
      expect(got.entities.map((e) => e.entity)).toEqual(expected.map((r) => r.uid));
      for (const [i, e] of got.entities.entries()) {
        const seq = expected[i]!.last_seq;
        const rev = seq
          ? svc.db
              .prepare<[number], { uid: string }>('SELECT uid FROM revisions WHERE application_seq = ?')
              .get(seq)?.uid
          : null;
        expect(e.revision).toBe(rev ?? null);
      }
      return got;
    };

    // First handout: nobody reviewed; everybody in id order.
    const first = compare(10);
    expect(first.entities.map((e) => e.entity)).toEqual([
      made.refs.$a,
      made.refs.$b,
      made.refs.$c,
      made.refs.$e,
    ]);

    // Review everybody; then change Ana (a fact of hers) and Elif's life (a fact of the life,
    // which counts for the person). A fresh run must then hand the two changed pages out first,
    // in the order they were reviewed, and Elif's change must show through her life.
    for (const e of [made.refs.$a, made.refs.$b, made.refs.$c, made.refs.$e])
      sweeps.record({ run: run.uid, entity: e!, outcome: 'clean' });
    svc.edit(WIKI, owner, [
      {
        op: 'set_fact',
        ref: '$at',
        subject: made.refs.$alife!,
        property: 'title',
        value: { text: 'Sultana' },
      },
      { op: 'set_fact', ref: '$lt', subject: made.refs.$life!, property: 'title', value: { text: 'Scout' } },
    ]);
    const run2 = sweeps.start(50);
    const run2Id = svc.db
      .prepare<[string], { id: number }>('SELECT id FROM sweep_runs WHERE uid = ?')
      .get(run2.uid)!.id;
    const expected = referenceQueue(svc, run2Id, 10);
    const second = sweeps.next({ run: run2.uid, limit: 10, cap: 50 });
    expect(second.entities.map((e) => e.entity)).toEqual(expected.map((r) => r.uid));
    expect(second.entities.map((e) => e.entity)).toEqual([
      made.refs.$a,
      made.refs.$e,
      made.refs.$b,
      made.refs.$c,
    ]);
    const elif = second.entities.find((e) => e.entity === made.refs.$e)!;
    expect(elif.why).toContain('changed since its last review');
  });
});

describe('finding 5: the timeline scale is keyed on the maintained maximum', () => {
  it('survives unrelated revisions and advances when a later date lands', () => {
    const svc = freshWiki();
    const ana = svc.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$a', type: 'character', name: 'Ana', firstLife: '$alife' },
      { op: 'set_fact', ref: '$born', subject: '$alife', property: 'born', value: { date: yearOf(900) } },
    ]);
    const first = timelineScale(svc, WIKI);
    expect(timelineScale(svc, WIKI)).toBe(first);
    // A revision that dates nothing new no longer busts the cache.
    svc.edit(WIKI, owner, [
      { op: 'set_fact', ref: '$t', subject: ana.refs.$alife!, property: 'title', value: { text: 'Sultana' } },
    ]);
    expect(timelineScale(svc, WIKI)).toBe(first);
    // A later dated fact moves the end to cover it.
    svc.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$b', type: 'character', name: 'Bora', firstLife: '$blife' },
      { op: 'set_fact', ref: '$born2', subject: '$blife', property: 'born', value: { date: yearOf(950) } },
    ]);
    const later = timelineScale(svc, WIKI);
    expect(later).not.toBe(first);
    expect(later.info.end).toBeGreaterThan(first.info.end);
    // The stored maximum is the facts' own maximum.
    const stored = svc.db
      .prepare<[number], { max_pos: number }>('SELECT max_pos FROM timeline_maxima WHERE wiki_id = ?')
      .get(svc.wiki(WIKI).id)!.max_pos;
    const truth = svc.db
      .prepare<[number, number, number], { hi: number | null }>(
        `SELECT MAX(x) AS hi FROM (
           SELECT MAX(value_hi) AS x FROM facts WHERE wiki_id = ? AND deleted = 0 AND value_hi < 9007199254740991
           UNION ALL SELECT MAX(end_hi) FROM facts WHERE wiki_id = ? AND deleted = 0 AND end_hi < 9007199254740991
           UNION ALL SELECT MAX(start_hi) FROM facts WHERE wiki_id = ? AND deleted = 0 AND start_hi < 9007199254740991)`,
      )
      .get(svc.wiki(WIKI).id, svc.wiki(WIKI).id, svc.wiki(WIKI).id)!.hi;
    expect(stored).toBe(truth);
  });
});

describe('finding 7: tile syncs follow the change’s scope', () => {
  it('decides by scope, syncing when there is none', () => {
    expect(tilesMayConcern(undefined)).toBe(true);
    expect(tilesMayConcern({})).toBe(false);
    expect(tilesMayConcern({ pages: ['e_x'], entities: ['e_x'] })).toBe(false);
    expect(tilesMayConcern({ maps: ['e_x'] })).toBe(true);
    expect(tilesMayConcern({ images: 'many' })).toBe(true);
    expect(tilesMayConcern({ features: [['a', 'b']] })).toBe(true);
  });

  it('does not sync on a prose edit, and syncs on an image change', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lkb-perf-tiles-'));
    const { svc } = mapWorld({ dir });
    const runtime = createWikiRuntime({
      imageDir: dir,
      mode: 'primary',
      log: { info: () => {}, warn: () => {} },
    });
    runtime.attach(svc);
    const tiles = runtime.tiles!;
    let syncs = 0;
    const original = tiles.sync.bind(tiles);
    tiles.sync = () => {
      syncs++;
      return original();
    };
    const flush = () => new Promise((r) => setTimeout(r, 10));
    await flush();
    syncs = 0;

    // A prose edit to an ordinary page: no map or image in its scope.
    const doc = svc.db
      .prepare<[], { uid: string }>(
        `SELECT d.uid FROM documents d JOIN entities e ON e.id = d.entity_id
          WHERE d.deleted = 0 AND e.type_key NOT IN ('map', 'image') ORDER BY d.id LIMIT 1`,
      )
      .get()!.uid;
    const whole = svc.document(doc);
    const md = blocksToMarkdown(whole.blocks, svc.markdownContext());
    svc.edit(
      WIKI,
      { author: 'test' },
      svc.planMarkdown(WIKI, { document: doc, markdown: `${md}\n\nOne more sentence about the place.` }).ops,
    );
    await flush();
    expect(syncs).toBe(0);

    // Renaming an image entity touches an image: the tiles sync.
    const image = svc.db
      .prepare<[], { uid: string }>(
        'SELECT e.uid FROM entities e JOIN images i ON i.entity_id = e.id WHERE e.deleted = 0 ORDER BY e.id LIMIT 1',
      )
      .get()!.uid;
    svc.edit(WIKI, { author: 'test' }, [{ op: 'rename_entity', entity: image, name: 'A renamed image' }]);
    await flush();
    expect(syncs).toBe(1);
    await runtime.close();
    svc.close();
  });
});

describe('finding 8: the render cache keeps to its setting', () => {
  it('trims to the bound the store is given', () => {
    const svc = freshWiki();
    const { refs } = svc.edit(WIKI, owner, [
      { op: 'create_entity', ref: '$p', type: 'place', name: 'Salahad Desert' },
      { op: 'create_document', ref: '$d1', entity: '$p', name: 'One' },
      { op: 'create_document', ref: '$d2', entity: '$p', name: 'Two' },
      { op: 'create_document', ref: '$d3', entity: '$p', name: 'Three' },
      ...[1, 2, 3].map((i) => ({
        op: 'insert_block' as const,
        document: `$d${i}`,
        content: {
          type: 'paragraph' as const,
          content: [{ type: 'text' as const, text: `A long account of the desert, part ${i}. `.repeat(10) }],
        },
      })),
    ]);
    svc.store.renderCacheChars = () => 1_200;
    for (const d of [refs.$d1!, refs.$d2!, refs.$d3!]) renderDocument(svc, WIKI, d);
    const stats = renderCacheStats(svc);
    expect(stats.chars).toBeLessThanOrEqual(1_200);
    expect(stats.size).toBeLessThan(3);
    svc.close();
  });
});

describe('finding 9: the statement cache is bounded and skips generated SQL', () => {
  it('does not cache IN lists whose length follows the input', () => {
    const svc = freshWiki();
    const before = statementCacheSize(svc.db);
    for (let n = 4; n <= 40; n++) {
      const marks = Array.from({ length: n }, () => '?').join(',');
      svc.db
        .prepare<number[], { id: number }>(`SELECT id FROM entities WHERE id IN (${marks})`)
        .all(...Array.from({ length: n }, (_, i) => i));
    }
    expect(statementCacheSize(svc.db)).toBe(before);
    // A fixed query is still prepared once and shared.
    svc.db.prepare('SELECT id FROM entities WHERE uid = ?').get('nobody');
    const once = statementCacheSize(svc.db);
    svc.db.prepare('SELECT id FROM entities WHERE uid = ?').get('nobody');
    expect(statementCacheSize(svc.db)).toBe(once);
    svc.close();
  });
});
