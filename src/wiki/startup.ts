/**
 * What the wiki does each time it is opened by the running bridge (at start):
 * the upgrades it has not had yet (src/wiki/upgrades.ts, once each, recorded), then the checks that run at every start
 * (the held-names recheck). Each part is said in the log with its counts; a part that fails is logged and leaves things
 * as they were.
 */
import { recheckHeldNames } from './checks/held-names.js';
import type { WikiService } from './service.js';
import { runUpgrades, type UpgradeContext, type UpgradeReport } from './upgrades.js';

export interface StartupLog {
  info(o: object, m: string): void;
  warn(o: object, m: string): void;
}

export interface StartupReport {
  readonly upgrades: readonly UpgradeReport[];
  readonly heldNames: { readonly checked: number; readonly resolved: number } | null;
}

export function startupPasses(svc: WikiService, log?: StartupLog, ctx: UpgradeContext = {}): StartupReport {
  let upgrades: UpgradeReport[] = [];
  try {
    upgrades = runUpgrades(svc, undefined, ctx);
    // PERF-4 (issue #279, part 4): each pass's time (`ms`) on its line, so the owner can see what the start spends.
    for (const u of upgrades)
      log?.info({ upgrade: u.name, ...u.counts, ms: u.ms }, `wiki upgrade: ${u.words}`);
  } catch (e) {
    log?.warn(
      { err: e instanceof Error ? e.message : String(e) },
      'wiki: an upgrade failed (nothing of it was kept)',
    );
  }
  // ADR 0114, amended in W4c: the open “a name not held then” findings checked again under the held-names rule.
  let heldNames: StartupReport['heldNames'] = null;
  try {
    const held = recheckHeldNames(svc.store);
    heldNames = { checked: held.checked, resolved: held.resolved.length };
    if (held.checked)
      log?.info(
        { checked: held.checked, resolved: held.resolved.length },
        'wiki: “a name not held then” findings checked again under the held-names rule',
      );
  } catch (e) {
    log?.warn({ err: e instanceof Error ? e.message : String(e) }, 'wiki: the held-names recheck failed');
  }
  return { upgrades, heldNames };
}
