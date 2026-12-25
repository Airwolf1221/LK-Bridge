/**
 * Bridge-awareness tools (PLAN §5.4, §6, §7), as W7a.2 leaves them (ADR 0145 decision 8): `bridge_info`,
 * `list_projects`, `bridge_job_status` (an agent's art import batch) and `bridge_errors_recent` (the caller's own failed
 * calls, from the tool-call log). The LegendKeeper job engine's tools (cancel, resume, the journal, budgets, estimates,
 * stored result pages) went with LegendKeeper's tools: no wiki workflow used them. None of these reads LegendKeeper.
 */
import * as z from 'zod';
import type { McpToolContext } from '../server.js';
import { versionReport } from '../tools-version.js';
import { defineTool, READ_ANNOTATIONS } from './define.js';
import { frozenNotice } from '../../wiki/freeze.js';
import { LK_DRAFT_SENTENCE, mayDraftInLegendKeeper } from './lk-draft-access.js';
import { LK_READ_SENTENCE, mayReadLegendKeeper } from './lk-read-access.js';
import { followBatch } from './wiki-art.js';
import { lkHistoryNote, snapshotStoppedNote } from '../../db/lk-archive-record.js';
import {
  errorResult,
  projectArg,
  projectReadOnly,
  render,
  withProject,
  type ProjectDeps,
  type ToolDeps,
} from './shape.js';

const iso = (ms: number | null | undefined) =>
  ms === null || ms === undefined ? null : new Date(ms).toISOString();

// ------------------------------------------------------------------------------------------------ info

function infoTool(deps: ToolDeps) {
  return defineTool({
    name: 'bridge_info',
    title: 'Bridge information',
    access: 'read',
    description:
      'Shows the bridge version, the tools version (a hash of the tools you are shown, with the build; the bridge knows only the list this connection last fetched, not this chat’s: `tools.lastFetchedIsCurrent` false means that list is older, and `tools.newest` names the newest tools and options, so if your list lacks one, ask the person to refresh this connector’s tools), the project (and whether the owner has made it read-only), who YOU are (your profile and your live scope: read or write), and, with the wiki on, the wiki’s state (live, primary, writable) apart from LegendKeeper’s (frozen in primary). Use it to learn what you may do.',
    inputSchema: z.object({ project: projectArg }),
    annotations: READ_ANNOTATIONS,
    handler: ({ project: asked }, ctx) =>
      withProject(deps, asked, 'read', (pd) => {
        const view = deps.projects.resolve(pd.project.id);
        // DASH-4 (brief #326): "Make read-only", read live; while it is on, nothing an agent sends writes.
        const readOnly = projectReadOnly(deps, pd.project.id);
        return render(
          {
            bridge: 'LK-Bridge',
            version: deps.version,
            // R4 B3: the tools version of the tools this connection is shown, and the one its last list gave it.
            tools: ctx.toolsVersion ? versionReport(ctx.toolsVersion.version, ctx.toolsVersion.listed) : null,
            project: pd.project.name,
            // `project` (the name) is on every result; the details of the project asked for are here.
            projectInfo: {
              name: pd.project.name,
              id: pd.project.id,
              displayName: view?.displayName ?? null,
              default: pd.project.isDefault,
              readOnly,
            },
            projects: deps.projects.agentNames(),
            // W4d.3 (ADR 0130, BR-006): LegendKeeper's state apart from the wiki's.
            ...wikiAndLegendKeeper(
              deps,
              ctx.scope ?? null,
              // W6.0 (ADR 0166): whether this profile may read LegendKeeper with lk_read.
              mayReadLegendKeeper(deps.settings, ctx.principal?.profile),
              // W6.0b (ADR 0167): whether it may build hidden drafts there with lk_draft.
              ctx.scope === 'write' && mayDraftInLegendKeeper(deps.settings, ctx.principal?.profile),
              readOnly,
            ),
            uploads: {
              maxBytes: deps.settings.upload.maxBytes,
              urlSource: deps.settings.upload.allowUrlSource,
            },
            caller: ctx.caller
              ? { kind: ctx.caller.kind, clientId: ctx.caller.clientId, label: ctx.caller.label ?? null }
              : null,
            // The calling connection's policy profile and its live scope (docs/policy.md).
            profile: ctx.principal?.profile ?? null,
            scope: ctx.scope ?? null,
            principalId: ctx.principal?.principalId ?? null,
            canWriteAs: readOnly
              ? 'no (the owner has made the project read-only)'
              : ctx.scope === 'write'
                ? 'direct'
                : 'no (read-only)',
          },
          pd,
        );
      }),
  });
}

