/**
 * Policy settings (chunk 2b, docs/policy.md): the policy cache. W7a.5 (ADR 0145) retired the proposal settings
 * (POLICY_PROPOSAL_EXPIRY_DAYS, POLICY_EXPIRY_SWEEP_SECONDS, POLICY_PROPOSAL_RETENTION_DAYS) with the proposals.
 */
import * as z from 'zod';

export interface PolicySettings {
  /** How long a principal's scope may be cached. At most 1 s; any change through the bridge clears it at once. */
  readonly cacheMs: number;
}

export function defaultPolicySettings(overrides: Partial<PolicySettings> = {}): PolicySettings {
  const s: PolicySettings = { cacheMs: overrides.cacheMs ?? 1000 };
  if (!(s.cacheMs >= 0 && s.cacheMs <= 1000)) throw new PolicyConfigError(['cacheMs must be 0-1000']);
  return s;
}

export class PolicyConfigError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid policy configuration:\n - ${issues.join('\n - ')}`);
    this.name = 'PolicyConfigError';
  }
}

/** Exported for the settings registry (v3 F8, ADR 0073): no settings remain since W7a.5. */
export const POLICY_ENV_SCHEMA = z.object({});

/** The policy settings (none are read from the environment since W7a.5). */
export function loadPolicyConfig(_env: NodeJS.ProcessEnv = process.env): PolicySettings {
  return defaultPolicySettings();
}
