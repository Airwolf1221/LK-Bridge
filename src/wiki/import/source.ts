/**
 * W2a (ADR 0105): what the structural import reads, and nothing else.
 *
 * - The bridge's database, opened **read-only** (SQLite's read-only mode and `query_only`): the snapshot index and the
 *   stores ADR 0105 lists. This is the one exception to ADR 0104's "neither opens the other's file": the importer alone
 *   reads the bridge's file, and never writes it.
 * - The snapshot store's files (manifests and pieces), read-only.
 *
 * It makes no LegendKeeper request. The pages are laid over each other by the appraisal overlay's rule (the newest
 * complete full snapshot, then every later change snapshot in time order: a change snapshot's page entry replaces the
 * pieces it took and keeps the rest; a page it records as deleted leaves). Only hashes are held for every page; a
 * page's pieces are read when it is imported, a batch at a time.
 */
import Database from 'better-sqlite3';
import { layOver, type Working } from '../../appraisal/overlay.js';
import type { SnapshotSource } from '../../audits/reader.js';
import type { Db } from '../../db/open.js';
import type { Manifest } from '../../snapshots/manifest.js';
import { SnapshotStore } from '../../snapshots/store.js';
import { WIKI_APPLICATION_ID } from '../db.js';

export class ImportSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportSourceError';
  }
}

/**
 * Opens the bridge's database read-only. Refuses a wiki file (its stamp) and a missing file; writes are impossible on
 * the handle (SQLite's read-only open, and `query_only` besides).
 */
export function openBridgeReadOnly(path: string): Db {
  if (path === ':memory:')
    throw new ImportSourceError('The import reads a bridge database file, not :memory:.');
  const db = new Database(path, { readonly: true, fileMustExist: true });
  db.pragma('query_only = ON');
  const id = db.pragma('application_id', { simple: true }) as number;
  if (id === WIKI_APPLICATION_ID) {
    db.close();
    throw new ImportSourceError(`${path} is the wiki's database, not the bridge's.`);
  }
  return db;
}

type Obj = Record<string, unknown>;
const json = <T>(s: unknown, fallback: T): T => {
  if (typeof s !== 'string') return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};
const has = (db: Db, table: string): boolean =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;

/** The project, its settings and its approved pack, as the bridge stores them. */
export interface ProjectInfo {
  readonly id: string;
  readonly name: string;
  readonly settings: Readonly<Record<string, unknown>>;
  /** The approved pack's rules (or its seed's), or null. */
  readonly pack: { readonly id: string; readonly rules: Obj; readonly governance: readonly Obj[] } | null;
}

/** The bridge's stores the import reads (ADR 0105 lists them), read-only. */
export class BridgeReader {
  constructor(readonly db: Db) {}

  project(name?: string): ProjectInfo {
    const row = (
      name
        ? this.db.prepare('SELECT * FROM projects WHERE name = ? OR id = ?').get(name, name)
        : this.db
            .prepare(
              'SELECT * FROM projects WHERE archived_at IS NULL ORDER BY is_default DESC, is_sandbox ASC, name LIMIT 1',
            )
            .get()
    ) as Obj | undefined;
    if (!row)
      throw new ImportSourceError(
        name ? `The bridge has no project “${name}”.` : 'The bridge has no project.',
      );
    const id = String(row.id);
    let pack: ProjectInfo['pack'] = null;
    if (has(this.db, 'pack_projects') && has(this.db, 'packs')) {
      const p = this.db
        .prepare(
          `SELECT p.id, p.rules, p.governance FROM packs p JOIN pack_projects pp ON pp.pack_id = p.id
            WHERE pp.project_id = ? LIMIT 1`,
        )
        .get(id) as Obj | undefined;
      if (p)
        pack = { id: String(p.id), rules: json<Obj>(p.rules, {}), governance: json<Obj[]>(p.governance, []) };
    }
    return { id, name: String(row.name), settings: json<Obj>(row.settings, {}), pack };
  }