/**
 * W4d.3 (ADR 0130, BR-006): what bridge_info says of LegendKeeper and of the wiki, each apart. W7a.2 (ADR 0145): the
 * stopped scheduled jobs went with the jobs themselves; LegendKeeper's frozen state and its archive note stay.
 */
export function wikiAndLegendKeeper(
  deps: Pick<ToolDeps, 'wikiState' | 'lkArchive'>,
  scope: string | null,
  /** W6.0 (ADR 0166): the caller's profile may read LegendKeeper with lk_read (it stays frozen for writing). */
  mayRead = false,
  /** W6.0b (ADR 0167): the caller may build hidden draft pages with lk_draft (the owner's pages stay frozen to it). */
  mayDraft = false,
  /** DASH-4 (brief #326): the owner has made the project read-only, so no agent may write to it now. */
  projectReadOnly = false,
) {
  const w = deps.wikiState?.();
  if (!w?.enabled) return {};
  const primary = w.mode === 'primary';
  const wikiWrites = scope === 'write' && !projectReadOnly;
  const readOnlyNote = projectReadOnly
    ? ' The owner has made this project read-only: every write is refused until they allow writes again.'
    : '';
  // OPS4 (ADR 0137): the nightly full snapshot has stopped (the last one is kept), and the history may be archived.
  const archive = primary ? (deps.lkArchive?.record() ?? null) : null;
  const lastFull = primary ? (deps.lkArchive?.lastFullSnapshotAt() ?? null) : null;
  return {
    legendKeeper: primary
      ? {
          state: 'frozen',
          canWrite: false,
          note: `${frozenNotice(w.primarySince)} ${mayDraft ? 'Nothing writes to the owner’s pages until W6.' : 'Nothing writes to it until W6.'} ${snapshotStoppedNote(lastFull)}${archive ? ` ${lkHistoryNote(archive)}` : ''}${mayRead ? ` ${LK_READ_SENTENCE}` : ''}${mayDraft ? ` ${LK_DRAFT_SENTENCE}` : ''}`,
          ...(mayRead ? { canRead: true, readWith: 'lk_read' } : {}),
          ...(mayDraft ? { draftWith: 'lk_draft' } : {}),
          ...(archive ? { archive: archive.file } : {}),
        }
      : {
          state: 'live',
          canWrite: null,
          note: 'LegendKeeper holds the canon. The wiki runs beside it as a shadow.',
        },
    wiki: primary
      ? {
          state: 'live',
          primary: true,
          canWrite: wikiWrites,
          note: `The wiki holds the canon and takes the writes (wiki_* tools; every write a revertible revision). Start with wiki_guide.${readOnlyNote}`,
          ...(projectReadOnly ? { readOnly: true } : {}),
        }
      : {
          state: 'shadow',
          primary: false,
          canWrite: wikiWrites,
          note: 'The wiki is a shadow copy of LegendKeeper: it takes no writes until the switch-over.',
        },
  };
}

// ------------------------------------------------------------------------------------------------ projects

function listProjectsTool(deps: ToolDeps) {
  return defineTool({
    name: 'list_projects',
    title: 'List projects',
    access: 'read',
    description:
      'Lists the projects you may use: name (pass it as `project`), id, which is the default (calls without `project` use it) and whether it is read-only. Usually there is just one, and `project` can be left out everywhere; name one only when this lists more than one (a write then must).',
    inputSchema: z.object({}),
    annotations: READ_ANNOTATIONS,
    handler: () => {
      // P1 (ADR 0095): only what an agent may use. A sandbox project (the test world) is not named, counted or
      // defaulted, unless the owner switched "Visible to agents" on for it.
      const all = deps.projects.list().filter((p) => p.configured && p.agentVisible);
      const def = deps.projects.agentDefault();
      // Never the sandbox flag, never a key or the name of its variable.
      const body = {
        project: def.name,
        count: all.length,
        default: def.name,
        writesNeedProject: deps.selector.requireForWrites && all.length > 1,
        projects: all.map((p) => ({
          name: p.name,
          id: p.id,
          displayName: p.displayName,
          default: p.isDefault,
          readOnly: p.readOnly,
          available: p.status === 'active',
          ...(p.status !== 'active' && p.reason ? { reason: p.reason } : {}),
        })),
      };
      // TOOL-11: no budget line (nothing was sent to LegendKeeper).
      const text = JSON.stringify(body);
      return { content: [{ type: 'text' as const, text }] };
    },
  });
}

// ------------------------------------------------------------------------------------------------ jobs

function callerId(ctx: McpToolContext): string | undefined {
  return ctx.principal?.principalId;
}

/**
 * OPS4 (ADR 0137): the caller's own LegendKeeper-era job that went into the archive says where it went. Another
 * principal's (or project's) is not told of, as everywhere else.
 */
