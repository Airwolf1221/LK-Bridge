/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool JSON */
/**
 * FB-145 (ADR 0160, amendment of 24 December 2026): a type change makes the type's finished pages due again only when
 * the checklist's own words change, or when whoever makes it asks for that (`wiki_type` `enrichAgain`, the Types page's
 * tick box). A new field, new values, a reworded label or line for agents, a new stage make nothing due by themselves;
 * the next handout of a page that is due for another reason still names what is new. The choice is kept with the change
 * in the journal (`type_changes.enrich_again`), so a rebuilt due index gives the same answer, and a change already in the
 * journal before FB-145 keeps the meaning it had. `wiki_type` says which happened.
 */
import { describe, expect, it } from 'vitest';
import { dueIndex } from '../../src/wiki/enrichment-due.js';
import { typeChangeDueWords } from '../../src/wiki/enrichment-changes.js';
import { Enrichment } from '../../src/wiki/enrichment.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { WikiService } from '../../src/wiki/service.js';
import { IMPORT_TYPES } from '../../src/wiki/types.js';
import { ARKONA_CALENDAR, WIKI as W } from './helpers.js';
import { AGENT, OWNER, call, toolsOf } from './w5a-tools.js';

const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const field = (key: string) => ({ key, label: key, value: 'text' as const, about: `The ${key}.` });
const ASKED = 'Please add a port field to places.';

function open() {
  let t = Date.UTC(2026, 11, 24);
  const svc = WikiService.open(':memory:', {
    now: () => (t += 1000),
    random: seededRandom(145),
    liveChecks: false,
  });
  svc.createWiki(W, 'Arkona', ARKONA_CALENDAR);
  for (const [key, def] of Object.entries(IMPORT_TYPES)) svc.defineType(W, key, def, { approved: true });
  const r = svc.edit(W, OWNER, [
    { op: 'create_entity', ref: '$a', type: 'place', name: 'Arch' },
    { op: 'create_entity', ref: '$b', type: 'place', name: 'Bay' },
    { op: 'create_entity', ref: '$c', type: 'place', name: 'Cape' },
    { op: 'create_document', ref: '$d', entity: '$a', name: 'Notes' },
    { op: 'insert_block', ref: '$p', document: '$d', content: paragraph('The arch stands over the sea.') },
  ]);
  const pages = [r.refs.$a!, r.refs.$b!, r.refs.$c!];
  const q = new Enrichment(svc, W, AGENT.author, 'grant_1');
  const tools = toolsOf(svc);
  const reasons = async () => {
    await dueIndex(svc).drain();
    return pages.map((p) => q.detail(p).reasons);
  };
  const finish = async () => {
    await dueIndex(svc).drain();
    for (const h of q.next({ type: 'place', limit: 20 }).entities)
      await q.record({ handout: h.handout, outcome: 'enriched' });
    expect(await reasons()).toEqual([[], [], []]);
  };
  /** The due state as rebuilt at start-up. */
  const rebuilt = async () => {
    await dueIndex(svc).rebuild({ info: () => {}, warn: () => {} });
    return pages.map((p) => q.detail(p).reasons);
  };
  const wikiType = (args: Record<string, unknown>) =>
    call(tools, 'wiki_type', { ownerWords: ASKED, ...args });
  const words = (revision: string) => typeChangeDueWords(svc, svc.revisionOf(W, revision).id);
  return { svc, q, pages, block: r.refs.$p!, reasons, finish, rebuilt, wikiType, words };
}

const due = (revision: string) => [{ kind: 'checklist', revision }];

