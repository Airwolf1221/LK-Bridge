/**
 * W3b.2 (ADR 0117; the owner's trial of W3b): a placeholder in a name field is not a name. At least 50 entities had the
 * alias “None established” (Salma, Rashad al-Khalid, Zayn al-Mulk …) and Ophelia had it as her surname: the import
 * now makes no fact of “None established” (or the other placeholders the identity copies recognise) in an alias, a
 * former name, a surname or a given name, and counts them in its report. IMPORT_VERSION is `w3b-3`.
 */
import { describe, expect, it } from 'vitest';
import {
  isPlaceholderName,
  MONONYM_SURNAME,
  mononymOf,
  UNRESOLVED_SURNAME,
  readIdentityCopies,
  vocabulary,
} from '../../../src/wiki/import/identity-copies.js';
import { IMPORT_VERSION, runImport } from '../../../src/wiki/import/importer.js';
import { summarise } from '../../../src/wiki/import/report.js';
import { BridgeReader } from '../../../src/wiki/import/source.js';
import { WikiService } from '../../../src/wiki/service.js';
import { buildFixture, pageSpecs } from './fixture.js';

const t = (text: string) => ({ text });
const row = (id: string, key: string, ...content: unknown[]) => ({ id, rank: id, key, content });

describe('placeholder values in name fields', () => {
  it('“None established” and its kin are placeholders; a name that only contains such a word is a name', () => {
    for (const v of ['None established', 'Unestablished', 'None', 'Not applicable', 'Unknown', 'n/a', '—'])
      expect(isPlaceholderName(v), v).toBe(true);
    for (const v of ['None yet established', 'Not established (see her own page)', 'None recorded'])
      expect(isPlaceholderName(v), v).toBe(true);
    for (const v of ['Salma', 'Unknown Soldier', 'Nonesuch', 'The Nameless', 'Established One'])
      expect(isPlaceholderName(v), v).toBe(false);
  });

  it('the import makes no alias or surname fact of them, keeps the real ones, and counts them', async () => {
    const specs = pageSpecs();
    const core = specs.find((s) => s.id === 'core')!;
    const rows = core.rows as unknown[];
    rows.push(row('x', 'Aliases', t('None established; The Sultana of Tides')));
    rows.push(row('y', 'Family / Surname', t('None established')));
    const f = buildFixture({ specs });
    const svc = WikiService.open(':memory:');
    const r = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
    expect(IMPORT_VERSION).toBe('w4b-1');
    const values = (property: string) =>
      svc.db
        .prepare<[string], { value_text: string }>(
          `SELECT f.value_text FROM facts f JOIN entities e ON e.id = f.subject_id
            WHERE f.property = ? AND f.deleted = 0 AND e.display_name LIKE 'Mehrana al-Khalid%'`,
        )
        .all(property)
        .map((x) => x.value_text);
    expect(values('alias')).toEqual(['The Sultana of Tides']);
    expect(values('surname')).toEqual([]);
    expect(
      svc.db.prepare("SELECT COUNT(*) AS n FROM facts WHERE value_text = 'None established'").get(),
    ).toEqual({ n: 0 });
    expect(r.names.placeholders).toEqual({
      values: 2,
      entities: 1,
      examples: ['Mehrana al-Khalid: “None established”'],
    });
    expect(summarise(r)).toContain('Placeholder names (no fact made): 2 on 1 entities');
  });

  it('W4a L1: a placeholder followed only by a scope or time qualifier is still a placeholder', () => {
    for (const v of [
      'None established for the relationship as a whole',
      'None established in this source',
      'Unknown at present',
      'None as a whole',
      'Not applicable for this pairing',
      'None yet for either participant',
    ])
      expect(isPlaceholderName(v), v).toBe(true);
    for (const v of ['Unknown Soldier for the Crown', 'The Sword for Ashar', 'Salma in Exile'])
      expect(isPlaceholderName(v), v).toBe(false);
  });

  it('W4a L2: a mononym’s surname is recognised, with its further words as the note', () => {
    // W4b.1 (ADR 0120; the owner's ruling of 14 December 2026): “not established” leaves the surname unresolved, its
    // words the note; wording that settles it is an established absence.
    expect(mononymOf('None established (mononym)')).toEqual({
      note: 'None established (mononym)',
      settled: false,
    });
    expect(mononymOf('Not established (mononym)')).toMatchObject({ settled: false });
    expect(mononymOf('None yet recorded — mononym')).toMatchObject({ settled: false });
    expect(mononymOf('None — mononym')).toEqual({ note: null, settled: true });
    expect(mononymOf('None - Old Shenxian adopted mononym')).toEqual({
      note: 'Old Shenxian adopted mononym',
      settled: true,
    });
    expect(mononymOf('Mononym')).toEqual({ note: null, settled: true });
    expect(mononymOf(MONONYM_SURNAME)).toEqual({ note: null, settled: true });
    expect(mononymOf('None established')).toBeNull();
    expect(mononymOf('Karahan')).toBeNull();
  });

  it('W4a L2: the import records a mononym as an established “no surname” fact and counts it', async () => {
    const specs = pageSpecs();
    const core = specs.find((s) => s.id === 'core')!;
    (core.rows as unknown[]).push(row('y', 'Family / Surname', t('None - Old Shenxian adopted mononym')));
    const f = buildFixture({ specs });
    const svc = WikiService.open(':memory:');
    const r = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
    const facts = svc.db
      .prepare<[], { value_text: string; status: string; note: string | null }>(
        `SELECT f.value_text, f.status, f.note FROM facts f JOIN entities e ON e.id = f.subject_id
          WHERE f.property = 'surname' AND f.deleted = 0 AND e.display_name LIKE 'Mehrana al-Khalid%'`,
      )
      .all();
    expect(facts).toHaveLength(1);
    expect(facts[0]!.value_text).toBe('no surname (mononym)');
    expect(facts[0]!.status).toBe('established');
    expect(facts[0]!.note).toContain('Old Shenxian adopted mononym');
    expect(r.names.mononyms?.entities).toBe(1);
    expect(r.names.placeholders).toBeUndefined();
    expect(summarise(r)).toContain('Mononyms, settled (no surname, an established absence): 1');
    // wiki_entity and as-of read it as written.
    const as = svc.asOf('arkona', 'Mehrana al-Khalid', svc.present('arkona')!.date);
    expect(
      as.facts.concat(as.incarnations.flatMap((l) => l.facts)).some((x) => x.value === MONONYM_SURNAME),
    ).toBe(true);
  });

  it('W4b.1: “None established (mononym)” is an unresolved surname with a question, its words the note; both counted', async () => {
    const specs = pageSpecs();
    const core = specs.find((s) => s.id === 'core')!;
    (core.rows as unknown[]).push(row('y', 'Family / Surname', t('None established (mononym)')));
    const f = buildFixture({ specs });
    const svc = WikiService.open(':memory:');
    const r = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
    const facts = svc.db
      .prepare<[], { value_text: string; status: string; note: string | null; point_id: number | null }>(
        `SELECT f.value_text, f.status, f.note, f.point_id FROM facts f JOIN entities e ON e.id = f.subject_id
          WHERE f.property = 'surname' AND f.deleted = 0 AND e.display_name LIKE 'Mehrana al-Khalid%'`,
      )
      .all();
    expect(facts).toHaveLength(1);
    expect(facts[0]!.status).toBe('unresolved');
    expect(facts[0]!.value_text).toBe(UNRESOLVED_SURNAME);
    expect(facts[0]!.note).toContain('None established (mononym)');
    const q = svc.openQuestions('arkona').find((x) => x.text.includes('surname'));
    expect(q?.text).toContain('Mehrana al-Khalid');
    // W4c.6 (ADR 0127): the fact cites a point (what is not established); the import's question is about that point.
    const point = svc.store.point(facts[0]!.point_id!);
    expect(point).toMatchObject({ state: 'open', text: q!.text });
    expect(svc.questions('arkona').questions.find((x) => x.question === q!.question)?.point?.uid).toBe(
      point.uid,
    );
    expect(r.points.created).toBe(1);
    expect(r.names.unresolvedSurnames?.entities).toBe(1);
    expect(r.names.mononyms).toBeUndefined();
    expect(summarise(r)).toContain(
      'Surnames not established (unresolved, each with a question for enrichment): 1',
    );
    // As of the present, the surname is unresolved, never “no surname”.
    const as = svc.asOf('arkona', 'Mehrana al-Khalid', svc.present('arkona')!.date);
    const sur = as.facts
      .concat(as.incarnations.flatMap((l) => l.facts))
      .find((x) => x.property === 'surname');
    expect(sur).toMatchObject({ truth: 'unresolved', canon: 'unresolved' });
    // A second run changes nothing and asks nothing twice.
    const again = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: 'arkona', guard: false });
    expect(again.questions.created).toBe(0);
    expect(again.points.created).toBe(0);
    expect(svc.openQuestions('arkona').filter((x) => x.text.includes('surname'))).toHaveLength(1);
  });

  it('W4a L2: the identity-copy comparison reads a mononym the same way', () => {
    const remielle = { id: 'e1', participant: 'Remielle', names: ['Remielle'], values: [MONONYM_SURNAME] };
    const copy = (value: string) => ({
      page: 'Remielle & Tarek Voss',
      key: 'Family / Surname',
      property: 'surname',
      value,
      participants: [
        remielle,
        { id: 'e2', participant: 'Tarek Voss', names: ['Tarek Voss', 'Tarek'], values: ['Voss'] },
      ],
    });
    const vocab = () => vocabulary(['Karahan', 'Voss']);
    // A copy saying she has none agrees; one giving her a surname of the vocabulary is a finding against “no surname”.
    expect(readIdentityCopies([copy('Remielle: none — mononym; Voss for Tarek')], vocab).findings).toEqual(
      [],
    );
    const f = readIdentityCopies([copy('Karahan for Remielle; Voss for Tarek')], vocab).findings;
    expect(f).toHaveLength(1);
    expect(f[0]!.text).toContain('Remielle’s own is “no surname (mononym)”');
  });
});
