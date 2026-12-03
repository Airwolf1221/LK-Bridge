/**
 * The Skill Tree Builder's storage (T1, ADR 0091; migration 5600). Each tree is a row of `skill_trees` with its
 * regions, roots, nodes, edges and layout in their own tables, in the bridge's database (so in its backups).
 *
 * - A save replaces the whole draft in one transaction and names the revision it was based on; a stale revision is
 *   refused (`REVISION_CONFLICT`), so a second writer (another tab now, an agent in T2) never overwrites unseen work.
 * - History: the autosave keeps a copy of the whole draft at most every SKILL_TREE_HISTORY_INTERVAL_SECONDS; the
 *   owner's checkpoints, an import over a tree and a restore keep one too. At most SKILL_TREE_HISTORY_MAX per tree,
 *   autosaves pruned first.
 */
import { randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Db } from '../db/open.js';
import { checkDraft, type CheckResult } from './check.js';
import { exportDraft, importDocument, ImportError } from './exchange.js';
import { draftShape, emptyDraft, TREE_KINDS, type Draft, type TreeKind } from './model.js';
import { SkillTreeError } from './errors.js';
import { reconcileSuggestions } from './suggestions.js';

export interface SkillTreeSettings {
  /** The least time between two automatic history entries (ms); 0: every save. */
  readonly historyIntervalMs: number;
  /** The most history entries kept per tree. */
  readonly historyMax: number;
  /** The most roots and nodes one tree may hold. */
  readonly maxElements: number;
}
export const DEFAULT_SKILL_TREE_SETTINGS: SkillTreeSettings = {
  historyIntervalMs: 300_000,
  historyMax: 200,
  maxElements: 20_000,
};

export { SkillTreeError };

export interface TreeSummary {
  id: string;
  graphId: string;
  version: string;
  title: string;
  kind: TreeKind;
  revision: number;
  createdAt: number;
  updatedAt: number;
  updatedBy: string;
  nodes: number;
  edges: number;
  digest: string | null;
}
export interface RevisionSummary {
  id: number;
  revision: number;
  reason: string;
  note: string;
  at: number;
  by: string;
  nodes: number;
  edges: number;
  digest: string | null;
}
type RevisionReason = 'created' | 'autosave' | 'checkpoint' | 'import' | 'before_restore' | 'restore';

interface TreeRow {
  id: string;
  project_id: string;
  graph_id: string;
  version: string;
  title: string;
  description: string;
  kind: TreeKind;
  currency: Draft['currency'];
  race_id: string | null;
  condition_id: string | null;
  achievement_id: string | null;
  achievement_mode: 'continuing' | 'purchase-only' | null;
  domains: string;
  rule_version: Draft['ruleVersion'];
  groups: string;
  revision: number;
  created_at: number;
  updated_at: number;
  updated_by: string;
  last_digest: string | null;
}

const newId = () => `st_${randomBytes(9).toString('base64url')}`;
const json = (s: string | null) => (s === null ? null : (JSON.parse(s) as unknown));

