/**
 * The owner command layer: plain functions for chunk 5's dashboard routes to call after it has authenticated the
 * owner (session cookie + CSRF). Every function takes `actor: 'owner'` first, every change writes an `audit_log` row
 * and emits a `policy` event, and NONE of this is reachable from MCP: no MCP tool imports this module
 * (test/policy/no-agent-escalation.test.ts enumerates every registered tool and checks).
 */
import type { AuthStore } from '../auth/store.js';
import type { ConnectionManager } from './connections.js';
import { PolicyError } from './errors.js';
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
  type Scope,
} from './types.js';

export interface ProfileSummary extends Profile {
  /** Active grants and PATs using the profile. */
  readonly connections: number;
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
  listAudit(
    actor: OwnerActor,
    filter?: { limit?: number; before?: number; beforeId?: number; action?: string },
  ): AuditRow[];
}

export interface OwnerCommandDeps {
  readonly store: PolicyStore;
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

export function createOwnerCommands(d: OwnerCommandDeps): OwnerCommands {
  const { store } = d;
  const nowSec = () => Math.floor(store.now() / 1000);

  const connection = (id: string): ConnectionView => {
    const c = store.listConnections().find((x) => x.id === id);
    if (!c) throw new PolicyError('CONNECTION_NOT_FOUND', `No grant or personal access token ${id}`);
    return c;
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

    listAudit(actor, filter = {}) {
      assertOwner(actor);
      return store.listAudit(filter);
    },
  };
  return Object.freeze(commands);
}
