/**
 * C1.2 (ADR 0100): what the Settings page tells the owner about defaults that changed in code.
 *
 * - A layered list setting (`./layered-lists.ts`): the defaults added or changed since the owner last saved or
 *   acknowledged it ("New since you last looked").
 * - A scalar setting the owner has overridden on the dashboard: "the default changed from X to Y since you set this",
 *   until acknowledged. Nothing else changes: the owner's value still wins.
 *
 * The record of what the owner had seen is kept beside the setting (`dash.settingmeta.<KEY>`); a stored value from
 * before C1.2 gets one at the start ({@link baselineScalarDefaults}), with this version's default, so no notice is
 * invented for it.
 */
import type { Db } from '../db/open.js';
import {
  layeredListDef,
  newSinceSeen,
  readMeta,
  writeMeta,
  type NewDefault,
  type SettingMeta,
} from './layered-lists.js';
import { CFG_PREFIX, CONFIG_REGISTRY, editableHere, type SettingEntry } from './registry.js';

type Plain = number | boolean | string | null;

export interface DefaultChange {
  readonly from: Plain;
  readonly to: Plain;
}

/** Whether a scalar setting can carry a default-changed notice: stored under `dash.cfg.`, with a default. */
export function tracksScalarDefault(e: SettingEntry): boolean {
  return editableHere(e) && e.legacy === null && e.scope === 'env' && !layeredListDef(e.key);
}

/** The notice of a scalar the owner overrode, or null. */
export function scalarDefaultChange(
  e: SettingEntry,
  meta: SettingMeta | null,
  overridden: boolean,
): DefaultChange | null {
  if (!overridden || !tracksScalarDefault(e) || !meta || !('defaultAtSet' in meta)) return null;
  const from = meta.defaultAtSet ?? null;
  const to = e.default;
  if (from === to) return null;
  if ('acknowledged' in meta && meta.acknowledged === to) return null;
  return { from, to };
}

/** The defaults new to the owner in a layered list setting. */
export function listNews(key: string, meta: SettingMeta | null): NewDefault[] {
  const def = layeredListDef(key);
  return def ? newSinceSeen(def, meta?.seen) : [];
}

/**
 * At each start: a scalar stored on the dashboard without a record of the default it was set against gets this
 * version's (the default it had cannot be known; no notice is invented). Idempotent. Returns how many it recorded.
 */
export function baselineScalarDefaults(db: Pick<Db, 'prepare'>, nowMs: number): number {
  let rows: { key: string }[];
  try {
    rows = db.prepare("SELECT key FROM runtime_settings WHERE key LIKE 'dash.cfg.%'").all() as {
      key: string;
    }[];
  } catch {
    return 0;
  }
  const stored = new Set(rows.map((r) => r.key.slice(CFG_PREFIX.length)));
  let n = 0;
  for (const e of CONFIG_REGISTRY) {
    if (!stored.has(e.key) || !tracksScalarDefault(e)) continue;
    const meta = readMeta(db, e.key);
    if (meta && 'defaultAtSet' in meta) continue;
    writeMeta(db, e.key, { ...(meta ?? {}), defaultAtSet: e.default }, 'system', nowMs);
    n++;
  }
  return n;
}

/** The settings that want the owner's attention (news in a list, a changed default under an override). */
export function settingsNeedingAttention(
  db: Pick<Db, 'prepare'>,
  overridden: (key: string) => boolean,
): string[] {
  const out: string[] = [];
  for (const e of CONFIG_REGISTRY) {
    if (!editableHere(e) || e.legacy !== null || e.scope !== 'env') continue;
    const meta = readMeta(db, e.key);
    if (layeredListDef(e.key)) {
      if (listNews(e.key, meta).length > 0) out.push(e.key);
    } else if (scalarDefaultChange(e, meta, overridden(e.key))) out.push(e.key);
  }
  return out;
}
