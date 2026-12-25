import type { Stage } from './tool-stages.js';
import { McpServer, type CallToolResult, type McpServerFactory } from '@modelcontextprotocol/server';
import type { FastifyBaseLogger } from 'fastify';
import * as z from 'zod';
import type { CallerIdentity } from '../auth/bearer.js';
import { listedTool } from './list-form.js';
import type { Principal } from '../policy/principal.js';
import {
  stampResult,
  toolsVersionOf,
  versionStamp,
  type ToolListStore,
  type ToolsVersion,
} from './tools-version.js';
import {
  actionSettingRefusal,
  checkedInputSchema,
  refusalOf,
  type SettingsByAction,
} from './tool-settings.js';

/**
 * The tool-registration seam (requirement 14).
 *
 * Chunk 3 supplies its tools as {@link McpToolProvider}s and passes them to the transport (via
 * `buildServer({ tools })` in `src/server.ts`). Nothing in `src/auth` or `src/mcp/transport.ts`
 * needs to change to add, remove or replace tools.
 */

export type McpToolContent =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly data: string; readonly mimeType: string };

export interface McpToolResult {
  readonly content: readonly McpToolContent[];
  readonly isError?: boolean;
  readonly structuredContent?: Record<string, unknown>;
}

export interface McpToolContext {
  /** Who is calling: the OAuth client or personal access token that authenticated the request. */
  readonly caller: CallerIdentity | undefined;
  /** Aborted when the client cancels the request or disconnects. */
  readonly signal: AbortSignal;
  readonly log: FastifyBaseLogger;
  /**
   * Who the call acts for, resolved from the server-issued token (never from `clientInfo` or a client name). Pass
   * it as `origin.principal` to the job engine. Undefined only when no policy layer is wired.
   */
  readonly principal?: Principal;
  /** The principal's scope, read live for this request. */
  readonly scope?: string;
  /**
   * Whether the caller's profile is shown the low-level tools (`lk_api_list_operations`, `lk_api_describe_operation`…),
   * read live. Tool hints name those tools only when this is true (ADR 0033).
   */
  readonly showLowLevelTools?: boolean;
  /**
   * R4 B3: the tools version of this connection's tools (src/mcp/tools-version.ts), and the one its last `tools/list`
   * gave it (null: none recorded). `bridge_info` and the bridge guide state them.
   */
  readonly toolsVersion?: { readonly version: ToolsVersion; readonly listed: string | null };
  /** W4c.5 (ADR 0126): the tool being called, recorded on the wiki revisions it makes. */
  readonly tool?: string;
}

/** Whether a tool only reads (`read`) or may write (`write`). Tools without it count as `write` unless read-only. */
export type ToolAccess = 'read' | 'write';

export function toolAccess(tool: Pick<McpToolProvider, 'access' | 'annotations'>): ToolAccess {
  return tool.access ?? (tool.annotations?.readOnlyHint === true ? 'read' : 'write');
}

/**
 * `read` scope sees read tools only; `write` sees every tool. DASH-4 (brief #326): only `write` may write; any other
 * value (an old `propose` included) is treated as `read`.
 */
export function toolVisible(access: ToolAccess, scope: string | undefined): boolean {
  return access === 'read' || scope === 'write';
}

/** The policy layer's view of a request (src/policy/mcp.ts implements it). */
export interface McpAccessControl {
  /** The caller's principal and live scope, or undefined when the bridge does not know it. */
  resolve(
    caller: CallerIdentity | undefined,
  ):
    | { readonly principal: Principal; readonly scope: string; readonly showLowLevelTools?: boolean }
    | undefined;
}

/**
 * MCP tool annotations (hints for the client, not guarantees). Claude and ChatGPT use them to
 * decide what to auto-approve: set `readOnlyHint: true` on tools that never write, and leave
 * writes `readOnlyHint: false` with an honest `destructiveHint`, so users keep confirmations on
 * them (PLAN amendment 2).
 */
