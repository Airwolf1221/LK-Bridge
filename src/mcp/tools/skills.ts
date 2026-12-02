import { z } from 'zod';
import { NativeSkillsRecord } from '../../progression/adapter/record.js';
import { sourceSchema, syntheticCorpus } from '../../progression/adapter/provider.js';
import { canonicalJson } from '../../progression/core/values.js';
import type { McpToolContext, McpToolProvider } from '../server.js';
import { defineTool, READ_ANNOTATIONS } from './define.js';
import { finish, repoContext, resolvePage } from './repo.js';
import { errorResult, projectArg, withProject, type ToolDeps } from './shape.js';
import { NativeToolFailure, skillsPort } from './skills-port.js';
import { progressionNativeTools } from './progression-native.js';
import { setFactsTool } from './set-facts.js';

export function skillsTools(deps: ToolDeps): McpToolProvider[] {
  const native = [...progressionNativeTools(deps), setFactsTool(deps)];
  const target = { page: z.string().min(1).max(500), project: projectArg };
  const run = (
    name: string,
    access: 'read' | 'write',
    args: { page: string; project?: string | undefined; view?: string },
    ctx: McpToolContext,
    work: (r: NativeSkillsRecord) => Promise<unknown>,
  ) =>
    withProject(deps, args.project, access, async (pd) => {
      if (access === 'write' && pd.project.name.toLowerCase() !== 'arkona')
        return errorResult({ code: 'WRONG_PROJECT', message: 'Select the configured Arkona project.' }, pd);
      const repo = repoContext(pd);
      if (!repo.ok) return repo.result;
      const match = resolvePage(repo.ctx, args.page);
      if (!match.ok) return match.result;
      if (!pd.services?.skillsJournal)
        return errorResult({ code: 'TOOL_UNAVAILABLE', message: 'Skills journal unavailable.' }, pd);
      try {
        if (access === 'write' && ctx.scope !== 'write')
          return errorResult(
            {
              code: 'WRITE_SCOPE_REQUIRED',
              message: 'This multi-step commit requires a write-scope connection.',
            },
            pd,
          );
        const port = skillsPort(pd, ctx, match.node.id, native);
        const value = await work(
          new NativeSkillsRecord(
            pd.project.id,
            match.node.id,
            port,
            pd.services.skillsJournal,
            syntheticCorpus(),
          ),
        );
        const body = JSON.parse(canonicalJson(value)) as Record<string, unknown>;
        return finish(pd, ctx, name, body, () => ({
          page: match.node.id,
          head: body.head,
          planToken: body.planToken,
          status: body.status,
        }));
      } catch (error) {
        if (args.view === 'holder')
          return errorResult(
            { code: 'RECORD_UNAVAILABLE', message: 'The System Record could not be verified.' },
            pd,
          );
        if (error instanceof NativeToolFailure) return error.result;
        return errorResult(
          { code: 'PROGRESSION_REFUSED', message: error instanceof Error ? error.message : String(error) },
          pd,
        );
      }
    });
  const writes = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true };
  return [
    defineTool({
      name: 'progression_read',
      title: 'Read a Skills System Record',
      access: 'read',
      annotations: READ_ANNOTATIONS,
      description:
        'Replay the versioned System Ledger and inspect current native fields. Holder view exposes disclosed fields only. Costs several reads.',
      inputSchema: z.strictObject({ ...target, view: z.enum(['author', 'holder']) }),
      handler: (a, c) => run('progression_read', 'read', a, c, (r) => r.read(a.view)),
    }),
    defineTool({
      name: 'progression_plan',
      title: 'Plan a Skills event',
      access: 'read',
      annotations: READ_ANNOTATIONS,
      description:
        'Author dry run. Return the replayed before/after state, native differences, attested event and commit token. Costs several reads.',
      inputSchema: z.strictObject({ ...target, source: sourceSchema }),
      handler: (a, c) => run('progression_plan', 'read', a, c, (r) => r.plan(a.source)),
    }),
    defineTool({
      name: 'progression_commit',
      title: 'Commit a Working Skills event',
      access: 'write',
      annotations: writes,
      description:
        'Re-plan the reviewed event on its Arkona Working fixture, append once and verify changed projections. A job still running at the wait limit yields append_pending or projection_pending with pendingJobs. Continue with progression_reconcile. Costs one ledger append and the differing native writes.',
      inputSchema: z.strictObject({
        ...target,
        source: sourceSchema,
        planToken: z.string().regex(/^[a-f0-9]{64}$/),
      }),
      handler: (a, c) => run('progression_commit', 'write', a, c, (r) => r.commit(a.source, a.planToken)),
    }),
    defineTool({
      name: 'progression_reconcile',
      title: 'Reconcile a Working Skills record',
      access: 'write',
      annotations: writes,
      description:
        'Wait for any pending native job, replay the authoritative ledger and complete outstanding projection writes. Read back and report any author drift. If a job is still pending at the wait limit, reconcile again. A verified record costs reads only.',
      inputSchema: z.strictObject({
        ...target,
        restoreProjection: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
      }),
      handler: (a, c) => run('progression_reconcile', 'write', a, c, (r) => r.reconcile(a.restoreProjection)),
    }),
  ];
}
