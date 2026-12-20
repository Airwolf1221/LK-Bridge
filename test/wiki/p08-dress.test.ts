import { expect, it } from 'vitest';
import { dress } from '../../src/wiki/dress.js';
import { NAMING_CULTURE, runUpgrades } from '../../src/wiki/upgrades.js';
import { dressWorld } from './dress-world.js';
import { importTypedWiki, WIKI } from './helpers.js';

it('P-08 groups approved clothing by period and counts distinct wearers once per group portrait', async () => {
  const svc = importTypedWiki();
  try {
    const refs = await dressWorld(svc, WIKI);
    const groups = dress(svc, WIKI, refs.$c!, null);
    const approved = groups.filter((g) => g.images[0]?.authority === 'approved_reference');
    expect(approved.map((g) => g.period)).toEqual(['5A 901', '5A 914', 'Undated']);
    expect(approved[0]?.images).toHaveLength(1);
    expect(approved[0]?.images[0]?.wearers).toHaveLength(2);
    expect(approved[2]?.images[0]?.direct).toBe(true);
    expect(groups.map((g) => g.images[0]?.authority).sort()).toEqual([
      'alternative',
      'approved_reference',
      'approved_reference',
      'approved_reference',
      'mood',
    ]);
  } finally {
    svc.close();
  }
});

it('P-08 rejects ambiguous text and checks membership at the depicted date', async () => {
  const svc = importTypedWiki();
  try {
    runUpgrades(svc, [NAMING_CULTURE]);
    const refs = await dressWorld(svc, WIKI, undefined, '5A 914');
    const view = () =>
      dress(svc, WIKI, refs.$c!, null)
        .filter((g) => g.period !== 'Undated')
        .map((g) => g.period);
    expect(view()).toEqual(['5A 914']);
    svc.edit(WIKI, { author: 'importer' }, [
      { op: 'create_entity', type: 'culture', name: 'North Shore', ref: '$other' },
      { op: 'set_fact', subject: '$other', property: 'alias', value: { text: 'Saffron Coast' } },
    ]);
    expect(view()).toEqual([]);
  } finally {
    svc.close();
  }
});

it('P-08 a name and an explicit naming culture without belonging never qualify a wearer', async () => {
  const svc = importTypedWiki();
  try {
    runUpgrades(svc, [NAMING_CULTURE]);
    const refs = await dressWorld(svc, WIKI);
    svc.edit(WIKI, { author: 'importer' }, [
      { op: 'create_entity', type: 'culture', name: 'Wei', ref: '$other' },
      { op: 'link', from: refs.$l!, property: 'naming_culture', to: '$other' },
    ]);
    expect(dress(svc, WIKI, 'Wei', null)).toEqual([]);
  } finally {
    svc.close();
  }
});
