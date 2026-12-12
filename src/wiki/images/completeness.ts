/**
 * W2b (ADR 0108; design, migration C): the completeness report. The switch-over (W3) is blocked until it is clean:
 *
 * 1. every LegendKeeper image the import listed (the asset library, document images, map base images and sidebar
 *    images) is held locally;
 * 2. every image block in the wiki's current content opens a local file (the file is on disk, and its bytes hash to
 *    its name), and every image entity's file does;
 * 3. no LegendKeeper image address remains in the wiki's current content or records.
 *
 * History (revisions, changes, and past runs' reports) is counted separately: it records what the wiki held before
 * the images were local, which is not content, and does not block. Reads only; writes nothing.
 */
import type { Db } from '../../db/open.js';
import { DEFAULT_LK_ASSET_HOSTS } from '../../lk/constants.js';
import { WikiImageFiles } from './store.js';

export interface CompletenessReport {
  readonly wiki: string;
  readonly clean: boolean;
  /** One plain sentence: clean, or what is wrong. */
  readonly verdict: string;
  readonly checkedAt: string;
  readonly imageDir: string;
  readonly assets: {
    total: number;
    local: number;
    missing: { ref: string; asset: string | null; origins: string[]; why: string }[];
    refused: { ref: string; asset: string | null; origins: string[]; why: string }[];
  };
  readonly blocks: {
    total: number;
    local: number;
    awaiting: { document: string; block: string; asset: string | null }[];
    broken: { document: string; block: string; file: string; problem: 'missing' | 'corrupt' | 'unknown' }[];
  };
  readonly files: { total: number; missing: string[]; corrupt: string[] };
  readonly addresses: {
    hosts: string[];
    /** Current content and records holding an address: table, column and row (uid or key). */
    current: { table: string; column: string; row: string }[];
    /** History rows holding one (not blocking). */
    history: { table: string; rows: number }[];
  };
}

const HISTORY = new Set(['revisions', 'changes', 'import_runs']);
const LIMIT = 200;

interface Options {
  readonly hosts?: readonly string[];
  /** Hash every file (slow on a large store; default true). False: existence only. */
  readonly verifyBytes?: boolean;
}

export function completenessReport(
  db: Db,
  wiki: string,
  imageDir: string,
  o: Options = {},
): CompletenessReport {
  const hosts = [...(o.hosts ?? DEFAULT_LK_ASSET_HOSTS)];
  const w = db.prepare<[string], { id: number }>('SELECT id FROM wikis WHERE slug = ?').get(wiki);
  if (!w) throw new Error(`The wiki “${wiki}” does not exist.`);
  const files = new WikiImageFiles(db, imageDir);
  const fileState = new Map<string, 'ok' | 'missing' | 'corrupt'>();
  const check = (sha: string) => {
    let s = fileState.get(sha);
    if (!s) {
      s = o.verifyBytes === false ? (files.present(sha) ? 'ok' : 'missing') : files.verify(sha);
      fileState.set(sha, s);
    }
    return s;
  };
  // 1. LegendKeeper images.
  const lk = db
    .prepare(
      'SELECT lk_ref, asset_id, origins, state, reason FROM image_lk WHERE wiki_id = ? ORDER BY lk_ref',
    )
    .all(w.id) as {
    lk_ref: string;
    asset_id: string | null;
    origins: string;
    state: string;
    reason: string;
  }[];
  const assets: CompletenessReport['assets'] = { total: lk.length, local: 0, missing: [], refused: [] };
  for (const r of lk) {
    if (r.state === 'local') {
      assets.local++;
      continue;
    }
    const e = { ref: r.lk_ref, asset: r.asset_id, origins: JSON.parse(r.origins) as string[], why: r.reason };
    (r.state === 'refused' ? assets.refused : assets.missing).push(e);
  }
  // 2. Image blocks in current content, and image entities' files.
  const known = new Set(
    (db.prepare('SELECT sha256 FROM image_files').all() as { sha256: string }[]).map((r) => r.sha256),
  );
  const blocks: CompletenessReport['blocks'] = { total: 0, local: 0, awaiting: [], broken: [] };
  const rows = db
    .prepare(
      `SELECT b.uid, b.content, d.uid AS doc FROM blocks b JOIN documents d ON d.id = b.document_id
        WHERE d.wiki_id = ? AND b.deleted = 0 AND d.deleted = 0 AND json_extract(b.content, '$.type') = 'image'`,
    )
    .iterate(w.id) as Iterable<{ uid: string; content: string; doc: string }>;
  for (const r of rows) {
    const c = JSON.parse(r.content) as { type: string; state?: string; file?: string; asset?: string };
    if (c.type !== 'image') continue;
    blocks.total++;
    if (c.state !== 'local' || !c.file) {
      blocks.awaiting.push({ document: r.doc, block: r.uid, asset: c.asset ?? null });
      continue;
    }
    const s = known.has(c.file) ? check(c.file) : 'unknown';
    if (s === 'ok') blocks.local++;
    else blocks.broken.push({ document: r.doc, block: r.uid, file: c.file, problem: s });
  }
  const entityFiles = db
    .prepare('SELECT DISTINCT file_sha256 AS f FROM images WHERE wiki_id = ? ORDER BY f')
    .all(w.id) as { f: string }[];
  const filesReport: CompletenessReport['files'] = { total: entityFiles.length, missing: [], corrupt: [] };
  for (const { f } of entityFiles) {
    const s = check(f);
    if (s === 'missing') filesReport.missing.push(f);
    else if (s === 'corrupt') filesReport.corrupt.push(f);
  }
  // 3. Addresses: every text column of every table, current and history apart.
  const current: CompletenessReport['addresses']['current'] = [];
  const history: CompletenessReport['addresses']['history'] = [];
  const tables = (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts%' ORDER BY name",
      )
      .all() as { name: string }[]
  ).map((t) => t.name);
  const like = hosts.map((h) => `%${h}%`);
  for (const t of tables) {
    const all = db.prepare(`PRAGMA table_info("${t}")`).all() as { name: string; type: string; pk: number }[];
    const cols = all.filter((c) => c.type === '' || /TEXT/i.test(c.type));
    if (!cols.length || !like.length) continue;
    // The row's handle: its uid, else its primary key's columns (a WITHOUT ROWID table has no rowid).
    const pk = all.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
    const keyExpr = all.some((c) => c.name === 'uid')
      ? '"uid"'
      : pk.length
        ? pk.map((c) => `"${c.name}"`).join(" || ' ' || ")
        : 'rowid';
    for (const c of cols) {
      const where = like.map(() => `"${c.name}" LIKE ?`).join(' OR ');
      if (HISTORY.has(t)) {
        const n = (
          db.prepare(`SELECT count(*) AS n FROM "${t}" WHERE ${where}`).get(...like) as { n: number }
        ).n;
        if (n) history.push({ table: `${t}.${c.name}`, rows: n });
        continue;
      }
      let sql = `SELECT ${keyExpr} AS k FROM "${t}" WHERE (${where})`;
      // A deleted block or document is history, not content.
      if ((t === 'blocks' || t === 'documents') && all.some((x) => x.name === 'deleted'))
        sql += ' AND deleted = 0';
      for (const r of db.prepare(`${sql} LIMIT ${LIMIT}`).all(...like) as { k: unknown }[])
        current.push({ table: t, column: c.name, row: String(r.k) });
    }
  }
  const problems: string[] = [];
  if (assets.missing.length)
    problems.push(`${assets.missing.length} LegendKeeper images are not held locally`);
  if (assets.refused.length)
    problems.push(`${assets.refused.length} LegendKeeper images could not be stored`);
  if (blocks.awaiting.length) problems.push(`${blocks.awaiting.length} image blocks still await download`);
  if (blocks.broken.length) problems.push(`${blocks.broken.length} image blocks do not open a local file`);
  if (filesReport.missing.length)
    problems.push(`${filesReport.missing.length} image files are missing from disk`);
  if (filesReport.corrupt.length)
    problems.push(`${filesReport.corrupt.length} image files do not match their fingerprint`);
  if (current.length)
    problems.push(
      `${current.length} places in the wiki's content or records still hold a LegendKeeper image address`,
    );
  if (lk.length === 0) problems.push('no image pass has run on this wiki yet');
  const clean = problems.length === 0;
  return {
    wiki,
    clean,
    verdict: clean
      ? `Clean: all ${assets.total} LegendKeeper images are held locally, all ${blocks.total} image blocks open a local file, and no LegendKeeper image address remains in the wiki's content or records.`
      : `Not clean: ${problems.join('; ')}. The switch-over (W3) stays blocked until this report is clean.`,
    checkedAt: new Date().toISOString(),
    imageDir,
    assets,
    blocks,
    files: filesReport,
    addresses: { hosts, current, history },
  };
}