export interface McpToolAnnotations {
  /** The tool does not modify anything. */
  readonly readOnlyHint?: boolean;
  /** A write may destroy or overwrite data (only meaningful when not read-only). */
  readonly destructiveHint?: boolean;
  /** Repeating the call with the same arguments has no further effect. */
  readonly idempotentHint?: boolean;
  /** The tool reaches an open world (the internet) rather than a closed system. */
  readonly openWorldHint?: boolean;
}

export interface McpToolProvider<S extends z.ZodObject = z.ZodObject> {
  /** Tool name: 1-64 of `A-Z a-z 0-9 _ -`. Unique across providers. */
  readonly name: string;
  /** Human-readable name shown in client UIs (`title`; TOOL-11: no longer also `annotations.title`). */
  readonly title?: string;
  /** Shown to the model. State the rate cost and risk (PLAN §7). */
  readonly description: string;
  readonly inputSchema: S;
  readonly annotations?: McpToolAnnotations;
  /** `read` or `write`; filters tools/list per principal (see {@link toolVisible}). */
  readonly access?: ToolAccess;
  /**
   * W3b.2 (ADR 0117): the stage a tool made from data arrived in (the per-operation tools, a pack's generic creation
   * tools). A named tool's stage is in `TOOL_STAGES` (src/mcp/tool-stages.ts) instead.
   */
  readonly since?: Stage;
  /**
   * v2 B2: a low-level tool (the raw LegendKeeper operation layer). Listed only for a profile with
   * `showLowLevelTools`. Hiding changes `tools/list` only: a call is still refused or allowed by policy as before.
   */
  readonly lowLevel?: boolean;
  /**
   * v2 E3b (ADR 0045): a retired name kept for one release. Never listed, whatever the profile; a call to it answers
   * with a short "renamed to …" error (see `renamedTool`), so a client's cached tool list fails helpfully.
   */
  readonly retired?: boolean;
  /** Scopes the caller must hold (checked before the handler). Default: none beyond `/mcp` access. */
  readonly requiredScopes?: readonly string[];
  /**
   * v3 F2 (ADR 0049 decision 11): the tool descriptor's `_meta` in `tools/list`, passed through as it is (the SDK keeps
   * it): for example `{ "openai/fileParams": ["file"] }`, which tells ChatGPT that input `file` takes a conversation
   * attachment (it fills in a download URL and file id). Other clients ignore it.
   */
  readonly meta?: Readonly<Record<string, unknown>>;
  /**
   * v3 F3a (ADR 0050): asked at every `tools/list`; the tool is listed only while it answers true (a setting pack's tool,
   * while its pack is attached to a project served now). Like `lowLevel`, it changes the list only: a call is still
   * answered (the tool itself refuses a project its pack is not attached to).
   */
  readonly listed?: () => boolean;
  /**
   * TOOL-11 (#344): arguments another tool explains in full. In `tools/list` each (a dot-separated path of property
   * names) loses the descriptions inside it and is described by the words given (null: its own description stays).
   * Only the list changes: a call is checked as before.
   */
  readonly briefArgs?: Readonly<Record<string, string | null>>;
  /**
   * W6.0 (ADR 0166): asked with the caller's profile (its name; null for an unknown caller) at every `tools/list` and
   * every call. While it answers false the tool is neither listed nor callable: unlike `listed` and `lowLevel`, hiding
   * is not enough, so a call is refused before the handler runs.
   */
  readonly availableTo?: (profile: string | null) => boolean;
  /**
   * TOOL-1: for a tool with an `action` (or a `form`), which settings each action takes. A setting the call's action
   * does not take is refused before the handler runs, naming the actions that do (src/mcp/tool-settings.ts). Every
   * tool, with or without it, refuses a name its schema doesn't know.
   */
  readonly settingsByAction?: SettingsByAction;
  handler(input: z.output<S>, ctx: McpToolContext): McpToolResult | Promise<McpToolResult>;
}

