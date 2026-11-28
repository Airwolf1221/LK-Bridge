/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any -- tool JSON */
/**
 * R4 A2-05 (ADR 0081 rulings 1 and 2): a fix is checked against the APPROVED rules of the Arkona pack, so with no
 * approved version it cannot be checked and is refused (`PACK_NOT_APPROVED`, naming the Packs page) at every scope: the
 * agent's at scope write and at scope propose, and the owner's confirmed "Apply fix". It is never forced into a
 * proposal (only a propose-scope connection or the owner's automation at Propose makes one), and nothing is written.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { ADMIN_CSRF_PURPOSE } from '../../src/admin/guard.js';
import { DEFAULT_TOOLS_SETTINGS } from '../../src/config/index.js';
import { createBridgeTools, type ToolDeps } from '../../src/mcp/tools/index.js';
import { PUBLIC_URL } from '../tools/helpers.js';
import { appraisalWorld, P, PROJECT, type AppraisalWorld } from './world.js';

vi.setConfig({ testTimeout: 180_000 });

let w: AppraisalWorld;
let findingId: string;
const count = (table: string) =>
  (w.stack.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

beforeAll(async () => {
  w = await appraisalWorld();
  await w.snapshot();
  const d = await w.call('arkona_appraise_owner', { under: P.desk, limit: 200, project: 'test' });
  const f = (d.body.findings as any[]).find((x) => x.check === 'blank_paragraphs');
  expect(f, d.text).toBeDefined();
  findingId = String(f.id);
  // The owner has not approved any version of the pack (as on a project before its first approval).
  w.stack.db.prepare(`UPDATE packs SET approved = NULL WHERE id = 'arkona'`).run();
  expect(w.stack.runtime.packs.get('arkona')?.approved ?? null).toBeNull();
});
afterAll(async () => w?.close());

describe('an appraisal fix with no approved pack version (R4 A2-05)', () => {
  it('is refused at scope write, at scope propose and on the dashboard; nothing is proposed or written', async () => {
    const proposals = count('proposals');
    const jobs = count('jobs');
    const writes = w.requests().writes;
    // An agent at scope write.
    const writer = await w.stack.connect(w.stack.newToken('a205-writer', 'write').token);
    const atWrite = await w.stack.call(writer, 'arkona_appraisal_fix', { findingId, project: 'test' });
    expect(atWrite.isError, atWrite.text).toBe(true);
    expect(atWrite.body.error.code, atWrite.text).toBe('PACK_NOT_APPROVED');
    expect(atWrite.body.error.message).toMatch(/Packs page/);
    // An agent at scope propose (this world's own connection).
    const atPropose = await w.call('arkona_appraisal_fix', { findingId, project: 'test' });
    expect(atPropose.isError, atPropose.text).toBe(true);
    expect(atPropose.body.error.code, atPropose.text).toBe('PACK_NOT_APPROVED');
    // The owner's confirmed "Apply fix".
    const s = w.stack.services;
    const session = s.owner.createSession('127.0.0.1', 'vitest');
    const res = await fetch(
      `${w.stack.base}/api/admin/appraisal/findings/${findingId}/propose-fix?project=test`,
      {
        method: 'POST',
        headers: {
          cookie: `${s.owner.sessionCookie}=${session}`,
          origin: PUBLIC_URL,
          'x-csrf-token': s.owner.csrfToken(session, ADMIN_CSRF_PURPOSE),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ confirm: true }),
      },
    );
    const json = await res.json();
    expect(res.status, JSON.stringify(json)).toBe(409);
    expect(json.error.code).toBe('PACK_NOT_APPROVED');
    // Never forced into a proposal, and nothing ran or was written.
    expect(count('proposals')).toBe(proposals);
    expect(count('jobs')).toBe(jobs);
    expect(w.requests().writes).toBe(writes);
    void PROJECT;
  });
});

describe('the appraisal tools’ text (R4 A2-05)', () => {
  it('is worded by scope, names the refusal, and promises no proposal at scope write', () => {
    const tools = createBridgeTools({ settings: DEFAULT_TOOLS_SETTINGS } as unknown as ToolDeps, {
      exposePerOpTools: false,
    });
    const text = (name: string) => {
      const t = tools.find((x) => x.name === name)!;
      return `${t.title ?? ''}\n${t.description}\n${JSON.stringify(z.toJSONSchema(t.inputSchema))}`;
    };
    const fix = text('arkona_appraisal_fix');
    expect(fix).not.toMatch(/safety rails|still make a proposal/);
    expect(fix).toMatch(
      /directly at scope write \(on the owner’s Review page, with Revert; only when the owner asked/,
    );
    expect(fix).toMatch(/PACK_NOT_APPROVED: the owner approves the pack on the Packs page/);
    expect(text('arkona_appraise_owner')).not.toMatch(/makes ONE proposal/);
    expect(text('arkona_visual_hygiene')).not.toMatch(/a rename, as a proposal/);
    const retag = text('arkona_retag_apply');
    expect(retag).not.toMatch(/\(Arkona pack, a proposal\)|When the owner approves, the job|none to propose/);
    expect(retag).toMatch(
      /When its job runs \(at once at scope write; at scope propose once the owner approves\)/,
    );
  });
});
