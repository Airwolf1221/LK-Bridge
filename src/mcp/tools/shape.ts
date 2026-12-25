import type { WikiArtRuntime } from './wiki-art.js';
import type { LkArchiveView } from '../../db/lk-archive-record.js';
/**
 * Result shaping shared by every tool (PLAN §7):
 *
 * - every result ends with the one-line budget footer (PLAN §5.4);
 * - failures become typed `{ error: { code, message, … } }` results, never thrown exceptions.
 *
 * W7a.5 (ADR 0145): the engine's run results, its error mapping and the stored result pages went with the engine.
 */
import * as z from 'zod';
import type { ToolCallLog } from '../../toolcalls/index.js';
import type { ImageService } from '../../images/service.js';
import type { ToolsSettings } from '../../config/tools.js';
import type { ProjectsRuntime } from '../../projects/registry.js';
import type {
  ProjectSelector,
  ProjectSelectionError,
  SelectableProjects,
  SelectedProject,
} from '../../projects/selection.js';
import type { ProjectView } from '../../projects/types.js';
import type { McpToolResult } from '../server.js';
import type { GuardOptions } from './upload-http.js';

/** The projects as the tools see them (v2 A1): `ProjectRegistry` and `StaticProjects` both provide this. */
export type ToolProjects = ProjectsRuntime & SelectableProjects & { list(): ProjectView[] };

/**
 * The services the tools use beyond the wiki. W7a.5 (ADR 0145): the LegendKeeper models (the tree, the type registry,
 * the asset tree, the lifecycle, chronology, snapshots and the rest) went with the job engine; the binary uploads stay.
 */
export interface DiscoverServices {
  /** v2 D3 (ADR 0041), FB-072 (ADR 0149): the binary uploads `wiki_image` `prepare` and `import` use. */
  readonly images?: ImageService;
}

/** What every tool handler needs. */
export interface ToolDeps {
  /** Every project's client (for its budget footer) and the `project` argument's choices (v2 A1). */
  readonly projects: ToolProjects;
  /** Resolves the `project` argument (REQUIRE_PROJECT_FOR_WRITES applies to write tools). */
  readonly selector: ProjectSelector;
  readonly settings: ToolsSettings;
  /** The binary uploads (`wiki_image`). */
  readonly services?: DiscoverServices | undefined;
  readonly version: string;
  /**
   * Hotfix (ADR 0033): names principal ids (a live connection's label, or a removed connection's tombstone with the
   * day it was removed). Without it (tests of the tool layer alone) tools fall back to the profile.
   */
  readonly principalNames?:
    | ((
        ids: Iterable<string>,
      ) => Map<
        string,
        { readonly name: string; /** `removed`: the connection is gone. */ readonly type?: string }
      >)
    | undefined;
  /** BRIDGE_PUBLIC_URL: where agents reach the bridge (the binary upload endpoint's address). */
  readonly publicUrl?: string | undefined;
  /** Test seam for the upload guard (resolver, CA, allowed addresses). Never set in production. */
  readonly uploadGuard?: GuardOptions | undefined;
  readonly now?: () => number;
  /**
   * W4d.3 (ADR 0130, BR-006): the wiki's state, for bridge_info to say apart from LegendKeeper's: whether it is on, its
   * mode (primary: the wiki holds the canon and LegendKeeper is frozen), and since when it is primary.
   */
  readonly wikiState?: () => {
    readonly enabled: boolean;
    readonly mode: 'shadow' | 'primary';
    readonly primarySince: number | null;
  };
  /**
   * OPS4 (ADR 0137): the LegendKeeper-era archive: an archived job, journal entry or proposal answers LK_ARCHIVED with
   * the file it is in, and bridge_info names it. Absent in tests of the tool layer alone.
   */
  readonly lkArchive?: LkArchiveView | undefined;
  /**
   * W5a.3 (ADR 0139): the wiki's art import, so bridge_job_status follows an agent's import batch (`ib_…`) as a job.
   * Absent without the wiki.
   */
  readonly wikiArt?: WikiArtRuntime | undefined;
  /**
   * W7a.2 (ADR 0145): the tool-call log, which records every call (the wiki's included), for bridge_errors_recent.
   * Late-bound: the log is made after the tools. Absent in tests of the tool layer alone.
   */
  readonly toolCalls?: (() => Pick<ToolCallLog, 'list'> | null) | undefined;
}

/** A tool call's deps, bound to the project the call resolved to (every result names it). */
export interface ProjectDeps extends ToolDeps {
  readonly project: SelectedProject;
}