/** The report as text for the owner. */
export function summariseCompleteness(r: CompletenessReport): string {
  const lines = [
    `Image completeness of the wiki “${r.wiki}” (${r.checkedAt}), files in ${r.imageDir}`,
    '',
    r.verdict,
    '',
    `LegendKeeper images: ${r.assets.total} listed, ${r.assets.local} local, ${r.assets.missing.length} missing, ${r.assets.refused.length} refused.`,
    `Image blocks: ${r.blocks.total} in current content, ${r.blocks.local} open a local file, ${r.blocks.awaiting.length} awaiting download, ${r.blocks.broken.length} broken.`,
    `Image files: ${r.files.total} used by image entities, ${r.files.missing.length} missing, ${r.files.corrupt.length} corrupt.`,
    `LegendKeeper image addresses (${r.addresses.hosts.join(', ')}): ${r.addresses.current.length} in current content or records; in history (not blocking): ${r.addresses.history.map((h) => `${h.table} ${h.rows}`).join(', ') || 'none'}.`,
  ];
  const list = <T>(title: string, xs: readonly T[], f: (x: T) => string) => {
    if (!xs.length) return;
    lines.push('', `${title}:`);
    for (const x of xs.slice(0, 50)) lines.push(`  - ${f(x)}`);
    if (xs.length > 50) lines.push(`  … and ${xs.length - 50} more (--json for all)`);
  };
  list(
    'Missing',
    r.assets.missing,
    (x) => `${x.asset ? `asset ${x.asset}` : x.ref} (${x.origins.join(', ')}): ${x.why}`,
  );
  list(
    'Refused',
    r.assets.refused,
    (x) => `${x.asset ? `asset ${x.asset}` : x.ref} (${x.origins.join(', ')}): ${x.why}`,
  );
  list('Awaiting download', r.blocks.awaiting, (x) => `block ${x.block} in document ${x.document}`);
  list(
    'Broken',
    r.blocks.broken,
    (x) => `block ${x.block} in document ${x.document}: file ${x.file} ${x.problem}`,
  );
  list('Files missing', r.files.missing, (x) => x);
  list('Files corrupt', r.files.corrupt, (x) => x);
  list('Addresses', r.addresses.current, (x) => `${x.table}.${x.column} ${x.row}`);
  return lines.join('\n');
}
