/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- tool JSON */
/**
 * W4g.2 (ADR 0137): the type editor's new choices through `wiki_type` and the Types page: lifelong fields (2a).
 * Fixtures only.
 */
import { describe, expect, it } from 'vitest';
import { typesPage } from '../../src/wiki/type-changes.js';
import type { WikiService } from '../../src/wiki/service.js';
import { SINGLE_VALUED } from '../../src/wiki/revisions.js';
import { importTypedWiki, WIKI } from './helpers.js';
import { OWNER } from './w5a-tools.js';
import { typeCall } from './w4g2-helpers.js';

const fieldOf = (w: WikiService, type: string, key: string) =>
  w.store.typeDef(w.wiki(WIKI).id, type)!.fields.find((f) => f.key === key);
const rowOf = (w: WikiService, type: string, key: string) =>
  typesPage(w.store, w.wiki(WIKI).id, (k) => SINGLE_VALUED.has(k))
    .find((t) => t.key === type)!
    .fields.find((f) => f.key === key);

describe('2a: lifelong through wiki_type and the Types page', () => {
  it('adds a lifelong field, changes one, and reverts exactly', async () => {
    const w = importTypedWiki();
    const added = await typeCall(w, {
      change: {
        op: 'add_field',
        type: 'character',
        field: {
          key: 'homeworld',
          label: 'Homeworld',
          value: 'text',
          level: 'life',
          lifelong: true,
          about: 'The world they were born on.',
        },
      },
    });
    expect(added.isError).toBe(false);
    expect(fieldOf(w, 'character', 'homeworld')!.lifelong).toBe(true);
    expect(rowOf(w, 'character', 'homeworld')!.lifelong).toBe(true);
    const changed = await typeCall(w, {
      change: { op: 'change_field', type: 'character', field: 'homeworld', lifelong: false },
    });
    expect(changed.isError).toBe(false);
    expect(fieldOf(w, 'character', 'homeworld')!.lifelong).toBeFalsy();
    w.revert(WIKI, changed.body.revision as string, OWNER);
    expect(fieldOf(w, 'character', 'homeworld')!.lifelong).toBe(true);
    w.revert(WIKI, added.body.revision as string, OWNER);
    expect(fieldOf(w, 'character', 'homeworld')).toBeUndefined();
  });
});
