/* eslint-disable @typescript-eslint/no-unsafe-assignment -- expect's asymmetric matchers */

/**
 * W2a.1 (ADR 0106): the import on a world in the real shapes (realshape.ts). The first real import (12 December 2026)
 * filed 1,591 of 1,592 pages as governance and made no entity, event, fact, life date or former name: the pack lists
 * its governance sources on the AI REPOSITORY root, and W2a's rule made every page under a listed id governance. These
 * tests hold the new rule, the chronology in its real shapes, the plan and the sanity guard.
 */
import { describe, expect, it } from 'vitest';
import { runImport } from '../../../src/wiki/import/importer.js';
import {
  governanceClaim,
  implausible,
  DEFAULT_GUARD,
  emptyPlan,
  countPage,
} from '../../../src/wiki/import/plan.js';
import { contentByKind, summarise } from '../../../src/wiki/import/report.js';
import { shadowCompare } from '../../../src/wiki/import/shadow.js';
import { BridgeReader } from '../../../src/wiki/import/source.js';
import { WikiService } from '../../../src/wiki/service.js';
import { PROJECT } from './fixture.js';
import { buildRealShaped, CHARACTERS, POLITIES } from './realshape.js';

const WIKI = 'arkona';

describe('the governance rule', () => {
  const listed = new Map([
    ['root', new Set(['tab1'])],
    ['notes', new Set<string>()],
  ]);
  const barriers = new Set(['root', 'canon']);
  const claim = (ids: string[], names: string[]) =>
    governanceClaim({ path: { ids, names }, listed, barrier: (id) => barriers.has(id), rootId: 'root' });

  it('is never inherited through the root or an area index', () => {
    expect(
      claim(['root', 'canon', 'chars', 'c1'], ['AI REPOSITORY', 'Main CANON', 'Characters', 'C1']),
    ).toBeNull();
    expect(claim(['root', 'x'], ['AI REPOSITORY', 'X'])).toBeNull();
  });

  it('a listed barrier gives only the tabs the pack names; a listed page gives all its tabs and its pages', () => {
    expect(claim(['root'], ['AI REPOSITORY'])).toEqual({
      id: 'root',
      name: 'AI REPOSITORY',
      how: 'itself',
      tabs: ['tab1'],
    });
    expect(claim(['root', 'notes'], ['AI REPOSITORY', 'Notes'])).toMatchObject({ how: 'itself', tabs: null });
    expect(claim(['root', 'notes', 'n1'], ['AI REPOSITORY', 'Notes', 'N1'])).toMatchObject({
      id: 'notes',
      how: 'ancestor',
    });
  });

  it('everything under the Repository Governance index is governance, whatever it holds', () => {
    expect(
      claim(['root', 'rg', 'sub', 'p'], ['AI REPOSITORY', 'Repository Governance', 'Sub', 'P']),
    ).toMatchObject({ id: 'rg', how: 'index' });
  });

  it('the guard: governance over its share, no entities, one disposition over its share', () => {
    const p = emptyPlan();
    for (let i = 0; i < 150; i++) countPage(p, 'governance', 'none', `P${i}`);
    countPage(p, 'root', 'none', 'AI REPOSITORY');
    const why = implausible(p, DEFAULT_GUARD);
    expect(why).toHaveLength(3);
    expect(why[0]).toMatch(/governance would claim 150 of 151 pages/);
    expect(why[1]).toMatch(/no entity/);
    expect(why[2]).toMatch(/governance, would take 150 of 151/);
    // A small world is not judged.
    expect(implausible(p, { ...DEFAULT_GUARD, minPages: 1000 })).toEqual([]);
  });
});