/** A read-only document published as an MCP resource (v2 B2: the guides). */
export interface McpResourceProvider {
  /** Resource name (shown to clients). */
  readonly name: string;
  /** Its URI, for example `lk-bridge://guides/markdown`. */
  readonly uri: string;
  readonly title: string;
  readonly description: string;
  readonly mimeType: string;
  /** The current text (read on every request). */
  read(): string;
}

/** The part of an MCP server that tool registration needs. `McpServer` satisfies it. */
export type McpServerLike = Pick<McpServer, 'registerTool'>;

/**
 * v2 E3 (ADR 0045): the tool-call log's seam. `begin` is called when a call arrives and returns the function that records
 * it once it has an outcome. It never throws into a call (the log swallows its own failures).
 */
export interface McpToolCallObserver {
  begin(
    tool: string,
    args: unknown,
    caller: {
      readonly principalId: string | null;
      readonly profile: string | null;
      readonly scope: string | null;
    },
  ): (end: {
    readonly result?: McpToolResult;
    readonly thrown?: unknown;
    readonly refusedCode?: string;
  }) => void;
}

export interface RegisterToolsDeps {
  readonly tools: readonly McpToolProvider[];
  readonly log: FastifyBaseLogger;
  /**
   * The request's principal and scope when a policy layer is wired. Write tools are then refused at call time for a
   * `read` scope even if a client calls one it was not shown (the job engine's policy gate refuses too).
   */
  readonly policy?: {
    readonly principal: Principal;
    readonly scope: string;
    readonly showLowLevelTools?: boolean;
  } | null;
  /**
   * R4 B3: this request's tools version and the version the connection last listed (read at call time). Every result's
   * budget line then ends with the short form, and with the notice when the connection's list is older.
   */
  readonly toolsVersion?: { readonly version: ToolsVersion; readonly listed: () => string | null };
}

const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const HINTS = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const;

export class ToolRegistrationError extends Error {}

/** The annotations object sent in `tools/list`: only the known hints (TOOL-11: not the title). */
function toolAnnotations(tool: McpToolProvider): Record<string, string | boolean> | undefined {
  const out: Record<string, string | boolean> = {};
  for (const hint of HINTS) {
    const v = tool.annotations?.[hint];
    if (v === undefined) continue;
    if (typeof v !== 'boolean') throw new ToolRegistrationError(`${tool.name}: ${hint} must be a boolean`);
    out[hint] = v;
  }
  if (out.readOnlyHint === true && out.destructiveHint === true) {
    throw new ToolRegistrationError(`${tool.name}: a read-only tool cannot also be destructive`);
  }
  // TOOL-11: the title is sent once, as the tool's own `title` (MCP 2025-06-18, which every client the bridge serves
  // reads first); `annotations.title`, its copy for 2025-03-26 clients, is left out (such a client shows the name).
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Registers every provider on `server`. Throws {@link ToolRegistrationError} on a bad or duplicate name. */
export function registerTools(server: McpServerLike, deps: RegisterToolsDeps): void {
  const seen = new Set<string>();
  for (const tool of deps.tools) {
    if (!TOOL_NAME.test(tool.name)) throw new ToolRegistrationError(`Invalid tool name: ${tool.name}`);
    if (seen.has(tool.name)) throw new ToolRegistrationError(`Duplicate tool name: ${tool.name}`);
    seen.add(tool.name);
    const annotations = toolAnnotations(tool);
    server.registerTool(
      tool.name,
      {
        ...(tool.title !== undefined ? { title: tool.title } : {}),
        description: tool.description,
        // TOOL-1: the tool's own schema in the list and in the parse, then a refusal of any name it doesn't know.
        inputSchema: checkedInputSchema(tool.name, tool.inputSchema),
        ...(annotations !== undefined ? { annotations } : {}),
        ...(tool.meta !== undefined ? { _meta: { ...tool.meta } } : {}),
      },
      async (args, ctx): Promise<CallToolResult> => {
        const caller = ctx.http?.authInfo?.extra?.caller as CallerIdentity | undefined;
        const missing = (tool.requiredScopes ?? []).filter((s) => !caller?.scopes.includes(s));
        if (missing.length > 0) {
          return {
            isError: true,
            content: [{ type: 'text', text: `This tool needs scope: ${missing.join(' ')}` }],
          };
        }
        const policy = deps.policy;
        if (tool.availableTo !== undefined && !safeAvailable(tool, policy?.principal.profile ?? null)) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  error: {
                    code: 'TOOL_NOT_AVAILABLE',
                    message:
                      `${tool.name} is not available to this connection’s profile. ` +
                      'The bridge owner decides which profiles may use it, on the LK-Bridge dashboard’s Settings page.',
                  },
                }),
              },
            ],
          };
        }
        if (policy !== undefined && !toolVisible(toolAccess(tool), policy?.scope)) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text:
                  `${tool.name} is not available: this connection is read-only. ` +
                  'The bridge owner can change its profile’s scope in the LK-Bridge dashboard.',
              },
            ],
          };
        }
        const tv = deps.toolsVersion;
        const listed = tv ? tv.listed() : null;
        const stamp = (r: McpToolResult) =>
          (tv ? stampResult(r, versionStamp(tv.version, listed)) : r) as CallToolResult;
        // TOOL-1: a name the tool doesn't know, or a setting of another action, is refused; nothing is done.
        const refusedSettings =
          refusalOf(args) ??
          (tool.settingsByAction ? actionSettingRefusal(tool.name, tool.settingsByAction, args) : null);
        if (refusedSettings) return stamp(refusedSettings);
        try {
          const result = await tool.handler(args, {
            caller,
            tool: tool.name,
            signal: ctx.mcpReq.signal,
            log: deps.log,
            ...(policy
              ? {
                  principal: policy.principal,
                  scope: policy.scope,
                  showLowLevelTools: policy.showLowLevelTools === true,
                }
              : {}),
            ...(tv ? { toolsVersion: { version: tv.version, listed } } : {}),
          });
          return stamp(result);
        } catch (err) {
          deps.log.error({ err, tool: tool.name }, 'MCP tool failed');
          return {
            isError: true,
            content: [{ type: 'text', text: `${tool.name} failed: ${(err as Error).message}` }],
          };
        }
      },
    );
  }
}

