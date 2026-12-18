/**
 * W7a.4 (ADR 0145, decision 5): the once-only pass that runs the four ported checks over the wiki as it stands (the
 * live checks see only what a revision changes). Run twice, the second does nothing.
 */
import { describe, expect, it } from 'vitest';
import type { BlockContent, Inline } from '../../src/wiki/content.js';
import { CANON_CHECKS, runUpgrades } from '../../src/wiki/upgrades.js';
import { cleanTextDate } from '../../src/wiki/written-dates.js';
import { frozenWiki } from './frozen/worlds.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { IMPORT } from './w5a-tools.js';

const p = (...content: Inline[]): BlockContent => ({ type: 'paragraph', content });
const t = (text: string): Inline => ({ type: 'text', text });

describe('w7a4-canon-checks: the ported checks, once over the wiki', () => {
  it('raises what was written before the checks existed, once', () => {
    const w = importTypedWiki();
    const d = (text: string) => cleanTextDate(w.calendar(WIKI), text)!;
    // Written by the import's author: unchecked, as the wiki's existing content was.
    const r = w.edit(WIKI, IMPORT, [
      { op: 'create_entity', ref: '$m', type: 'character', name: 'Mehrana', firstLife: '$m1' },
      { op: 'set_fact', subject: '$m1', property: 'born', value: { date: d('4A 100') } },
      { op: 'set_fact', subject: '$m1', property: 'died', value: { date: d('4A 90') } },
      { op: 'create_document', ref: '$d', entity: '$m', name: 'Biography' },
      {
        op: 'insert_block',
        ref: '$b',
        document: '$d',
        content: p(
          { type: 'mention', entity: '$m', words: 'Mehrana' },
          t(' is silver-haired, born in 3E 100.'),
        ),
      },
      {
        op: 'insert_block',
        document: '$d',
        content: p(t('Her original design was superseded by the current canon.')),
      },
    ]).refs as Record<string, string>;
    w.db
      .prepare(
        `INSERT INTO retired_descriptions (wiki_id, source_id, subject, entity_id, terms, created_at)
         VALUES (?, 'rd_1', 'Mehrana', ?, '["silver-haired"]', 0)`,
      )
      .run(w.wiki(WIKI).id, w.store.entity(r.$m!).id);
    const [run] = runUpgrades(w, [CANON_CHECKS]);
    expect(run?.counts).toEqual({ retired: 1, lives: 1, documents: 2, raised: 4 });
    const keys = w.db
      .prepare<[], { key: string }>("SELECT key FROM findings WHERE state = 'open' ORDER BY key")
      .all()
      .map((f) => f.key);
    expect(keys).toEqual(
      [
        `lifespan:${w.db.prepare<[], { uid: string }>("SELECT uid FROM facts WHERE property = 'born'").get()!.uid}:after-death`,
        `prose:${r.$b}:${r.$m}:retired:silver haired`,
        `prose:${r.$d}:dates`,
        `prose:${r.$d}:design-history`,
      ].sort(),
    );
    expect(runUpgrades(w, [CANON_CHECKS])).toEqual([]);
  });

  it('finds nothing in the frozen fixture world, whose prose is current', () => {
    const w = frozenWiki('fixture');
    w.db.prepare("DELETE FROM wiki_upgrades WHERE name = 'w7a4-canon-checks'").run();
    expect(runUpgrades(w, [CANON_CHECKS])[0]?.counts).toMatchObject({ raised: 0 });
  });
});
