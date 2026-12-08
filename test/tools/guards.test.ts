/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- parsed JSON tool results */
import { ALL_PROJECTS } from '../../src/projects/index.js';
import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemClock } from '../../src/lk/index.js';
import { operations } from '../../src/lk/registry.js';
import { LkModel } from '../jobs/lk-model.js';
import { PROJECT, startStack, type Stack } from './helpers.js';

const model = new LkModel(() => systemClock.now());
model.seedResource('res1', { name: 'Root' });
model.seedResource('child', { name: 'Child', parentId: 'res1' });
model.seedResource('doc1', {
  name: 'Doc',
  blocks: [
    { kind: 'paragraph', content: [{ text: 'keep' }] },
    { id: 'unsup1', kind: 'unsupported' },
  ],
});

let stack: Stack;
let client: Client;
beforeAll(async () => {
  stack = await startStack({ respond: model.respond });
  client = await stack.connect();
});
afterAll(() => stack.close());

const wire = () => stack.mock.calls.length;

describe('read / write mismatches spend no budget', () => {
  it('lk_api_read refuses every non-read operation, telling the agent to use lk_api_write', async () => {
    const before = wire();
    for (const op of operations.filter((o) => o.kind !== 'read')) {
      const r = await stack.call(client, 'lk_api_read', { operationId: op.operationId });
      expect(r.isError, op.operationId).toBe(true);
      expect(r.body.error, op.operationId).toMatchObject({
        code: 'WRONG_TOOL_FOR_OPERATION',
        useTool: 'lk_api_write',
      });
      expect(r.body.error.message).toContain('lk_api_write');
    }
    expect(wire()).toBe(before);
  });

  it('lk_api_write refuses every read operation, telling the agent to use lk_api_read', async () => {
    const before = wire();
    for (const op of operations.filter((o) => o.kind === 'read')) {
      const r = await stack.call(client, 'lk_api_write', { operationId: op.operationId });
      expect(r.isError, op.operationId).toBe(true);
      expect(r.body.error, op.operationId).toMatchObject({
        code: 'WRONG_TOOL_FOR_OPERATION',
        useTool: 'lk_api_read',
      });
    }
    expect(wire()).toBe(before);
    expect(stack.runtime.engine.queries.listJobs(ALL_PROJECTS, {}).length).toBe(0);
  });

  it('suggests close names for an unknown operation', async () => {
    const r = await stack.call(client, 'lk_api_read', { operationId: 'getDocumentBlock' });
    expect(r.body.error.code).toBe('UNKNOWN_OPERATION');
    expect(r.body.error.didYouMean).toContain('getDocumentBlocks');
  });

  it('refuses invalid parameters before spending anything', async () => {
    const before = wire();
    const r = await stack.call(client, 'lk_api_read', { operationId: 'getResource', params: { path: {} } });
    expect(r.isError).toBe(true);
    expect(r.body.error.code).toBe('INVALID_PARAMS');
    expect(wire()).toBe(before);
  });
});

