/** A refusal of the Skill Tree Builder's (T1, T2): an HTTP status, a stable code and the owner's or agent's words. */
export class SkillTreeError extends Error {
  override readonly name = 'SkillTreeError';
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
