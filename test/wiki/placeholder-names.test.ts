/**
 * W3b.2 (ADR 0117; the owner's trial of W3b): a placeholder in a name field is not a name (“None established”, the
 * alias at least 50 entities had). W4a (ADR 0119, L1): nor is one followed only by a scope or time qualifier. The check
 * stands at every name field's write (src/wiki/service.ts) and in the name checks.
 *
 * W7a.3 (ADR 0145): moved here from the importer's tests with `isPlaceholderName` (src/wiki/placeholder-names.ts); the
 * import's own cases went with it.
 */
import { describe, expect, it } from 'vitest';
import { isPlaceholderName } from '../../src/wiki/placeholder-names.js';

describe('placeholder values in name fields', () => {
  it('“None established” and its kin are placeholders; a name that only contains such a word is a name', () => {
    for (const v of ['None established', 'Unestablished', 'None', 'Not applicable', 'Unknown', 'n/a', '—'])
      expect(isPlaceholderName(v), v).toBe(true);
    for (const v of ['None yet established', 'Not established (see her own page)', 'None recorded'])
      expect(isPlaceholderName(v), v).toBe(true);
    for (const v of ['Salma', 'Unknown Soldier', 'Nonesuch', 'The Nameless', 'Established One'])
      expect(isPlaceholderName(v), v).toBe(false);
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
});