  /**
   * A registry setting's value as the bridge would use it (ADR 0073's precedence): the Settings page's stored value
   * (`runtime_settings` under `dash.cfg.<KEY>`), else the environment's, else null (the caller's default). W2a.1: the
   * import read `runtime_settings` under the bare key before, where the Settings page never stores a value.
   */
  setting(key: string): unknown {
    if (has(this.db, 'runtime_settings')) {
      const r = this.db
        .prepare('SELECT value FROM runtime_settings WHERE key = ? OR key = ? ORDER BY key = ? DESC LIMIT 1')
        .get(`dash.cfg.${key}`, key, `dash.cfg.${key}`) as Obj | undefined;
      if (r) return json<unknown>(r.value, null);
    }
    return process.env[key] ?? null;
  }

  snapshotRow(id: string): { id: string; kind: string; takenAt: number; path: string } | null {
    const r = this.db.prepare('SELECT id, kind, taken_at, path FROM snapshots WHERE id = ?').get(id) as
      Obj | undefined;
    return r
      ? { id: String(r.id), kind: String(r.kind), takenAt: Number(r.taken_at), path: String(r.path) }
      : null;
  }

  registryTypes(
    projectId: string,
  ): { id: string; singular: string; plural: string; rootIndexId: string | null }[] {
    if (!has(this.db, 'registry_types')) return [];
    return (
      this.db
        .prepare(
          'SELECT id, singular, plural, root_index_id FROM registry_types WHERE project_id = ? ORDER BY id',
        )
        .all(projectId) as Obj[]
    ).map((r) => ({
      id: String(r.id),
      singular: String(r.singular),
      plural: String(r.plural),
      rootIndexId: (r.root_index_id as string | null) ?? null,
    }));
  }

  /** Renames the bridge recorded: the tree log's name changes and the pack's finished renames (real-world times). */
  renames(
    projectId: string,
  ): { nodeId: string | null; from: string; to: string; at: number; source: string }[] {
    const out: { nodeId: string | null; from: string; to: string; at: number; source: string }[] = [];
    if (has(this.db, 'tree_log'))
      for (const r of this.db
        .prepare(
          "SELECT node_id, old_value, new_value, at FROM tree_log WHERE project_id = ? AND change = 'updated' AND field IN ('name', 'rawName', 'displayName') ORDER BY at, id",
        )
        .all(projectId) as Obj[]) {
        const from = json<unknown>(r.old_value, null);
        const to = json<unknown>(r.new_value, null);
        if (typeof from === 'string' && typeof to === 'string' && from !== to)
          out.push({ nodeId: String(r.node_id), from, to, at: Number(r.at), source: 'tree_log' });
      }
    if (has(this.db, 'pack_renames'))
      for (const r of this.db
        .prepare(
          "SELECT subject_id, old_name, new_name, updated_at FROM pack_renames WHERE project_id = ? AND state = 'done' ORDER BY updated_at",
        )
        .all(projectId) as Obj[])
        out.push({
          nodeId: String(r.subject_id),
          from: String(r.old_name),
          to: String(r.new_name),
          at: Number(r.updated_at),
          source: 'pack_renames',
        });
    return out;
  }

  /** The calendar LegendKeeper defines (the first stored), or null. */
  calendar(projectId: string): { id: string; name: string; definition: unknown } | null {
    if (!has(this.db, 'chronology_calendars')) return null;
    const r = this.db
      .prepare(
        'SELECT calendar_id, name, definition FROM chronology_calendars WHERE project_id = ? ORDER BY fetched_at DESC LIMIT 1',
      )
      .get(projectId) as Obj | undefined;
    return r
      ? { id: String(r.calendar_id), name: String(r.name), definition: json<unknown>(r.definition, null) }
      : null;
  }

