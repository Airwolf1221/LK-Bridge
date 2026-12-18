/**
 * The live policy gate: a connection's principal and its live profile and scope, read from the database (cached for
 * at most one second, and the cache is dropped on any change made through the bridge), so a scope change applies to
 * existing connections at once, with no reconnection. The MCP server resolves every request through it (`mcp.ts`), and
 * the wiki's tools act on the scope it gives.
 *
 * W7a.5 (ADR 0145): the gate no longer authorises LegendKeeper operations: the job engine it stood in front of, the
 * proposals it routed writes to and the approval tokens it honoured have gone. What is left is the resolution.
 */
import type { PolicyStore } from './store.js';
import type { ResolvedPrincipal, Scope } from './types.js';

export interface PolicyGateOptions {
  readonly store: PolicyStore;
  /** At most 1000 ms (default 1000). */
  readonly cacheMs?: number;
  readonly now?: () => number;
}

/** The message an agent sees when its connection is read-only. */
export function readOnlyReason(profile: string): string {
  return (
    `this connection is read-only (profile "${profile}" has scope "read"). ` +
    'The bridge owner can change the profile’s scope in the LK-Bridge dashboard.'
  );
}

export class LivePolicyGate {
  private readonly cache = new Map<
    string,
    { at: number; version: number; value: ResolvedPrincipal | undefined }
  >();
  private readonly cacheMs: number;
  private readonly now: () => number;

  constructor(private readonly o: PolicyGateOptions) {
    this.cacheMs = Math.min(Math.max(o.cacheMs ?? 1000, 0), 1000);
    this.now = o.now ?? o.store.now;
  }

  /** The principal's live profile and scope (≤ 1 s cache, cleared by any change through the store). */
  resolve(principalId: string): ResolvedPrincipal | undefined {
    const now = this.now();
    const version = this.o.store.version;
    const hit = this.cache.get(principalId);
    if (hit && hit.version === version && now - hit.at < this.cacheMs) return hit.value;
    const value = this.o.store.lookupPrincipal(principalId);
    if (this.cache.size > 10_000) this.cache.clear();
    this.cache.set(principalId, { at: now, version, value });
    return value;
  }

  /** The live scope of a principal, or undefined when it is unknown or inactive. */
  scopeOf(principalId: string): Scope | undefined {
    const r = this.resolve(principalId);
    return r?.active ? r.scope : undefined;
  }
}

export function createPolicyGate(o: PolicyGateOptions): LivePolicyGate {
  return new LivePolicyGate(o);
}
