/**
 * FB-150: a type makes a finished page due only for an ordinary edit that the page's recorded version does not
 * include (src/wiki/enrichment-due.ts, `computePages`). An inferred record (`ENRICHMENT_INFERRED`) carries the type's
 * versions at the time it was inferred but the `application_seq` of the old work, so comparing by sequence let a
 * mechanical pass (the reverse labels of FB-135, or a pass adding a real field) bring back an older edit the record
 * already covers. The comparison is by version: the edit cited must be later than the recorded version.
 */
import { describe, expect, it } from 'vitest';
import { WikiService } from '../../src/wiki/service.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { IMPORT_TYPES, type TypeDefinition } from '../../src/wiki/types.js';
import { INVERSE_LABELS, runUpgrades, type Upgrade } from '../../src/wiki/upgrades.js';
import { Enrichment } from '../../src/wiki/enrichment.js';
import { dueIndex } from '../../src/wiki/enrichment-due.js';
import { AGENT } from './w5a-tools.js';
import { ARKONA_CALENDAR } from './helpers.js';

const W = 'arkona';
const OWNER = { author: 'owner' };

/** The import's types as a wiki made before FB-135 holds them: no reverse labels. */
const bare = (): Record<string, TypeDefinition> =>
  Object.fromEntries(
    Object.entries(IMPORT_TYPES).map(([k, def]) => [
      k,
      { ...def, fields: def.fields.map(({ inverse: _i, ...f }) => f) },
    ]),
  );

function open() {
  let t = Date.UTC(2026, 11, 23);
  const svc = WikiService.open(':memory:', {
    now: () => (t += 1000),
    random: seededRandom(150),
    liveChecks: false,
  });
  svc.createWiki(W, 'Arkona', ARKONA_CALENDAR);
  for (const [key, def] of Object.entries(bare())) svc.defineType(W, key, def, { approved: true });
  const r = svc.edit(W, OWNER, [
    { op: 'create_entity', ref: '$a', type: 'place', name: 'Arch' },
    { op: 'create_entity', ref: '$b', type: 'place', name: 'Bay' },
  ]);
  const pages = [r.refs.$a!, r.refs.$b!];
  const q = new Enrichment(svc, W, AGENT.author, 'grant_1');
  const reasons = async () => {
    await dueIndex(svc).drain();
    return pages.map((p) => q.detail(p).reasons);
  };
  /** An inferred record, as `ENRICHMENT_INFERRED` writes one: the type's current versions, the old work's sequence. */
  const infer = (page: string, revision: string) =>
    svc.db
      .prepare(
        `INSERT INTO enrichments(entity_id,application_seq,type_key,checklist_version,fields_version,
         author,recorded_at,workstream_id,outcome,note,revisions,inferred,inference)
         SELECT e.id,?,e.type_key,v.checklist_version,v.fields_version,'mcp',0,NULL,'enriched',
           'Inferred from Places',?,1,'enriched'
         FROM entities e JOIN enrichment_types v ON v.wiki_id=e.wiki_id AND v.type_key=e.type_key
         WHERE e.uid=?`,
      )
      .run(svc.revisionOf(W, revision).application_seq, JSON.stringify([revision]), page);
  /** The due state as rebuilt at start-up, with its log line. */
  const rebuilt = async () => {
    const lines: { o: Record<string, unknown>; m: string }[] = [];
    await dueIndex(svc).rebuild({
      info: (o, m) => lines.push({ o: o as Record<string, unknown>, m }),
      warn: () => {},
    });
    return {
      reasons: pages.map((p) => q.detail(p).reasons),
      log: lines.find((l) => l.m.includes('rebuilt'))!.o,
    };
  };
  return { svc, pages, q, reasons, infer, rebuilt, created: r.revision };
}