export interface McpServerInfo {
  readonly name: string;
  readonly version: string;
  readonly instructions?: string;
  /**
   * W6.0 (ADR 0166): the instructions for a caller's profile and scope (null for an unknown caller), worked out for each
   * request; `instructions` when absent or when it answers undefined.
   */
  readonly instructionsFor?: (profile: string | null, scope: string | null) => string | undefined;
}

/** R4 B3: the tools version's inputs (src/mcp/tools-version.ts). */
export interface McpVersioning {
  /** The build the version states beside its hash (`buildIdOf`). */
  readonly build: string;
  /** Where each connection's last listed version is kept (absent: nothing is recorded, nobody is called stale). */
  readonly store?: ToolListStore;
}

/** Builds the per-request server factory used by the Streamable HTTP transport. */
export function createMcpServerFactory(
  info: McpServerInfo,
  tools: readonly McpToolProvider[],
  log: FastifyBaseLogger,
  access?: McpAccessControl,
  resources: readonly McpResourceProvider[] = [],
  observer?: McpToolCallObserver,
  versioning: McpVersioning = { build: info.version },
): McpServerFactory {
  // Validate names once at start-up rather than on the first request.
  registerTools({ registerTool: () => undefined as never }, { tools, log });
  let fallbackWarned = false;
  let observeWarned = false;
  // The owner's report (20 November 2026): the list each caller was last given, so a 2025-era (stateless) session,
  // which no server push can reach, is told on its next request that its list changed (see `tellListChanged`).
  const lastListed = new Map<string, string>();
  /** v2 E3: records the calls of `server` (see observeToolCalls); says once if the SDK's internals moved. */
  const observe = (target: McpServer, who: ReturnType<typeof callerOf>): void => {
    if (!observer || observeToolCalls(target, observer, who)) return;
    if (observeWarned) return;
    observeWarned = true;
    log.warn({ component: 'mcp' }, 'MCP SDK internals changed: the tool-call log cannot record calls');
  };
  /** W6.0: the instructions for a caller's profile, or the bridge's own. */
  const instructionsOf = (profile: string | null, scope: string | null): string | undefined => {
    try {
      return info.instructionsFor?.(profile, scope) ?? info.instructions;
    } catch {
      return info.instructions;
    }
  };
  return (ctx) => {
    // Per request, so a scope change shows in the very next tools/list. Unknown callers see read tools only.
    const caller = ctx?.authInfo?.extra?.caller as CallerIdentity | undefined;
    const policy = access ? (access.resolve(caller) ?? null) : null;
    const instructions = access
      ? instructionsOf(policy?.principal.profile ?? null, policy?.scope ?? null)
      : info.instructions;
    const server = new McpServer(
      { name: info.name, version: info.version },
      {
        capabilities: { tools: { listChanged: true }, ...(resources.length > 0 ? { resources: {} } : {}) },
        ...(instructions ? { instructions } : {}),
      },
    );
    const addResources = (target: McpServer) => {
      for (const r of resources) {
        target.registerResource(
          r.name,
          r.uri,
          { title: r.title, description: r.description, mimeType: r.mimeType },
          (uri) => ({ contents: [{ uri: uri.href, mimeType: r.mimeType, text: r.read() }] }),
        );
      }
    };
    addResources(server);
    if (!access) {
      // W6.0: without a policy layer there is no profile, so a tool kept to some profiles is not served at all.
      const served = tools.filter((t) => t.availableTo === undefined || safeAvailable(t, null));
      const version = toolsVersionOf(
        served.filter((t) => t.retired !== true),
        versioning.build,
      );
      registerTools(server, { tools: served, log, toolsVersion: { version, listed: () => null } });
      observe(server, callerOf(null));
      return server;
    }
    const showLow = policy?.showLowLevelTools === true;
    const profile = policy?.principal.profile ?? null;
    const visible = new Set(
      tools
        .filter(
          (t) =>
            t.retired !== true &&
            toolVisible(toolAccess(t), policy?.scope) &&
            (t.lowLevel !== true || showLow) &&
            (t.listed === undefined || safeListed(t)) &&
            (t.availableTo === undefined || safeAvailable(t, profile)),
        )
        .map((t) => t.name),
    );
    // R4 B3: this connection's tools version, and the one it last listed (kept across restarts).
    const version = toolsVersionOf(
      tools.filter((t) => visible.has(t.name)),
      versioning.build,
    );
    const who = policy?.principal.principalId ?? `anonymous:${caller?.clientId ?? ''}`;
    const store = versioning.store;
    const listed = () => store?.listed(who) ?? null;
    const toolsVersion = { version, listed };
    // Every tool is registered, so a direct call to a hidden write tool gets the clear read-only refusal (from
    // registerTools) rather than "not found"; tools/list then shows only the visible ones.
    if (
      hideFromList(server, visible, () => registerTools(server, { tools, log, policy, toolsVersion }), tools)
    ) {
      // The tool-call log records at the SDK's own tools/call handler, so a call the SDK refuses (an unknown tool,
      // arguments that do not validate: an assistant inventing arguments) is in the log too.
      observe(server, callerOf(policy));
      tellListChanged(server, lastListed, who, version.id, {
        listed,
        onListed: () => store?.record(who, version),
      });
      return server;
    }
    // Fallback (the SDK internals moved): register only the visible tools, as strict as before. Said once in the log
    // (chunk 8, F-11), because hidden tools then answer "not found" instead of the read-only explanation.
    if (!fallbackWarned) {
      fallbackWarned = true;
      log.warn(
        { component: 'mcp' },
        'MCP SDK internals changed: tools/list filtering falls back to registering visible tools only',
      );
    }
    const strict = new McpServer(
      { name: info.name, version: info.version },
      {
        capabilities: { tools: { listChanged: true }, ...(resources.length > 0 ? { resources: {} } : {}) },
        ...(instructions ? { instructions } : {}),
      },
    );
    registerTools(strict, { tools: tools.filter((t) => visible.has(t.name)), log, policy, toolsVersion });
    addResources(strict);
    observe(strict, callerOf(policy));
    return strict;
  };
}

