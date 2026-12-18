/**
 * Who acts: a connection's principal, or the bridge itself. W7a.5 (ADR 0145): moved here from the retired job engine
 * (`src/jobs/types.ts`), unchanged; the policy layer resolves a connection to one (`gate.resolve`).
 */
export interface Principal {
  readonly principalId: string;
  readonly profile: string;
  readonly label: string;
}

/** The bridge's own work (and the owner's on the dashboard). */
export const SYSTEM_PRINCIPAL: Principal = Object.freeze({
  principalId: 'system',
  profile: 'system',
  label: 'System',
});
