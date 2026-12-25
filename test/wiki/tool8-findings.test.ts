/**
 * TOOL-8 (brief #341; audit of the tools agents use, findings T-10, T-11, T-15 and T-18): findings close once they are
 * put right, and dismissing one mutes only that one.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent } from '../../src/wiki/content.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { checkedWiki, importTypedWiki, WIKI } from './helpers.js';
import { AGENT, IMPORT, OWNER } from './w5a-tools.js';

const p = (text: string): BlockContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });

function world() {
  const w = importTypedWiki();
  const r = w.edit(WIKI, IMPORT, [
    { op: 'create_entity', ref: '$c', type: 'polity', name: 'Kingdom of Cantha' },
    { op: 'create_entity', ref: '$e', type: 'polity', name: 'Empire of Esk' },
    { op: 'create_document', ref: '$d', entity: '$c', name: 'History' },
  ]).refs as Record<string, string>;
  const dates = () =>
    w.db
      .prepare<[], { uid: string; entity: string; state: string; text: string }>(
        `SELECT f.uid, e.uid AS entity, f.state, f.text FROM findings f JOIN entities e ON e.id = f.entity_id
          WHERE f.key LIKE 'prose:%:dates' ORDER BY f.id`,
      )
      .all();
  return { w, r, dates };
}

describe('TOOL-8 findings close once they are put right', () => {
  it('TOOL-8 a bad date on a moved document closes when corrected, and moved with it', () => {
    const { w, r, dates } = world();
    const b = w.edit(WIKI, AGENT, [
      { op: 'insert_block', ref: '$b', document: r.$d!, content: p('The kingdom fell on Camue 51st, 4A 300.') },
    ]).refs.$b!;
    expect(dates()).toMatchObject([{ entity: r.$c, state: 'open' }]);
    w.edit(WIKI, AGENT, [{ op: 'rehome_document', document: r.$d!, to: r.$e!, facts: 'keep' }]);
    expect(dates()).toMatchObject([{ entity: r.$e, state: 'open' }]);
    w.edit(WIKI, AGENT, [{ op: 'edit_block', block: b, content: p('The kingdom fell on Camue 21st, 4A 300.') }]);
    expect(dates()).toMatchObject([{ entity: r.$e, state: 'resolved' }]);
  });

  it('TOOL-8 a bad date on a merged page closes when corrected', () => {
    const { w, r, dates } = world();
    const b = w.edit(WIKI, AGENT, [
      { op: 'insert_block', ref: '$b', document: r.$d!, content: p('The kingdom fell on Camue 51st, 4A 300.') },
    ]).refs.$b!;
    w.edit(WIKI, AGENT, [{ op: 'merge_entities', from: r.$c!, into: r.$e! }]);
    expect(dates()).toMatchObject([{ entity: r.$e, state: 'open' }]);
    w.edit(WIKI, AGENT, [{ op: 'edit_block', block: b, content: p('The kingdom fell on Camue 21st, 4A 300.') }]);
    expect(dates()).toMatchObject([{ entity: r.$e, state: 'resolved' }]);
  });

  it('TOOL-8 marking a name not an entity closes its finding, with that reason, and a revert opens it again', () => {
    const { w, r } = world();
    w.edit(WIKI, OWNER, [{ op: 'insert_block', document: r.$d!, content: p('Envoys came from Qasr Anbar that spring.') }]);
    const unlinked = () =>
      w.db
        .prepare<[], { state: string; reason: string | null }>(
          "SELECT state, reason FROM findings WHERE kind = 'unlinked_name' ORDER BY id",
        )
        .all();
    expect(unlinked()).toEqual([{ state: 'open', reason: null }]);
    const marked = w.edit(WIKI, AGENT, [{ op: 'resolve_name', name: 'Qasr Anbar', notEntity: 'a phrase' }]).revision;
    expect(unlinked()).toEqual([{ state: 'resolved', reason: 'marked not an entity: a phrase' }]);
    w.revert(WIKI, marked, OWNER);
    expect(unlinked()).toEqual([{ state: 'open', reason: null }]);
  });

  /** The Tide Archive, dissolved in 5A 200, with a seat from 5A 250: “begins certainly after dissolution”. */
  function archive() {
    const w = checkedWiki();
    const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
    const r = w.edit(WIKI, AGENT, [
      { op: 'create_entity', ref: '$i', type: 'institution', name: 'The Tide Archive' },
      { op: 'create_entity', ref: '$a', type: 'event', name: 'The Archive founded' },
      { op: 'set_fact', subject: '$a', property: 'date', value: { date: d('5A 100') } },
      { op: 'set_fact', subject: '$a', property: 'participant', role: 'established', value: { entity: '$i' } },
      { op: 'create_entity', ref: '$b', type: 'event', name: 'The Archive closed' },
      { op: 'set_fact', ref: '$bd', subject: '$b', property: 'date', value: { date: d('5A 200') } },
      {
        op: 'set_fact',
        ref: '$end',
        subject: '$b',
        property: 'participant',
        role: 'dissolved',
        value: { entity: '$i' },
      },
      { op: 'create_entity', ref: '$pl', type: 'place', name: 'Qadir' },
      { op: 'set_fact', subject: '$i', property: 'seat', value: { entity: '$pl' }, start: d('5A 250') },
    ]).refs as Record<string, string>;
    const after = () =>
      w.db
        .prepare<[], { state: string }>("SELECT state FROM findings WHERE kind = 'lifespan' ORDER BY id")
        .all()
        .map((f) => f.state);
    expect(after()).toEqual(['open']);
    return { w, r, after };
  }

  it('TOOL-8 a retracted dissolution closes “begins certainly after dissolution”', () => {
    const { w, r, after } = archive();
    w.edit(WIKI, AGENT, [{ op: 'retract_fact', fact: r.$end! }]);
    expect(after()).toEqual(['resolved']);
  });

  it('TOOL-8 a dissolution whose date is retracted closes “begins certainly after dissolution”', () => {
    const { w, r, after } = archive();
    w.edit(WIKI, AGENT, [{ op: 'retract_fact', fact: r.$bd! }]);
    expect(after()).toEqual(['resolved']);
  });
});
