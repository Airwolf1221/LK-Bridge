/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any -- parsed JSON evidence */
/**
 * R4 B8: "Keeps its own identity", the owner's ruling for an `owner_identity_copy_drift` page that differs from its
 * identity page on purpose (live: Mehrana al-Khalid's two incarnations; the owner rejected the copy proposals and
 * acknowledged the findings). On the Audits page beside F6c's "Keep it here"; it silences the finding for that page until
 * the page's identity rows or its identity page's change. F7d's Iuno world (test/f7d/identity-copy-drift.test.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ownerHttp } from '../automation/helpers.js';
import { automationWorld } from '../automation/world.js';
import { C, GENERAL_KEYS, IDENTITY_KEYS } from '../packs/world.js';
import { PROJECT, type OwnersWorld } from '../packs/owners-world.js';
import { SidebarModel } from '../resources/world.js';
import { ART_KEYS, setRowOf } from './world.js';

const I = {
  index: 'iunoidx1',
  core: 'iunocore',
  art: 'iunoart1',
  bio: 'iunobio1',
  rel: 'iunorel1',
  teoIndex: 'teoidx01',
  teo: 'teocore1',
  teoArt: 'teoart01',
} as const;

let x: OwnersWorld;
const kv = (id: string, keys: readonly string[], v: Record<string, string>) => [
  SidebarModel.kv(
    `kv${id}`.slice(0, 8),
    'PROPERTIES',
    keys.map((k) => [k, v[k] ?? ''] as [string, string]),
  ),
  SidebarModel.links(`dp${id}`.slice(0, 8), 'Dependencies', []),
  SidebarModel.links(`rl${id}`.slice(0, 8), 'Related Sources', []),
];
const canon = {
  Status: 'Authoritative',
  'Continuity Type': 'CANON',
  Continuity: 'Main',
  Inheritance: 'None',
};

beforeAll(async () => {
  // Each audit below takes a full snapshot: limits well above the mock's minute, so none waits for budget.
  const big = { 'key-min': 100_000, 'key-hour': 1_000_000, 'key-day': 10_000_000, 'project-hour': 1_000_000 };
  x = await automationWorld({
    env: { LK_TIER_LIMITS: JSON.stringify(big) },
    limits: big,
    artCodes: true,
    seed: (world) => {
      const r = world.repo;
      r.seed({ id: I.index, name: '[INDEX] Iuno', parentId: C.qishen });
      r.seed({
        id: I.core,
        name: '[BSRC] Iuno - Character Core',
        parentId: I.index,
        referenceType: 'Character Core',
      });
      r.seed({
        id: I.art,
        name: '[BSRC] Iuno - Character Art',
        parentId: I.index,
        referenceType: 'Character Art',
      });
      r.seed({
        id: I.bio,
        name: '[BSRC] Iuno - Biography',
        parentId: I.index,
        referenceType: 'Character Biography',
      });
      r.seed({
        id: I.rel,
        name: '[BSRC] Iuno & Teo - Relationship',
        parentId: I.index,
        referenceType: 'Joint Character Relationship Reference',
      });
      r.seed({ id: I.teoIndex, name: '[INDEX] Teo Varr', parentId: C.qishen });
      r.seed({
        id: I.teo,
        name: '[BSRC] Teo Varr - Character Core',
        parentId: I.teoIndex,
        referenceType: 'Character Core',
      });
      r.seed({
        id: I.teoArt,
        name: '[BSRC] Teo Varr - Character Art',
        parentId: I.teoIndex,
        referenceType: 'Character Art',
      });
    },
  });
  const sb = x.sidebars;
  // Her Core, as the owner's evidence has it (24 November 2026).
  sb.page(
    I.core,
    kv(I.core, IDENTITY_KEYS, {
      ...canon,
      Subject: 'Iuno',
      'Canonical Display Name': 'Iuno',
      'Family / Surname': 'Aela',
      'Personal / Given Name': 'Iunoreuna',
      'Naming Culture': 'Vitran',
      Aliases: 'Iunoreuna Aela',
      'Reference Type': 'Character Core',
      'Temporal Scope': '5A 880 - 5A 931',
    }),
  );
  // Iuno - Character Art, made by the bridge before F7d: every copy empty (and Temporal Scope, which is not a copy).
  sb.page(I.art, kv(I.art, ART_KEYS, { ...canon, Subject: 'Iuno', 'Reference Type': 'Character Art' }));
  // A page whose template has only the general rows: its Subject agrees, the copies it lacks are not judged.
  sb.page(
    I.bio,
    kv(I.bio, GENERAL_KEYS, { ...canon, Subject: 'Iuno', 'Reference Type': 'Character Biography' }),
  );
  // A relationship (two characters'): not a copy of one identity.
  sb.page(
    I.rel,
    kv(I.rel, GENERAL_KEYS, {
      ...canon,
      Subject: 'Iuno & Teo',
      'Reference Type': 'Joint Character Relationship Reference',
    }),
  );
  // Teo: every copy in step, only Temporal Scope differing (not a copy): no finding.
  const teo = {
    ...canon,
    Subject: 'Teo Varr',
    'Canonical Display Name': 'Teo Varr',
    'Family / Surname': 'Varr',
    'Personal / Given Name': 'Teo',
    'Naming Culture': 'Vitran',
  };
  sb.page(
    I.teo,
    kv(I.teo, IDENTITY_KEYS, {
      ...teo,
      'Reference Type': 'Character Core',
      'Temporal Scope': '5A 900 - 5A 931',
    }),
  );
  sb.page(
    I.teoArt,
    kv(I.teoArt, ART_KEYS, {
      ...teo,
      'Reference Type': 'Character Art',
      'Temporal Scope': '5A 925 - 5A 930',
    }),
  );
  await audit();
});
afterAll(async () => x?.close());

async function audit(): Promise<void> {
  const r = await x.stack.runtime.snapshots.full(PROJECT, 'manual');
  expect(r.summary ?? '', r.summary).not.toMatch(/MISSING/);
  await x.stack.runtime.audits.settled();
  const run = await x.stack.runtime.audits.run(PROJECT, 'manual');
  expect(run.state, run.summary).toBe('succeeded');
}
const open = () =>
  x.stack.runtime.audits.store.list(PROJECT, {
    code: ['owner_identity_copy_drift'],
    state: 'open',
    limit: 100,
  }).findings;

describe('R4 B8: “Keeps its own identity”', () => {
  it('silences the finding for that page until its identity rows or its identity page’s change', async () => {
    const http = ownerHttp(x);
    // A page that differs on purpose (as Mehrana al-Khalid's two incarnations do): the copy names her other life.
    setRowOf(x, I.art, 'Canonical Display Name', 'Iuno the Second');
    await audit();
    const f = open().find((y) => y.pageId === I.art)!;
    expect(f, JSON.stringify(open())).toBeDefined();
    expect(typeof (f.evidence as any).state).toBe('string');
    expect(f.message).toMatch(/Keeps its own identity/);

    // A reason is required; another code cannot be kept this way.
    const none = await http.post(`/audits/findings/${f.id}/keep-identity`, {
      confirm: true,
      reason: ' ',
    });
    expect(none.status).toBe(400);
    const k = await http.post(`/audits/findings/${f.id}/keep-identity`, {
      confirm: true,
      reason: 'her second life carries its own name',
    });
    expect(k.status, JSON.stringify(k.json)).toBe(200);
    expect(k.json.finding.state).toBe('gone');
    expect(k.json.ruling).toMatchObject({ pageId: I.art, identityId: I.core });
    expect(x.stack.runtime.policy.store.listAudit({ action: 'audits.keep_identity' })).toHaveLength(1);

    // Silent while both pages are as they were.
    await audit();
    expect(open().some((y) => y.pageId === I.art)).toBe(false);

    // The identity page changes: the ruling has lapsed, the page is reported again.
    setRowOf(x, I.core, 'Personal / Given Name', 'Iunoreuna II');
    await audit();
    expect(open().some((y) => y.pageId === I.art)).toBe(true);
  }, 180_000);

  it('a ruling made on the page’s rows lapses when the page’s own rows change', async () => {
    const http = ownerHttp(x);
    const f = open().find((y) => y.pageId === I.art)!;
    const k = await http.post(`/audits/findings/${f.id}/keep-identity`, {
      confirm: true,
      reason: 'her second life carries its own name',
    });
    expect(k.status, JSON.stringify(k.json)).toBe(200);
    await audit();
    expect(open().some((y) => y.pageId === I.art)).toBe(false);
    setRowOf(x, I.art, 'Naming Culture', 'Fujimatsuan');
    await audit();
    expect(open().some((y) => y.pageId === I.art)).toBe(true);
  }, 180_000);

  it('refuses another finding code (NOT_KEEPABLE)', async () => {
    const http = ownerHttp(x);
    const other = x.stack.runtime.audits.store
      .list(PROJECT, { state: 'open', limit: 200 })
      .findings.find((y) => y.code !== 'owner_identity_copy_drift');
    if (!other) return;
    const r = await http.post(`/audits/findings/${other.id}/keep-identity`, {
      confirm: true,
      reason: 'not this kind',
    });
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.json)).toMatch(/NOT_KEEPABLE/);
  });
});
