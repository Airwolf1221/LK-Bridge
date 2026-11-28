/**
 * R4 (docs/reviews/r4.md): the world of the R4 tests of automation's proposal path (`runProposals`), which runs every
 * code that is not mechanical. F5b's automation world (the REAL server, runtime, engine and the Arkona pack with its
 * Repository Automation governance, against the mock LegendKeeper) with the proposal-only codes at their defaults, and
 * F7d's Iuno: her Character Core and her Art page, whose identity copies are empty, so `owner_identity_copy_drift`
 * (default Propose, Apply allowed: `applyDirect`) has one finding with a fix after the audit.
 */
import { automationWorld, type AutomationWorld } from './world.js';
import { C, IDENTITY_KEYS } from '../packs/world.js';
import { SidebarModel } from '../resources/world.js';
import { ART_KEYS, setRowOf } from '../f7d/world.js';
import { PROJECT } from '../tools/helpers.js';

export { PROJECT };

export const IDENTITY_CODE = 'owner_identity_copy_drift';
export const IUNO = { index: 'iunoidx1', core: 'iunocore', art: 'iunoart1' } as const;
/** The Art page's rows the fix copies from the Core. */
export const COPIES = [
  'Canonical Display Name',
  'Family / Surname',
  'Personal / Given Name',
  'Naming Culture',
  'Aliases',
] as const;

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

export async function identityWorld(): Promise<AutomationWorld> {
  const x = await automationWorld({
    artCodes: true,
    seed: (world) => {
      const r = world.repo;
      r.seed({ id: IUNO.index, name: '[INDEX] Iuno', parentId: C.qishen });
      r.seed({
        id: IUNO.core,
        name: '[BSRC] Iuno - Character Core',
        parentId: IUNO.index,
        referenceType: 'Character Core',
      });
      r.seed({
        id: IUNO.art,
        name: '[BSRC] Iuno - Character Art',
        parentId: IUNO.index,
        referenceType: 'Character Art',
      });
    },
  });
  x.sidebars.page(
    IUNO.core,
    kv(IUNO.core, IDENTITY_KEYS, {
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
  x.sidebars.page(
    IUNO.art,
    kv(IUNO.art, ART_KEYS, { ...canon, Subject: 'Iuno', 'Reference Type': 'Character Art' }),
  );
  const snap = await x.stack.runtime.snapshots.full(PROJECT, 'manual');
  if (/MISSING/.test(snap.summary ?? '')) throw new Error(`the full snapshot: ${snap.summary}`);
  await x.stack.runtime.audits.settled();
  const run = await x.stack.runtime.audits.run(PROJECT, 'manual');
  if (run.state !== 'succeeded') throw new Error(`the audit: ${run.summary}`);
  return x;
}

/**
 * The Art page's copies emptied again "in the app" (after a fix wrote them), and the code's run items forgotten, so the
 * next run acts on the (still open) finding afresh.
 */
export function resetIdentity(x: AutomationWorld): void {
  for (const k of COPIES) setRowOf(x, IUNO.art, k, '');
  x.stack.db.prepare('DELETE FROM automation_run_items WHERE code = ?').run(IDENTITY_CODE);
}