export class SkillTreeStore {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
    private readonly settings: () => SkillTreeSettings = () => DEFAULT_SKILL_TREE_SETTINGS,
  ) {}

  list(projectId: string): TreeSummary[] {
    const rows = this.db
      .prepare(
        `SELECT t.*, (SELECT count(*) FROM skill_tree_nodes n WHERE n.tree_id = t.id) AS n_nodes,
                (SELECT count(*) FROM skill_tree_edges e WHERE e.tree_id = t.id) AS n_edges
           FROM skill_trees t WHERE t.project_id = ? ORDER BY t.title COLLATE NOCASE, t.graph_id, t.version`,
      )
      .all(projectId) as (TreeRow & { n_nodes: number; n_edges: number })[];
    return rows.map((r) => ({
      id: r.id,
      graphId: r.graph_id,
      version: r.version,
      title: r.title,
      kind: r.kind,
      revision: r.revision,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      updatedBy: r.updated_by,
      nodes: r.n_nodes,
      edges: r.n_edges,
      digest: r.last_digest,
    }));
  }

  private row(projectId: string, id: string): TreeRow {
    const r = this.db
      .prepare('SELECT * FROM skill_trees WHERE id = ? AND project_id = ?')
      .get(id, projectId) as TreeRow | undefined;
    if (!r) throw new SkillTreeError(404, 'TREE_NOT_FOUND', 'No such skill tree in this project.');
    return r;
  }

  /** Refuses (404) a tree that is not this project's. */
  assertTree(projectId: string, id: string): void {
    this.row(projectId, id);
  }

  /** A new tree: an empty draft of its kind (a Combat or Profession tree starts with its five attribute regions). */
  create(
    projectId: string,
    input: { graphId: string; version?: string | undefined; title?: string | undefined; kind: string },
    by: string,
  ) {
    if (!(TREE_KINDS as readonly string[]).includes(input.kind))
      throw new SkillTreeError(400, 'INVALID_INPUT', `kind: one of ${TREE_KINDS.join(', ')}.`);
    const parsed = draftShape.safeParse(emptyDraft({ ...input, kind: input.kind as TreeKind }));
    if (!parsed.success) throw new SkillTreeError(400, 'INVALID_INPUT', describeIssues(parsed.error.issues));
    return this.insert(projectId, parsed.data, by, 'created');
  }

  private insert(projectId: string, draft: Draft, by: string, reason: RevisionReason) {
    const id = newId();
    const at = this.now();
    this.db.transaction(() => {
      this.unique(projectId, draft, null);
      this.db
        .prepare(
          `INSERT INTO skill_trees (id, project_id, graph_id, version, kind, currency, created_at, updated_at, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, projectId, draft.graphId, draft.version, draft.kind, draft.currency, at, at, by);
      this.write(id, draft, by, at, 1);
      this.remember(id, 1, draft, reason, '', by, at);
    })();
    return { id, revision: 1 };
  }

  private unique(projectId: string, d: Draft, self: string | null) {
    const clash = this.db
      .prepare(
        'SELECT id FROM skill_trees WHERE project_id = ? AND graph_id = ? AND version = ? AND id IS NOT ?',
      )
      .get(projectId, d.graphId, d.version, self) as { id: string } | undefined;
    if (clash)
      throw new SkillTreeError(
        409,
        'TREE_EXISTS',
        `This project already has a tree “${d.graphId}” at version “${d.version}”.`,
        { id: clash.id },
      );
  }

  /** The tree's draft as stored, and its revision. */
  get(projectId: string, id: string): { id: string; revision: number; updatedAt: number; draft: Draft } {
    const t = this.row(projectId, id);
    return { id, revision: t.revision, updatedAt: t.updated_at, draft: this.read(t) };
  }

  private read(t: TreeRow): Draft {
    const regions = this.db
      .prepare(
        'SELECT region_id, label, colour, note FROM skill_tree_regions WHERE tree_id = ? ORDER BY position',
      )
      .all(t.id) as { region_id: string; label: string; colour: string; note: string }[];
    const roots = this.db
      .prepare('SELECT * FROM skill_tree_roots WHERE tree_id = ? ORDER BY rowid')
      .all(t.id) as { root_id: string; qualification: string; mode: string; region_id: string | null }[];
    const nodes = this.db
      .prepare('SELECT * FROM skill_tree_nodes WHERE tree_id = ? ORDER BY rowid')
      .all(t.id) as {
      node_id: string;
      category: string;
      region_id: string | null;
      price: string;
      transit: number;
      hidden_offer: number;
      lk_ref: string | null;
      status: string;
      intent: string;
      content: string | null;
      content_author: string | null;
      content_at: number | null;
      approved_by: string | null;
      approved_at: number | null;
      suggestion_id: string | null;
    }[];
    const edges = this.db
      .prepare('SELECT a, b FROM skill_tree_edges WHERE tree_id = ? ORDER BY rowid')
      .all(t.id) as {
      a: string;
      b: string;
    }[];
    const layout = this.db.prepare('SELECT * FROM skill_tree_layout WHERE tree_id = ?').all(t.id) as {
      element_id: string;
      x: number;
      y: number;
      group_id: string | null;
      orbit: number | null;
      slot: number | null;
      centre: number;
      label: string;
      colour: string | null;
    }[];
    return draftShape.parse({
      graphId: t.graph_id,
      version: t.version,
      title: t.title,
      description: t.description,
      kind: t.kind,
      currency: t.currency,
      raceId: t.race_id,
      conditionId: t.condition_id,
      achievement: t.achievement_id ? { id: t.achievement_id, mode: t.achievement_mode } : null,
      domains: json(t.domains),
      ruleVersion: t.rule_version,
      regions: regions.map((r) => ({ id: r.region_id, label: r.label, colour: r.colour, note: r.note })),
      roots: roots.map((r) => ({
        rootId: r.root_id,
        mode: r.mode,
        qualification: json(r.qualification),
        region: r.region_id,
      })),
      nodes: nodes.map((n) => ({
        nodeId: n.node_id,
        category: n.category,
        region: n.region_id,
        price: n.price,
        transit: n.transit === 1,
        hiddenOffer: n.hidden_offer === 1,
        lkRef: n.lk_ref,
        status: n.status,
        intent: n.intent,
        content: json(n.content),
        author: n.content_author,
        contentAt: n.content_at,
        approvedBy: n.approved_by,
        approvedAt: n.approved_at,
        suggestion: n.suggestion_id,
      })),
      edges: edges.map((e) => [e.a, e.b]),
      layout: {
        nodes: Object.fromEntries(
          layout.map((l) => [
            l.element_id,
            {
              x: l.x,
              y: l.y,
              group: l.group_id,
              orbit: l.orbit,
              slot: l.slot,
              centre: l.centre === 1,
              label: l.label,
              colour: l.colour,
            },
          ]),
        ),
        groups: json(t.groups),
      },
    });
  }

  /** Validates a draft for storage: the shape, the size, and ids the tables can hold. */
  parse(input: unknown): Draft {
    const parsed = draftShape.safeParse(input);
    if (!parsed.success) throw new SkillTreeError(400, 'INVALID_INPUT', describeIssues(parsed.error.issues));
    const d = parsed.data;
    const max = this.settings().maxElements;
    if (d.roots.length + d.nodes.length > max)
      throw new SkillTreeError(
        413,
        'TREE_TOO_LARGE',
        `A tree holds at most ${max} roots and nodes (SKILL_TREE_MAX_ELEMENTS); this one has ${d.roots.length + d.nodes.length}.`,
      );
    const seen = new Set<string>();
    const twice = new Set<string>();
    for (const id of [...d.roots.map((r) => r.rootId), ...d.nodes.map((n) => n.nodeId)])
      (seen.has(id) ? twice : seen).add(id);
    if (twice.size)
      throw new SkillTreeError(
        400,
        'DUPLICATE_ID',
        `Each root and node needs its own id; used twice: ${[...twice].slice(0, 10).join(', ')}.`,
        { ids: [...twice] },
      );
    return d;
  }

  /**
   * Saves the whole draft, based on `baseRevision`. Returns the new revision and the draft's check. A history entry is
   * kept when the last one is older than the interval.
   */
  save(projectId: string, id: string, baseRevision: number, input: unknown, by: string) {
    const draft = this.parse(input);
    const at = this.now();
    let revision = 0;
    this.db.transaction(() => {
      const t = this.row(projectId, id);
      if (t.revision !== baseRevision)
        throw new SkillTreeError(
          409,
          'REVISION_CONFLICT',
          `The tree changed since it was loaded (revision ${t.revision}, not ${baseRevision}): reload it to carry on.`,
          { revision: t.revision },
        );
      this.unique(projectId, draft, id);
      revision = t.revision + 1;
      this.write(id, draft, by, at, revision);
      const last = this.db
        .prepare('SELECT max(at) AS at FROM skill_tree_revisions WHERE tree_id = ?')
        .get(id) as { at: number | null };
      if (last.at === null || at - last.at >= this.settings().historyIntervalMs)
        this.remember(id, revision, draft, 'autosave', '', by, at);
    })();
    const check = checkDraft(draft);
    this.db
      .prepare('UPDATE skill_trees SET last_digest = ? WHERE id = ? AND revision = ?')
      .run(check.digest, id, revision);
    return { revision, check };
  }

  private write(id: string, d: Draft, by: string, at: number, revision: number) {
    const db = this.db;
    db.prepare(
      `UPDATE skill_trees SET graph_id = ?, version = ?, title = ?, description = ?, kind = ?, currency = ?, race_id = ?, condition_id = ?,
         achievement_id = ?, achievement_mode = ?, domains = ?, rule_version = ?, groups = ?, revision = ?,
         updated_at = ?, updated_by = ? WHERE id = ?`,
    ).run(
      d.graphId,
      d.version,
      d.title,
      d.description,
      d.kind,
      d.currency,
      d.raceId,
      d.conditionId,
      d.achievement?.id ?? null,
      d.achievement?.mode ?? null,
      JSON.stringify(d.domains),
      d.ruleVersion,
      JSON.stringify(d.layout.groups),
      revision,
      at,
      by,
      id,
    );
    // T2: which suggestion each node's content came from before this write, for the suggestions to follow the change.
    const prior = new Map(
      (
        db
          .prepare(
            'SELECT node_id, suggestion_id FROM skill_tree_nodes WHERE tree_id = ? AND suggestion_id IS NOT NULL',
          )
          .all(id) as { node_id: string; suggestion_id: string }[]
      ).map((r) => [r.node_id, r.suggestion_id]),
    );
    for (const table of ['regions', 'roots', 'nodes', 'edges', 'layout'])
      db.prepare(`DELETE FROM skill_tree_${table} WHERE tree_id = ?`).run(id);
    const region = db.prepare(
      'INSERT INTO skill_tree_regions (tree_id, region_id, label, colour, note, position) VALUES (?, ?, ?, ?, ?, ?)',
    );
    d.regions.forEach((r, i) => region.run(id, r.id, r.label, r.colour, r.note, i));
    const root = db.prepare(
      'INSERT INTO skill_tree_roots (tree_id, root_id, qualification, mode, region_id) VALUES (?, ?, ?, ?, ?)',
    );
    for (const r of d.roots) root.run(id, r.rootId, JSON.stringify(r.qualification), r.mode, r.region);
    const node = db.prepare(
      `INSERT INTO skill_tree_nodes (tree_id, node_id, category, region_id, price, transit, hidden_offer, lk_ref, status,
         intent, content, content_author, content_at, approved_by, approved_at, suggestion_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const n of d.nodes)
      node.run(
        id,
        n.nodeId,
        n.category,
        n.region,
        n.price,
        n.transit ? 1 : 0,
        n.hiddenOffer ? 1 : 0,
        n.lkRef,
        n.status,
        n.intent,
        n.content === null ? null : JSON.stringify(n.content),
        n.author,
        n.contentAt,
        n.approvedBy,
        n.approvedAt,
        n.suggestion,
      );
    // An edge drawn twice the same way is one row; drawn both ways it is kept twice, for the check to report.
    const edge = db.prepare('INSERT OR IGNORE INTO skill_tree_edges (tree_id, a, b) VALUES (?, ?, ?)');
    for (const [a, b] of d.edges) edge.run(id, a, b);
    // Layout only for elements that exist; one that has none is placed at the origin.
    const place = db.prepare(
      `INSERT INTO skill_tree_layout (tree_id, element_id, x, y, group_id, orbit, slot, centre, label, colour)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const el of [...d.roots.map((r) => r.rootId), ...d.nodes.map((n) => n.nodeId)]) {
      const l = d.layout.nodes[el] ?? {
        x: 0,
        y: 0,
        group: null,
        orbit: null,
        slot: null,
        centre: false,
        label: '',
        colour: null,
      };
      place.run(id, el, l.x, l.y, l.group, l.orbit, l.slot, l.centre ? 1 : 0, l.label, l.colour);
    }
    reconcileSuggestions(db, id, prior, d, by, at);
  }

  // -------------------------------------------------------------------------------------------- history

  private remember(
    id: string,
    revision: number,
    d: Draft,
    reason: RevisionReason,
    note: string,
    by: string,
    at: number,
  ) {
    const body = gzipSync(Buffer.from(JSON.stringify(d)));
    const digest = reason === 'autosave' ? null : checkDraft(d).digest;
    this.db
      .prepare(
        `INSERT INTO skill_tree_revisions (tree_id, revision, reason, note, at, by, node_count, edge_count, digest, body)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, revision, reason, note, at, by, d.nodes.length, d.edges.length, digest, body);
    this.prune(id);
  }

  private prune(id: string) {
    const max = this.settings().historyMax;
    const n = (
      this.db.prepare('SELECT count(*) AS n FROM skill_tree_revisions WHERE tree_id = ?').get(id) as {
        n: number;
      }
    ).n;
    if (n <= max) return;
    // Autosaves go first, oldest first; then the oldest of the rest.
    this.db
      .prepare(
        `DELETE FROM skill_tree_revisions WHERE id IN (
           SELECT id FROM skill_tree_revisions WHERE tree_id = ?
           ORDER BY (reason = 'autosave') DESC, at, id LIMIT ?)`,
      )
      .run(id, n - max);
  }

  /** The owner's "Save a checkpoint": the stored draft as it is now, with a note. */
  checkpoint(projectId: string, id: string, note: string, by: string) {
    const t = this.row(projectId, id);
    this.remember(id, t.revision, this.read(t), 'checkpoint', note.slice(0, 500), by, this.now());
    return this.history(projectId, id)[0]!;
  }

  history(projectId: string, id: string): RevisionSummary[] {
    this.row(projectId, id);
    return (
      this.db
        .prepare(
          `SELECT id, revision, reason, note, at, by, node_count, edge_count, digest FROM skill_tree_revisions
            WHERE tree_id = ? ORDER BY at DESC, id DESC`,
        )
        .all(id) as {
        id: number;
        revision: number;
        reason: string;
        note: string;
        at: number;
        by: string;
        node_count: number;
        edge_count: number;
        digest: string | null;
      }[]
    ).map((r) => ({
      id: r.id,
      revision: r.revision,
      reason: r.reason,
      note: r.note,
      at: r.at,
      by: r.by,
      nodes: r.node_count,
      edges: r.edge_count,
      digest: r.digest,
    }));
  }

  /** A history entry's draft. */
  revision(projectId: string, id: string, revisionId: number): Draft {
    this.row(projectId, id);
    const r = this.db
      .prepare('SELECT body FROM skill_tree_revisions WHERE id = ? AND tree_id = ?')
      .get(revisionId, id) as { body: Buffer } | undefined;
    if (!r) throw new SkillTreeError(404, 'REVISION_NOT_FOUND', 'No such saved state of this tree.');
    return draftShape.parse(JSON.parse(gunzipSync(r.body).toString('utf8')));
  }

  /** Goes back to a history entry: the current draft is kept first (`before_restore`), so the restore can be undone. */
  restore(projectId: string, id: string, revisionId: number, by: string) {
    const target = this.revision(projectId, id, revisionId);
    return this.replace(projectId, id, target, by, 'restore', `from saved state ${revisionId}`);
  }

  private replace(
    projectId: string,
    id: string,
    draft: Draft,
    by: string,
    reason: 'restore' | 'import',
    note: string,
  ) {
    const at = this.now();
    let revision = 0;
    this.db.transaction(() => {
      const t = this.row(projectId, id);
      this.remember(id, t.revision, this.read(t), 'before_restore', `before ${reason}`, by, at);
      this.unique(projectId, draft, id);
      revision = t.revision + 1;
      this.write(id, draft, by, at, revision);
      this.remember(id, revision, draft, reason, note, by, at);
    })();
    const check = checkDraft(draft);
    this.db.prepare('UPDATE skill_trees SET last_digest = ? WHERE id = ?').run(check.digest, id);
    return { revision, check };
  }

  // -------------------------------------------------------------------------------------- export, import

  export(projectId: string, id: string) {
    return exportDraft(this.get(projectId, id).draft, this.now());
  }

  /** Imports a document: over an existing tree (`into`, its current state kept in history first), or as a new tree. */
  /** A file read as an import reads it (a document of ours, or a bare engine definition), refused as it refuses. */
  private imported(document: unknown): Draft {
    try {
      return this.parse(importDocument(document));
    } catch (e) {
      if (e instanceof ImportError) throw new SkillTreeError(400, 'INVALID_IMPORT', e.message);
      throw e;
    }
  }

  /**
   * What importing a file would give, saving nothing: the tree it holds and its check, so the owner sees the errors
   * and blanks before replacing a draft with it (T1 follow-up).
   */
  preview(document: unknown) {
    const draft = this.imported(document);
    return {
      tree: {
        graphId: draft.graphId,
        version: draft.version,
        title: draft.title,
        kind: draft.kind,
        roots: draft.roots.length,
        nodes: draft.nodes.length,
        edges: draft.edges.length,
      },
      check: checkDraft(draft),
    };
  }

  import(projectId: string, document: unknown, by: string, into?: string) {
    const draft = this.imported(document);
    if (into) return { id: into, ...this.replace(projectId, into, draft, by, 'import', 'imported') };
    const made = this.insert(projectId, draft, by, 'import');
    return { ...made, check: checkDraft(draft) };
  }

  delete(projectId: string, id: string) {
    this.row(projectId, id);
    this.db.transaction(() => {
      for (const table of ['suggestions', 'revisions', 'regions', 'roots', 'nodes', 'edges', 'layout'])
        this.db.prepare(`DELETE FROM skill_tree_${table} WHERE tree_id = ?`).run(id);
      this.db.prepare('DELETE FROM skill_trees WHERE id = ?').run(id);
    })();
  }
}

export type { CheckResult };

function describeIssues(issues: readonly { path: readonly PropertyKey[]; message: string }[]) {
  return issues
    .slice(0, 5)
    .map((i) => `${i.path.map(String).join('.') || 'draft'}: ${i.message}`)
    .join('; ');
}
