/**
 * W7a.1 (ADR 0145, "Keeping the frozen worlds current"): stores the current frozen worlds again, migrated forward to
 * today's schema, and with the named once-only passes run on them, as a later change wants them stored. The `before-*`
 * worlds are never refrozen: each is the older schema a migration test starts from.
 *
 *   npx tsx test/wiki/frozen/refreeze.ts                      every current world, migrated forward
 *   npx tsx test/wiki/frozen/refreeze.ts --pass <name> …      and each named pass of src/wiki/upgrades.ts, in order
 *   npx tsx test/wiki/frozen/refreeze.ts fixture maps         only those worlds
 *
 * It prints each world's schema before and after and its rows per table that changed, for the pull request: review
 * them as you would a migration's effect on a live wiki. The import's report each world was made with is kept.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Db } from '../../../src/db/open.js';
import { runUpgrades, UPGRADES } from '../../../src/wiki/upgrades.js';
import { frozenDb, frozenWiki, storeWorld, worldMeta, WORLDS, type WorldName } from './worlds.js';

/** The worlds a refreeze stores again: every one but the migration tests' older schemas. */
export const CURRENT_WORLDS = (Object.keys(WORLDS) as WorldName[]).filter((n) => !n.startsWith('before-'));

function counts(db: Db): Map<string, number> {
  const out = new Map<string, number>();
  for (const { name } of db
    .prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts_%' ORDER BY name",
    )
    .all())
    out.set(name, (db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number }).n);
  return out;
}

function main(argv: string[]): void {
  const passes: string[] = [];
  const names: WorldName[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--pass') passes.push(argv[++i] ?? '');
    else names.push(argv[i] as WorldName);
  }
  for (const n of names)
    if (!CURRENT_WORLDS.includes(n))
      throw new Error(`${n} is not a current frozen world (${CURRENT_WORLDS.join(', ')})`);
  const list = passes.map((p) => {
    const u = UPGRADES.find((x) => x.name === p);
    if (!u) throw new Error(`no once-only pass named ${p}`);
    return u;
  });
  for (const name of names.length ? names : CURRENT_WORLDS) {
    const meta = worldMeta(name);
    const was = frozenDb(name);
    const before = counts(was);
    was.close();
    const dir = mkdtempSync(join(tmpdir(), 'wiki-refreeze-'));
    const svc = frozenWiki(name, { imageDir: dir });
    const ran = runUpgrades(svc, list);
    const after = counts(svc.db);
    storeWorld(name, svc.db, meta.report, meta.images.length ? dir : undefined);
    svc.close();
    rmSync(dir, { recursive: true, force: true });
    const now = worldMeta(name).schema;
    const changed = [...new Set([...before.keys(), ...after.keys()])]
      .filter((t) => before.get(t) !== after.get(t))
      .map((t) => `${t} ${before.get(t) ?? '-'} → ${after.get(t) ?? '-'}`);
    process.stdout.write(
      `${name}: schema ${meta.schema.at(-1)} → ${now.at(-1)}; passes run: ${ran.map((r) => r.name).join(', ') || 'none'}\n` +
        (changed.length ? `  rows: ${changed.join('; ')}\n` : '  rows: unchanged\n'),
    );
  }
}

if (process.argv[1] && /refreeze\.ts$/.test(process.argv[1])) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  }
}
