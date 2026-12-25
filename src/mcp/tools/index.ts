/**
 * The MCP tool surface besides the wiki's own (`wiki*.ts`): after W7a.2 (ADR 0145 decision 8) only the bridge tools a
 * wiki workflow or the guide uses: `bridge_info`, `list_projects`, `bridge_job_status` (an art import batch),
 * `bridge_errors_recent` and `calendar_date` (on the wiki's calendar). LegendKeeper's own tools, withdrawn in primary
 * since W4b.2 (ADR 0121), went with W7a.2. Every tool carries an `access` tag (`read` | `write`) and honest annotations.
 */
import type { McpToolProvider } from '../server.js';
import type { WikiService } from '../../wiki/service.js';
import { bridgeTools } from './bridge.js';
import { calendarDateTool } from './calendar-date.js';
import type { ToolDeps } from './shape.js';

export type { ToolDeps, DiscoverServices } from './shape.js';
export { createUploadTransport } from './upload-http.js';

/**
 * The MCP server `instructions` when the wiki is not primary (a shadow of LegendKeeper, or off). In primary they are
 * `WIKI_PRIMARY_INSTRUCTIONS` (src/wiki/mode.ts).
 */
export const BRIDGE_INSTRUCTIONS =
  'LK-Bridge holds a copy of the world in its wiki (list_projects shows the world). Every tool takes an optional project: leave it out unless list_projects shows more than one (then name it on a write). Only a tool that reads or drafts in LegendKeeper spends its requests, and only its answers end with LegendKeeper’s budget line; every other tool costs nothing.\n' +
  'FIRST call wiki_guide: it says how to find and read things. Here the wiki is a shadow of LegendKeeper and takes no writes.\n' +
  'Find with wiki_search and wiki_entity (any name, as of a date); read with wiki_read. bridge_info says what you may do.';

export function createBridgeTools(
  deps: ToolDeps,
  o: { wiki?: () => WikiService | null } = {},
): McpToolProvider[] {
  return [...bridgeTools(deps), ...(o.wiki ? [calendarDateTool(deps, o.wiki)] : [])];
}
