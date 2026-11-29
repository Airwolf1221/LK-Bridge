/**
 * v3 F13 (ADR 0083, C2, C2b): the creation steering on a pack project, as a pure function over the Arkona seed's rules:
 * a substantive owner (by template or Reference Type) is USE_ARKONA_CREATE_OWNER with a ready-made `owners` entry; a
 * character's page USE_ARKONA_CREATE_CHARACTER; a territory, nation or Divine Realm USE_ARKONA_CREATE_TERRITORY; an index
 * from the low-level tools USE_CREATE_INDEX (create_many_resources' index items stay allowed); a page under Narratives is
 * allowed.
 */
import { describe, expect, it } from 'vitest';
import { ARKONA_PACK } from '../../src/packs/arkona.js';
import {
  steerCreate,
  steerRefusals,
  territoryKindOf,
  type SteerContext,
} from '../../src/packs/steer-create.js';
import type { Pack } from '../../src/packs/types.js';
import type { TreeNode } from '../../src/tree/types.js';

const pack = { id: 'arkona', name: 'Arkona', prefix: 'arkona_', rules: ARKONA_PACK.rules } as unknown as Pack;
const ctx = (narratives = false): SteerContext => ({
  pack,
  prefix: 'arkona_',
  roleOf: new Map([
    ['tplpoli1', 'polity'],
    ['tplplac1', 'place'],
    ['tplcomp1', 'compact'],
    ['tplcore1', 'core'],
    ['tplindex', 'index'],
    ['tplgen01', 'general'],
  ]),
  narratives: narratives
    ? ({ rules: {}, roots: { narratives: { id: 'narr0001' } } } as unknown as SteerContext['narratives'])
    : null,
});
const node = (id: string, displayName: string, ids: string[] = ['root', id]): TreeNode =>
  ({
    id,
    displayName,
    rawName: `[INDEX] ${displayName}`,
    kind: 'index',
    path: { ids, names: ids },
  }) as unknown as TreeNode;

describe('owners (C2)', () => {
  it('a [BSRC] page from an owner template: USE_ARKONA_CREATE_OWNER, with a ready-made entry', () => {
    const v = steerCreate(ctx(), {
      key: 'mint',
      rawName: '[BSRC] Royal Mint - Institution Reference',
      templateId: 'tplpoli1',
      parent: node('inst0001', 'Salahad Institutions'),
      facts: { 'Reference Type': 'Institution Reference', Scope: 'The mint', 'Temporal Scope': '4A' },
      low: false,
    })!;
    expect(v.code).toBe('USE_ARKONA_CREATE_OWNER');
    expect(v.call).toEqual({
      tool: 'arkona_create_owner',
      args: {
        owners: [
          {
            key: 'mint',
            type: 'Institution',
            name: 'Royal Mint',
            descriptor: 'Institution Reference',
            home: 'inst0001',
            status: 'authoritative',
            referenceType: 'Institution Reference',
            scope: 'The mint',
            temporalScope: '4A',
          },
        ],
      },
    });
    expect(v.missing).toEqual(['markdown (the page text, “## Purpose” first)']);
  });

  it('a page from the general template is an owner by its Reference Type’s category', () => {
    const v = steerCreate(ctx(), {
      rawName: '[BWRK] The Long Winter - Event Reference',
      templateId: 'tplgen01',
      parent: null,
      facts: { 'Reference Type': 'Event Reference' },
      low: false,
    })!;
    expect(v.code).toBe('USE_ARKONA_CREATE_OWNER');
    expect((v.call.args.owners as { type: string; status: string }[])[0]).toMatchObject({
      type: 'Event',
      status: 'working',
    });
    expect(v.missing[0]).toMatch(/home/);
  });

  it('several refused items: one batch call for every owner', () => {
    const items = ['A', 'B'].map((n) => ({
      key: n,
      what: `item ${n}`,
      verdict: steerCreate(ctx(), {
        key: n,
        rawName: `[BSRC] Guild ${n} - Institution Reference`,
        templateId: 'tplpoli1',
        parent: node('inst0001', 'Salahad Institutions'),
        low: false,
      })!,
    }));
    const r = steerRefusals(items, 'create_many_resources');
    expect(r.code).toBe('USE_ARKONA_CREATE_OWNER');
    const s = r.suggestion as { tool: string; args: { owners: { key: string }[] } }[];
    expect(s).toHaveLength(1);
    expect(s[0]!.args.owners.map((o) => o.key)).toEqual(['A', 'B']);
  });
});

describe('characters, territories and indexes (C2, C2b)', () => {
  it('a character template: USE_ARKONA_CREATE_CHARACTER', () => {
    const v = steerCreate(ctx(), {
      rawName: '[BSRC] Asagiri Ren - Compact Character Reference',
      templateId: 'tplcomp1',
      parent: node('foxians1', 'Foxians'),
      low: false,
    })!;
    expect(v.code).toBe('USE_ARKONA_CREATE_CHARACTER');
    expect(v.call.tool).toBe('arkona_create_character');
  });

  it('a continent, a Realmship, a nation and a Divine Realm: USE_ARKONA_CREATE_TERRITORY', () => {
    expect(territoryKindOf(pack, node('c', 'Arkona’s Continents'))).toBe('continent');
    expect(territoryKindOf(pack, node('r', "Arkona's Realmships"))).toBe('realmship');
    expect(territoryKindOf(pack, node('l', 'Lost Realmships'))).toBeNull();
    expect(territoryKindOf(pack, node('p', 'Salahad Polities'))).toBe('nation');
    expect(territoryKindOf(pack, node('d', 'Upper Realms'))).toBe('divineRealm');
    const v = steerCreate(ctx(), {
      rawName: '[INDEX] Valdrath',
      templateId: 'tplindex',
      parent: node('cont0001', 'Arkona’s Continents'),
      low: true,
    })!;
    expect(v.code).toBe('USE_ARKONA_CREATE_TERRITORY');
    expect(v.call).toMatchObject({
      tool: 'arkona_create_territory',
      args: { kind: 'continent', name: 'Valdrath' },
    });
    // The territory's Reference too, whatever its parent.
    const ref = steerCreate(ctx(), {
      rawName: '[BSRC] Valdrath - Continent',
      templateId: 'tplplac1',
      parent: node('vald0001', 'Valdrath'),
      low: true,
    })!;
    expect(ref.code).toBe('USE_ARKONA_CREATE_TERRITORY');
  });

  it('an index: USE_CREATE_INDEX from the low-level tools; allowed in create_many_resources', () => {
    const item = {
      rawName: '[NAV] Salahad Trade Routes',
      templateId: 'tplindex',
      parent: node('sala0001', 'Salahad'),
    };
    expect(steerCreate(ctx(), { ...item, low: true })).toMatchObject({
      code: 'USE_CREATE_INDEX',
      call: { tool: 'create_index', args: { name: 'Salahad Trade Routes', role: 'nav', parent: 'sala0001' } },
    });
    expect(steerCreate(ctx(), { ...item, low: false })).toBeNull();
  });

  it('a page under Narratives is allowed (the Life Map path)', () => {
    const v = steerCreate(ctx(true), {
      rawName: '[BSRC] Main - Life Map',
      templateId: 'tplgen01',
      parent: node('main0001', 'Main CANON', ['root', 'narr0001', 'main0001']),
      facts: { 'Reference Type': 'Event Reference' },
      low: true,
    });
    expect(v).toBeNull();
  });
});
