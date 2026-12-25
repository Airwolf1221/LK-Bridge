/**
 * W3b (ADR 0114; W3 part 10): the wiki's mode, `WIKI_MODE`.
 *
 * Primary holds canon. ADR 0145 retired the shadow sync, import, nightly snapshot and
 * withdrawn providers. See registerTools in src/mcp/server.ts for registration and
 * docs/tools.md for the current inventory. Shadow remains a legacy mode value.
 *
 * The mode is read at start (a change needs a restart). The first start in primary records `primary_since` on each wiki
 * of the live file. W4f (ADR 0135): from then on a start in shadow is refused (`shadowRefusal`): the way back to shadow
 * is retired, and recovery is a restore of the wiki's own backup.
 */
import type { Db } from '../db/open.js';

export type WikiMode = 'shadow' | 'primary';

/**
 * Historical withdrawal assertions only (ADR 0145). These names do not register providers.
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
  'LK-Bridge holds the world’s canon in its wiki (list_projects shows the world). Every tool takes an optional project: leave it out unless list_projects shows more than one (then name it on a write). Only a tool that reads or drafts in LegendKeeper spends its requests, and only its answers end with LegendKeeper’s budget line; every other tool costs nothing.\n' +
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
 * W4f (ADR 0135): once a wiki has been primary there is no way back to shadow: the shadow sync would overwrite the
 * wiki's canon with LegendKeeper's frozen copy. A start in shadow over a wiki with `primary_since` set is refused, in
 * words (null: the start may go on). Recovery is a restore of the wiki's own backup, never a return to shadow.
 */
export function shadowRefusal(db: Db): string | null {
  const w = db
    .prepare<[], { slug: string; primary_since: number }>(
      'SELECT slug, primary_since FROM wikis WHERE primary_since IS NOT NULL ORDER BY primary_since LIMIT 1',
    )
    .get();
  if (!w) return null;
  return `WIKI_MODE=shadow is refused: the wiki ${w.slug} has been primary since ${new Date(w.primary_since).toISOString().slice(0, 10)}, and the way back to shadow is retired (the shadow sync would overwrite the wiki's canon with LegendKeeper's frozen copy). Set WIKI_MODE=primary and start again. To recover the wiki, restore its own backup (docs/runbook-wiki-switch-over.md, "Recovery").`;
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
