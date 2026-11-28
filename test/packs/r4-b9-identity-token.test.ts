/**
 * R4 B9 (ADR 0069, the owner's answer 1 of 23 November 2026): an outdated identity tag is a fixable correction. A race
 * or culture token the page's facts no longer give (the previous value's own token, after a rename or a changed fact)
 * is removed by the retag engine, the facts' token in its place, rather than kept as an owner exception; the audit
 * reports it as `identity_token_outdated` with that correction as its fix (the retag engine's own write path); the
 * automation code of the same name is eligible and Off by default, and `retag_correction` leaves such pages to it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT } from '../discover/world.js';
import { ARKONA_PACK } from '../../src/packs/arkona.js';
import { retagPage, type RetagContext, type RetagPageInput } from '../../src/packs/retag/engine.js';
import { approve } from './world.js';
import { PROJECT, retagWorld, type RetagWorld } from './retag-world.js';

/** The engine's context and a page, as test/packs/retag-engine.test.ts builds them. */
const CTX: RetagContext = {
  rules: ARKONA_PACK.rules,
  lifecycle: {
    status: { authoritative: 'Authoritative', working: 'Working', archived: 'Archived' },
    tags: { canon: 'CANON', working: 'Working', archived: 'Archived' },
    fields: { status: 'Status', continuityType: 'Continuity Type' },
  },
  tagRules: { position: 'lead', au: { continuityType: 'AU', tag: 'AU' }, source: null },
  referenceTypeRow: 'Reference Type',
  governanceIds: new Set(['govpage1']),
};
const CANON_FACTS = {
  Status: 'Authoritative',
  'Continuity Type': 'CANON',
  Continuity: 'Main',
  Inheritance: 'None',
};
function page(o: { rawName?: string; tags: string[]; facts: Record<string, string> }): RetagPageInput {
  return {
    id: 'page0001',
    rawName: o.rawName ?? '[BSRC] Test - Polity Reference',
    kind: 'bsrc',
    tags: o.tags,
    facts: new Map(
      Object.entries({ ...CANON_FACTS, ...o.facts }).map(([k, v]) => [
        k.toLowerCase(),
        { text: v, count: 1 },
      ]),
    ),
    lifecycle: null,
    ancestors: ['AI REPOSITORY'],
    area: null,
    templateId: null,
    packRecord: null,
    owner: null,
  };
}

const core = (tags: string[], race: string, culture: string | null) =>
  page({
    rawName: '[BSRC] Odile Marr - Character Core',
    tags,
    facts: {
      'Reference Type': 'Character Core',
      'Race / Species': race,
      ...(culture !== null ? { 'Naming Culture': culture } : {}),
    },
  });

describe('the retag engine: an outdated identity token is a correction (R4 B9)', () => {
  it('a culture token the facts no longer give: removed, the facts’ token in its place', () => {
    const v = retagPage(core(['CANON', 'Character', 'Human', 'Menkheti'], 'Human', 'Canthan'), CTX);
    expect(v.disposition).toBe('correction');
    expect(v.proposed).toEqual(['CANON', 'Character', 'Human', 'Canthan']);
    expect(v.exceptions).toEqual([]);
    expect(v.removals).toEqual([
      expect.objectContaining({ tag: 'Menkheti', outdatedIdentity: { slot: 'culture', now: 'Canthan' } }),
    ]);
  });

  it('a race token likewise', () => {
    const v = retagPage(core(['CANON', 'Character', 'Human', 'Canthan'], 'High Human', 'Canthan'), CTX);
    expect(v.disposition).toBe('correction');
    expect(v.proposed).toEqual(['CANON', 'Character', 'High Human', 'Canthan']);
    expect(v.removals).toEqual([
      expect.objectContaining({ tag: 'Human', outdatedIdentity: { slot: 'race', now: 'High Human' } }),
    ]);
  });

  it('a held slot (no Naming Culture) still holds its token off, as before; not an outdated one', () => {
    const v = retagPage(core(['CANON', 'Character', 'Human', 'Menkheti'], 'Human', null), CTX);
    expect(v.removals.find((r) => r.tag === 'Menkheti')).toMatchObject({
      why: expect.stringMatching(/slot is held/) as unknown,
    });
    expect(v.removals.some((r) => r.outdatedIdentity !== undefined)).toBe(false);
  });

  it('a culture token on a page that is no identity page stays the owner’s exception', () => {
    const v = retagPage(
      page({ tags: ['CANON', 'Polity', 'Menkheti'], facts: { 'Reference Type': 'Polity Reference' } }),
      CTX,
    );
    expect(v.disposition).toBe('exception');
    expect(v.exceptions.map((e) => e.tag)).toEqual(['Menkheti']);
  });
});

