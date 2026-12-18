/**
 * W4a.1: the reader's first-look fixes, on the reader world with about twenty documents on Mehrana.
 *
 * - Undated facts read cleanly: a fact's dates only when it has some; "imported without dates" said once for a list, never
 *   on each fact; no brackets inside a date phrase; the truth labels as they were.
 * - LegendKeeper index pages come last, as "LegendKeeper index", and an entity opens on its first other document.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  noteWithoutImport,
  readDate,
  relationshipsTab,
  entityPage,
  shownDate,
} from '../../src/wiki/reader.js';
import { seededRandom } from '../../src/wiki/ids.js';
import { WikiService } from '../../src/wiki/service.js';
import { addManyDocuments, buildReaderWorld, type ManyDocuments, type ReaderWorld } from './reader-world.js';

const W = 'arkona';
let svc: WikiService;
let x: ReaderWorld;
let many: ManyDocuments;

beforeAll(() => {
  let t = Date.UTC(2026, 11, 14);
  svc = WikiService.open(':memory:', { now: () => (t += 1000), random: seededRandom(11), liveChecks: false });
  x = buildReaderWorld(svc, W);
  many = addManyDocuments(svc, W, x);
});

const at = (text?: string) => readDate(svc, W, text);

describe('a fact’s dates', () => {
  it('shows only the dates it has: nothing for an unknown start, nothing for “imported without dates”', () => {
    expect(shownDate(null)).toBeNull();
    expect(shownDate('unknown')).toBeNull();
    expect(shownDate('unknown (by 5A 931)')).toBeNull();
    expect(shownDate('Isar 5A 910')).toBe('Isar 5A 910');
    expect(shownDate('c. 5A 910 (± 2 years)')).toBe('c. 5A 910 (± 2 years)');
  });

  it('takes the import’s note out of a note, keeping what else it says', () => {
    expect(noteWithoutImport('imported without dates')).toEqual({ importedUndated: true });
    expect(noteWithoutImport('Known as the Veiled (imported without dates)')).toEqual({
      note: 'Known as the Veiled',
      importedUndated: true,
    });
    expect(noteWithoutImport('imported without dates; from the LegendKeeper hierarchy')).toEqual({
      note: 'from the LegendKeeper hierarchy',
      importedUndated: true,
    });
    expect(noteWithoutImport('Known by one name (imported)')).toEqual({
      note: 'Known by one name (imported)',
      importedUndated: false,
    });
    expect(noteWithoutImport(undefined)).toEqual({ importedUndated: false });
  });

  it('an undated membership has no dates and no note of its own; a dated one keeps its date', () => {
    const page = entityPage(svc, W, x.mehrana, at());
    const undated = page.sidebar.belongs.find((f) => f.value === 'Order of the Veil')!;
    expect(undated).toMatchObject({ start: null, end: null, importedUndated: true, truth: 'true' });
    expect(undated.note).toBeUndefined();
    const dated = page.sidebar.belongs.find((f) => f.value === 'Kingdom of Ashar')!;
    expect(dated).toMatchObject({ start: '5A 912', end: null });
    expect(dated.importedUndated).toBeUndefined();
  });

  it('says nothing of “unknown” or “imported without dates” on the page’s facts, lives or names', () => {
    const page = entityPage(svc, W, x.mehrana, at());
    const facts = [
      ...page.identity,
      ...page.sidebar.belongs,
      ...page.sidebar.facts,
      ...page.lives.flatMap((l) => l.facts),
    ];
    for (const f of facts) {
      expect(f.start === null || !/unknown/i.test(f.start)).toBe(true);
      expect(f.end === null || !/unknown/i.test(f.end)).toBe(true);
      expect(f.note ?? '').not.toContain('imported without dates');
    }
    for (const n of page.names) {
      expect(n.start === null || !/unknown/i.test(n.start)).toBe(true);
      expect(n.end === null || !/unknown/i.test(n.end)).toBe(true);
    }
    // A note that is the fact's own stays.
    expect(page.lives.flatMap((l) => l.facts).find((f) => f.value === 'no surname (mononym)')?.note).toBe(
      'Known by one name (imported)',
    );
  });

  it('keeps the truth labels: an undated membership is only possibly true before the present, saying why without nesting brackets', () => {
    const before = entityPage(svc, W, x.mehrana, at('5A 925'));
    const m = [...before.sidebar.belongs].find((f) => f.value === 'Order of the Veil')!;
    expect(m.truth).toBe('possibly');
    expect(m.reason).toContain('its start is unknown (by 5A 931)');
    expect(m.reason).not.toMatch(/\([^()]*\(/);
  });

  it('relationship phases: an undated phase says so once, without dates', () => {
    const { relationships } = relationshipsTab(svc, W, x.mehrana, at());
    const phases = relationships[0]!.phases;
    const reconciled = phases.find((p) => p.phase === 'Reconciled')!;
    expect(reconciled).toMatchObject({ start: null, end: null, importedUndated: true });
    const allies = phases.find((p) => p.phase === 'Allies')!;
    expect(allies).toMatchObject({ start: '5A 915', end: null });
    expect(allies.importedUndated).toBeUndefined();
  });
});

describe('LegendKeeper index pages', () => {
  it('about twenty documents, the index last, named “LegendKeeper index”, the address unchanged', () => {
    const page = entityPage(svc, W, x.mehrana, at());
    expect(page.documents).toHaveLength(20);
    // R2.1 (ADR 0152): automatic order, A–Z (a Core document would come first), the routing index last.
    const names = page.documents.map((d) => d.name);
    expect(names[0]).toBe('Biography');
    expect(names.slice(0, -1)).toEqual(
      [...names.slice(0, -1)].sort(new Intl.Collator('en', { sensitivity: 'base', numeric: true }).compare),
    );
    const last = page.documents.at(-1)!;
    expect(last).toMatchObject({ uid: many.index, name: 'LegendKeeper index', slug: 'index', routing: true });
    expect(page.documents.filter((d) => d.routing)).toHaveLength(1);
    expect(page.documents.some((d) => d.name === 'Index')).toBe(false);
  });

  it('an entity opens on its first other document', () => {
    const page = entityPage(svc, W, x.mehrana, at());
    expect(page.documents[0]).toMatchObject({ name: 'Biography', routing: false });
    expect(svc.entity(W, x.mehrana).documents[0]!.name).toBe('Biography');
  });

  it('wiki_entity’s documents come in the same order and mark the routing one', () => {
    const docs = svc.entity(W, x.mehrana).documents;
    expect(docs.at(-1)).toMatchObject({ name: 'Index', routing: true });
    expect(docs.slice(0, -1).every((d) => !d.routing)).toBe(true);
  });

  it('a document made in the wiki itself, whatever its name, is not routing', () => {
    svc.edit(W, { author: 'owner' }, [{ op: 'create_document', entity: x.tarek, name: 'Index' }]);
    expect(svc.entity(W, x.tarek).documents).toEqual([
      expect.objectContaining({ name: 'Index', routing: false }),
    ]);
  });
});