describe('engine guards through the tools', () => {
  it('refuses a replace that would delete unsupported blocks, and allows it when told to', async () => {
    const params = {
      path: { resourceId: 'doc1', documentId: 'd_doc1' },
      body: { blocks: [{ kind: 'paragraph', content: [{ text: 'new' }] }] },
    };
    const refused = await stack.call(client, 'lk_api_write', {
      operationId: 'replaceDocumentBlocks',
      params,
    });
    expect(refused.isError).toBe(true);
    expect(refused.body.error).toMatchObject({ code: 'UNSUPPORTED_BLOCK_LOSS', blockIds: ['unsup1'] });
    expect(model.docs.get('d_doc1')!.blocks).toHaveLength(2);
    const allowed = await stack.call(client, 'lk_api_write', {
      operationId: 'replaceDocumentBlocks',
      params,
      allowUnsupportedLoss: true,
    });
    expect(allowed.isError, allowed.text).toBe(false);
    expect(model.docs.get('d_doc1')!.blocks).toHaveLength(1);
    // The pre-image is in the journal.
    const j = await stack.call(client, 'bridge_journal_lookup', {
      documentId: 'd_doc1',
      includePreImage: true,
    });
    expect(j.body.count).toBeGreaterThan(0);
    expect(JSON.stringify(j.body.entries[0].preImage)).toContain('unsup1');
  });

  it('needs confirm for a cascading delete', async () => {
    const params = { path: { resourceId: 'res1' }, query: { cascade: true } };
    const refused = await stack.call(client, 'lk_api_write', { operationId: 'deleteResource', params });
    expect(refused.body.error.code).toBe('CASCADE_CONFIRM_REQUIRED');
    expect(model.resources.get('res1')!.deletedAt).toBeUndefined();
    const ok = await stack.call(client, 'lk_api_write', {
      operationId: 'deleteResource',
      params,
      confirm: 'cascade',
    });
    expect(ok.isError, ok.text).toBe(false);
    expect(model.resources.get('res1')!.deletedAt).toBeDefined();
  });

  it('refuses member administration for agents (v3 F12: the policy gate, at every scope)', async () => {
    const r = await stack.call(client, 'lk_api_write', {
      operationId: 'inviteMember',
      params: { body: { email: 'a@example.test' } },
    });
    expect(r.body.error.code).toBe('POLICY_DENIED');
  });

  it('batch validation refuses the whole batch up front', async () => {
    const before = stack.runtime.engine.queries.listJobs(ALL_PROJECTS, {}).length;
    const r = await stack.call(client, 'lk_api_batch', {
      calls: [
        { operationId: 'createResource', params: { body: { name: 'ok' } } },
        { operationId: 'inviteMember', params: { body: { email: 'a@example.test' } } },
      ],
    });
    expect(r.body.error.code).toBe('POLICY_DENIED');
    expect(stack.runtime.engine.queries.listJobs(ALL_PROJECTS, {}).length).toBe(before);
  });

  it('paginate_all refuses an operation that is not a paged read', async () => {
    const r = await stack.call(client, 'lk_api_paginate_all', { operationId: 'getResource' });
    expect(r.body.error.code).toBe('NOT_PAGED');
  });
});

describe('read-only mode and budget', () => {
  it('refuses writes while read-only, and bridge_info says so', async () => {
    const ro = await startStack({ respond: model.respond, env: { LK_READ_ONLY: 'true' } });
    try {
      const c = await ro.connect();
      const w = await ro.call(c, 'lk_api_write', {
        operationId: 'createResource',
        params: { body: { name: 'x' } },
      });
      expect(w.body.error.code).toBe('READ_ONLY');
      const info = await ro.call(c, 'bridge_info');
      expect(info.body.readOnly.effective).toBe(true);
      expect(info.body.writes.canWrite).toBe(false);
      const r = await ro.call(c, 'lk_api_read', { operationId: 'listResources' });
      expect(r.isError).toBe(false);
    } finally {
      await ro.close();
    }
  });

  it('a write meeting a long 429 is waiting_budget (not an error), a read gets a typed budget error', async () => {
    stack.mock.inject((c) => c.method === 'POST' && /\/resources\/?$/.test(c.path), {
      kind: 'rate-limit',
      tier: 'write-min',
      retryAfterS: 120,
    });
    const w = await stack.call(client, 'lk_api_write', {
      operationId: 'createResource',
      params: { body: { name: 'late' } },
    });
    expect(w.isError, w.text).toBe(false);
    expect(w.body.status, w.text).toBe('waiting_budget');
    expect(w.body.hint).toMatch(/Never retry/);
    expect(w.footer).toMatch(/blocked/);
    stack.mock.inject((c) => c.method === 'GET' && /\/resources\/?$/.test(c.path), {
      kind: 'rate-limit',
      tier: 'key-min',
      retryAfterS: 120,
    });
    const r = await stack.call(client, 'lk_api_read', { operationId: 'listResources' });
    expect(r.isError).toBe(true);
    expect(r.body.error).toMatchObject({ code: 'BUDGET_EXHAUSTED' });
    expect(r.body.error.hint).toMatch(/loop/);
  });
});

