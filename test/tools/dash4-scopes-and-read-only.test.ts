/* eslint-disable @typescript-eslint/no-unsafe-member-access -- tool JSON */
/**
 * DASH-4 (brief #326, the owner's decisions of 24 December 2026): the `propose` scope has gone, so only `write` may
 * write and any other stored value (an old `propose` included) counts as `read`; migration 5920 turned every stored
 * `propose` into `read`, audited; and "Make read-only" refuses every write by an agent to the project, uploads included,
 * read live, while reading, the owner's own changes and Revert carry on. Fixtures and mocks only.
 */
import { cpSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as z from 'zod';
import { defaultMigrationsDir, runMigrations } from '../../src/db/migrate.js';
import { openDatabase } from '../../src/db/open.js';
import { toolAccess, toolVisible, type McpToolContext } from '../../src/mcp/server.js';
import { createPolicy } from '../../src/policy/index.js';
import { SCOPES, storedScope } from '../../src/policy/types.js';
import { auth, codeOf, fixture, wikiUploadWorld, type WikiUploadWorld } from '../images/wiki-world.js';
import { PROJECT } from './helpers.js';

let w: WikiUploadWorld | undefined;
afterEach(async () => {
  await w?.close();
  w = undefined;
});

const SCOPES_TRIED = ['read', 'write', 'propose', 'admin', '', undefined] as const;

describe('DASH-4 only the write scope can write', () => {
  it('every tool with write access, against each scope, an unknown one included', async () => {
    w = await wikiUploadWorld();
    const writers = w.stack.runtime.tools.filter((t) => t.retired !== true && toolAccess(t) === 'write');
    expect(writers.length).toBeGreaterThan(20);
    for (const t of writers)
      for (const scope of SCOPES_TRIED)
        expect(toolVisible(toolAccess(t), scope), `${t.name} at ${String(scope)}`).toBe(scope === 'write');
    expect(SCOPES).toEqual(['read', 'write']);
    for (const v of ['propose', 'admin', '', null, undefined, 3]) expect(storedScope(v)).toBe('read');
    expect(storedScope('write')).toBe('write');

    // A profile still holding a stored `propose` (as before migration 5920) is read: no write tools, writes refused.
    const old = w.stack.newToken('dash4-old-propose', 'read');
    w.stack.db.prepare("UPDATE agent_profiles SET scope = 'propose' WHERE id = ?").run(old.profileId);
    w.stack.runtime.policy.store.bump();
    const client = await w.stack.connect(old.token);
    const listed = (await client.listTools()).tools.map((t) => t.name);
    for (const t of writers) expect(listed, t.name).not.toContain(t.name);
    const info = await w.stack.call(client, 'bridge_info');
    expect(info.body).toMatchObject({
      scope: 'read',
      canWriteAs: 'no (read-only)',
      wiki: { canWrite: false },
    });
    const write = await w.stack.call(client, 'wiki_create', { type: 'place', name: 'Nope' });
    expect(write.isError).toBe(true);
    expect(write.text).toContain('read-only');
  });

  it('an upload prepared at write is refused once the connection is at propose', async () => {
    w = await wikiUploadWorld();
    const file = fixture('alpha.png');
    const p = await w.prepare(file);
    expect(p.r.isError, JSON.stringify(p.r.body)).toBe(false);
    const profileId = w.stack.runtime.policy.store.getProfileByLabel('tools-test')!.id;
    w.stack.db.prepare("UPDATE agent_profiles SET scope = 'propose' WHERE id = ?").run(profileId);
    w.stack.runtime.policy.store.bump();
    const r = await w.post(`/uploads/${p.upload}`, { body: file, headers: auth(p.capability) });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('upload_refused');
  });

  it('no text in the tools or on the connection page mentions proposals', async () => {
    w = await wikiUploadWorld();
    for (const t of w.stack.runtime.tools) {
      const text = `${t.description}\n${JSON.stringify(z.toJSONSchema(t.inputSchema))}`;
      expect(text, t.name).not.toMatch(/\bpropose\b|\bproposals?\b|approves|drain/i);
    }
  });
});

describe('DASH-4 a stored propose becomes read', () => {
  it('for every place a scope is kept: profiles (removed ones too) and the default for new connections', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mig5920-'));
    for (const f of readdirSync(defaultMigrationsDir()))
      if (f.endsWith('.sql') && f.slice(0, 4) < '5920') cpSync(join(defaultMigrationsDir(), f), join(dir, f));
    const db = openDatabase(':memory:');
    runMigrations(db, dir);
    const add = db.prepare(
      `INSERT INTO agent_profiles (id, label, kind, scope, created_at, updated_at, show_low_level_tools, deleted_at)
       VALUES (?, ?, 'claude', ?, ?, ?, 0, ?)`,
    );
    add.run('prof_a', 'Proposer', 'propose', 1000, 1000, null);
    add.run('prof_b', 'Gone proposer', 'propose', 1001, 1001, 5000);
    add.run('prof_c', 'Writer', 'write', 1002, 1002, null);
    add.run('prof_d', 'Reader', 'read', 1003, 1003, null);
    db.prepare(
      `INSERT INTO policy_settings (key, value, updated_at, updated_by) VALUES ('default_scope', '"propose"', 1, 'owner')`,
    ).run();

    cpSync(
      join(defaultMigrationsDir(), '5920_propose_becomes_read.sql'),
      join(dir, '5920_propose_becomes_read.sql'),
    );
    expect(runMigrations(db, dir).applied).toEqual(['5920_propose_becomes_read.sql']);

    const scopes = db.prepare('SELECT id, scope FROM agent_profiles ORDER BY id').all();
    expect(scopes).toEqual([
      { id: 'prof_a', scope: 'read' },
      { id: 'prof_b', scope: 'read' },
      { id: 'prof_c', scope: 'write' },
      { id: 'prof_d', scope: 'read' },
    ]);
    expect(
      db.prepare("SELECT value, updated_by FROM policy_settings WHERE key = 'default_scope'").get(),
    ).toEqual({
      value: '"read"',
      updated_by: 'system',
    });
    const audit = db
      .prepare('SELECT actor, action, target, before, after FROM audit_log ORDER BY id')
      .all() as { actor: string; action: string; target: string; before: string; after: string }[];
    expect(audit.map((a) => [a.actor, a.action, a.target])).toEqual([
      ['system', 'profile.set_scope', 'prof_a'],
      ['system', 'profile.set_scope', 'prof_b'],
      ['system', 'policy.set_default_scope', 'default_scope'],
    ]);
    for (const a of audit) {
      expect(JSON.parse(a.before)).toEqual({ scope: 'propose' });
      expect(JSON.parse(a.after)).toEqual({ scope: 'read', via: 'migration 5920 (DASH-4)' });
    }
    // The policy layer reads them so, and a new profile starts at read.
    const policy = createPolicy({ db });
    expect(policy.store.getProfile('prof_a')?.scope).toBe('read');
    expect(policy.commands.getDefaultScope('owner')).toBe('read');
    db.close();
  });
});

