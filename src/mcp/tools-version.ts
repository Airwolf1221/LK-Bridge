/**
 * R4 B3: the bridge's tools version. Live, ChatGPT kept calling the bridge with a tool list it had been given before a
 * deploy (old descriptions, old arguments) until the person was told to refresh the connector. Now:
 *
 * - The tools version is a hash of the tools a connection is shown (each tool's name, title, description, input schema,
 *   annotations and `_meta`), so it moves whenever what that connection would list moves: a deploy that changes a tool,
 *   a scope change, a pack approved. The build (the package version and, when the checkout can be read, its commit) is
 *   stated beside it: a deploy that changes no tool leaves the version as it was, so nobody is asked to refresh for it.
 * - `bridge_info` and the head of `get_bridge_guide` state both; every tool result's budget line ends with the short form
 *   (`tools 3f9a2c1b`).
 * - The version each connection was given at its last `tools/list` is kept (the `mcp_tool_lists` table, migration 5110:
 *   a deploy restarts the bridge, and a list given before it is exactly the stale case). A call whose connection's list
 *   is older than the bridge's is told so on its budget line, every call until the list is read again, and the
 *   connection is sent `notifications/tools/list_changed` once (a client that honours it, as Claude does, reads its list
 *   again by itself).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as z from 'zod';
import type { Db } from '../db/open.js';
import type { McpToolProvider } from './server.js';
import { LIST_FORM } from './list-form.js';
import { newestOf } from './tool-stages.js';

/** A connection's tools version: the hash of its tools, how many, and the build. */
export interface ToolsVersion {
  /** The short hash (8 hex digits) of the tools the connection is shown. */
  readonly id: string;
  readonly tools: number;
  /** The package version, and the commit when the checkout can be read (`1.0.2+a87504b`). */
  readonly build: string;
  /**
   * W3b.2 (ADR 0117): the newest tools and options this connection is shown, derived from the stage each arrived in
   * (src/mcp/tool-stages.ts), so a person can check their chat's list.
   */
  readonly newest?: readonly string[];
  /** The stage they arrived in. */
  readonly newestStage?: string;
}

const fingerprints = new WeakMap<McpToolProvider, string>();

/** One tool's fingerprint (cached per provider object; a provider's fields never change once it is made). */
export function toolFingerprint(t: McpToolProvider): string {
  const had = fingerprints.get(t);
  if (had !== undefined) return had;
  let schema: unknown;
  try {
    schema = z.toJSONSchema(t.inputSchema, { io: 'input', unrepresentable: 'any' });
  } catch {
    // Never fails a list: the schema's argument names then stand for it.
    schema = Object.keys(t.inputSchema.shape).sort();
  }
  const fp = createHash('sha256')
    .update(
      JSON.stringify({
        name: t.name,
        title: t.title ?? null,
        description: t.description,
        schema,
        annotations: t.annotations ?? null,
        meta: t.meta ?? null,
        // TOOL-11: the list's form, which changes what is advertised without changing the tools.
        brief: t.briefArgs ?? null,
        form: LIST_FORM,
      }),
    )
    .digest('hex');
  fingerprints.set(t, fp);
  return fp;
}

/** The tools version of the tools a connection is shown. */
export function toolsVersionOf(tools: readonly McpToolProvider[], build: string): ToolsVersion {
  const h = createHash('sha256');
  for (const fp of tools.map(toolFingerprint).sort()) h.update(fp).update('\n');
  const newest = newestOf(tools);
  return {
    id: h.digest('hex').slice(0, 8),
    tools: tools.length,
    build,
    ...(newest ? { newest: newest.words, newestStage: newest.stage } : {}),
  };
}

/**
 * The build: the package version, then `+<commit>` (9 hex digits) when the repository's checkout can be read (the
 * server's app directory is one; `.git` may be a file, in a worktree). Read once, never failing.
 */
export function buildIdOf(version: string, root = repositoryRoot()): string {
  try {
    const commit = root ? headCommit(root) : null;
    return commit ? `${version}+${commit.slice(0, 9)}` : version;
  } catch {
    return version;
  }
}

/** `src/mcp` and `dist/mcp` are both two levels below the repository root. */
function repositoryRoot(): string | null {
  try {
    return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  } catch {
    return null;
  }
}

function headCommit(root: string): string | null {
  const dotGit = join(root, '.git');
  if (!existsSync(dotGit)) return null;
  let gitDir = dotGit;
  if (statSync(dotGit).isFile()) {
    const m = /^gitdir:\s*(.+)\s*$/m.exec(readFileSync(dotGit, 'utf8'));
    if (!m) return null;
    gitDir = isAbsolute(m[1]!) ? m[1]! : resolve(root, m[1]!);
  }
  const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
  if (/^[0-9a-f]{40}$/.test(head)) return head;
  const ref = /^ref:\s*(\S+)$/.exec(head)?.[1];
  if (!ref) return null;
  const common = existsSync(join(gitDir, 'commondir'))
    ? resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim())
    : gitDir;
  for (const dir of [gitDir, common]) {
    const file = join(dir, ref);
    if (existsSync(file)) return readFileSync(file, 'utf8').trim() || null;
  }
  const packed = join(common, 'packed-refs');
  if (!existsSync(packed)) return null;
  for (const line of readFileSync(packed, 'utf8').split('\n')) {
    const [sha, name] = line.trim().split(' ');
    if (name === ref && sha && /^[0-9a-f]{40}$/.test(sha)) return sha;
  }
  return null;
}