describe('the tool list', () => {
  it('every tool carries an access tag consistent with its annotations', () => {
    const tools = stack.runtime.tools;
    // chunk 3's 16, chunk 2b's two proposal tools, v2 A1's list_projects, v2 B2's twelve (nine Discover tools,
    // read_document and two guides), v2 C1's write_page, v2 C2a's set_facts and v2 C2b's twelve
    // v2 C2c's four lifecycle tools and v2 D1's five calendar and timeline tools and D1.1's sync_timeline_event, v2 D2's
    // three map-feature tools, v2 D3's upload_image and prepare_image_upload, and v2 E1a's list_snapshots,
    // snapshot_diff and restore_snapshot, and v2 E2's audit_findings, and v3 F3a's arkona_create_character, and v3 F3b's
    // arkona_create_owner, arkona_create_relationship, arkona_add_character_art and arkona_character_brief, and v3
    // F3c's arkona_appraise_owner, arkona_change_impact, arkona_working_digest, arkona_visual_hygiene and
    // arkona_appraisal_fix, and v3 F3d's bridge_job_resume and arkona_rename, and v3 F3e's arkona_split_appraisal and
    // arkona_split_owner, and v3 F3f's arkona_retag_audit and arkona_retag_apply, and v3 F4a's arkona_name_check and
    // arkona_brief, and v3 F4b's arkona_consistency, arkona_as_of, arkona_as_of_coverage and arkona_consistency_suggest,
    // and v3 F4c's five narrative writing tools, arkona_chapter_context, arkona_chapter_check and
    // arkona_promote_from_chapter, and v3 F5c's arkona_identity_reconcile, query_facts, bridge_workstream and
    // bridge_workstream_report, and v3 F7b's arkona_get_art, and v3 F7c's upload_image_archive and bridge_archive_status, and v3 F6a's arkona_reference_types.
    // v3 F6b (ADR 0079): one more, arkona_index_classify (read).
    // v3 F13 (ADR 0083): one more, arkona_create_territory (write).
    // v3 F14 (ADR 0084): one more, chronology_prose_fix (write).
    // K4 adds two read tools and two Working-only writers.
    // T2 (ADR 0092): skill_tree_list, skill_tree_nodes, skill_tree_node (read) and skill_tree_suggest (write).
    // M1 (ADR 0093): add_map_tab (write).
    // I1 (ADR 0094): inconsistency_sweep_queue, inconsistency_subject_context, inconsistency_mark_checked,
    // inconsistency_decisions (read) and inconsistency_report (write).
    // I1.2 (ADR 0096): inconsistency_retired_candidates, inconsistency_prioritise, legacy_dates, cleanup_queue and
    // cleanup_context (read); inconsistency_declare_retired, legacy_date_reclassify, cleanup_apply and cleanup_propose (write).
    expect(tools).toHaveLength(136);
    for (const t of tools) {
      expect(['read', 'write'], t.name).toContain(t.access);
      expect(t.annotations?.readOnlyHint, t.name).toBe(t.access === 'read');
    }
  });

  it('registers 89 more lk_op_* tools only when MCP_EXPOSE_PER_OP_TOOLS=true', async () => {
    const on = await startStack({ respond: model.respond, env: { MCP_EXPOSE_PER_OP_TOOLS: 'true' } });
    try {
      // The default profile does not see the low-level tools (v2 B2); this one is shown them.
      on.policy.commands.setShowLowLevelTools(
        'owner',
        on.policy.store.getProfileByLabel('tools-test')!.id,
        true,
      );
      const c = await on.connect();
      const { tools } = await c.listTools();
      // CR-2026-11-R4 (LD-01): the 12 consistency and narrative tools are not listed while the pack is not approved.
      // v3 F5c: query_facts, bridge_workstream, bridge_workstream_report and arkona_identity_reconcile.
      // v3 F7b: arkona_get_art.
      // v3 F13: arkona_create_territory. v3 F14: chronology_prose_fix.
      // S2 adds five high-level progression tools. T2 (ADR 0092): the four skill tree tools.
      // M1 (ADR 0093): add_map_tab.
      expect(tools).toHaveLength(88 + 3 + 3 + 2 + 4 + 4 + 1 + 89);
      const perOp = tools.filter((t) => t.name.startsWith('lk_op_'));
      expect(perOp).toHaveLength(89);
      const by = Object.fromEntries(tools.map((t) => [t.name, t]));
      expect(by.lk_op_getResource!.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(by.lk_op_deleteResource!.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
      });
      expect(by.lk_op_createResource!.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: false,
      });
      expect(by.lk_op_updateCalendar!.annotations?.destructiveHint).toBe(true);
      for (const t of on.runtime.tools.filter((x) => x.name.startsWith('lk_op_'))) {
        const op = operations.find((o) => `lk_op_${o.operationId}` === t.name)!;
        expect(t.access, t.name).toBe(op.kind === 'read' ? 'read' : 'write');
      }
      // They work, and use the same engine path.
      const got = await on.call(c, 'lk_op_getResource', { path: { resourceId: 'doc1' } });
      expect(got.body.status, got.text).toBe('succeeded');
      const made = await on.call(c, 'lk_op_createResource', { body: { name: 'via per-op tool' } });
      expect(made.isError, made.text).toBe(false);
      expect(on.runtime.engine.queries.getJob(PROJECT, made.body.jobId)!.origin.tool).toBe(
        'lk_op_createResource',
      );
    } finally {
      await on.close();
    }
  });
});