describe('DASH-4 read-only refuses every writing tool and the upload routes', () => {
  /**
   * The actions of a writing tool that only read, and so still answer while the project is read-only: everything else
   * a writing tool does, and the write actions of the reading tools, is refused before the tool runs.
   */
  const READS = new Set([
    'wiki_image -',
    'wiki_collection list',
    'wiki_collection read',
    'wiki_feedback list',
    'wiki_feedback read',
    'wiki_timeline list',
    'wiki_timeline read',
    'wiki_map read',
    'wiki_map where',
    'wiki_map at',
    'wiki_map held',
    'wiki_map distance',
    'wiki_enrichment status',
  ]);
  const WRITE_ACTIONS_OF_READERS = new Set(['wiki_open_questions mark', 'wiki_findings resolve']);

  it('refuses each write with PROJECT_READ_ONLY, read live; reading, the owner and Revert carry on; off restores it', async () => {
    w = await wikiUploadWorld();
    const rt = w.stack.runtime;
    const slug = w.wiki;
    const svc = rt.wiki.wiki()!;
    const client = await w.stack.connect();
    // A draft revision opened before the switch, with a change in it.
    const opened = await w.stack.call(client, 'wiki_revision', { action: 'open', summary: 'DASH-4 draft' });
    expect(opened.isError, opened.text).toBe(false);
    const draft = opened.body.revision as string;
    const added = await w.stack.call(client, 'wiki_create', {
      type: 'place',
      name: 'Drafted Quay',
      revision: draft,
    });
    expect(added.isError, added.text).toBe(false);
    // An upload prepared before the switch.
    const file = fixture('alpha.png');
    const p = await w.prepare(file);
    expect(p.r.isError, JSON.stringify(p.r.body)).toBe(false);
    const revisions = () => (svc.db.prepare('SELECT COUNT(*) AS n FROM revisions').get() as { n: number }).n;
    const before = revisions();

    rt.projects.setReadOnly(PROJECT, true);

    // Every tool, every action, called straight: a write is refused before the tool runs, whatever else it is given.
    const principal = { principalId: 'pat_dash4', profile: 'tools-test', label: 'tools-test' };
    const ctx = {
      principal,
      scope: 'write',
      signal: new AbortController().signal,
      log: console,
    } as unknown as McpToolContext;
    const answered: string[] = [];
    const refused: string[] = [];
    for (const t of rt.tools) {
      if (t.retired === true) continue;
      const js = z.toJSONSchema(t.inputSchema) as { properties?: Record<string, { enum?: string[] }> };
      for (const action of js.properties?.action?.enum ?? [undefined]) {
        const key = `${t.name} ${action ?? '-'}`;
        if (toolAccess(t) !== 'write' && !WRITE_ACTIONS_OF_READERS.has(key)) continue;
        const r = await t.handler(action ? { action } : {}, ctx);
        const text = (r.content[0] as { text: string }).text;
        (text.includes('"PROJECT_READ_ONLY"') ? refused : answered).push(key);
      }
    }
    expect(new Set(answered)).toEqual(READS);
    for (const key of WRITE_ACTIONS_OF_READERS) expect(refused).toContain(key);
    for (const name of [
      'wiki_create',
      'wiki_edit',
      'wiki_set_facts',
      'wiki_delete',
      'wiki_rename',
      'lk_draft',
    ])
      expect(
        refused.some((k) => k.startsWith(`${name} `)),
        name,
      ).toBe(true);
    expect(revisions()).toBe(before);

    // Over MCP: the refusal says why; the uploads are refused (prepare, import and the binary endpoint).
    const refusedCall = await w.stack.call(client, 'wiki_create', { type: 'place', name: 'Refused Quay' });
    expect(refusedCall.isError).toBe(true);
    expect(refusedCall.body.error).toMatchObject({ code: 'PROJECT_READ_ONLY' });
    expect(refusedCall.body.error.message).toContain('The owner has made project');
    expect(
      codeOf(
        await w.call({
          prepare: { name: 'x', bytes: file.length, sha256: 'a'.repeat(64), type: 'image/png' },
        }),
      ),
    ).toBe('PROJECT_READ_ONLY');
    expect(codeOf(await w.call({ import: { images: [{ upload: p.upload }] } }))).toBe('PROJECT_READ_ONLY');
    const post = await w.post(`/uploads/${p.upload}`, { body: file, headers: auth(p.capability) });
    expect(post.status).toBe(403);
    expect(post.body.error).toBe('read_only');
    expect(rt.images.store.slot(p.upload)!.state).toBe('prepared'); // kept for later
    const applyNow = await w.stack.call(client, 'wiki_revision', { action: 'apply', revision: draft });
    expect(applyNow.body.error).toMatchObject({ code: 'PROJECT_READ_ONLY' });

    // Reading works, and says the project is read-only.
    const found = await w.stack.call(client, 'wiki_search', { text: 'Quay' });
    expect(found.isError, found.text).toBe(false);
    const info = await w.stack.call(client, 'bridge_info');
    expect(info.body).toMatchObject({
      projectInfo: { readOnly: true },
      canWriteAs: 'no (the owner has made the project read-only)',
      wiki: { canWrite: false, readOnly: true },
    });
    const listed = await w.stack.call(client, 'list_projects');
    expect(listed.body.projects[0]).toMatchObject({ readOnly: true });

    // The owner's own changes (as the dashboard makes them) and Revert still work.
    const own = svc.edit(slug, { author: 'owner' }, [
      { op: 'create_entity', ref: '$e', type: 'place', name: 'Owner Quay' },
    ]);
    expect(own.revision).toMatch(/^r_/);
    expect(svc.revert(slug, own.revision, { author: 'owner' }).revision).toMatch(/^r_/);

    // Off: writing comes back at the very next call, and the draft kept meanwhile applies; so does the upload.
    rt.projects.setReadOnly(PROJECT, false);
    const again = await w.stack.call(client, 'wiki_create', { type: 'place', name: 'Allowed Quay' });
    expect(again.isError, again.text).toBe(false);
    const applied = await w.stack.call(client, 'wiki_revision', { action: 'apply', revision: draft });
    expect(applied.isError, applied.text).toBe(false);
    expect((await w.post(`/uploads/${p.upload}`, { body: file, headers: auth(p.capability) })).status).toBe(
      201,
    );
    const info2 = await w.stack.call(client, 'bridge_info');
    expect(info2.body).toMatchObject({ projectInfo: { readOnly: false }, canWriteAs: 'direct' });
  });
});