  /** Chronology table rows linked to timeline events (row context for the events). */
  /**
   * W2a.2 (ADR 0107): each page's tags as the repository tree holds them (`tree_nodes.tags`). LegendKeeper's tag
   * property cannot be read through the sidebar (it arrives as an `unsupported` block); the tree reads it from the page.
   */
  treeTags(projectId: string): Map<string, string[]> {
    const out = new Map<string, string[]>();
    if (!has(this.db, 'tree_nodes')) return out;
    for (const r of this.db
      .prepare('SELECT id, tags FROM tree_nodes WHERE project_id = ?')
      .all(projectId) as { id: string; tags: string }[]) {
      const tags = json<unknown[]>(r.tags, []).filter((t): t is string => typeof t === 'string');
      out.set(r.id, tags);
    }
    return out;
  }

  chronologyLinks(projectId: string): Map<string, { tableDocument: string; rowId: string; age: string }> {
    const out = new Map<string, { tableDocument: string; rowId: string; age: string }>();
    if (!has(this.db, 'chronology_links')) return out;
    for (const r of this.db
      .prepare(
        'SELECT table_document_id, row_id, timeline_document_id, event_id, age FROM chronology_links WHERE project_id = ?',
      )
      .all(projectId) as Obj[])
      out.set(`${String(r.timeline_document_id)}:${String(r.event_id)}`, {
        tableDocument: String(r.table_document_id),
        rowId: String(r.row_id),
        age: String(r.age),
      });
    return out;
  }

  /**
   * W2b.2 (ADR 0110): the owner's table-only marks (rows with no timeline event by the owner's choice), so the import
   * pairs a chronology table's rows exactly as the chronology check does.
   */
  tableOnlyMarks(projectId: string): {
    tableDocumentId: string;
    rowId: string;
    age: string;
    textsHash: string;
    texts: { description: string; date: string; kcy: string };
    reason: string | null;
    markedBy: string;
    markedAt: number;
  }[] {
    if (!has(this.db, 'chronology_table_only')) return [];
    return (
      this.db
        .prepare(
          'SELECT table_document_id, row_id, age, texts_hash, texts, reason, marked_by, marked_at FROM chronology_table_only WHERE project_id = ?',
        )
        .all(projectId) as Obj[]
    ).map((r) => ({
      tableDocumentId: String(r.table_document_id),
      rowId: String(r.row_id),
      age: String(r.age),
      textsHash: String(r.texts_hash),
      texts: json(r.texts, { description: '', date: '', kcy: '' }),
      reason: typeof r.reason === 'string' ? r.reason : null,
      markedBy: String(r.marked_by),
      markedAt: Number(r.marked_at),
    }));
  }

  /** The consistency check's readings of births and deaths (the other kinds are counted, not imported). */
  lifeDates(projectId: string): {
    pageId: string;
    kind: 'birth' | 'death';
    subjectKey: string;
    matchedAs: string;
    valueText: string;
    start: number | null;
    end: number | null;
    precision: string | null;
    shape: string | null;
    approximate: boolean;
    openStart: boolean;
    openEnd: boolean;
    unreadable: string | null;
    /** The check's note of a missing date ("born: unestablished"), not a reading. */
    gap: boolean;
  }[] {
    if (!has(this.db, 'consistency_facts')) return [];
    return (
      this.db
        .prepare(
          "SELECT * FROM consistency_facts WHERE project_id = ? AND kind IN ('birth', 'death') ORDER BY page_id, seq",
        )
        .all(projectId) as Obj[]
    ).map((r) => ({
      pageId: String(r.page_id),
      kind: r.kind as 'birth' | 'death',
      subjectKey: String(r.subject_key),
      matchedAs: String(r.matched_as),
      valueText: String(r.value_text),
      start: r.start_min === null ? null : Number(r.start_min),
      end: r.end_min === null ? null : Number(r.end_min),
      precision: (r.precision as string | null) ?? null,
      shape: (r.shape as string | null) ?? null,
      approximate: r.approximate === 1,
      openStart: r.open_start === 1,
      openEnd: r.open_end === 1,
      unreadable: (r.unreadable as string | null) ?? null,
      gap: r.gap === 1,
    }));
  }

