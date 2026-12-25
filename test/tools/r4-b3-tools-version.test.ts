/**
 * R4 B3: the tools version. Live, ChatGPT kept calling with a tool list from before a deploy until it was told to
 * refresh. `bridge_info` and the head of `get_bridge_guide` state the version (a hash of the tools the connection is
 * shown: names, descriptions, schemas) with the build; every result's budget line ends with its short form; a
 * connection whose list is older than the bridge's is told so on every result until it lists again, and the version it
 * listed is kept across a restart (a deploy), when a 2026 client is also sent `notifications/tools/list_changed` once.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { McpToolProvider } from '../../src/mcp/server.js';
import { startStack, type Stack } from './helpers.js';

/** The `tools` part of bridge_info's answer (and of the guide's head). */
interface ToolsReport {
  readonly version: string;
  readonly build: string;
  readonly tools: number;
  readonly lastFetched: string | null;
  readonly lastFetchedIsCurrent: boolean | null;
  readonly note: string;
}
const reportOf = (body: Record<string, unknown>): ToolsReport => body.tools as ToolsReport;

let s: Stack;
beforeAll(async () => {
  s = await startStack();
}, 120_000);
afterAll(async () => s?.close());

/** A deploy that changes one tool's description (the same name, so a list of names alone would not see it). */
function rewordListProjects(words: string): void {
  const tools = s.runtime.tools as McpToolProvider[];
  const i = tools.findIndex((t) => t.name === 'list_projects');
  tools[i] = { ...tools[i]!, description: `${tools[i]!.description} ${words}` };
}

const until = async (ok: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  return ok();
};

describe('the tools version (R4 B3)', () => {
  // TOOL-11: renamed from "…; every budget line ends with its short form". Only LegendKeeper calls have a budget line
  // now (none in this stack), so a reply with a current list carries no version line; bridge_info states the version,
  // and an older list is still told on every reply (the next test).
  it('bridge_info states it with the build; a reply with a current list adds no version line (TOOL-11)', async () => {
    const c = await s.connect();
    await c.listTools();
    const info = await s.call(c, 'bridge_info');
    const tools = info.body.tools as Record<string, unknown>;
    expect(tools).toMatchObject({ lastFetchedIsCurrent: true, lastFetched: tools.version });
    // W3b.2: it says what it can know: the list this connection last fetched, not this chat's.
    expect(tools.knows).toMatch(/^the list this connection last fetched/);
    expect(tools.note).toMatch(/this chat’s own list may be older/);
    expect(tools.version).toMatch(/^[0-9a-f]{8}$/);
    expect(tools.build).toMatch(/^\d+\.\d+\.\d+(\+[0-9a-f]{9})?$/);
    expect(tools.tools).toBeGreaterThanOrEqual(4); // W7a.2: no wiki in this stack, so the bridge's own tools
    expect(info.footer).toBe('');
    expect(info.text.split('\n')).toHaveLength(1);
    // W7a.2 (ADR 0145): get_bridge_guide is withdrawn; wiki_guide is the guide.
    expect((await s.call(c, 'list_projects')).footer).toBe('');
  });

  it('a list older than the bridge’s (a changed description) is told on every result until it is listed again', async () => {
    const c = await s.connect();
    await c.listTools();
    const before = reportOf((await s.call(c, 'bridge_info')).body).version;
    rewordListProjects('(reworded by a deploy)');
    const stale = await s.call(c, 'bridge_info');
    expect(stale.body.tools).toMatchObject({ lastFetched: before, lastFetchedIsCurrent: false });
    expect(reportOf(stale.body).version).not.toBe(before);
    expect(reportOf(stale.body).note).toMatch(/older than the bridge’s: ask the person to refresh/);
    // TOOL-11: on a line of its own after the JSON, as there is no budget line to end.
    expect(stale.footer).toMatch(
      new RegExp(
        `^tools ${reportOf(stale.body).version} · YOUR TOOL LIST IS OLDER \\(${before}\\): ask the person to refresh this connector’s tools`,
      ),
    );
    expect((await s.call(c, 'list_projects')).footer).toMatch(/YOUR TOOL LIST IS OLDER/);
    await c.listTools();
    const fresh = await s.call(c, 'list_projects');
    expect(fresh.footer).not.toMatch(/OLDER/);
    expect((await s.call(c, 'bridge_info')).body.tools).toMatchObject({ lastFetchedIsCurrent: true });
  });

  it('kept across a restart: a list from before a deploy is told it is older, and a 2026 client is told once to list again', async () => {
    rewordListProjects('(an older build’s wording)');
    const old = await s.connect();
    await old.listTools();
    const listed = reportOf((await s.call(old, 'bridge_info')).body).version;
    // The deploy: the new bridge's tools are the code's own again (the rewording is gone with the old process).
    await s.restart();
    // ChatGPT-like: reconnects with the list it kept, and never lists again by itself.
    const keeps = await s.connect();
    const r = await s.call(keeps, 'bridge_info');
    expect(r.body.tools).toMatchObject({ lastFetched: listed, lastFetchedIsCurrent: false });
    expect(r.footer).toMatch(/YOUR TOOL LIST IS OLDER/);

    // Claude-like: a 2026 client that honours tools/list_changed reads its list again when told, once.
    await s.restart();
    const changes: string[][] = [];
    const listening = new Client(
      { name: 'lk-bridge-tools-version-test', version: '1.0.0' },
      {
        versionNegotiation: { mode: 'auto' as const },
        listChanged: {
          tools: {
            onChanged: (err, tools) => {
              if (!err && tools) changes.push(tools.map((t) => t.name));
            },
          },
        },
      },
    );
    await listening.connect(
      new StreamableHTTPClientTransport(new URL(`${s.base}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${s.token}` } },
      }),
    );
    try {
      // Its principal last listed in the old process (the stale case above, never listed since).
      await s.call(listening, 'list_projects');
      expect(await until(() => changes.length > 0)).toBe(true);
      // It listed again: from now on it is current.
      const after = await s.call(listening, 'bridge_info');
      expect(after.body.tools).toMatchObject({ lastFetchedIsCurrent: true });
      expect(after.footer).not.toMatch(/OLDER/);
    } finally {
      await listening.close().catch(() => undefined);
    }
  });
});
