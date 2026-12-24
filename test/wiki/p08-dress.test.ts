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

// UI-4 (ADR 0134 amendment): the Gallery tab's rule, one shared function (src/wiki/period-heading.ts).
it('UI-4 a culture’s clothes follow the same rule', async () => {
  const svc = importTypedWiki();
  try {
    const refs = await dressWorld(svc, WIKI);
    const by = { author: 'importer' };
    const image = (name: string) =>
      svc.db
        .prepare<[string], { uid: string }>(
          "SELECT uid FROM entities WHERE type_key = 'image' AND display_name = ?",
        )
        .get(name)!.uid;
    const periodOf = (name: string) =>
      svc.db
        .prepare<[string], { uid: string }>(
          "SELECT f.uid FROM facts f JOIN entities e ON e.id = f.subject_id WHERE e.uid = ? AND f.property = 'period' AND f.deleted = 0",
        )
        .get(image(name))!.uid;
    // A dated period's heading is its dates, never its words.
    svc.edit(WIKI, by, [
      {
        op: 'set_fact',
        fact: periodOf('Lantern procession'),
        value: { text: 'The lantern procession at dusk' },
      },
    ]);
    // An undated sentence never makes a heading; a short form does.
    svc.edit(WIKI, by, [
      {
        op: 'set_fact',
        subject: image('Winter embroidery'),
        property: 'period',
        value: { text: 'Undated wardrobe illustration; no particular occasion follows from the artwork' },
      },
    ]);
    const approved = () =>
      dress(svc, WIKI, refs.$c!, null)
        .filter((g) => g.images[0]?.authority === 'approved_reference')
        .map((g) => g.period);
    expect(approved()).toEqual(['5A 901', '5A 914', 'Undated']);
    svc.edit(WIKI, by, [
      {
        op: 'set_fact',
        subject: image('Winter embroidery'),
        property: 'period',
        value: { text: 'Vampiric' },
      },
    ]);
    expect(approved()).toEqual(['5A 901', '5A 914', 'Vampiric']);
  } finally {
    svc.close();
  }
});
