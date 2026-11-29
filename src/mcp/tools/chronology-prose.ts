/**
 * v3 F14 (ADR 0084, Part D, D7): `chronology_prose_fix`, an agent's way to apply ONE page's fixable chronology prose
 * findings (`chronology_prose_kcy`, `chronology_prose_old_date`). Discovery is the bridge's: the findings come from the
 * audit store (read them with `audit_findings`), never from scanning pages live. The plan is `planProseFix`, the one
 * every caller uses: ONE job at scope `write` (on the owner's Review page, with Revert), ONE proposal at `propose`. A
 * dry run gives the plan, its text changes, F13's `selection` and the cost, and writes nothing.
 */
import * as z from 'zod';
import type { McpToolProvider } from '../server.js';
import { defineTool } from './define.js';
import { CHANGE_ANNOTATIONS } from './resources.js';
import { selectionArgs, selectionFrom } from './schemas.js';
import { errorResult, projectArg, render, withProject, type ToolDeps } from './shape.js';
import { PROSE_FIX_TOOL } from '../../chronology/prose-fix.js';
import { namedFindings, ProseFixError, runProseFix } from '../../chronology/prose-runner.js';
import { PROSE_FIXABLE } from '../../chronology/prose.js';

const ID_ONLY = /^(lk:\/\/resources\/)?([a-z][0-9a-z]{5,31})$/;

export function chronologyProseFixTool(deps: ToolDeps): McpToolProvider {
  return defineTool({
    name: PROSE_FIX_TOOL,
    title: 'Fix a page’s chronology prose findings',
    access: 'write',
    description:
      'Applies ONE page’s fixable chronology prose findings (chronology_prose_kcy, chronology_prose_old_date: dates and KCYs in Main CANON prose made obsolete by the calendar migration) as one job: every mention is found again live at its place in its block or sidebar field and replaced in its one text run, everything else exactly as it was, read back. Give `page` (its id or a name fragment) for all of its open fixable findings, or `findingIds` (all on one page). Review and unreadable findings are refused (PROSE_FINDING_NOT_FIXABLE): handle a review finding with the ordinary write tools; only the owner acknowledges. Read the findings with audit_findings (code chronology_prose_kcy, chronology_prose_old_date, chronology_prose_review); never scan pages live to find dates. dryRun: the plan, its text changes, `selection` (item ids and planVersion) and the cost, nothing written; then only or exclude with that planVersion runs part of it (PLAN_CHANGED when the page changed). At scope write it runs as one job (Review page, Revert); at propose it is one proposal: never resubmit it, follow it with bridge_proposal_status. A finding whose text changed since the audit is skipped, never searched for elsewhere. Cost: discovery none; about 1 read for the page and 1 per document touched, 1 write per edited block (and per sidebar row), and 1 read-back per document.',
    inputSchema: z.object({
      page: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe('The page (an id, or a fragment of its name or path).'),
      findingIds: z
        .array(z.number().int().min(1))
        .min(1)
        .max(500)
        .optional()
        .describe('Only these findings (audit_findings ids), all on one page. Not with page.'),
      dryRun: z
        .boolean()
        .optional()
        .describe('Plan and show it (with the cost and the selection); write nothing.'),
      ...selectionArgs,
      project: projectArg,
    }),
    annotations: CHANGE_ANNOTATIONS,
    handler: (args, mctx) =>
      withProject(deps, args.project, 'write', async (pd) => {
        const audits = pd.services?.audits;
        if (!audits)
          return errorResult(
            { code: 'TOOL_UNAVAILABLE', message: 'The audits are not running in this bridge.' },
            pd,
          );
        if ((args.page === undefined) === (args.findingIds === undefined))
          return errorResult(
            { code: 'INVALID_PARAMS', message: `${PROSE_FIX_TOOL}: give page or findingIds (one of them).` },
            pd,
          );
        let pageId: string;
        let ids: number[] | undefined;
        try {
          if (args.findingIds) {
            const named = namedFindings(audits.store, pd.project.id, args.findingIds);
            pageId = named.pageId;
            ids = args.findingIds;
          } else {
            const m = ID_ONLY.exec(args.page!.trim());
            if (m) pageId = m[2]!;
            else {
              const hits = audits.store.list(pd.project.id, {
                code: [...PROSE_FIXABLE],
                page: args.page!,
                state: 'open',
                limit: 500,
              }).findings;
              const pages = [...new Set(hits.map((f) => f.pageId).filter((x): x is string => x !== null))];
              if (pages.length !== 1)
                return errorResult(
                  {
                    code: pages.length === 0 ? 'NO_FINDINGS' : 'PAGE_AMBIGUOUS',
                    message:
                      pages.length === 0
                        ? `No open fixable chronology prose finding is on a page matching “${args.page}”.`
                        : `“${args.page}” matches ${pages.length} pages with findings: give one page id.`,
                    ...(pages.length > 1
                      ? {
                          pages: pages.slice(0, 20).map((id) => ({
                            id,
                            name: hits.find((f) => f.pageId === id)?.pageName ?? null,
                          })),
                        }
                      : {}),
                  },
                  pd,
                );
              pageId = pages[0]!;
            }
          }
        } catch (e) {
          if (e instanceof ProseFixError)
            return errorResult({ code: e.code, message: e.message, ...e.details }, pd);
          throw e;
        }
        const selection = selectionFrom(args);
        const r = await runProseFix(pd, mctx, audits.store, {
          pageId,
          ...(ids ? { findingIds: ids } : {}),
          dryRun: args.dryRun === true,
          ...(selection ? { selection } : {}),
          tool: PROSE_FIX_TOOL,
        });
        if (r.kind === 'ran') return r.outcome.result;
        if (r.kind === 'refused') {
          const err = r.body.error as { code: string; message: string };
          return errorResult(err, pd);
        }
        return render(r.body, pd);
      }),
  });
}
