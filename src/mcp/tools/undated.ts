import * as z from 'zod';
import { AuditError } from '../../audits/errors.js';
import { kinds } from '../../chronology/undated-scan.js';
import { decisions, type UndatedEvents } from '../../chronology/undated.js';
import { defineTool, READ_ANNOTATIONS } from './define.js';
import { errorResult, projectArg, render, withProject, type ToolDeps } from './shape.js';

const id = z.string().min(1).max(300);
const note = z.string().max(2000).optional();
const report = z.object({
  page: id,
  block: id.optional(),
  field: id.optional(),
  quote: z.string().min(1).max(20000),
  note,
});
const annotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
  idempotentHint: true,
};

export function undatedTools(deps: ToolDeps) {
  const call = (
    project: string | undefined,
    access: 'read' | 'write',
    fn: (q: UndatedEvents, project: string) => unknown,
  ) =>
    withProject(deps, project, access, async (pd) => {
      try {
        const queue = pd.services?.undatedEvents;
        if (!queue) throw new AuditError('TOOL_UNAVAILABLE', 'The undated-event queue is unavailable.');
        return render(await fn(queue, pd.project.id), pd);
      } catch (e) {
        return errorResult(
          {
            code: e instanceof Error && 'code' in e ? String(e.code) : 'UNDATED_ERROR',
            message: e instanceof Error ? e.message : String(e),
          },
          pd,
        );
      }
    });
  return [
    defineTool({
      name: 'undated_events',
      title: 'Read undated events',
      access: 'read',
      annotations: READ_ANNOTATIONS,
      description:
        'Read the snapshot queue with nearby dates, related chronology rows and decisions. Filter by page id, kind or decided. Resume with nextOffset, or pass nextAfterId as afterId when deciding items between calls. LegendKeeper request cost is zero.',
      inputSchema: z.object({
        project: projectArg,
        page: id.optional(),
        kind: z.enum(kinds).optional(),
        decided: z.boolean().optional(),
        limit: z.number().int().min(1).max(100).default(25),
        offset: z.number().int().min(0).default(0),
        afterId: z.number().int().positive().optional(),
      }),
      handler: (a) => call(a.project, 'read', (q, p) => q.list(p, a)),
    }),
    defineTool({
      name: 'undated_event_report',
      title: 'Report undated events',
      access: 'write',
      annotations,
      description:
        'Submit an exact snapshot quote with a page id and either a block id or a sidebar field. Supply reports for an atomic batch of up to 100. The bridge records the authenticated submitter. LegendKeeper request cost is zero.',
      inputSchema: report
        .partial()
        .extend({ reports: z.array(report).min(1).max(100).optional(), project: projectArg }),
      handler: (a, ctx) =>
        call(a.project, 'write', (q, p) => {
          const { reports, project: _project, ...single } = a;
          if (reports && Object.keys(single).length)
            throw new AuditError('INVALID_REPORT', 'Use the single form or reports.');
          return q.scan(p, {
            reports: reports ?? [report.parse(single)],
            actor: ctx.principal?.principalId ?? '',
          });
        }),
    }),
    defineTool({
      name: 'undated_event_resolve',
      title: 'Decide an undated event',
      access: 'write',
      annotations,
      description:
        'Record a local decision. Supply a calendar date for dated, or another current key for duplicate. Dated returns suggestions for the existing chronology and page tools at propose scope. LegendKeeper request cost is zero.',
      inputSchema: z.object({
        project: projectArg,
        key: id,
        decision: z.enum(decisions),
        date: id.optional(),
        duplicateOf: id.optional(),
        note,
      }),
      handler: (a, ctx) =>
        call(a.project, 'write', (q, p) => q.resolve(p, a, ctx.principal?.principalId ?? '')),
    }),
  ];
}
