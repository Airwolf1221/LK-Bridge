/**
 * The policy layer at `/mcp`: the request's principal (from the server-issued token only) and per-principal tool lists.
 * Nothing here can change a scope, a token or a proposal's decision (those are owner commands, commands.ts). W7a.2
 * (ADR 0145): the two agent-facing proposal tools (`bridge_proposal_status` and its retired name) are withdrawn; W7a.5:
 * the proposals went with the job engine, and so did `mcpOrigin`, the engine origin of a tool call.
 */
import type { CallerIdentity } from '../auth/bearer.js';
import type { McpAccessControl } from '../mcp/server.js';
import type { LivePolicyGate } from './gate.js';

/** Resolves a caller to its principal and live scope through the gate's (≤ 1 s) cache. */
export function createMcpAccessControl(gate: LivePolicyGate): McpAccessControl {
  return {
    resolve(caller: CallerIdentity | undefined) {
      const id = caller?.principalId;
      if (!id) return undefined;
      const r = gate.resolve(id);
      if (!r?.active) return undefined;
      return { principal: r.principal, scope: r.scope, showLowLevelTools: r.showLowLevelTools };
    },
  };
}
