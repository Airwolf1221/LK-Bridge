/**
 * The policy layer at `/mcp`: the request's principal (from the server-issued token only) and per-principal tool lists.
 * Nothing here can change a scope, a token or a proposal's decision (those are owner commands, commands.ts). W7a.2
 * (ADR 0145): the two agent-facing proposal tools (`bridge_proposal_status` and its retired name) are withdrawn; the
 * proposals themselves stay until W7a.5.
 */
import type { CallerIdentity } from '../auth/bearer.js';
import { PolicyDeniedError } from '../jobs/errors.js';
import type { JobOrigin } from '../jobs/types.js';
import type { McpAccessControl, McpToolContext } from '../mcp/server.js';
import type { LivePolicyGate } from './gate.js';
import { currentWorkstream } from '../workstreams/context.js';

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

/**
 * The engine origin for an MCP tool call. Use it in every tool that calls the job engine: it carries the request's
 * principal and never `approvedBy` or an approval (the gate refuses those from agents). Throws when the request has
 * no principal, so a tool can never fall back to the `system` principal.
 */
export function mcpOrigin(ctx: McpToolContext, tool: string): JobOrigin {
  if (!ctx.principal) {
    throw new PolicyDeniedError(
      tool,
      'the connection is not known to the bridge, so it cannot act',
      'unknown',
    );
  }
  const ws = currentWorkstream();
  return {
    kind: 'mcp',
    ...(ctx.caller?.clientId ? { client: ctx.caller.clientId } : {}),
    tool,
    principal: ctx.principal,
    // v3 F5c (ADR 0069, H8): the call's workstream label (its argument, else the connection's default).
    ...(ws !== null ? { workstream: ws } : {}),
  };
}
