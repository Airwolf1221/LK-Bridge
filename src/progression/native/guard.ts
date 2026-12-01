import { JobsError } from '../../jobs/errors.js';
import type { WriteGuard } from '../../jobs/write-guard.js';

type DocumentName = (projectId: string, resourceId: string, documentId: string) => string | null | undefined;

export function ledgerGuard(nameOf: DocumentName, ledgerName: string): WriteGuard {
  const reason =
    'The System Ledger is append-only. Use append_system_ledger, with supersedes for a correction.';
  return {
    entry({ project, items }) {
      const at = items.findIndex(({ op, params, options }) => {
        const { resourceId, documentId } = params.path ?? {};
        return (
          resourceId &&
          documentId &&
          nameOf(project, resourceId, documentId) === ledgerName &&
          !(op === 'insertBlock' && options.journalOperation?.tool === 'append_system_ledger') &&
          !op.startsWith('get') &&
          !op.startsWith('list')
        );
      });
      return at < 0
        ? { decision: 'allow' }
        : { decision: 'deny', reason, opId: items[at]!.op, stepIndex: at };
    },
    async inLock(ctx) {
      const { job, step, opId, params, current } = ctx;
      const { resourceId, documentId } = params.path ?? {};
      if (
        !resourceId ||
        !documentId ||
        (opId === 'insertBlock' && step.options.journalOperation?.tool === 'append_system_ledger')
      )
        return;
      const known = nameOf(job.projectId, resourceId, documentId);
      const metadata = (current?.body as { name?: string } | undefined)?.name;
      const name = metadata ?? known;
      if (name === ledgerName) throw new JobsError('LEDGER_APPEND_ONLY', reason);
      // Low-level writes can target pages outside the cached tree, including a ledger created in the app.
      if (job.origin.tool?.startsWith('lk_') && metadata === undefined) {
        const d = (await ctx.read('getDocument', { path: { resourceId, documentId } })) as
          { name?: string } | undefined;
        if (d?.name === ledgerName) throw new JobsError('LEDGER_APPEND_ONLY', reason);
      }
    },
  };
}