/** The optional `project` argument every tool takes (v2 A1). */
export const projectArg = z
  .string()
  .min(1)
  .max(64)
  .optional()
  // TOOL-11: a few words on each tool; the rule (leave it out unless list_projects shows several; then name it on a
  // write) is in the server's instructions.
  .describe('Optional project name or id (see the server’s instructions).');

/**
 * Resolves the call's `project` and runs `fn` with deps bound to it. An unknown project, a write with no project while
 * several are served (REQUIRE_PROJECT_FOR_WRITES), or a project not available now is refused here, before anything is
 * sent or recorded.
 */
export function withProject(
  deps: ToolDeps,
  project: string | undefined,
  access: 'read' | 'write',
  fn: (pd: ProjectDeps) => McpToolResult | Promise<McpToolResult>,
): McpToolResult | Promise<McpToolResult> {
  const sel = deps.selector.select(project, access);
  if (!sel.ok) return selectionError(deps, sel.error);
  const pd = { ...deps, project: sel.project };
  // DASH-4 (brief #326): "Make read-only" refuses every write by an agent, read live on each call, before anything is
  // done. The owner's own changes on the dashboard don't come through here.
  if (access === 'write' && projectReadOnly(deps, sel.project.id)) return readOnlyRefusal(pd);
  return fn(pd);
}

/** DASH-4: whether the owner has made the project read-only (live; a narrow test double without the flag: no). */
export function projectReadOnly(deps: Pick<ToolDeps, 'projects'>, projectId: string): boolean {
  const flag = (deps.projects as Partial<Pick<ToolProjects, 'readOnly'>>).readOnly;
  return flag !== undefined && flag.call(deps.projects, projectId);
}

/** DASH-4 (brief #326): the words an agent's write is refused with while its project is read-only. */
export function readOnlyMessage(name: string): string {
  return (
    `The owner has made project "${name}" read-only, so it takes no writes from agents now. Nothing was changed. ` +
    'Reading works as usual; a draft revision already open is kept, and can be applied once the owner allows writes again.'
  );
}

/** DASH-4: the refusal of a write to a read-only project (`PROJECT_READ_ONLY`). */
export function readOnlyRefusal(pd: Pick<ProjectDeps, 'projects' | 'project'>): McpToolResult {
  return errorResult({ code: 'PROJECT_READ_ONLY', message: readOnlyMessage(pd.project.name) }, pd);
}

/**
 * The refusal of a `project` argument. TOOL-11: no budget line (nothing was sent to LegendKeeper); it was the default
 * project's before.
 */
export function selectionError(_deps: ToolDeps, error: ProjectSelectionError): McpToolResult {
  const hint =
    error.code === 'PROJECT_REQUIRED'
      ? 'Pass project with one of the names in registered (list_projects shows them all).'
      : 'Call list_projects to see the projects you may use.';
  const text = JSON.stringify({ error: { ...error, hint } });
  return { content: [{ type: 'text', text }], isError: true };
}

/** The budget line of one project (each has its own governor), naming it. */
export function footerFor(deps: Pick<ToolDeps, 'projects'>, projectId: string | null, name: string): string {
  const lk = projectId !== null ? deps.projects.anyClient(projectId) : undefined;
  return lk ? lk.budgetFooter(name) : `budget (${name}): not available (the project is not served now)`;
}

// ------------------------------------------------------------------------------------------------ rendering

/** TOOL-11: how a result is rendered. */
export interface RenderOptions {
  /**
   * Whether the result ends with the project's LegendKeeper budget line. TOOL-11: only on a call that used
   * LegendKeeper (lk_read, lk_draft); every other reply leaves it out, as its numbers did not move.
   */
  readonly budget?: boolean;
}

/**
 * Compact JSON, and the budget footer on its own last line when the call used LegendKeeper (TOOL-11). Every result
 * names the project it used (v2 A1): an object body gets `project` (the name) unless it already says, and the footer
 * is that project's, naming it.
 */
export function render(
  body: unknown,
  deps: Pick<ProjectDeps, 'projects' | 'project'>,
  isError = false,
  o: RenderOptions = {},
): McpToolResult {
  const named =
    body !== null && typeof body === 'object' && !Array.isArray(body) && !('project' in body)
      ? { project: deps.project.name, ...(body as Record<string, unknown>) }
      : body;
  const json = JSON.stringify(named);
  const text = o.budget === true ? `${json}\n${footerFor(deps, deps.project.id, deps.project.name)}` : json;
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

export interface ToolErrorBody {
  readonly code: string;
  readonly message: string;
  readonly [key: string]: unknown;
}

export function errorResult(
  error: ToolErrorBody,
  deps: Pick<ProjectDeps, 'projects' | 'project'>,
  o: RenderOptions = {},
): McpToolResult {
  return render({ error }, deps, true, o);
}
