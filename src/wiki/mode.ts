/**
 * W3b (ADR 0114; W3 part 10): the wiki's mode, `WIKI_MODE`.
 *
 * - `shadow` (the default): LegendKeeper holds the canon. The shadow sync keeps the live wiki in step with it, and the
 *   live wiki refuses writes from agents and from the owner's Review actions (the trial wiki takes them).
 * - `primary`: the wiki holds the canon. The shadow sync stops; the import refuses to write into the wiki unless told
 *   `--rebuild` with the owner's confirmation; the wiki's write tools work on the live wiki; and the server's MCP
 *   instructions point to the wiki guide. W4b.2 (ADR 0121): LegendKeeper's AI REPOSITORY is frozen. Only the tools
 *   src/wiki/primary-tools.ts keeps stay on the MCP tool list (the rest stay in the code until W7), and the bridge's
 *   LegendKeeper automation stops (src/wiki/freeze.ts) but for the nightly full snapshot.
 *
 * The mode is read at start (a change needs a restart). The first start in primary records `primary_since` on each wiki
 * of the live file, so the switch-over check can say how to go back: before the first primary revision, set `shadow`
 * again; after it, restore the wiki backup and set `shadow`.
 */
import type { Db } from '../db/open.js';

export type WikiMode = 'shadow' | 'primary';

/**
 * W3b's list: LegendKeeper's content tools for the AI REPOSITORY, the ones that read or write its pages, their documents
 * and facts, the tree they hang in, and the raw API fallback that reaches the same content. W4b.2 (ADR 0121) widened the
 * withdrawal to every tool src/wiki/primary-tools.ts does not keep; these stay named as the core of it (a test checks
 * that none of them is kept).
 */
export const REPOSITORY_CONTENT_TOOLS: ReadonlySet<string> = new Set([
  'search',
  'get_resource',
  'read_document',
  'write_page',
  'update_document',
  'create_document',
  'delete_document',
  'create_resource',
  'create_bare_resource',
  'create_many_resources',
  'update_resource',
  'delete_resource',
  'move_resource',
  'restore_resource',
  'browse_repository_tree',
  'query_facts',
  'set_facts',
  'read_infobox',
  'set_infobox_row',
  'create_character',
  'create_index',
  'archive_page',
  'unarchive_page',
  'promote_page',
  'move_to_working',
  'arkona_create_character',
  'arkona_create_owner',
  'arkona_create_relationship',
  'arkona_create_territory',
  'arkona_rename',
  'arkona_split_owner',
  'arkona_retag_apply',
  'lk_api_read',
  'lk_api_write',
  'lk_api_batch',
  'lk_api_paginate_all',
]);

/** The server's MCP instructions in primary mode: the wiki is the canon, and its guide says how to work in it. */
export const WIKI_PRIMARY_INSTRUCTIONS =
  'LK-Bridge holds the world’s canon in its wiki (list_projects shows the world). Every tool takes an optional project: leave it out unless list_projects shows more than one.\n' +
  'FIRST call wiki_guide: it is short, and it says how to find things, read before you write, edit by block or section, resolve names, and work through findings and questions.\n' +
  'The rules that matter most:\n' +
  '1. Find with wiki_search and wiki_entity (any name, as of a date); read with wiki_read; write with wiki_edit, wiki_set_facts and wiki_create, or a wiki_revision you preview first.\n' +
  '2. Every proper name in new prose is linked, made a stub, or marked not an entity; the preview lists them.\n' +
  '3. Ask the owner rather than guess (wiki_ask); record a ruling only when the owner made it in this conversation (wiki_ruling).\n' +
  '4. Every change is a revision on the owner’s Wiki review page, with Revert.\n' +
  'LegendKeeper is frozen: its tools are withdrawn, and the wiki is where the repository’s content and the fiction live now. The nightly review is wiki_sweep (wiki_guide topic nightly).';

/** Records the first start in primary on every wiki of the live file (kept: the check reads it). */
export function markPrimary(db: Db, now: number): void {
  db.prepare('UPDATE wikis SET primary_since = ? WHERE primary_since IS NULL').run(now);
}

/**
 * At a start in shadow: a wiki that was primary but has no revision since (but the import's) goes back to shadow
 * cleanly, so `primary_since` is cleared. One with revisions since keeps it, and the start warns: going back then means
 * restoring the wiki backup first (the switch-over check says so).
 */
export function backToShadow(db: Db): {
  cleared: string[];
  needRestore: { slug: string; revisions: number }[];
} {
  const cleared: string[] = [];
  const needRestore: { slug: string; revisions: number }[] = [];
  for (const w of db
    .prepare<[], { id: number; slug: string; primary_since: number }>(
      'SELECT id, slug, primary_since FROM wikis WHERE primary_since IS NOT NULL',
    )
    .all()) {
    const n = primaryRevisions(db, w.id, w.primary_since);
    if (n === 0) {
      db.prepare('UPDATE wikis SET primary_since = NULL WHERE id = ?').run(w.id);
      cleared.push(w.slug);
    } else needRestore.push({ slug: w.slug, revisions: n });
  }
  return { cleared, needRestore };
}

/**
 * Revisions applied in a wiki since it became primary, the import's aside. A revision reverted since, and the revert of
 * one made since, cancel out (the switch-over's test edit and its revert leave the wiki as LegendKeeper's copy).
 */
export function primaryRevisions(db: Db, wikiId: number, since: number): number {
  return db
    .prepare<[number, number, number], { n: number }>(
      `SELECT COUNT(*) AS n FROM revisions r
        WHERE r.wiki_id = ? AND r.applied_at >= ? AND r.state IN ('applied', 'verified') AND r.author <> 'importer'
          AND NOT EXISTS (SELECT 1 FROM revisions v WHERE v.reverts = r.id AND v.state IN ('applied', 'verified'))
          AND NOT EXISTS (SELECT 1 FROM revisions o WHERE o.id = r.reverts AND o.applied_at >= ?)`,
    )
    .get(wikiId, since, since)!.n;
}