  otherConsistencyFacts(projectId: string): { kind: string; count: number }[] {
    if (!has(this.db, 'consistency_facts')) return [];
    return (
      this.db
        .prepare(
          "SELECT kind, COUNT(*) AS n FROM consistency_facts WHERE project_id = ? AND kind NOT IN ('birth', 'death') GROUP BY kind ORDER BY kind",
        )
        .all(projectId) as Obj[]
    ).map((r) => ({ kind: String(r.kind), count: Number(r.n) }));
  }

  retiredDescriptions(projectId: string): Obj[] {
    if (!has(this.db, 'retired_descriptions')) return [];
    return this.db
      .prepare('SELECT * FROM retired_descriptions WHERE project_id = ? ORDER BY created_at, id')
      .all(projectId) as Obj[];
  }

  /** The owner's answers to inconsistency questions and reports (those with an answer). */
  answers(projectId: string): Obj[] {
    if (!has(this.db, 'inconsistency_reports')) return [];
    return this.db
      .prepare(
        "SELECT * FROM inconsistency_reports WHERE project_id = ? AND answer IS NOT NULL AND answer != '' ORDER BY created_at, id",
      )
      .all(projectId) as Obj[];
  }

  /** The owner's decisions on inconsistency items. */
  decisions(projectId: string): Obj[] {
    if (!has(this.db, 'inconsistency_decisions')) return [];
    return this.db
      .prepare(
        "SELECT * FROM inconsistency_decisions WHERE project_id = ? AND decision IN ('intentional', 'dismissed', 'answered') ORDER BY decided_at, item_key",
      )
      .all(projectId) as Obj[];
  }
}

/** The snapshot index (the bridge's database) and the store's files, as the audits' `SnapshotSource`. */
export function storeSource(reader: BridgeReader, dir: string): SnapshotSource {
  const store = new SnapshotStore(dir);
  return {
    fulls: (projectId) =>
      (
        reader.db
          .prepare(
            "SELECT id, taken_at FROM snapshots WHERE project_id = ? AND kind = 'full' AND state = 'complete' ORDER BY taken_at DESC, id DESC LIMIT 100",
          )
          .all(projectId) as Obj[]
      ).map((r) => ({ id: String(r.id), takenAt: Number(r.taken_at) })),
    changesAfter: (projectId, after) =>
      (
        reader.db
          .prepare(
            "SELECT id, taken_at FROM snapshots WHERE project_id = ? AND kind = 'change' AND taken_at > ? ORDER BY taken_at, id",
          )
          .all(projectId, after) as Obj[]
      ).map((r) => ({ id: String(r.id), takenAt: Number(r.taken_at) })),
    manifest: async (id) => {
      const row = reader.snapshotRow(id);
      return row ? store.readManifest(row.path) : null;
    },
    piece: (sha) => store.getJson<unknown>(sha),
    bytes: (sha) => store.get(sha),
  };
}

/** The world as the snapshots give it: every page's pieces (hashes only), with what each snapshot said. */
export interface World {
  readonly projectId: string;
  readonly base: { readonly id: string; readonly takenAt: number };
  readonly newest: { readonly id: string; readonly takenAt: number };
  readonly changes: readonly { readonly id: string; readonly takenAt: number }[];
  readonly rootId: string | null;
  readonly pages: ReadonlyMap<string, Working>;
  /** Pages a change snapshot recorded as deleted. */
  readonly deleted: ReadonlyMap<string, { name: string; snapshotId: string }>;
  /** Each image address the snapshots name, with its asset id. */
  readonly assets: ReadonlyMap<string, string>;
  /** Library assets (W2b downloads them). */
  readonly libraryAssets: number;
  /**
   * W2b: every image the snapshots name (pages' and the library's), by address: its asset id, and the fingerprint of
   * its bytes in the snapshot store (the newest snapshot that took them), or null when no snapshot holds them.
   */
  readonly images: ReadonlyMap<string, WorldImage>;
  /** W2b: the asset library's images, by address (the newest snapshot's list, with assets later ones named). */
  readonly library: ReadonlySet<string>;
  /** W2b: the newest library piece (its assets' names and sizes), or null. */
  readonly libraryPiece: string | null;
}