/** Rows kept at most (the oldest listed first forgotten). */
const KEEP = 2_000;

/**
 * The tools version each connection was given at its last `tools/list` (`who`: its principal, or `anonymous:<client>`),
 * kept in SQLite with an in-memory copy. A connection never recorded has no known list (never called stale).
 */
export class ToolListStore {
  private readonly memo = new Map<string, string | null>();

  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  /** The version the connection last listed, or null when none is recorded. */
  listed(who: string): string | null {
    if (this.memo.has(who)) return this.memo.get(who)!;
    const row = this.db.prepare('SELECT version FROM mcp_tool_lists WHERE who = ?').get(who) as
      { version: string } | undefined;
    const v = row?.version ?? null;
    this.remember(who, v);
    return v;
  }

  /** Records the version a `tools/list` gave the connection (only when it changed, so a list costs no write). */
  record(who: string, v: ToolsVersion): void {
    if (this.listed(who) === v.id) return;
    this.db
      .prepare(
        `INSERT INTO mcp_tool_lists (who, version, tools, listed_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (who) DO UPDATE SET version = excluded.version, tools = excluded.tools, listed_at = excluded.listed_at`,
      )
      .run(who, v.id, v.tools, this.now());
    this.remember(who, v.id);
    const n = (this.db.prepare('SELECT COUNT(*) AS n FROM mcp_tool_lists').get() as { n: number }).n;
    if (n > KEEP)
      this.db
        .prepare(
          'DELETE FROM mcp_tool_lists WHERE who IN (SELECT who FROM mcp_tool_lists ORDER BY listed_at ASC LIMIT ?)',
        )
        .run(n - KEEP);
  }

  private remember(who: string, v: string | null): void {
    this.memo.delete(who);
    this.memo.set(who, v);
    if (this.memo.size > KEEP) this.memo.delete(this.memo.keys().next().value!);
  }
}

const OLDER = 'YOUR TOOL LIST IS OLDER';

/** The budget line's short form of the version, and the notice for a connection whose list is older. */
export function versionStamp(v: ToolsVersion, listed: string | null): string {
  return listed !== null && listed !== v.id
    ? ` · tools ${v.id} · ${OLDER} (${listed}): ask the person to refresh this connector’s tools in their app (ChatGPT: the connector’s Refresh; Claude: reconnect it, or start a new chat), then use the new list`
    : ` · tools ${v.id}`;
}

/**
 * What `bridge_info` and the guide's head say about the versions. W3b.2 (ADR 0117): the bridge cannot see the tool list
 * a chat holds; it knows only the list this connection (the key or sign-in, shared by every chat on it) last fetched.
 * So it says that, and names the newest tools: a chat whose list lacks one holds an older list, whatever the record says.
 */
export function versionReport(v: ToolsVersion, listed: string | null) {
  const newest = v.newest?.length
    ? ` The newest tools and options (${v.newestStage}) are ${v.newest.join(', ')}: if your tool list lacks any of them, it is older.`
    : '';
  return {
    version: v.id,
    build: v.build,
    tools: v.tools,
    lastFetched: listed,
    lastFetchedIsCurrent: listed === null ? null : listed === v.id,
    knows:
      'the list this connection last fetched (every chat on this connection shares the record; a chat opened before that fetch may still hold an older list)',
    ...(v.newest?.length ? { newest: v.newest, newestStage: v.newestStage } : {}),
    note:
      (listed === null
        ? 'The bridge has no record of a tool list fetched by this connection; if a tool looks different from its description, ask the person to refresh the connector’s tools.'
        : listed === v.id
          ? 'The list this connection last fetched is the bridge’s current one; this chat’s own list may be older if it was opened before that fetch.'
          : 'The list this connection last fetched is older than the bridge’s: ask the person to refresh this connector’s tools in their app (ChatGPT: the connector’s Refresh; Claude: reconnect it, or start a new chat), then use the new list.') +
      newest,
  };
}

/**
 * Ends the budget line (the last line of the result's last text block, `budget …`) with the stamp. TOOL-11: only
 * LegendKeeper calls have a budget line now, so a result without one gets a line of its own only when the stamp
 * carries the notice that the connection's list is older (`tools … · YOUR TOOL LIST IS OLDER …`); a current list
 * adds nothing there, as `bridge_info` states the version.
 */
export function stampResult<R extends { readonly content: readonly unknown[] }>(result: R, stamp: string): R {
  const content = result.content as readonly { type?: unknown; text?: unknown }[];
  for (let i = content.length - 1; i >= 0; i--) {
    const c = content[i]!;
    if (c.type !== 'text' || typeof c.text !== 'string') continue;
    const at = c.text.lastIndexOf('\n') + 1;
    const budgetLine = at > 0 && c.text.startsWith('budget', at);
    if (!budgetLine && !stamp.includes(OLDER)) return result;
    const next = [...content];
    next[i] = { ...c, text: budgetLine ? c.text + stamp : `${c.text}\n${stamp.replace(/^ · /, '')}` };
    return { ...result, content: next };
  }
  return result;
}
