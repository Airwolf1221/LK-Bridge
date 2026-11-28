/**
 * v3 F6c (ADR 0080): the job record a role binding is written by, once the job that made its index succeeded (the
 * `territory_category_missing` fix, `create_index`'s role form): a `bridge.record` step in this store, handled by the
 * runtime (NationTaxonomyService.recordBinding).
 */
export const ROLE_RECORD_STORE = 'registry_roles';

/** The record step that binds `role` of the entry whose index is `ownerNodeId` to `nodeId`. */
export function roleBindingStep(r: { ownerNodeId: string; role: string; nodeId: string }) {
  return {
    op: 'bridge.record',
    params: {
      body: {
        action: 'complete',
        store: ROLE_RECORD_STORE,
        record: { kind: 'role_binding', ownerNodeId: r.ownerNodeId, role: r.role, nodeId: r.nodeId },
      },
    },
  } as const;
}

/**
 * v3 F13 (ADR 0083, C4): once a job is reverted, the registry entries and role bindings it recorded (`bridge.record`
 * steps answered `taxonomy_entry` or `role_binding`) are taken out again where their index is no longer in the tree
 * (the revert deleted it), bindings first. An entry that holds other entries, or whose index is still there, is left as
 * it is. Returns what was taken out.
 */
export function revertRegistryRecords(
  db: { prepare(sql: string): { all(...a: unknown[]): unknown[] } },
  engine: { stepValue(jobId: string, stepNo: number): unknown },
  registry: {
    forProject(projectId: string): {
      readonly store: {
        entry(id: string): { readonly id: string; readonly sourceNodeId: string } | undefined;
        deleteEntry(id: string): unknown;
        unbind(entryId: string, role: string): boolean;
        binding(entryId: string, role: string): { readonly nodeId: string } | undefined;
      };
    };
  },
  tree: { node(projectId: string, id: string): { data: unknown } },
  projectId: string,
  jobId: string,
): Record<string, unknown> {
  const rows = db
    .prepare(`SELECT step_no AS n FROM steps WHERE job_id = ? AND op_id = 'bridge.record' ORDER BY step_no`)
    .all(jobId) as { n: number }[];
  const store = registry.forProject(projectId).store;
  const gone = (id: string) => !tree.node(projectId, id).data;
  const values = rows
    .map((r) => engine.stepValue(jobId, r.n))
    .filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null);
  const unbound: string[] = [];
  const removed: string[] = [];
  for (const v of values)
    if (v.recorded === 'role_binding' && typeof v.entryId === 'string' && typeof v.role === 'string') {
      const b = store.binding(v.entryId, v.role);
      if (b && (typeof v.nodeId !== 'string' || b.nodeId === v.nodeId) && gone(b.nodeId)) {
        store.unbind(v.entryId, v.role);
        unbound.push(`${v.entryId}:${v.role}`);
      }
    }
  for (const v of values.reverse())
    if (v.recorded === 'taxonomy_entry' && typeof v.entryId === 'string') {
      const e = store.entry(v.entryId);
      if (!e || !gone(e.sourceNodeId)) continue;
      try {
        store.deleteEntry(e.id);
        removed.push(e.id);
      } catch {
        // An entry that holds others (made since) stays; the registry's drift check reports it.
      }
    }
  return { ...(unbound.length ? { unbound } : {}), ...(removed.length ? { removed } : {}) };
}
