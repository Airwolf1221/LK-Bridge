/**
 * W3b.2 (ADR 0117; the owner's trial of W3b): a placeholder in a name field is not a name. At least 50 entities had the
 * alias “None established” (Salma, Rashad al-Khalid, Zayn al-Mulk …) and Ophelia had it as her surname: the import
 * now makes no fact of “None established” (or the other placeholders the identity copies recognise) in an alias, a
 * former name, a surname or a given name, and counts them in its report. IMPORT_VERSION is `w3b-3`.
 */
import { describe, expect, it } from 'vitest';
import { isPlaceholderName } from '../../../src/wiki/import/identity-copies.js';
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
    expect(IMPORT_VERSION).toBe('w3b-3');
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
});