function archivedJob(deps: ProjectDeps, ctx: McpToolContext, id: string) {
  const who = callerId(ctx);
  if (who === undefined) return null;
  const gone = deps.lkArchive?.answer('job', id, `Job ${id}`, {
    projectId: deps.project.id,
    principalId: who,
  });
  return gone ? errorResult({ code: gone.code, message: gone.message, file: gone.file }, deps) : null;
}

function jobStatusTool(deps: ToolDeps) {
  return defineTool({
    name: 'bridge_job_status',
    title: 'Job status',
    access: 'read',
    description:
      'Follows work that runs on after its call returned: an image import (wiki_image import gives its batch, ib_…). Shows its status, progress and, once `done` is true, its result. Pass `wait_seconds` (1 to 25) to wait for it to finish first: use that instead of polling in a loop, and call again if `done` is false. Only your own work is visible.',
    inputSchema: z.object({
      jobId: z.string().min(1).max(100).describe('The batch (ib_…) a result gave you.'),
      wait_seconds: z
        .number()
        .min(1)
        .max(25)
        .optional()
        .describe('Wait up to this many seconds (1 to 25) for it to finish, then answer.'),
      project: projectArg,
    }),
    annotations: READ_ANNOTATIONS,
    handler: ({ jobId: id, wait_seconds: wait, project: asked }, ctx) =>
      withProject(deps, asked, 'read', async (pd) => {
        // W5a.3 (ADR 0139): an agent's art import is followed as a job by its batch (ib_…), its own only.
        if (id.startsWith('ib_') && deps.wikiArt) {
          const art = await followBatch(deps.wikiArt, pd, id, wait, ctx);
          if (art) return art;
        }
        const gone = archivedJob(pd, ctx, id);
        if (gone) return gone;
        return errorResult(
          {
            code: 'JOB_NOT_FOUND',
            message: `No job ${id} in project "${pd.project.name}"`,
            hint: 'Pass the batch (ib_…) an image import gave you, in the project it was started in.',
          },
          pd,
        );
      }),
  });
}

// ------------------------------------------------------------------------------------------------ errors

function errorsRecentTool(deps: ToolDeps) {
  return defineTool({
    name: 'bridge_errors_recent',
    title: 'Recent errors',
    access: 'read',
    description:
      'Lists your own recent failed calls, grouped by tool and error code (or one row each), newest first. Use it to report a failure to the owner, not to retry; a tool that misbehaves is reported with wiki_feedback.',
    inputSchema: z.object({
      grouped: z.boolean().optional().describe('Default true: one row per tool and code, with a count.'),
      limit: z.number().int().min(1).max(100).optional().describe('Default 20.'),
      sinceMinutes: z
        .number()
        .min(1)
        .max(60 * 24 * 30)
        .optional(),
      project: projectArg,
    }),
    annotations: READ_ANNOTATIONS,
    handler: ({ grouped, limit, sinceMinutes, project: asked }, ctx) =>
      withProject(deps, asked, 'read', (pd) => {
        const log = deps.toolCalls?.() ?? null;
        if (!log)
          return errorResult(
            { code: 'TOOL_UNAVAILABLE', message: 'The tool-call log is not available on this bridge.' },
            pd,
          );
        const since = sinceMinutes ? (deps.now ?? Date.now)() - sinceMinutes * 60_000 : undefined;
        const max = limit ?? 20;
        // Only the caller's own failures (by principal); nobody else's.
        const principalId = callerId(ctx) ?? 'unknown-caller';
        const { rows } = log.list({
          principalId,
          outcome: 'error',
          project: pd.project.name,
          ...(since !== undefined ? { since } : {}),
          limit: grouped === false ? max : 500,
        });
        if (grouped === false)
          return render(
            {
              count: rows.length,
              errors: rows.map((r) => ({
                at: iso(r.at),
                tool: r.tool,
                code: r.code,
                durationMs: r.durationMs,
              })),
            },
            pd,
          );
        const groups = new Map<string, { tool: string; code: string | null; count: number; last: number }>();
        for (const r of rows) {
          const key = `${r.tool}\u0000${r.code ?? ''}`;
          const g = groups.get(key);
          if (g) g.count += 1;
          else groups.set(key, { tool: r.tool, code: r.code, count: 1, last: r.at });
        }
        const list = [...groups.values()].slice(0, max);
        return render(
          {
            count: list.length,
            groups: list.map((g) => ({ tool: g.tool, code: g.code, count: g.count, lastAt: iso(g.last) })),
          },
          pd,
        );
      }),
  });
}

export function bridgeTools(deps: ToolDeps) {
  return [infoTool(deps), listProjectsTool(deps), jobStatusTool(deps), errorsRecentTool(deps)];
}
