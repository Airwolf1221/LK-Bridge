/**
 * The registry's read-only window on one project's repository tree (A2's query layer). No LegendKeeper request is
 * ever made through it.
 */
import type {
  NameMatch,
  SubtreeEntry,
  TreeMeta,
  TreeNode,
  TreeQueries,
  TreeSettings,
} from '../tree/index.js';
import { key } from './names.js';
import { RegistryError, type NodeRef } from './types.js';

/** What the registry needs from the tree service. */
export interface RegistryTree {
  readonly queries: TreeQueries;
  settings(projectId: string): TreeSettings;
}

/** Tree statuses the registry answers from (`stale` is answered, and says so). */
const USABLE = new Set(['ready', 'stale']);

export class ProjectTree {
  private sidebarCache = new Map<
    string,
    readonly { kind: string; title: string | null; rows?: readonly { key: string; text: string }[] }[] | null
  >();

  constructor(
    private readonly tree: RegistryTree,
    readonly projectId: string,
  ) {}

  meta(): TreeMeta {
    return this.tree.queries.status(this.projectId);
  }

  /** The tree's status, or TREE_NOT_READY when it has not been built (not configured, not built, building). */
  requireUsable(): TreeMeta {
    const m = this.meta();
    if (!USABLE.has(m.status)) {
      throw new RegistryError(
        'TREE_NOT_READY',
        `The repository tree is ${m.status.replace('_', ' ')}: ${m.reason ?? 'it cannot answer yet.'}`,
        { treeStatus: m.status },
      );
    }
    return m;
  }

  node(id: string): TreeNode | null {
    return this.tree.queries.node(this.projectId, id).data;
  }

  root(): TreeNode | null {
    return this.tree.queries.root(this.projectId).data;
  }

  children(id: string): TreeNode[] {
    return this.tree.queries.children(this.projectId, id).data;
  }

  /** Everything under `id` (the node itself first), depth-first in sibling order. */
  subtree(id: string): SubtreeEntry[] {
    return this.tree.queries.subtree(this.projectId, id, { limit: 1_000_000 }).data.entries;
  }

  /** Exact matches (any case) on raw names, display names, aliases and Canonical Display Names. */
  findByName(name: string): NameMatch[] {
    return this.tree.queries.findByName(this.projectId, name).data;
  }

  findByRawName(raw: string): NameMatch[] {
    return this.tree.queries.findByRawName(this.projectId, raw).data;
  }

  /** Whether `id` is `ancestorId` or below it. */
  isUnder(node: TreeNode, ancestorId: string): boolean {
    return node.path.ids.includes(ancestorId);
  }

  ref(n: TreeNode): NodeRef {
    return {
      id: n.id,
      rawName: n.rawName,
      displayName: n.displayName,
      kind: n.kind,
      path: n.path.names.join(' / '),
    };
  }

  /** The name of the key-value property the tree reads its catalogue fields from (the project's tree settings). */
  protected propertiesName(): string {
    return this.tree.settings(this.projectId).propertiesName;
  }

  /** Loads the sidebars of these nodes in one query (for `rowValue`). */
  preload(ids: readonly string[]): void {
    const missing = ids.filter((id) => !this.sidebarCache.has(id));
    if (missing.length === 0) return;
    const got = this.tree.queries.sidebars(this.projectId, missing).data;
    for (const id of missing) this.sidebarCache.set(id, got.get(id) ?? null);
  }

  /**
   * The text of a row of the key-value property the tree reads its catalogue fields from (PROPERTIES), or null (no
   * such row, an empty value, or properties not read yet).
   */
  rowValue(id: string, rowKey: string): string | null {
    this.preload([id]);
    const sidebar = this.sidebarCache.get(id);
    if (!sidebar) return null;
    const props = key(this.propertiesName());
    const block = sidebar.find((b) => b.kind === 'keyValue' && b.title !== null && key(b.title) === props);
    const row = block?.rows?.find((r) => key(r.key) === key(rowKey));
    const v = row?.text.trim() ?? '';
    return v === '' ? null : v;
  }
}

/**
 * A2 (the audit slowdown since I1.4): a window that reads each node, each parent's children and each name's matches once,
 * then answers from what it read for the rest of its life. For a caller that holds its answers as of one moment, as the
 * consistency world holds each page's character (`characterResolver`): many pages of one parent then share one listing
 * of their siblings instead of reading it again each. Never for a caller that must see the tree as it is now.
 */
export class FrozenProjectTree extends ProjectTree {
  private readonly nodes = new Map<string, TreeNode | null>();
  private readonly kids = new Map<string, readonly TreeNode[]>();
  private readonly names = new Map<string, readonly NameMatch[]>();
  private properties: string | null = null;

  protected override propertiesName(): string {
    this.properties ??= super.propertiesName();
    return this.properties;
  }

  override node(id: string): TreeNode | null {
    let n = this.nodes.get(id);
    if (n === undefined) {
      n = super.node(id);
      this.nodes.set(id, n);
    }
    return n;
  }

  override children(id: string): TreeNode[] {
    let k = this.kids.get(id);
    if (k === undefined) {
      k = super.children(id);
      this.kids.set(id, k);
      // The same rows as `node` reads (the whole node, `toView`'s): each child is then known by its id too, and their
      // sidebars (what `rowValue` reads: a Core's subject, a page's Subject row) come in one query, not one each.
      for (const n of k) if (!this.nodes.has(n.id)) this.nodes.set(n.id, n);
      this.preload(k.map((n) => n.id));
    }
    return [...k];
  }

  override findByName(name: string): NameMatch[] {
    let m = this.names.get(name);
    if (m === undefined) {
      m = super.findByName(name);
      this.names.set(name, m);
    }
    return [...m];
  }
}