describe('FB-145 a type change makes finished pages due only when it asks to, or the checklist’s words change', () => {
  it('FB-145 a new field does not make enriched pages due unless asked', async () => {
    const w = open();
    await w.finish();

    // By an agent, on the owner's ask: nothing due, and the answer says so.
    const quiet = await w.wikiType({ change: { op: 'add_field', type: 'place', field: field('port') } });
    expect(quiet.isError).toBe(false);
    expect((quiet.body as { enrichment: string }).enrichment).toBe('No pages were made due.');
    expect(await w.reasons()).toEqual([[], [], []]);
    // By the owner: the same.
    const owners = w.svc.edit(W, OWNER, [{ op: 'add_field', type: 'place', field: field('harbour') }]);
    expect(w.words(owners.revision)).toBe('No pages were made due.');
    expect(await w.reasons()).toEqual([[], [], []]);

    // Asked for by the owner: every finished place is due, citing the change.
    const asked = w.svc.edit(W, OWNER, [
      { op: 'add_field', type: 'place', field: field('anchorage'), enrichAgain: true },
    ]);
    expect(w.words(asked.revision)).toBe('3 places are due again.');
    expect(await w.reasons()).toEqual(w.pages.map(() => due(asked.revision)));

    // Asked for by an agent, on the owner's ask: the same, and the answer says how many.
    await w.finish();
    const again = await w.wikiType({
      change: { op: 'add_field', type: 'place', field: field('lighthouse') },
      enrichAgain: true,
    });
    expect(again.isError).toBe(false);
    const revision = (again.body as { revision: string; enrichment: string }).revision;
    expect((again.body as { enrichment: string }).enrichment).toBe('3 places are due again.');
    expect(await w.reasons()).toEqual(w.pages.map(() => due(revision)));
    // Kept with the change in the journal, and said on Review.
    expect(
      w.svc.db
        .prepare<[number], { again: number }>(
          'SELECT enrich_again again FROM type_changes WHERE revision_id=?',
        )
        .all(w.svc.revisionOf(W, revision).id),
    ).toEqual([{ again: 1 }]);
    expect(w.svc.revisionOf(W, revision).summary).toMatch(/every place to be enriched again/);
  });

  it('FB-145 enrichAgain is refused for a new type, which has no pages', async () => {
    const w = open();
    const r = await w.wikiType({
      change: { op: 'add_type', key: 'harbour', label: 'Harbour', about: 'A sheltered anchorage.' },
      enrichAgain: true,
    });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/a new type has none/);
  });

  it('FB-145 a reworded label or line for agents makes nothing due', async () => {
    const w = open();
    w.svc.edit(W, OWNER, [
      {
        op: 'add_field',
        type: 'place',
        field: {
          key: 'terrain',
          label: 'Terrain',
          value: 'vocabulary',
          values: ['coast', 'hill'],
          about: 'Its land.',
        },
      },
      {
        op: 'add_field',
        type: 'place',
        field: {
          key: 'warden',
          label: 'Warden',
          value: 'entity',
          types: ['character'],
          about: 'Who keeps it.',
        },
      },
    ]);
    await w.finish();
    const quiet = [
      { op: 'change_field', type: 'place', field: 'contained_in', label: 'Lies within' },
      { op: 'change_field', type: 'place', field: 'contained_in', about: 'The larger place it lies within.' },
      { op: 'change_field', type: 'place', field: 'contained_in', inverse: 'Places inside it' },
      { op: 'change_field', type: 'place', field: 'terrain', label: 'Lie of the land' },
      { op: 'change_field', type: 'place', field: 'terrain', addValues: ['marsh'] },
      { op: 'change_field', type: 'place', field: 'terrain', order: ['marsh', 'hill', 'coast'] },
      { op: 'change_field', type: 'place', field: 'terrain', colours: { marsh: '#3d7a8a' } },
      { op: 'change_field', type: 'place', field: 'terrain', single: true },
      { op: 'change_field', type: 'place', field: 'terrain', lifelong: true },
      { op: 'change_field', type: 'place', field: 'warden', addTypes: ['polity'] },
      { op: 'change_type', type: 'place', label: 'Location' },
      { op: 'change_type', type: 'place', about: 'A named place in the world.' },
      { op: 'change_type', type: 'place', addLifecycle: ['founded', 'abandoned'] },
    ];
    for (const op of quiet) {
      const r = w.svc.edit(W, OWNER, [op]);
      expect(w.words(r.revision), JSON.stringify(op)).toBe('No pages were made due.');
      expect(await w.reasons(), JSON.stringify(op)).toEqual([[], [], []]);
    }
    expect(await w.rebuilt()).toEqual([[], [], []]);

    // The checklist's own words still make every finished page due, as before.
    const words = w.svc.edit(W, OWNER, [
      { op: 'change_type', type: 'place', checklist: '- Its harbours and roads.' },
    ]);
    expect(w.words(words.revision)).toBe('3 locations are due again.');
    expect(await w.reasons()).toEqual(w.pages.map(() => due(words.revision)));
  });

  it('FB-145 a quiet new field is still named on the next handout', async () => {
    const w = open();
    await w.finish();
    w.svc.edit(W, OWNER, [{ op: 'add_field', type: 'place', field: field('port') }]);
    expect(await w.reasons()).toEqual([[], [], []]);
    // The page comes due for another reason: the owner rewrites its prose.
    const prose = w.svc.edit(W, OWNER, [
      { op: 'edit_block', block: w.block, content: paragraph('The arch fell into the sea.') },
    ]);
    expect((await w.reasons())[0]).toEqual([
      { kind: 'own', revision: prose.revision, revisions: [prose.revision] },
    ]);
    await dueIndex(w.svc).drain();
    const [page] = w.q.next({ type: 'place' }).entities;
    expect(page).toMatchObject({
      entity: w.pages[0],
      checklistChanges: { newItems: [], newFields: [{ key: 'port' }], newStages: [] },
    });
  });

  it('FB-145 a rebuilt due index gives the same answer', async () => {
    const w = open();
    await w.finish();
    w.svc.edit(W, OWNER, [{ op: 'add_field', type: 'place', field: field('port') }]);
    const asked = w.svc.edit(W, OWNER, [
      { op: 'add_field', type: 'place', field: field('harbour'), enrichAgain: true },
    ]);
    w.svc.edit(W, OWNER, [{ op: 'change_field', type: 'place', field: 'port', label: 'Haven' }]);
    const live = await w.reasons();
    expect(live).toEqual(w.pages.map(() => due(asked.revision)));
    expect(await w.rebuilt()).toEqual(live);
    await w.finish();
    expect(await w.rebuilt()).toEqual([[], [], []]);
  });

  it('FB-145 a type change already in the journal keeps the meaning it had', async () => {
    const w = open();
    await w.finish();
    const old = w.svc.edit(W, OWNER, [{ op: 'add_field', type: 'place', field: field('port') }]);
    expect(await w.rebuilt()).toEqual([[], [], []]);
    // As a change made before FB-145 is held: no answer recorded. It made the pages due then, and still does.
    w.svc.db
      .prepare('UPDATE type_changes SET enrich_again=NULL WHERE revision_id=?')
      .run(w.svc.revisionOf(W, old.revision).id);
    const before = w.pages.map(() => due(old.revision));
    expect(await w.rebuilt()).toEqual(before);
    // A quiet change since leaves them due, citing the old change.
    w.svc.edit(W, OWNER, [{ op: 'add_field', type: 'place', field: field('harbour') }]);
    expect(await w.reasons()).toEqual(before);
    expect(await w.rebuilt()).toEqual(before);
  });
});