/** The most callers whose last list is remembered (the oldest is forgotten first). */
const LAST_LISTED_MAX = 1_000;

/**
 * The owner's report (20 November 2026): `tools/list_changed` for a 2025-era session. Serving is stateless, so a 2025
 * client has no open stream a change could be pushed on (2026-07-28 sessions get it on their `subscriptions/listen`
 * stream, src/mcp/transport.ts). Instead the list each caller was last given is remembered, and when a later request of
 * that caller finds its list different (a pack approved, its scope changed), the notification goes out on that
 * request's own response stream, before its answer: the client then asks for its list again, which is worked out
 * afresh. Best effort: a client that ignores it simply keeps calling as before. Same SDK internals as `hideFromList`.
 *
 * R4 B3: `now` is the connection's tools version (its tools' names, descriptions and schemas, src/mcp/tools-version.ts),
 * so a changed description counts too; `persisted.listed` is the version its last `tools/list` gave it, kept across a
 * restart (then the first request after a deploy that changed a tool is told), and `onListed` records a list.
 */
export function tellListChanged(
  server: McpServer,
  lastListed: Map<string, string>,
  who: string,
  now: string,
  persisted: { readonly listed?: () => string | null; readonly onListed?: () => void } = {},
): boolean {
  const handlers = (server.server as unknown as { _requestHandlers?: unknown })._requestHandlers;
  if (!(handlers instanceof Map)) return false;
  const remember = () => {
    lastListed.delete(who);
    lastListed.set(who, now);
    if (lastListed.size > LAST_LISTED_MAX) lastListed.delete(lastListed.keys().next().value!);
  };
  for (const method of [...handlers.keys()]) {
    if (typeof method !== 'string' || method === 'initialize' || method === 'ping') continue;
    const inner = handlers.get(method) as RequestHandler | undefined;
    if (typeof inner !== 'function') continue;
    handlers.set(method, async (request: unknown, ctx: unknown) => {
      if (method === 'tools/list') {
        const result = await inner(request, ctx);
        remember();
        try {
          persisted.onListed?.();
        } catch {
          // Best effort: the list is answered as ever.
        }
        return result;
      }
      const had = lastListed.get(who) ?? persisted.listed?.() ?? undefined;
      if (had !== undefined && had !== now) {
        remember();
        const notify = (ctx as { mcpReq?: { notify?: (n: { method: string }) => Promise<void> } } | undefined)
          ?.mcpReq?.notify;
        try {
          await notify?.({ method: 'notifications/tools/list_changed' });
        } catch {
          // Best effort: the request itself is answered as ever.
        }
      }
      return inner(request, ctx);
    });
  }
  return true;
}