export interface WorldImage {
  readonly url: string;
  readonly assetId: string | null;
  readonly sha256: string | null;
  readonly size: number;
}

/**
 * Lays the snapshots over each other (the newest complete full snapshot, then each later change snapshot). `upTo`
 * stops after that change snapshot (the shadow sync re-imports as of each one).
 */
export async function layWorld(
  source: SnapshotSource,
  projectId: string,
  o: { upTo?: string; base?: string } = {},
): Promise<World | null> {
  const fulls = source.fulls(projectId);
  const baseRow = o.base ? fulls.find((f) => f.id === o.base) : fulls[0];
  if (!baseRow) return null;
  const base: Manifest | null = await source.manifest(baseRow.id);
  if (!base) throw new ImportSourceError(`The manifest of snapshot ${baseRow.id} cannot be read.`);
  const pages = new Map<string, Working>();
  const deleted = new Map<string, { name: string; snapshotId: string }>();
  const assets = new Map<string, string>();
  const images = new Map<string, WorldImage>();
  const library = new Set<string>();
  let libraryPiece: string | null = null;
  const seen = (i: { url: string; assetId: string | null; sha256: string | null; size: number }) => {
    const had = images.get(i.url);
    images.set(i.url, {
      url: i.url,
      assetId: i.assetId ?? had?.assetId ?? null,
      // A later snapshot that did not take the bytes (deferred, or missing) keeps an earlier one's.
      sha256: i.sha256 ?? had?.sha256 ?? null,
      size: i.sha256 ? i.size : (had?.size ?? i.size),
    });
  };
  const note = (m: Manifest) => {
    for (const p of m.pages)
      for (const i of p.images ?? []) {
        if (i.assetId) assets.set(i.url, i.assetId);
        seen(i);
      }
    if (m.library?.piece) libraryPiece = m.library.piece.sha256;
    for (const i of m.library?.images ?? []) {
      assets.set(i.url, i.assetId);
      seen(i);
      library.add(i.url);
    }
  };
  for (const e of base.pages) if (!e.deleted) layOver(pages, e, baseRow);
  note(base);
  const changes: { id: string; takenAt: number }[] = [];
  let newest = baseRow;
  for (const c of source.changesAfter(projectId, baseRow.takenAt)) {
    const m = await source.manifest(c.id);
    if (!m) continue;
    for (const e of m.pages) {
      if (e.deleted) {
        pages.delete(e.id);
        deleted.set(e.id, { name: e.name, snapshotId: c.id });
      } else {
        deleted.delete(e.id);
        layOver(pages, e, c);
      }
    }
    note(m);
    changes.push(c);
    newest = c;
    if (o.upTo === c.id) break;
  }
  return {
    projectId,
    base: baseRow,
    newest,
    changes,
    rootId: base.rootId,
    pages,
    deleted,
    assets,
    libraryAssets: base.library?.images.length ?? 0,
    images,
    library,
    libraryPiece,
  };
}

/** The page ids a change snapshot took (and those it recorded as deleted). */
export async function pagesOfChange(
  source: SnapshotSource,
  snapshotId: string,
): Promise<{ taken: string[]; deleted: string[] } | null> {
  const m = await source.manifest(snapshotId);
  if (!m) return null;
  return {
    taken: m.pages.filter((p) => !p.deleted).map((p) => p.id),
    deleted: m.pages.filter((p) => p.deleted).map((p) => p.id),
  };
}
