/**
 * v3 F14 (ADR 0084, Part C): the audit's `chronology_prose` fix, for the owner's "Propose a fix" and "Apply fix…" (the
 * Audits and Chronology pages) and the automation's two codes: the finding's page through `runProseFix`, the one plan
 * every caller uses. As `bridgeCoreUpgrader` does, the plan's job goes through the given engine: ONE forced proposal
 * (the dashboard's "Propose a fix", the automation at Propose), or, with the owner's confirmation or the automation's
 * Apply (`direct`), the job itself, every guard judging it. The automation's reads are its paced P3 reads.
 */
import { AuditError } from '../audits/errors.js';
import type { FixResult, ProseFixer } from '../audits/fixes.js';
import { SYSTEM_PRINCIPAL } from '../jobs/types.js';
import type { McpToolContext } from '../mcp/server.js';
import type { ProjectDeps, ToolDeps } from '../mcp/tools/shape.js';
import { getOperation } from '../lk/registry.js';
import { PROSE_FIX_TOOL } from './prose-fix.js';
import { runProseFix } from './prose-runner.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const SILENT_LOG = {
  level: 'silent',
  fatal: () => undefined,
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
  trace: () => undefined,
  silent: () => undefined,
  child: () => SILENT_LOG,
} as unknown as McpToolContext['log'];

export function bridgeProseFixer(deps: ToolDeps): ProseFixer {
  return async (projectId, f, o) => {
    const audits = deps.services?.audits;
    if (!audits) throw new AuditError('FIX_UNAVAILABLE', 'The audits are not running here.');
    if (!f.pageId) throw new AuditError('NO_FIX', 'This finding names no page.');
    const sel = deps.selector.select(projectId, 'write');
    if (!sel.ok) throw new AuditError(sel.error.code, sel.error.message);
    const origin = o.origin;
    const real = deps.engine;
    const engine = new Proxy(real, {
      get(t, k) {
        if (k === 'submit')
          return (req: Obj) =>
            o.engine.submit({
              ...req,
              origin,
              // v3 F12 (ADR 0081): the owner's confirmed "Apply fix" runs at once, as the automation's Apply does.
              ...(o.direct === true || origin.ownerConfirmed === true ? {} : { forceProposal: true }),
            });
        if (k === 'run')
          return async (...a: Parameters<typeof t.run>) => {
            const op = getOperation(a[0]);
            // The plan's reads through the caller's engine (the automation's paced P3 reads), as every fix plans.
            if (op?.kind === 'read')
              return {
                status: 'succeeded',
                result: await o.engine.internalRead(projectId, a[0], a[1] as Obj, { priority: 'P1' }),
                requestIds: [],
              };
            return t.run(a[0], a[1], { ...a[2], origin });
          };
        const v = Reflect.get(t, k) as unknown;
        return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(t) : v;
      },
    });
    const pd: ProjectDeps = { ...deps, engine, project: sel.project };
    const mctx: McpToolContext = {
      caller: undefined,
      signal: new AbortController().signal,
      log: SILENT_LOG,
      principal: SYSTEM_PRINCIPAL,
      scope: 'write',
    };
    const r = await runProseFix(pd, mctx, audits.store, {
      pageId: f.pageId,
      ...(o.codes ? { codes: o.codes } : {}),
      // I1.4 (ADR 0103, part 6): a stale title citation's fix, under its own name and group.
      ...(o.codes?.includes('stale_page_name')
        ? { as: { name: 'page_name_fix', group: 'Page names', noun: ['page-name fix', 'page-name fixes'] } }
        : {}),
      dryRun: false,
      tool: PROSE_FIX_TOOL,
    });
    if (r.kind === 'nothing')
      return {
        status: 'nothing_to_do',
        message:
          typeof r.body.message === 'string'
            ? r.body.message
            : 'Nothing to write: every finding of the page was skipped (changed since the audit).',
      };
    if (r.kind === 'refused' || r.kind === 'dry') {
      const err = isObj(r.body.error) ? r.body.error : {};
      throw new AuditError(
        typeof err.code === 'string' ? err.code : 'FIX_REFUSED',
        typeof err.message === 'string' ? err.message : 'The prose fix could not be planned now.',
      );
    }
    const body = r.outcome.body;
    if (isObj(body.error)) {
      const err = body.error;
      throw new AuditError(
        typeof err.code === 'string' ? err.code : 'FIX_REFUSED',
        typeof err.message === 'string' ? err.message : 'The prose fix was refused.',
        err,
      );
    }
    const summary = typeof r.plan.spec?.proposal.summary === 'string' ? r.plan.spec.proposal.summary : null;
    if (r.outcome.proposalId)
      return {
        status: 'proposal_captured',
        proposalId: r.outcome.proposalId,
        summary,
        fix: 'chronology_prose',
      };
    if (r.outcome.jobId)
      return {
        status: 'job_submitted',
        jobId: r.outcome.jobId,
        summary,
        fix: 'chronology_prose',
      } satisfies FixResult;
    throw new AuditError('NOT_PROPOSED', 'The prose fix was neither run nor proposed; nothing was done.');
  };
}
