/**
 * The owner command layer: plain functions for chunk 5's dashboard routes to call after it has authenticated the
 * owner (session cookie + CSRF). Every function takes `actor: 'owner'` first, every change writes an `audit_log` row
 * and emits a `policy` event, and NONE of this is reachable from MCP: no MCP tool imports this module
 * (test/policy/no-agent-escalation.test.ts enumerates every registered tool and checks).
 */
import { withArchivedNote } from '../db/lk-archive-record.js';
import type { AuthStore } from '../auth/store.js';
import type { JobOrigin } from '../jobs/types.js';
import type { ConnectionManager } from './connections.js';
import { PolicyError } from './errors.js';
import type { ProposalDetail, ProposalService } from './proposals.js';
import {
  AUTO_REMOVE_DAYS_KEY,
  STALE_AFTER_DAYS_KEY,
  type AuditRow,
  type ConnectionView,
  type PolicyStore,
  type RemovedConnection,
} from './store.js';
import {
  isProfileKind,
  isScope,
  type OwnerActor,
  type Profile,
  type ProfileKind,
  type ProposalFilter,
  type ProposalView,
  type Scope,
} from './types.js';

export interface ProfileSummary extends Profile {
  /** Active grants and PATs using the profile. */
  readonly connections: number;
}

export interface BulkResult {
  readonly id: string;
  readonly ok: boolean;
  readonly state?: string;
  /**
   * The proposal was passed over by design, not refused for a fault: a canonical proposal in the ordinary bulk Approve
   * (it needs "accept as canon"). The result still has `ok: false` and the reason in `error`.
   */
  readonly skipped?: boolean;
  readonly error?: { readonly code: string; readonly message: string };
}

export interface OwnerCommands {
  listProfiles(actor: OwnerActor): ProfileSummary[];
  createProfile(
    actor: OwnerActor,
    input: { readonly label: string; readonly kind: ProfileKind; readonly scope?: Scope },
  ): Profile;
  /**
   * ADR 0081 amendment 6: deletes (hides) a profile. Refused while any active connection uses it (`PROFILE_IN_USE`: the
   * owner moves or revokes those first) or one is being set up on it. The row, its id and its label stay for history.
   * Audited `profile.delete`. A profile made again later (the default PAT profile on next use) is a new one.
   */
  deleteProfile(actor: OwnerActor, profileId: string): Profile;
  setScope(actor: OwnerActor, profileId: string, scope: Scope): Profile;
  /** v2 B2: shows or hides the low-level tools for a profile's connections. Audited as `profile.set_low_level_tools`. */
  setShowLowLevelTools(actor: OwnerActor, profileId: string, show: boolean): Profile;
  getDefaultScope(actor: OwnerActor): Scope;
  setDefaultScope(actor: OwnerActor, scope: Scope): Scope;
  listGrantsAndPats(actor: OwnerActor): ConnectionView[];
  /** Moves a grant or PAT to another profile (for example out of `legacy`). */
  setConnectionProfile(actor: OwnerActor, connectionId: string, profileId: string): ConnectionView;
  /** Revokes a grant (`grant_…`: its refresh and access tokens) or a PAT (`pat_…`). */
  revoke(actor: OwnerActor, connectionId: string): boolean;
  /**
   * Hotfix (ADR 0033): removes a REVOKED or EXPIRED connection: its credentials are deleted and a tombstone keeps its
   * name for history. An active connection is refused (`CONNECTION_ACTIVE`). Audited `connection.remove`.
   */
  removeConnection(actor: OwnerActor, connectionId: string): RemovedConnection;
  /** Removes every revoked and expired connection in one transaction; returns how many. */
  removeInactiveConnections(actor: OwnerActor): { removed: number; ids: string[] };
  /** Revokes the stale connections of one profile (audited `connection.revoke`, `via: 'stale'`). */
  revokeStaleConnections(actor: OwnerActor, profileId: string): string[];
  /** Days after which revoked and expired connections are removed automatically (0 = never; default 30). */
  getAutoRemoveDays(actor: OwnerActor): number;
  setAutoRemoveDays(actor: OwnerActor, days: number): number;
  /** Days of disuse after which an active connection is "stale" (0 = never; default 14). */
  getStaleAfterDays(actor: OwnerActor): number;
  setStaleAfterDays(actor: OwnerActor, days: number): number;
  /** v2 A1: `filter.project` is one project's id or `ALL_PROJECTS`. */
  listProposals(actor: OwnerActor, filter: ProposalFilter): ProposalView[];
  getProposal(actor: OwnerActor, id: string): ProposalDetail;
  /** v3 F3d (ADR 0058): `items`, a selection of a proposal made of items (closed: its dependencies selected too). */
  approve(
    actor: OwnerActor,
    id: string,
    opts?: { readonly items?: readonly string[] },
  ): Promise<ProposalView>;
  /** v2 C2a: "Approve and accept as canon", the only approval of a proposal flagged requiresCanonicalApproval. */
  approveAsCanon(
    actor: OwnerActor,
    id: string,
    opts?: { readonly items?: readonly string[] },
  ): Promise<ProposalView>;
  /** v3 F3d (ADR 0058): "propose these again": a new proposal of the items left out of an approved one. */
  reproposeOmitted(
    actor: OwnerActor,
    id: string,
    origin: JobOrigin,
  ): Promise<{ readonly proposalId: string; readonly summary: string | null }>;
  reject(actor: OwnerActor, id: string, reason?: string): ProposalView;
  /** Ordinary approval for each id. A canonical proposal is skipped (`skipped: true`), and stays pending. */
  bulkApprove(actor: OwnerActor, ids: readonly string[]): Promise<BulkResult[]>;
  /**
   * "Accept selected as canon": `approveAsCanon` for each id, one at a time, in order. An ordinary proposal is refused
   * (`NOT_CANONICAL`, "ordinary proposal; use Approve") and stays pending. Each accepted one is audited on its own as
   * `proposal.approve_as_canon`, with `bulk: true`.
   */
  bulkApproveAsCanon(actor: OwnerActor, ids: readonly string[]): Promise<BulkResult[]>;
  bulkReject(actor: OwnerActor, ids: readonly string[], reason?: string): BulkResult[];
  listAudit(
    actor: OwnerActor,
    filter?: { limit?: number; before?: number; beforeId?: number; action?: string },
  ): AuditRow[];
}

