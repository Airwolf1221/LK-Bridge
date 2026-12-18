/**
 * W7a.5 (ADR 0145): the once-only pass that checks the open dates findings again under the W7a.5 reading. A month
 * written with a comma (“Surion, 4A 565”) and a day written “17th of Surion, 5A 931” (after its weekday or not) are read
 * now, so a finding that named only such dates closes; one still found takes the new wording. Run twice, the second
 * does nothing.
 */
import { describe, expect, it } from 'vitest';
import { DateParser } from '../../src/calendar/parse.js';
import { Findings } from '../../src/wiki/checks/findings.js';
import type { BlockContent } from '../../src/wiki/content.js';
import { DATES_RECHECK_REASON, DATES_RECHECKED, runUpgrades } from '../../src/wiki/upgrades.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { IMPORT } from './w5a-tools.js';

const p = (text: string): BlockContent => ({ type: 'paragraph', content: [{ type: 'text', text }] });

describe('w7a5-dates-recheck: the open dates findings, checked again once', () => {
  it('closes those the calendar now reads, rewords those still found, and logs how many closed', () => {
    const w = importTypedWiki();
    const cal = w.calendar(WIKI);
    const engine = cal.calendar.engine;
    const weekday =
      cal.definition.weekdays![
        engine.weekdayIndex(engine.resolve(new DateParser(engine).parse('Surion 17th, 5A 931').start))!
      ]!.name;
    // Written by the import's author: unchecked, as the live wiki's prose was when W7a.4's pass raised its findings.
    const r = w.edit(WIKI, IMPORT, [
      { op: 'create_entity', ref: '$c', type: 'polity', name: 'Kingdom of Cantha' },
      { op: 'create_document', ref: '$a', entity: '$c', name: 'Harvests' },
      { op: 'create_document', ref: '$b', entity: '$c', name: 'Gates' },
      { op: 'create_document', ref: '$d', entity: '$c', name: 'Councils' },
      { op: 'insert_block', document: '$a', content: p('The harvest failed in Surion, 4A 565.') },
      { op: 'insert_block', document: '$b', content: p('The gate fell on Surion 21st, 1A 500,000.') },
      {
        op: 'insert_block',
        document: '$d',
        content: p(`The council met on ${weekday}, 17th of Surion, 5A 931.`),
      },
    ]).refs as Record<string, string>;
    const wikiId = w.wiki(WIKI).id;
    const entity = w.store.entity(r.$c!).id;
    // The findings W7a.4's reading raised for them.
    const old = (doc: string, quoted: string, why: string) => ({
      kind: 'prose' as const,
      key: `prose:${doc}:dates`,
      entity,
      item: null,
      text: `Kingdom of Cantha’s document writes 1 date the calendar cannot read as written: “${quoted}” (${why}).`,
      details: { document: doc, check: 'dates' },
    });
    new Findings(w.store).reconcile(wikiId, null, { kinds: [], items: new Set() }, [
      old(r.$a!, 'Surion, 4A 565', 'the calendar cannot read it'),
      old(r.$b!, 'Surion 21st, 1A 500,000', '1A has 499,999 years'),
      old(r.$d!, `${weekday}, 17th of Surion, 5A 931`, 'the calendar cannot read it'),
    ]);

    const [run] = runUpgrades(w, [DATES_RECHECKED]);
    expect(run?.counts).toMatchObject({ checked: 3, closed: 2, reworded: 1, stillOpen: 1 });
    const rows = w.db
      .prepare<[], { key: string; state: string; reason: string | null; text: string }>(
        "SELECT key, state, reason, text FROM findings WHERE kind = 'prose' ORDER BY id",
      )
      .all();
    expect(rows.map((x) => [x.key, x.state, x.reason])).toEqual([
      [`prose:${r.$a}:dates`, 'resolved', DATES_RECHECK_REASON],
      [`prose:${r.$b}:dates`, 'open', null],
      [`prose:${r.$d}:dates`, 'resolved', DATES_RECHECK_REASON],
    ]);
    expect(rows[1]!.text).toContain(
      '“Surion 21st, 1A 500,000” (after 1A ends on Surion 20th, 1A 500,000: that day is Surion 21st, 2A 1)',
    );
    expect(rows[1]!.text).not.toContain('499,999 years');
    // Resolved, never dismissed: the same date written again is found again.
    expect(w.db.prepare('SELECT COUNT(*) AS n FROM finding_dismissals').get()).toEqual({ n: 0 });
    expect(runUpgrades(w, [DATES_RECHECKED])).toEqual([]);
  });

  it('does nothing where no dates finding is open', () => {
    const w = importTypedWiki();
    expect(runUpgrades(w, [DATES_RECHECKED])[0]?.counts).toMatchObject({
      checked: 0,
      closed: 0,
      reworded: 0,
    });
  });
});
