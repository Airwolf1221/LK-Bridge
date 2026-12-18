/**
 * Errors of the owner command layer. `code` is stable; `message` is for people. W7a.5 (ADR 0145): the proposal
 * workflow's codes went with it.
 */
export type PolicyErrorCode =
  | 'NOT_OWNER'
  | 'INVALID_INPUT'
  | 'PROFILE_EXISTS'
  | 'PROFILE_NOT_FOUND'
  /** ADR 0081 amendment 6: a profile with an active connection (or one being set up) cannot be deleted. */
  | 'PROFILE_IN_USE'
  | 'CONNECTION_NOT_FOUND'
  | 'CONNECTION_ACTIVE';

export class PolicyError extends Error {
  override readonly name = 'PolicyError';
  constructor(
    readonly code: PolicyErrorCode,
    message: string,
    /** More for the dashboard (a profile in use: how many connections). */
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
  }

  toJSON(): Record<string, unknown> {
    return { name: this.name, code: this.code, message: this.message, ...this.details };
  }
}
