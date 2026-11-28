/**
 * R4 A4-03 (harness only; no product code): the per-project switches a sandbox check's later steps rely on, switched on
 * in its TEMPORARY database. The copy carries the owner's own switches (`copyBridgeState` copies the project's
 * settings), and a switch the owner has turned off on `test` makes its audit code report nothing, so the step that reads
 * its findings would fail with a misleading count. The bridge's own database is never written.
 */
import type { Runtime } from '../../src/runtime.js';

/** The switches (`true` once each is on), with the copied values in words for the step's report line. */
export function switchOnInCopy(rt: Runtime, projectId: string, keys: readonly string[]): string {
  const copied = rt.projects.list().find((p) => p.id === projectId)?.settings as
    Readonly<Record<string, unknown>> | undefined;
  const words = keys.map((k) => {
    const v = copied?.[k];
    return `${k} ${v === false ? 'off' : v === true ? 'on' : 'not set (on)'}`;
  });
  for (const k of keys) rt.projects.setSetting(projectId, k, true);
  return `copied switches: ${words.join(', ')}; each on in the temporary database`;
}
