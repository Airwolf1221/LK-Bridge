/**
 * Chunk 2b integration with chunk 3's tools, through the real boot path (`createBridge`), the real `/mcp` endpoint
 * and the official MCP client:
 * - the gate in use is the live policy gate, and every engine-backed tool sends the caller's principal and its name;
 * - bridge_info reports the caller's profile and scope;
 * - a read connection sees no write tool, and a direct write call is refused.
 * W7a.2 (ADR 0145): the low-level tools are gone, and with them the tests that drove jobs, uploads and proposals
 * through them; the job engine's own tests keep the visibility rules, and the wiki's keep its write loop.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PolicyDeniedError, SYSTEM_PRINCIPAL, type JobOrigin } from '../../src/jobs/index.js';
import { LivePolicyGate } from '../../src/policy/index.js';
import { LkModel } from '../jobs/lk-model.js';
import { systemClock } from '../../src/lk/index.js';
import { PROJECT, startStack, type Stack } from './helpers.js';

const WRITE_TOOLS = ['wiki_edit', 'wiki_create', 'wiki_set_facts'];

const model = new LkModel(() => systemClock.now());
model.seedResource('res1', {
  name: 'Kingdom',
  blocks: [{ id: 'p1', kind: 'paragraph', content: [{ text: 'Hi' }] }],
});
model.seedResource('res2', { name: 'Province' });
for (let i = 0; i < 5; i++) model.seedResource(`pg${i}`, { name: `Page ${i}` });

let stack: Stack;
beforeAll(async () => {
  // W7a.2: the write tools a read connection must not see are the wiki's, so the wiki is on.
  stack = await startStack({ respond: model.respond, env: { WIKI_ENABLED: 'true', WIKI_MODE: 'primary' } });
});
afterAll(() => stack.close());

const writesAtMock = () => stack.mock.calls.filter((c) => c.method !== 'GET').length;
const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name).sort();

async function as(label: string, scope: 'read' | 'propose' | 'write') {
  const t = stack.newToken(label, scope);
  return { ...t, client: await stack.connect(t.token) };
}

describe('boot: the live gate is in use', () => {
  it('runtime and server share the real policy gate, not allow-all', async () => {
    expect(stack.runtime.policy.gate).toBeInstanceOf(LivePolicyGate);
    const run = (origin: JobOrigin) =>
      stack.runtime.engine.run(
        'updateResource',
        { path: { resourceId: 'res2' }, body: { name: 'x' } },
        { project: PROJECT, origin },
      );
    const ghost = { principalId: 'pat_ghost', profile: 'tools-test', label: 'Ghost' };
    await expect(run({ kind: 'mcp', tool: 't', principal: ghost })).rejects.toBeInstanceOf(PolicyDeniedError);
    await expect(run({ kind: 'mcp', tool: 't', principal: SYSTEM_PRINCIPAL })).rejects.toBeInstanceOf(
      PolicyDeniedError,
    );
    await expect(
      run({ kind: 'mcp', tool: 't', approvedBy: 'owner', principal: ghost }),
    ).rejects.toBeInstanceOf(PolicyDeniedError);
    expect(model.count('updateResource')).toBe(0);
  });
});

describe('every engine-backed tool acts as the caller', () => {
  it('no tool module keeps a placeholder principal', () => {
    const dir = join('src', 'mcp', 'tools');
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts'))) {
      const src = readFileSync(join(dir, f), 'utf8');
      expect(src, f).not.toMatch(/principalFor|SYSTEM_PRINCIPAL|profile: 'default'|principalId: '/);
    }
  });
});

describe('bridge_info', () => {
  it("reports the calling connection's profile and scope", async () => {
    for (const scope of ['read', 'propose', 'write'] as const) {
      const c = await as(`info-${scope}`, scope);
      const info = await stack.call(c.client, 'bridge_info');
      expect(info.body).toMatchObject({ profile: `info-${scope}`, scope, principalId: c.patId });
    }
  });
});

describe('the full loop, end to end', () => {
  it('read: write tools hidden, a direct write call refused with the read-only message', async () => {
    const r = await as('loop-read', 'read');
    const listed = await names(r.client);
    for (const t of WRITE_TOOLS) expect(listed).not.toContain(t);
    expect(listed).toContain('wiki_read');
    const before = writesAtMock();
    const w = await stack.call(r.client, 'wiki_create', { type: 'character', name: 'Nope' });
    expect(w.isError).toBe(true);
    expect(w.text).toContain('read-only');
    expect(w.text).toContain('owner can change');
    expect(writesAtMock()).toBe(before);
  });

  it('read: the 2025-era (stateless legacy) tools/list hides write tools too (chunk 8, F-11)', async () => {
    const r = await as('loop-read-legacy', 'read');
    const res = await fetch(`${stack.base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${r.token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} }),
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    const json = text.startsWith('{') ? text : (/^data: (.*)$/m.exec(text)?.[1] ?? '{}');
    const listed = (JSON.parse(json) as { result?: { tools?: { name: string }[] } }).result?.tools?.map(
      (t) => t.name,
    );
    expect(listed).toContain('wiki_read');
    for (const t of WRITE_TOOLS) expect(listed).not.toContain(t);
  });
});
