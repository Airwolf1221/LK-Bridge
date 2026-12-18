/** Shared types of the policy layer (docs/policy.md). */
import type { Principal } from './principal.js';

export const SCOPES = ['read', 'propose', 'write'] as const;
/**
 * `read`: reads only. `write`: writes run (within every guard). `propose` is kept for stored profiles: since W7a.5 (ADR
 * 0145) there are no proposals, and the wiki treats it as it always has (its own revisions are the review).
 */
export type Scope = (typeof SCOPES)[number];

export const PROFILE_KINDS = ['claude', 'chatgpt', 'gemini', 'claude-code', 'other'] as const;
export type ProfileKind = (typeof PROFILE_KINDS)[number];

/**
 * How a kind is shown to the owner (the Clients page, the consent page). The kinds that existed before `gemini` keep
 * showing as stored; only Gemini has a proper name, so far (a fix-list item: the others are not yet title-cased).
 */
export function profileKindLabel(kind: string): string {
  return kind === 'gemini' ? 'Gemini' : kind;
}

export function isScope(v: unknown): v is Scope {
  return typeof v === 'string' && (SCOPES as readonly string[]).includes(v);
}

export function isProfileKind(v: unknown): v is ProfileKind {
  return typeof v === 'string' && (PROFILE_KINDS as readonly string[]).includes(v);
}

export interface Profile {
  readonly id: string;
  readonly label: string;
  readonly kind: ProfileKind;
  readonly scope: Scope;
  /** v2 B2: whether the connections on this profile are shown the low-level tools in tools/list (default false). */
  readonly showLowLevelTools: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** The only actor allowed to run owner commands. Typed so that no agent-facing code can pass anything else. */
export type OwnerActor = 'owner';

/** Who an MCP request acts for, resolved from the server-issued token, with its live scope. */
export interface ResolvedPrincipal {
  readonly principal: Principal;
  readonly profileId: string;
  readonly scope: Scope;
  /** v2 B2: the profile's `showLowLevelTools`, read live. */
  readonly showLowLevelTools: boolean;
  /** False when the grant or PAT is revoked or expired. */
  readonly active: boolean;
}