const DESK = 'b9desk01';
const ODILE = 'b9odile1';
const ROWS: [string, string][] = [
  ['Status', 'Authoritative'],
  ['Continuity Type', 'CANON'],
  ['Continuity', 'Main'],
  ['Inheritance', 'None'],
  ['Race / Species', 'Human'],
  // Renamed or corrected since the tag was set: the facts now give Canthan.
  ['Naming Culture', 'Canthan'],
];

let w: RetagWorld;
const rt = () => w.stack.runtime;
const open = (code: string) =>
  rt()
    .audits.store.list(PROJECT, { code: [code as never], state: 'open', limit: 500 })
    .findings.filter((f) => f.pageId === ODILE);

beforeAll(async () => {
  w = await retagWorld({
    seed: (world) => {
      const r = world.repo;
      r.seed({ id: DESK, name: '[INDEX] Identity Tag Desk', parentId: ROOT });
      r.seed({
        id: ODILE,
        name: '[BSRC] Odile Marr - Character Core',
        parentId: DESK,
        tags: ['CANON', 'Character', 'Human', 'Menkheti'],
        referenceType: 'Character Core',
      });
      for (const [k, v] of ROWS) r.outside.setRow(ODILE, k, v);
    },
  });
  await w.snapshot();
}, 180_000);
afterAll(async () => w?.close());

describe('the audit reports it with its fix; the automation code is Off by default (R4 B9)', () => {
  it('identity_token_outdated, its fix the correction; not repeated as outside the grammar or missing', () => {
    const [f] = open('identity_token_outdated');
    expect(
      f,
      JSON.stringify(
        rt()
          .audits.store.list(PROJECT, { limit: 50 })
          .findings.map((x) => x.code),
      ),
    ).toBeDefined();
    expect(f!.message).toMatch(
      /“Menkheti” is the previous value's identity tag: the page's facts now give “Canthan” \(culture\)/,
    );
    expect(f!.fix).toMatchObject({
      kind: 'identity_token',
      args: {
        current: ['CANON', 'Character', 'Human', 'Menkheti'],
        proposed: ['CANON', 'Character', 'Human', 'Canthan'],
      },
    });
    for (const code of ['tags_outside_definition', 'missing_required_tags', 'retag_exception'])
      expect(open(code), code).toEqual([]);
  });

  it('the fix through the retag write path: the page written once, read back with the facts’ token', async () => {
    const [f] = open('identity_token_outdated');
    const before = w.stack.mock.calls.length;
    const r = await rt().audits.proposeFix('owner', PROJECT, f!.id, {});
    if (r.status === 'proposal_captured') {
      const done = await approve(w, r.proposalId);
      expect(done.job?.status, JSON.stringify(done.job?.lastError)).toBe('succeeded');
    } else {
      expect(r.status).toBe('job_submitted');
      if (r.status === 'job_submitted') {
        const job = await rt().engine.wait(PROJECT, r.jobId, 30_000);
        expect(job?.status, JSON.stringify(job?.lastError)).toBe('succeeded');
      }
    }
    const writes = w.stack.mock.calls.slice(before).filter((c) => c.method !== 'GET');
    expect(writes).toHaveLength(1);
    expect(w.repo.live(ODILE)!.tags).toEqual(['CANON', 'Character', 'Human', 'Canthan']);
  });

  it('the automation code: listed, eligible (Off, Propose or Apply), Off by default', () => {
    const c = rt()
      .automation.codes(PROJECT)
      .find((x) => x.code === 'identity_token_outdated');
    expect(c).toBeDefined();
    expect(c!.mode).toBe('off');
    expect(c!.modes).toEqual(['off', 'propose', 'apply']);
  });
});