/** A start-up pass that adds a real field, signed by the bridge (as `image-artists-from-titles` did to images). */
const addsField = (key: string): Upgrade => ({
  name: `fb-150-adds-${key}`,
  words: `adds the field ${key} to places`,
  run(svc) {
    svc.edit(W, { author: `bridge (fb-150-adds-${key})`, summary: `Adds ${key}` }, [
      { op: 'add_field', type: 'place', field: { key, label: key, value: 'text', about: `The ${key}.` } },
    ]);
    return { fields: 1 };
  },
});
const port = { key: 'port', label: 'Port', value: 'text' as const, about: 'A port where ships can dock.' };
const CHECKLIST = '- Its harbours and roads.';

describe('FB-150 a type makes a page due only for an edit its recorded version does not include', () => {
  it('FB-150 a start-up pass doesn’t make an inferred record due for an edit it already covers (fields)', async () => {
    const w = open();
    w.svc.edit(W, OWNER, [{ op: 'add_field', type: 'place', field: port }]);
    for (const p of w.pages) w.infer(p, w.created);
    expect(await w.reasons()).toEqual([[], []]);

    runUpgrades(w.svc, [INVERSE_LABELS]);
    expect(await w.reasons()).toEqual([[], []]);
  });

  it('FB-150 a start-up pass doesn’t make an inferred record due for an edit it already covers (checklist)', async () => {
    const w = open();
    w.svc.edit(W, OWNER, [{ op: 'change_type', type: 'place', checklist: CHECKLIST }]);
    for (const p of w.pages) w.infer(p, w.created);
    expect(await w.reasons()).toEqual([[], []]);

    runUpgrades(w.svc, [INVERSE_LABELS]);
    expect(await w.reasons()).toEqual([[], []]);
  });

  it('FB-150 the same when the pass adds a real field', async () => {
    const w = open();
    w.svc.edit(W, OWNER, [{ op: 'add_field', type: 'place', field: port }]);
    w.svc.edit(W, OWNER, [{ op: 'change_type', type: 'place', checklist: CHECKLIST }]);
    for (const p of w.pages) w.infer(p, w.created);
    expect(await w.reasons()).toEqual([[], []]);

    runUpgrades(w.svc, [addsField('harbour')]);
    expect(await w.reasons()).toEqual([[], []]);
    runUpgrades(w.svc, [INVERSE_LABELS]);
    expect(await w.reasons()).toEqual([[], []]);
  });

  it('FB-150 an ordinary edit after the recorded version still makes it due', async () => {
    const w = open();
    // Arch's record is inferred after an owner's edit it covers; Bay's is handed out and recorded.
    w.svc.edit(W, OWNER, [{ op: 'change_type', type: 'place', checklist: CHECKLIST }]);
    w.infer(w.pages[0]!, w.created);
    await dueIndex(w.svc).drain();
    for (const h of w.q.next({ type: 'place', limit: 20 }).entities)
      await w.q.record({ handout: h.handout, outcome: 'enriched' });
    expect(await w.reasons()).toEqual([[], []]);

    // A mechanical edit before it: nothing due.
    runUpgrades(w.svc, [addsField('harbour')]);
    expect(await w.reasons()).toEqual([[], []]);
    // The owner's edit, after both records' versions: both due, citing it (FB-145: a new field, asked to).
    const edit = w.svc.edit(W, OWNER, [{ op: 'add_field', type: 'place', field: port, enrichAgain: true }]);
    const due = [{ kind: 'checklist', revision: edit.revision }];
    expect(await w.reasons()).toEqual([due, due]);
    // A mechanical edit after it: still due, still citing the owner's edit.
    runUpgrades(w.svc, [INVERSE_LABELS]);
    expect(await w.reasons()).toEqual([due, due]);
    // The same for a checklist edit after a later record.
    for (const h of w.q.next({ type: 'place', limit: 20 }).entities)
      await w.q.record({ handout: h.handout, outcome: 'enriched' });
    expect(await w.reasons()).toEqual([[], []]);
    const words = w.svc.edit(W, OWNER, [
      { op: 'change_type', type: 'place', checklist: `${CHECKLIST}\n- Its tides.` },
    ]);
    const again = [{ kind: 'checklist', revision: words.revision }];
    expect(await w.reasons()).toEqual([again, again]);
    runUpgrades(w.svc, [addsField('anchorage')]);
    expect(await w.reasons()).toEqual([again, again]);
  });

  it('FB-150 a page retyped by a pass is compared by sequence, as before', async () => {
    const w = open();
    // The old type has several approved versions, so its recorded versions are higher than the new type's.
    w.svc.edit(W, OWNER, [{ op: 'change_type', type: 'place', checklist: CHECKLIST }]);
    w.svc.edit(W, OWNER, [{ op: 'add_field', type: 'place', field: port }]);
    w.svc.edit(W, OWNER, [{ op: 'change_type', type: 'place', checklist: `${CHECKLIST}\n- Its tides.` }]);
    w.svc.edit(W, OWNER, [
      { op: 'change_type', type: 'place', checklist: `${CHECKLIST}\n- Its tides.\n- Its lights.` },
    ]);
    await dueIndex(w.svc).drain();
    for (const h of w.q.next({ type: 'place', limit: 20 }).entities)
      await w.q.record({ handout: h.handout, outcome: 'enriched' });
    expect(await w.reasons()).toEqual([[], []]);

    // The owner's ordinary edit to the new type's fields, after the record (FB-145: asked to make pages due).
    const edit = w.svc.edit(W, OWNER, [
      {
        op: 'add_field',
        type: 'polity',
        field: { key: 'seat', label: 'Seat', value: 'text', about: 'Where the polity is ruled from.' },
        enrichAgain: true,
      },
    ]);
    const versions = (type: string) =>
      w.svc.db
        .prepare<[string], { checklist: number; fields: number }>(
          'SELECT checklist_version checklist,fields_version fields FROM enrichment_types WHERE type_key=?',
        )
        .get(type)!;
    const old = versions('place');
    const now = versions('polity');
    expect(Math.max(now.checklist, now.fields)).toBeLessThan(Math.max(old.checklist, old.fields));

    // A pass retypes Arch: no ordinary retype, so the type edit after its record is what makes it due.
    w.svc.edit(W, { author: 'bridge (fb-150-retype)' }, [
      { op: 'retype', entity: w.pages[0]!, type: 'polity' },
    ]);
    const due = [[{ kind: 'checklist', revision: edit.revision }], []];
    expect(await w.reasons()).toEqual(due);
    expect((await w.rebuilt()).reasons).toEqual(due);
  });

  it('FB-150 a rebuild gives the same answer as the live update', async () => {
    const w = open();
    w.svc.edit(W, OWNER, [{ op: 'add_field', type: 'place', field: port }]);
    for (const p of w.pages) w.infer(p, w.created);
    runUpgrades(w.svc, [INVERSE_LABELS]);
    const live = await w.reasons();
    expect(live).toEqual([[], []]);
    expect((await w.rebuilt()).reasons).toEqual(live);

    // The due rows a build before FB-150 left: the rebuild at the next start puts them right, and says so.
    w.svc.db
      .prepare(`UPDATE enrichment_due SET state='due',reasons=?,mask=8,priority=3`)
      .run(JSON.stringify([{ kind: 'checklist', revision: 'r_old' }]));
    const { reasons, log } = await w.rebuilt();
    expect(reasons).toEqual(live);
    expect(log).toMatchObject({ noLongerDue: 2 });

    // And for a page that is due, the rebuild cites the same edit the live update did.
    const edit = w.svc.edit(W, OWNER, [{ op: 'change_type', type: 'place', checklist: CHECKLIST }]);
    const now = await w.reasons();
    expect(now).toEqual(w.pages.map(() => [{ kind: 'checklist', revision: edit.revision }]));
    expect((await w.rebuilt()).reasons).toEqual(now);
  });
});