describe('a world in the real shapes', () => {
  it('the plan: governance is the root’s listed tabs and the Repository Governance index; canon is canon', async () => {
    const f = buildRealShaped();
    const svc = WikiService.open(':memory:');
    const r = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI, planOnly: true });
    // Nothing is written by a plan: not even the wiki.
    expect(() => svc.wiki(WIKI)).toThrow();
    expect(svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get()).toEqual({ n: 0 });
    const plan = r.plan!;
    expect(plan.pages).toBe(f.specs.size);
    expect(plan.pages).toBeGreaterThan(100);
    expect(r.refused).toEqual([]);
    expect(plan.governance.map((g) => [g.page, g.claimedBy.how, g.claimedBy.id])).toEqual([
      ['[BSRC] Agent Instructions', 'index', 'rg'],
      ['[INDEX] Repository Governance', 'index', 'rg'],
      ['AI REPOSITORY', 'itself', 'root'],
      ['Change Log', 'index', 'rg'],
    ]);
    expect(plan.governance.find((g) => g.id === 'root')!.claimedBy.tabs).toEqual([
      'bfrv43jr',
      'l41y28c8',
      'p5rcvxze',
      'xd9gzkel',
    ]);
    expect(plan.dispositions.canon!.count).toBe(CHARACTERS + POLITIES);
    expect(plan.dispositions.index!.count).toBe(CHARACTERS);
    expect(plan.dispositions.canon!.examples).toHaveLength(5);
    expect(plan.entities.byType).toMatchObject({ character: CHARACTERS, polity: POLITIES });
    expect(plan.table.canon).toMatchObject({ character: CHARACTERS, polity: POLITIES });
    expect(plan.dispositions.generated!.examples).toEqual(['[BSRC] Universal Chronology']);
    // Four timeline events (the placeholder is none), and the two table rows no event matches.
    expect(plan.events).toEqual({ total: 6, dated: 5, fromTableRows: 2, placeholders: 1 });
  });

  it('the import: entities, events with their dates and participants, life dates, former names, governance', async () => {
    const f = buildRealShaped();
    const svc = WikiService.open(':memory:');
    const r = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI });
    expect(r.refused).toEqual([]);
    expect(r.failures).toEqual([]);
    expect(r.entities.byType).toMatchObject({ character: CHARACTERS, polity: POLITIES, event: 6 });
    expect(r.facts.mapped).toBeGreaterThanOrEqual(CHARACTERS);
    // Governance: the root's four listed tabs and the index's pages; the root's unlisted tab is listed, not imported.
    expect(
      svc
        .governance(WIKI)
        .map((g) => g.name)
        .sort(),
    ).toEqual([
      'Agent Instructions',
      'Change Log',
      'Character Architecture',
      'Controlled Native Tagging Standard',
      'Repository Automation',
      'Source Formatting',
    ]);
    // W2a.2: the root's tab the pack does not name is a guide (material for agents), listed by name.
    expect(r.unlistedTabs).toEqual([{ name: 'Welcome', kind: 'guide' }]);
    expect(svc.wikiDocuments(WIKI, 'guide').map((g) => g.name)).toEqual(['Welcome']);
    // Events: dated at their precision; a participant from an lk://documents/ link and from a …/docs/ link.
    const present = svc.present(WIKI)!.date;
    const factsOf = (name: string) => svc.asOf(WIKI, name, present).facts;
    const participant = (name: string) =>
      factsOf(name)
        .filter((x) => x.property === 'participant')
        .map((x) => (x.value as { name: string }).name);
    expect(participant('Founding of Polity 01')).toEqual(['Polity 01']);
    expect(participant('Crowning of Character 01')).toEqual(['Character 01']);
    const ford = factsOf('The Red Ford').find((x) => x.property === 'date')!;
    expect((ford.value as { date: { kind: string } }).date.kind).toBe('bounded');
    // A table row with no timeline event: dated by its Date cell, said so; one with no date, listed.
    const silence = factsOf('The Silence of Polity 02');
    expect(silence.find((x) => x.property === 'date')).toMatchObject({
      value: { text: '5A 905' },
      note: 'from its chronology table row (no timeline event)',
    });
    expect(participant('The Silence of Polity 02')).toEqual(['Polity 02']);
    expect(r.events.undated).toEqual([{ event: 'A forgotten oath', why: 'no date in its table row' }]);
    expect(r.events).toMatchObject({ total: 6, dated: 5, fromTableRows: 2, placeholders: 1 });
    // Life dates (the gap is counted, not read) and a former name.
    expect(r.lifeDates.imported).toBe(3);
    expect(r.lifeDates.gaps).toBe(1);
    expect(r.lifeDates.unreadable).toEqual([]);
    expect(r.names.former).toBe(1);
    expect(svc.entity(WIKI, 'Old Polity Three').name).toBe('Polity 03');
    // Mentions in the table rows' cells are not in the wiki (the tables are generated); those in pages resolve.
    expect(r.mentions.unresolved).toEqual([]);
  });

  it('the shadow comparison matches, the root compared on its listed tabs alone', async () => {
    const f = buildRealShaped();
    const svc = WikiService.open(':memory:');
    await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI });
    const sh = await shadowCompare(svc, f.world, PROJECT, WIKI);
    expect(sh.differing).toEqual([]);
    expect(sh.pages.compared).toBe(4 + CHARACTERS * 2 + POLITIES);
  });

  it('the summary groups content not imported by kind and reason, and has the dispositions-by-type table', async () => {
    const f = buildRealShaped();
    const svc = WikiService.open(':memory:');
    const r = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI });
    expect(contentByKind(r)).toContainEqual({
      kind: 'sidebar tags (unsupported)',
      reason: expect.stringContaining('read from the tree instead'),
      count: 1,
      pages: 1,
    });
    const text = summarise(r);
    expect(text).toMatch(/Content not imported: .* by kind and reason:\n {2}- /);
    expect(text).toMatch(/Pages by type and disposition:\n {2}type +archived +canon/);
    expect(text).toMatch(/\n {2}character +· +40 +· +· +40 +· +· +1 +81\n/);
  });

  it('the guard refuses an implausible plan and writes nothing at all', async () => {
    // A listed page that is no barrier passes governance to its 30 pages: 35 of 145 pages (over 5%).
    const f = buildRealShaped({ styleNotes: 30 });
    const svc = WikiService.open(':memory:');
    const r = await runImport(svc, new BridgeReader(f.db), f.world, { wiki: WIKI });
    expect(r.refused).toHaveLength(1);
    expect(r.refused[0]).toMatch(
      /^governance would claim 35 of 145 pages .*claimed by Style Notes \(style, ancestor\) for 30/,
    );
    expect(() => svc.wiki(WIKI)).toThrow();
    expect(svc.db.prepare('SELECT COUNT(*) AS n FROM import_runs').get()).toEqual({ n: 0 });
    expect(summarise(r)).toMatch(/^REFUSED: /);
    // A check (dry run) reports it as a warning instead, and writes nothing to the wiki.
    const c = await runImport(svc, new BridgeReader(f.db), f.world, {
      wiki: WIKI,
      dryRun: true,
      kind: 'check',
    });
    expect(c.refused).toEqual([]);
    expect(c.warnings.some((w) => w.startsWith('Implausible plan: governance'))).toBe(true);
  });
});