/** v3 F3a: a tool's `listed()`, never failing the list (a predicate that throws hides the tool). */
function safeListed(t: McpToolProvider): boolean {
  try {
    return t.listed?.() !== false;
  } catch {
    return false;
  }
}

/** W6.0 (ADR 0166): a tool's `availableTo`, never failing a list or a call open (a predicate that throws refuses). */
function safeAvailable(t: McpToolProvider, profile: string | null): boolean {
  try {
    return t.availableTo?.(profile) !== false;
  } catch {
    return false;
  }
}

type RequestHandler = (request: unknown, ctx: unknown) => Promise<unknown>;

/**
 * Registers the tools (`register`), then wraps the SDK's own `tools/list` handler so it returns only `visible`, each in
 * the list's form (TOOL-11, src/mcp/list-form.ts; `providers` gives each tool's `briefArgs`).
 * Uses the SDK's request-handler map (pinned SDK version; test/tools/policy-e2e.test.ts covers it). Returns false
 * when that map or handler is not where it is expected; the caller then serves a server with visible tools only.
 */
export function hideFromList(
  server: McpServer,
  visible: ReadonlySet<string>,
  register: () => void,
  providers: readonly McpToolProvider[] = [],
): boolean {
  const handlers = (server.server as unknown as { _requestHandlers?: unknown })._requestHandlers;
  if (!(handlers instanceof Map)) return false;
  register();
  const inner = handlers.get('tools/list') as RequestHandler | undefined;
  if (typeof inner !== 'function') return false;
  const brief = new Map(providers.flatMap((p) => (p.briefArgs ? [[p.name, p.briefArgs] as const] : [])));
  handlers.set('tools/list', async (request: unknown, ctx: unknown) => {
    const result = (await inner(request, ctx)) as { tools?: { name: string; inputSchema?: unknown }[] };
    // TOOL-11: in the list's own form (src/mcp/list-form.ts): what tells an agent nothing is left out.
    return {
      ...result,
      tools: (result.tools ?? [])
        .filter((t) => visible.has(t.name))
        .map((t) => listedTool(t, brief.get(t.name))),
    };
  });
  return true;
}

