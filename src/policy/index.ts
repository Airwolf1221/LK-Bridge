/**
 * Public surface of `src/policy` (docs/policy.md): profiles and scopes, the live policy gate, the MCP access control
 * and the owner command layer.
 *
 * Wiring (the composition root):
 *
 * ```ts
 * const policy = createPolicy({ db, settings: loadPolicyConfig() });
 * buildServer({ ..., policy }) // consent profiles, per-principal tool lists
 * policy.commands             // owner commands for the admin routes (never for MCP)
 * ```
 *
 * W7a.5 (ADR 0145): proposals, the write gate and the approval tokens went with the job engine.
 */
import { AuthStore } from '../auth/store.js';
import type { ConsentProfiles } from '../auth/services.js';
import { defaultPolicySettings, type PolicySettings } from '../config/policy.js';
import type { Db } from '../db/open.js';
import type { Clock } from '../lk/governor/clock.js';
import type { McpAccessControl } from '../mcp/server.js';
import { createOwnerCommands, type OwnerCommands } from './commands.js';
import { createConnectionManager, type ConnectionManager } from './connections.js';
import { createConsentProfiles } from './consent.js';
import { createPolicyGate, type LivePolicyGate } from './gate.js';
import { createMcpAccessControl } from './mcp.js';
import { PolicyStore } from './store.js';

export interface CreatePolicyOptions {
  readonly db: Db;
  readonly settings?: PolicySettings;
  /** Milliseconds since the epoch (tests pass the FakeClock's `now`). */
  readonly now?: () => number;
  readonly clock?: Clock;
}

export interface Policy {
  readonly store: PolicyStore;
  readonly gate: LivePolicyGate;
  readonly consent: ConsentProfiles;
  /** Connection removal, the daily sweep, stale connections and replace-on-reconnect (ADR 0033). */
  readonly connections: ConnectionManager;
  readonly access: McpAccessControl;
  readonly commands: OwnerCommands;
}

export function createPolicy(o: CreatePolicyOptions): Policy {
  const settings = o.settings ?? defaultPolicySettings();
  const store = new PolicyStore(o.db, o.now ?? o.clock?.now.bind(o.clock) ?? (() => Date.now()));
  const gate = createPolicyGate({ store, cacheMs: settings.cacheMs });
  const authStore = new AuthStore(o.db);
  const connections = createConnectionManager({ store, authStore });
  return {
    store,
    gate,
    consent: createConsentProfiles(store, connections),
    connections,
    access: createMcpAccessControl(gate),
    commands: createOwnerCommands({ store, authStore, connections }),
  };
}

export {
  PolicyStore,
  validateLabel,
  formatDay,
  type AuditRow,
  type ConnectionView,
  type RemovedConnection,
  type PrincipalName,
  type PolicyEvent,
} from './store.js';
export { createConnectionManager, type ConnectionManager } from './connections.js';
export { LivePolicyGate, createPolicyGate, readOnlyReason } from './gate.js';
export { createOwnerCommands, type OwnerCommands, type ProfileSummary } from './commands.js';
export { createConsentProfiles, ensureProfile, suggestKind, DEFAULT_PAT_PROFILE } from './consent.js';
export { createMcpAccessControl } from './mcp.js';
export { PolicyError, type PolicyErrorCode } from './errors.js';
export * from './principal.js';
export * from './types.js';
