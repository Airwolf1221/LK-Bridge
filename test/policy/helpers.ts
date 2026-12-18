/**
 * Harness for the policy tests: the LK harness (FakeClock, mock LK with the stateful model, SQLite in a temp file) with
 * the real policy layer on it, and helpers to create principals (PATs on a profile) the way the bridge does. W7a.5
 * (ADR 0145): the job engine it was the gate and proposal sink of has gone.
 */
import type { AuthEventLogger } from '../../src/auth/events.js';
import { PatService } from '../../src/auth/pats.js';
import { AuthStore } from '../../src/auth/store.js';
import { defaultPolicySettings, type PolicySettings } from '../../src/config/policy.js';
import type { Db } from '../../src/db/open.js';
import {
  createPolicy,
  type Policy,
  type Principal,
  type ProfileKind,
  type Scope,
} from '../../src/policy/index.js';
import { harness, type Harness, type LkHandle } from '../support/lk-harness.js';

export const noEvents: AuthEventLogger = () => {};

/** Creates a PAT on profile `label` (created at `scope` if absent) and returns its principal. */
export function makePat(
  db: Db,
  policy: Policy,
  label: string,
  scope: Scope,
  now: () => number,
  kind: ProfileKind = 'other',
): { principal: Principal; patId: string; token: string; profileId: string } {
  const existing = policy.store.getProfileByLabel(label);
  const profile = existing ?? policy.commands.createProfile('owner', { label, kind, scope });
  const pats = new PatService({
    store: new AuthStore(db),
    event: noEvents,
    now: () => Math.floor(now() / 1000),
  });
  const created = pats.create({ name: `${label} token`, profileId: profile.id });
  const resolved = policy.store.lookupPrincipal(created.pat.id)!;
  return {
    principal: resolved.principal,
    patId: created.pat.id,
    token: created.token,
    profileId: profile.id,
  };
}

export interface PolicyRig {
  readonly h: Harness;
  /** The current "process": its database connection, LK client and projects runtime. */
  e: LkHandle;
  policy: Policy;
  db: Db;
  /** Simulates a process restart: a new connection and a new policy layer on the same database file. */
  restart(o?: { crash?: boolean }): void;
  close(): Promise<void>;
}

export async function policyRig(o: { policy?: Partial<PolicySettings> } = {}): Promise<PolicyRig> {
  const h = await harness();
  const build = () => {
    const e = h.newHandle();
    const policy = createPolicy({ db: e.db, clock: h.clock, settings: defaultPolicySettings(o.policy) });
    return { db: e.db, policy, e };
  };
  const first = build();
  const rig: PolicyRig = {
    h,
    e: first.e,
    policy: first.policy,
    db: first.db,
    restart(r = {}) {
      if (r.crash) rig.e.crash();
      const next = build();
      rig.e = next.e;
      rig.policy = next.policy;
      rig.db = next.db;
    },
    async close() {
      await h.close();
    },
  };
  return rig;
}
