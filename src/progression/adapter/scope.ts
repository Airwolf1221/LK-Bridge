import { factRows, sidebarFrom, valueText } from '../../facts/sidebar.js';
import type { LifecycleConfig } from '../../lifecycle/settings.js';
import type { OpParams } from '../../jobs/types.js';
import type { WriteGuard } from '../../jobs/write-guard.js';
import { digest, requireRule } from '../core/values.js';
import { parseLedger, type LedgerFormat } from '../native/ledger.js';

export interface SkillsFence {
  page: string;
  append?: { id: string; version: string };
  ledger?: { id: string; head: string; format: LedgerFormat; name: string };
}
type Read = (op: string, params: OpParams) => Promise<unknown>;
export async function checkWorking(read: Read, project: string, page: string, config: LifecycleConfig) {
  const identity = (await read('getProject', {})) as { id: string; name: string };
  requireRule(identity.id === project && identity.name === 'Arkona', 'WRONG_PROJECT');
  const resource = (id: string) =>
    read('getResource', { path: { resourceId: id } }) as Promise<{
      id: string;
      name: string;
      tags: string[];
      parentId?: string;
      deletedAt?: unknown;
    }>;
  const current = await resource(page);
  const statuses = factRows(sidebarFrom(current)).filter((r) => r.key === config.fields.status);
  requireRule(
    current.id === page &&
      !current.deletedAt &&
      current.name.startsWith('[BWRK] ') &&
      current.tags.includes(config.tags.working) &&
      !current.tags.includes(config.tags.canon) &&
      !current.tags.includes(config.tags.archived) &&
      statuses.length === 1 &&
      valueText(statuses[0]!.content) === config.status.working,
    'OUTSIDE_WORKING',
  );
  const seen = new Set([page]);
  let parent = current.parentId;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const node = await resource(parent);
    requireRule(node.id === parent && !node.deletedAt, 'OUTSIDE_WORKING');
    if (parent === config.workingIndexId && node.name === '[NAV] Working') return;
    parent = node.parentId;
  }
  throw new Error('OUTSIDE_WORKING');
}
export function skillsWriteGuard(config: (project: string) => LifecycleConfig): WriteGuard {
  return {
    entry: () => ({ decision: 'allow' }),
    async inLock(ctx) {
      const { job, params } = ctx;
      const read: Read = (op, p) => ctx.read(op, p);
      const fence = job.origin.skillsFence;
      if (!fence) return;
      requireRule(params.path?.resourceId === fence.page, 'OUTSIDE_WORKING');
      await checkWorking(read, job.projectId, fence.page, config(job.projectId));
      if (fence.append)
        requireRule(
          params.path?.documentId === fence.append.id && params.ifMatch === fence.append.version,
          'STALE_LEDGER_VERSION',
        );
      if (fence.ledger) {
        const path = { resourceId: fence.page, documentId: fence.ledger.id };
        const doc = (await read('getDocument', { path })) as { name: string };
        requireRule(doc.name === fence.ledger.name, 'LEDGER_UNRESOLVED');
        const body = (await read('getDocumentBlocks', { path })) as { blocks: unknown[]; version: string };
        const parsed = parseLedger(fence.ledger.format, body.blocks);
        requireRule(
          body.version &&
            !parsed.issues.length &&
            parsed.events.length &&
            digest(parsed.events.at(-1)) === fence.ledger.head,
          'STALE_HEAD',
        );
      }
    },
  };
}