export interface OwnerCommandDeps {
  readonly store: PolicyStore;
  readonly proposals: ProposalService;
  readonly authStore: AuthStore;
  readonly connections: ConnectionManager;
}

function assertOwner(actor: unknown): asserts actor is OwnerActor {
  if (actor !== 'owner') throw new PolicyError('NOT_OWNER', 'Only the owner can do this');
}

function validDays(days: unknown): number {
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > 3650) {
    throw new PolicyError('INVALID_INPUT', 'Days is a whole number from 0 to 3650 (0 = never)');
  }
  return days;
}

const errorOf = (e: unknown) =>
  e instanceof PolicyError
    ? { code: e.code, message: e.message }
    : { code: 'ERROR', message: e instanceof Error ? e.message : String(e) };

export function createOwnerCommands(d: OwnerCommandDeps): OwnerCommands {
  const { store, proposals } = d;
  const nowSec = () => Math.floor(store.now() / 1000);

  const connection = (id: string): ConnectionView => {
    const c = store.listConnections().find((x) => x.id === id);
    if (!c) throw new PolicyError('CONNECTION_NOT_FOUND', `No grant or personal access token ${id}`);
    return c;
  };

  /**
   * v3 F5a (ADR 0067, H4): a bulk decision never touches a proposal whose job is running (approved, executing): it is
   * passed over, and listed with why, before anything is tried.
   */
  const runningRefusal = (id: string): BulkResult | null => {
    const st = proposals.state(id);
    return st === 'approved' || st === 'executing'
      ? {
          id,
          ok: false,
          skipped: true,
          state: st,
          error: {
            code: 'PROPOSAL_RUNNING',
            message: 'its job is running: it was decided already and is left alone',
          },
        }
      : null;
  };
  const commands: OwnerCommands = {
    listProfiles(actor) {
      assertOwner(actor);
      const counts = new Map<string, number>();
      for (const c of store.listConnections()) {
        if (c.active && c.profileId) counts.set(c.profileId, (counts.get(c.profileId) ?? 0) + 1);
      }
      return store.listProfiles().map((p) => ({ ...p, connections: counts.get(p.id) ?? 0 }));
    },

    createProfile(actor, input) {
      assertOwner(actor);
      if (!isProfileKind(input.kind))
        throw new PolicyError('INVALID_INPUT', `Unknown profile kind: ${String(input.kind)}`);
      if (input.scope !== undefined && !isScope(input.scope)) {
        throw new PolicyError('INVALID_INPUT', `Unknown scope: ${String(input.scope)}`);
      }
      const p = store.insertProfile(input);
      store.audit('owner', 'profile.create', p.id, undefined, p);
      return p;
    },

    deleteProfile(actor, profileId) {
      assertOwner(actor);
      return store.tx(() => {
        const profile = store.getProfile(profileId);
        if (!profile) throw new PolicyError('PROFILE_NOT_FOUND', `No profile ${profileId}`);
        const active = store.listConnections().filter((c) => c.active && c.profileId === profileId).length;
        const pending = store.pendingCodesForProfile(profileId, nowSec());
        if (active > 0 || pending > 0) {
          const n = active + pending;
          throw new PolicyError(
            'PROFILE_IN_USE',
            `“${profile.label}” still has ${n === 1 ? 'an active connection' : `${String(n)} active connections`}` +
              `${pending > 0 ? ' (one being set up)' : ''}. Move ${n === 1 ? 'it' : 'them'} to another profile or revoke ` +
              `${n === 1 ? 'it' : 'them'} first.`,
            { connections: n },
          );
        }
        store.softDeleteProfile(profileId);
        store.audit('owner', 'profile.delete', profileId, profile, { deleted: true });
        return profile;
      });
    },

    setScope(actor, profileId, scope) {
      assertOwner(actor);
      const { before, after } = store.updateScope(profileId, scope);
      store.audit('owner', 'profile.set_scope', profileId, { scope: before.scope }, { scope: after.scope });
      return after;
    },

    setShowLowLevelTools(actor, profileId, show) {
      assertOwner(actor);
      if (typeof show !== 'boolean')
        throw new PolicyError('INVALID_INPUT', 'showLowLevelTools is true or false');
      const { before, after } = store.updateShowLowLevelTools(profileId, show);
      store.audit(
        'owner',
        'profile.set_low_level_tools',
        profileId,
        { showLowLevelTools: before.showLowLevelTools },
        { showLowLevelTools: after.showLowLevelTools },
      );
      return after;
    },

    getDefaultScope(actor) {
      assertOwner(actor);
      return store.defaultScope();
    },

    setDefaultScope(actor, scope) {
      assertOwner(actor);
      const before = store.defaultScope();
      store.writeDefaultScope(scope, 'owner');
      store.audit('owner', 'policy.set_default_scope', 'default_scope', { scope: before }, { scope });
      return scope;
    },

    listGrantsAndPats(actor) {
      assertOwner(actor);
      return store.listConnections();
    },

    setConnectionProfile(actor, connectionId, profileId) {
      assertOwner(actor);
      const before = connection(connectionId);
      const profile = store.getProfile(profileId);
      if (!profile) throw new PolicyError('PROFILE_NOT_FOUND', `No profile ${profileId}`);
      const table = before.type === 'grant' ? 'auth_token_families' : 'auth_pats';
      const key = before.type === 'grant' ? 'family_id' : 'id';
      store.db.prepare(`UPDATE ${table} SET profile_id = ? WHERE ${key} = ?`).run(profileId, connectionId);
      store.bump();
      store.audit(
        'owner',
        'connection.set_profile',
        connectionId,
        { profileId: before.profileId },
        { profileId },
      );
      return connection(connectionId);
    },

    revoke(actor, connectionId) {
      assertOwner(actor);
      const before = connection(connectionId);
      const done =
        before.type === 'grant'
          ? d.authStore.revokeFamily(connectionId, 'revoked_by_owner', nowSec())
          : d.authStore.revokePat(connectionId, nowSec());
      store.bump();
      if (done)
        store.audit('owner', 'connection.revoke', connectionId, { active: before.active }, { active: false });
      return done;
    },

    removeConnection(actor, connectionId) {
      assertOwner(actor);
      return d.connections.remove(connectionId, 'owner');
    },

    removeInactiveConnections(actor) {
      assertOwner(actor);
      return d.connections.removeInactive('owner');
    },

    revokeStaleConnections(actor, profileId) {
      assertOwner(actor);
      if (!store.getProfile(profileId)) throw new PolicyError('PROFILE_NOT_FOUND', `No profile ${profileId}`);
      return d.connections.revokeStale(profileId);
    },

    getAutoRemoveDays(actor) {
      assertOwner(actor);
      return store.autoRemoveDays();
    },

    setAutoRemoveDays(actor, days) {
      assertOwner(actor);
      const before = store.autoRemoveDays();
      store.writeSetting(AUTO_REMOVE_DAYS_KEY, validDays(days), 'owner');
      store.audit('owner', 'policy.set_auto_remove_days', AUTO_REMOVE_DAYS_KEY, { days: before }, { days });
      return days;
    },

    getStaleAfterDays(actor) {
      assertOwner(actor);
      return store.staleAfterDays();
    },

    setStaleAfterDays(actor, days) {
      assertOwner(actor);
      const before = store.staleAfterDays();
      store.writeSetting(STALE_AFTER_DAYS_KEY, validDays(days), 'owner');
      store.audit('owner', 'policy.set_stale_after_days', STALE_AFTER_DAYS_KEY, { days: before }, { days });
      return days;
    },

    listProposals(actor, filter) {
      assertOwner(actor);
      return proposals.list(filter);
    },

    getProposal(actor, id) {
      assertOwner(actor);
      const p = proposals.detail(id);
      if (!p)
        // OPS4 (ADR 0136): a proposal moved to the LegendKeeper-era archive says where it went.
        throw new PolicyError(
          'PROPOSAL_NOT_FOUND',
          withArchivedNote(store.db, 'proposal', id, `Proposal ${id}`, `No proposal ${id}`),
        );
      return p;
    },

    approve(actor, id, opts) {
      assertOwner(actor);
      return proposals.approve(actor, id, opts?.items ? { items: opts.items } : {});
    },

    approveAsCanon(actor, id, opts) {
      assertOwner(actor);
      return proposals.approveAsCanon(actor, id, opts?.items ? { items: opts.items } : {});
    },

    reproposeOmitted(actor, id, origin) {
      assertOwner(actor);
      return proposals.reproposeOmitted(actor, id, origin);
    },

    reject(actor, id, reason) {
      assertOwner(actor);
      return proposals.reject(actor, id, reason);
    },

    async bulkApprove(actor, ids) {
      assertOwner(actor);
      const out: BulkResult[] = [];
      // One at a time, in order: each approval re-reads its targets, and an earlier one may change a later one's.
      for (const id of new Set(ids)) {
        const running = runningRefusal(id);
        if (running) {
          out.push(running);
          continue;
        }
        try {
          const p = await proposals.approve(actor, id);
          out.push({ id, ok: p.state === 'executing' || p.state === 'executed', state: p.state });
        } catch (e) {
          const skipped = e instanceof PolicyError && e.code === 'CANONICAL_APPROVAL_REQUIRED';
          out.push({
            id,
            ok: false,
            ...(skipped ? { skipped: true } : {}),
            state: proposals.state(id) ?? 'unknown',
            error: errorOf(e),
          });
        }
      }
      return out;
    },

    async bulkApproveAsCanon(actor, ids) {
      assertOwner(actor);
      const out: BulkResult[] = [];
      // One at a time, in order, exactly like bulkApprove: each approval re-reads its targets, and an earlier one may
      // change a later one's. The two kinds of approval stay distinct: an ordinary proposal is refused here.
      for (const id of new Set(ids)) {
        const running = runningRefusal(id);
        if (running) {
          out.push(running);
          continue;
        }
        try {
          const p = await proposals.approveAsCanon(actor, id, { bulk: true });
          out.push({ id, ok: p.state === 'executing' || p.state === 'executed', state: p.state });
        } catch (e) {
          const ordinary = e instanceof PolicyError && e.code === 'NOT_CANONICAL';
          out.push({
            id,
            ok: false,
            state: proposals.state(id) ?? 'unknown',
            error: ordinary
              ? { code: 'NOT_CANONICAL', message: 'ordinary proposal; use Approve' }
              : errorOf(e),
          });
        }
      }
      return out;
    },

    bulkReject(actor, ids, reason) {
      assertOwner(actor);
      const out: BulkResult[] = [];
      for (const id of new Set(ids)) {
        const running = runningRefusal(id);
        if (running) {
          out.push(running);
          continue;
        }
        try {
          out.push({ id, ok: true, state: proposals.reject(actor, id, reason).state });
        } catch (e) {
          out.push({ id, ok: false, state: proposals.state(id) ?? 'unknown', error: errorOf(e) });
        }
      }
      return out;
    },

    listAudit(actor, filter = {}) {
      assertOwner(actor);
      return store.listAudit(filter);
    },
  };
  return Object.freeze(commands);
}