function callerOf(policy: { readonly principal: Principal; readonly scope: string } | null): {
  principalId: string | null;
  profile: string | null;
  scope: string | null;
} {
  return policy
    ? { principalId: policy.principal.principalId, profile: policy.principal.profile, scope: policy.scope }
    : { principalId: null, profile: null, scope: null };
}

/**
 * v2 E3 (ADR 0045): wraps the SDK's `tools/call` handler so every call is timed and recorded by `observer`, including
 * the ones the SDK refuses before a tool runs. Same internals as {@link hideFromList}; returns false when they are not
 * where they are expected (nothing is wrapped then).
 */
export function observeToolCalls(
  server: McpServer,
  observer: McpToolCallObserver,
  who: {
    readonly principalId: string | null;
    readonly profile: string | null;
    readonly scope: string | null;
  },
): boolean {
  const handlers = (server.server as unknown as { _requestHandlers?: unknown })._requestHandlers;
  if (!(handlers instanceof Map)) return false;
  const inner = handlers.get('tools/call') as RequestHandler | undefined;
  if (typeof inner !== 'function') return false;
  handlers.set('tools/call', async (request: unknown, ctx: unknown) => {
    const params = (request as { params?: { name?: unknown; arguments?: unknown } } | undefined)?.params;
    const record = observer.begin(
      typeof params?.name === 'string' ? params.name : '(unnamed)',
      params?.arguments,
      who,
    );
    try {
      const result = await inner(request, ctx);
      record({ result: result as McpToolResult });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      record({ thrown: err, refusedCode: /not found/i.test(message) ? 'TOOL_NOT_FOUND' : 'PROTOCOL_ERROR' });
      throw err;
    }
  });
  return true;
}

export interface BridgeInfo {
  readonly version: string;
  readonly projectId: string | null;
  readonly readOnly: boolean | null;
  readonly writersMax: number | null;
}

/**
 * Stub `bridge_info` (PLAN §7). Chunk 3 replaces it with the real tool, which adds the LK key
 * role and live writer state from the governor and job engine.
 */
export function bridgeInfoStub(info: () => BridgeInfo): McpToolProvider {
  return {
    name: 'bridge_info',
    title: 'Bridge information',
    description:
      'Shows the LK-Bridge version, LegendKeeper project, read-only flag and writer pool size. ' +
      'Costs no LegendKeeper rate budget. Risk: none (read-only).',
    inputSchema: z.object({}),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    access: 'read',
    handler: (_input, ctx) => {
      const i = info();
      const body = {
        bridge: 'LK-Bridge',
        version: i.version,
        project: i.projectId,
        role: 'unknown (the LegendKeeper client arrives in chunk 1)',
        readOnly: i.readOnly,
        writersMax: i.writersMax,
        caller: ctx.caller ? { kind: ctx.caller.kind, clientId: ctx.caller.clientId } : null,
        stub: true,
      };
      return { content: [{ type: 'text', text: JSON.stringify(body, null, 2) }] };
    },
  };
}
