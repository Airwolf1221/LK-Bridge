/**
 * R4 B5, end to end (F6b's world, the mock LegendKeeper): the stored template list is 10 days old and lacks the
 * "[NAV] AI Navigation" template the owner has made since. `create_index { role: "nav" }` reads the list again once,
 * finds the template and goes on, where it refused TEMPLATE_MISSING before. The list is saved, so the next call reads
 * nothing; a list read in the last minute is not read again. The daily `templates-refresh` job reads it at P3 and
 * says what it found.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ROOT } from '../discover/world.js';
import { ownerText } from './owners-world.js';
import { PROJECT, retagWorld, type RetagWorld } from './retag-world.js';
import { compactPackage } from './world.js';

vi.setConfig({ testTimeout: 180_000 });

const DESK = 'b5desk01';
const DAY = 86_400_000;
const NAV = /\[NAV\] AI Navigation/;

let w: RetagWorld;
beforeAll(async () => {
  w = await retagWorld({
    seed: (world) => world.repo.seed({ id: DESK, name: '[INDEX] Template Desk', parentId: ROOT }),
  });
});
afterAll(async () => w?.close());

const registry = () => w.stack.runtime.registry.forProject(PROJECT);
const stored = () =>
  registry()
    .store.templates()
    .templates.map((t) => t.name);
/** The bridge's listTemplates requests so far (the mock answers them at `…/templates/`). */
const templateReads = () => w.stack.mock.calls.filter((c) => /\/templates\/?(\?|$)/.test(c.path)).length;

/** The stored list as it was 10 days ago: without the template the owner made since ([NAV] by default). */
function staleList(missing: RegExp = NAV): void {
  const snap = registry().store.templates();
  registry().store.saveTemplates({
    templates: snap.templates.filter((t) => !missing.test(t.name)),
    error: null,
  });
  w.stack.db
    .prepare('UPDATE registry_state SET templates_read_at = ? WHERE project_id = ?')
    .run(Date.now() - 10 * DAY, PROJECT);
}

const navIndex = (name: string) =>
  w.call('create_index', { project: 'test', name, parent: DESK, role: 'nav', dryRun: true });

describe('a template made since the list was read (R4 B5)', () => {
  it('create_index { role: "nav" } reads the list again once, finds the template and plans with it', async () => {
    staleList();
    expect(stored().some((n) => NAV.test(n))).toBe(false);
    const before = templateReads();
    const r = await navIndex('Glass Routes');
    expect(r.isError, r.text).toBe(false);
    expect(r.text).not.toMatch(/TEMPLATE_MISSING/);
    expect(r.text).toMatch(/\[NAV\] Glass Routes/);
    expect(templateReads() - before).toBe(1);
    // Saved for every tool: the next call reads nothing.
    expect(stored().some((n) => NAV.test(n))).toBe(true);
    const again = await navIndex('Glass Roads');
    expect(again.isError, again.text).toBe(false);
    expect(templateReads() - before).toBe(1);
  });

  it('a list read in the last minute is not read again, and a template missing from it is refused', async () => {
    // The list was just read (the test above): the template is taken off the stored list only, as if missing in
    // LegendKeeper too; a refusal now reads nothing more.
    const snap = registry().store.templates();
    registry().store.saveTemplates({
      templates: snap.templates.filter((t) => !NAV.test(t.name)),
      error: null,
    });
    const before = templateReads();
    const r = await navIndex('Glass Paths');
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/TEMPLATE_MISSING/);
    expect(templateReads() - before).toBe(0);
  });

  it('arkona_create_owner (planOwner): the pack’s own template missing from a list 10 days old is read again', async () => {
    const POLITY = /AI Polity and Institution/;
    staleList(POLITY);
    expect(stored().some((n) => POLITY.test(n))).toBe(false);
    const before = templateReads();
    const r = await w.call('arkona_create_owner', {
      project: 'test',
      type: 'Institution',
      name: 'Mercury Exchange',
      descriptor: 'Institution Reference',
      nation: 'Al-Tibr',
      home: 'Al-Tibr',
      status: 'authoritative',
      referenceType: 'Institution Reference',
      scope: 'The mercury traders’ exchange of Al-Tibr',
      temporalScope: '4A 100 - 4A 300',
      markdown: ownerText('The mercury exchange of Al-Tibr.'),
      dryRun: true,
    });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).not.toMatch(/PACK_TEMPLATE_UNKNOWN|TEMPLATES_NOT_READ/);
    expect(templateReads() - before).toBe(1);
    expect(stored().some((n) => POLITY.test(n))).toBe(true);
  });

  it('arkona_create_character (planPackage): the same for a character package’s template', async () => {
    const COMPACT = /AI Compact Character Reference/;
    staleList(COMPACT);
    const before = templateReads();
    const r = await w.call('arkona_create_character', {
      project: 'test',
      ...compactPackage({ name: 'Template Check', dryRun: true }),
    });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).not.toMatch(/PACK_TEMPLATE_UNKNOWN|TEMPLATES_NOT_READ/);
    expect(templateReads() - before).toBe(1);
    expect(stored().some((n) => COMPACT.test(n))).toBe(true);
  });

  it('the daily templates-refresh job reads the list at P3 and says what it found', async () => {
    staleList();
    const { done } = w.stack.runtime.maintenance.scheduler.runNow('templates-refresh', PROJECT);
    const run = await done;
    expect(run?.outcome, JSON.stringify(run)).toBe('succeeded');
    expect(run?.detail).toMatch(/new: \[NAV\] AI Navigation/);
    expect(stored().some((n) => NAV.test(n))).toBe(true);
  });
});
