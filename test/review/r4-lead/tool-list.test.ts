/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any -- tool results are JSON */
/**
 * CR-2026-11-R4, the lead reviewer's reading of `tools/list_changed` (F4c's commit 79b1700, merged with #78) and the
 * tool lists it recomputes. Each test asserts the SAFE behaviour: no tool is listed to a session that may not use it,
 * and a session whose list changed is told.
 *
 * - LD-03, LD-04: the owner moves a connection to another profile (up to `write`, down to `read`): a 2026-07-28 session
 *   listening for changes is told, and its next list is the new profile's.
 *
 * W7a.2 (ADR 0145): LD-01, LD-02 and LD-07 were about the pack's narrative and consistency tools, withdrawn with the
 * packs' tools; the write tool here is the wiki's.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { startStack, type Stack } from '../../tools/helpers.js';

let stack: Stack;
beforeAll(async () => {
  stack = await startStack({ env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
});
afterAll(async () => {
  await stack?.close();
});

async function listening(token: string, era: 'modern' | 'legacy' = 'modern') {
  const changes: string[][] = [];
  const client = new Client(
    { name: 'lk-bridge-r4-lead', version: '1.0.0' },
    {
      ...(era === 'modern' ? { versionNegotiation: { mode: 'auto' as const } } : {}),
      listChanged: {
        tools: {
          onChanged: (err, tools) => {
            if (!err && tools) changes.push(tools.map((t) => t.name));
          },
        },
      },
    },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${stack.base}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return { client, changes };
}

const until = async (ok: () => boolean, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  return ok();
};

const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name);

describe('a connection moved to another profile is told (LD-03, LD-04)', () => {
  it('LD-03: moved up from a read profile to a write profile, a 2026-07-28 session is told and its next list has the write tools', async () => {
    const reader = stack.newToken('r4-ld03-read', 'read');
    const writer = stack.newToken('r4-ld03-write', 'write');
    const { client, changes } = await listening(reader.token);
    expect(await names(client)).not.toContain('wiki_create');
    stack.runtime.policy.commands.setConnectionProfile('owner', reader.patId, writer.profileId);
    const told = await until(() => changes.length > 0);
    const now = await names(client);
    await client.close();
    expect(now, 'the recomputed list').toContain('wiki_create');
    expect(told, 'the session was not told its list changed').toBe(true);
  });

  it('LD-04: moved down from a write profile to a read profile, the session is told, its list loses the write tools, and a write is refused', async () => {
    const reader = stack.newToken('r4-ld04-read', 'read');
    const writer = stack.newToken('r4-ld04-write', 'write');
    const { client, changes } = await listening(writer.token);
    expect(await names(client)).toContain('wiki_create');
    stack.runtime.policy.commands.setConnectionProfile('owner', writer.patId, reader.profileId);
    const told = await until(() => changes.length > 0);
    // Held: the call is refused at once, whatever the client's list says.
    const r: any = await client.callTool({
      name: 'wiki_create',
      arguments: { type: 'character', name: 'R4 LD-04 probe' },
    });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.content)).toMatch(/read-only/i);
    expect(await names(client)).not.toContain('wiki_create');
    await client.close();
    expect(told, 'the session was not told its list changed').toBe(true);
  });
});
