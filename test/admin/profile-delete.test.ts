/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call -- parsed JSON replies in tests */
/**
 * Deleting a profile (ADR 0081 amendment 6), through the real bridge and its admin API: `DELETE /clients/profiles/:id`
 * asks for a fresh authenticator code, is refused while any active connection (or one being set up) uses the profile,
 * hides the profile without losing its id and label from history, is audited as `profile.delete`, and lets the default
 * personal-access-token profile be made again on demand.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ClientRecord } from '../../src/auth/store.js';
import { DEFAULT_PAT_PROFILE, ensureProfile } from '../../src/policy/index.js';
import type { MockRequest, MockResponse } from '../contract/mock-lk.js';
import { LkModel } from '../jobs/lk-model.js';
import { systemClock } from '../../src/lk/index.js';
import { PROJECT, startAdminStack, type AdminStack } from './helpers.js';

const model = new LkModel(() => systemClock.now());
model.seedResource('res1', {
  name: 'Kingdom',
  blocks: [{ kind: 'paragraph', content: [{ text: 'Hello' }] }],
});
const respond = (req: MockRequest): MockResponse | undefined => model.respond(req);

let s: AdminStack;
beforeAll(async () => {
  s = await startAdminStack({ respond });
});
afterAll(async () => {
  await s?.close();
});

const now = () => Math.floor(Date.now() / 1000);
const setReauth = (at: number | null) =>
  s.db
    .prepare('UPDATE auth_owner_sessions SET reauth_at = ? WHERE session_hash = ?')
    .run(at, s.services.sessionHash(s.sessionToken));
const expire = () => setReauth(null);
const reauth = () => setReauth(now());
const asked = (r: { status: number; json?: any }) =>
  r.status === 403 && r.json?.error?.code === 'REAUTH_REQUIRED';
const make = (label: string, scope: 'read' | 'propose' | 'write' = 'read') =>
  s.policy.commands.createProfile('owner', { label, kind: 'other', scope });
const del = (id: string) => s.delete(`/api/admin/clients/profiles/${id}`);
const row = (id: string) =>
  s.db.prepare('SELECT * FROM agent_profiles WHERE id = ?').get(id) as
    { id: string; label: string; deleted_at: number | null } | undefined;
const liveIds = async () =>
  ((await s.get('/api/admin/clients')).json.profiles as { id: string }[]).map((p) => p.id);
const revoke = (id: string) => s.post(`/api/admin/clients/connections/${id}/revoke`, {});

describe('the authenticator code', () => {
  it('is required: without a fresh step-up nothing is deleted', async () => {
    const p = make('del reauth');
    expire();
    const refused = await del(p.id);
    expect(asked(refused), refused.text).toBe(true);
    expect(row(p.id)?.deleted_at).toBeNull();
    expect(s.audit('profile.delete').some((a) => a.target === p.id)).toBe(false);
    reauth();
    const ok = await del(p.id);
    expect(ok.status, ok.text).toBe(200);
    expect(ok.json.deleted).toMatchObject({ id: p.id, label: 'del reauth' });
    expect(row(p.id)?.deleted_at).toBeTypeOf('number');
  });
});

describe('an active connection', () => {
  it('stops the delete, telling the owner to move or revoke it first, and nothing changes', async () => {
    reauth();
    const p = make('del busy', 'write');
    const pat = s.services.pats.create({ name: 'busy laptop', profileId: p.id }).pat;
    const r = await del(p.id);
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('PROFILE_IN_USE');
    expect(r.json.error.message).toMatch(/active connection/);
    expect(r.json.error.message).toMatch(/Move it to another profile or revoke it first/);
    expect(row(p.id)?.deleted_at).toBeNull();
    expect(await liveIds()).toContain(p.id);
    expect(s.audit('profile.delete').some((a) => a.target === p.id)).toBe(false);
    // Still refused after a second connection: the message counts them.
    s.services.pats.create({ name: 'busy desktop', profileId: p.id });
    const two = await del(p.id);
    expect(two.status).toBe(409);
    expect(two.json.error.message).toMatch(/2 active connections/);
    expect(two.json.error.message).toMatch(/Move them to another profile or revoke them first/);
    // Moving the connections away (not revoking) frees it too.
    const other = make('del busy target', 'write');
    for (const id of [
      pat.id,
      ...s.services.pats
        .list()
        .filter((x) => x.profileId === p.id)
        .map((x) => x.id),
    ]) {
      await s.put(`/api/admin/clients/connections/${id}/profile`, { profileId: other.id });
    }
    expect((await del(p.id)).status).toBe(200);
  });

  it('is not the only blocker: an authorisation code approved for the profile and not yet exchanged also stops it', async () => {
    reauth();
    const p = make('del pending code');
    const client: ClientRecord = {
      clientId: 'lkb_c_pending',
      kind: 'dcr',
      clientName: 'Pending',
      redirectUris: ['https://claude.ai/api/mcp/auth_callback'],
      grantTypes: ['authorization_code'],
      responseTypes: ['code'],
      tokenEndpointAuthMethod: 'none',
      clientSecretHash: null,
      scope: 'mcp',
      metadata: {},
      createdAt: now(),
      updatedAt: now(),
      metadataExpiresAt: null,
      lastUsedAt: null,
    };
    s.services.store.saveClient(client);
    s.services.store.insertCode({
      codeHash: 'pending-code-hash',
      clientId: client.clientId,
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      redirectUriProvided: true,
      codeChallenge: 'x',
      scope: 'mcp',
      resource: 'https://lk.example.test/mcp',
      createdAt: now(),
      expiresAt: now() + 60,
      profileId: p.id,
    });
    const r = await del(p.id);
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe('PROFILE_IN_USE');
    expect(r.json.error.message).toMatch(/being set up/);
    s.db.prepare('UPDATE auth_codes SET used_at = ? WHERE code_hash = ?').run(now(), 'pending-code-hash');
    expect((await del(p.id)).status).toBe(200);
  });
});

describe('only revoked connections', () => {
  it('allow the delete: the profile is hidden, and its history keeps its id and label', async () => {
    reauth();
    const p = make('del history', 'write');
    const pat = s.services.pats.create({ name: 'History agent', profileId: p.id }).pat;
    const origin = {
      kind: 'mcp' as const,
      client: 't',
      tool: 'lk_api_write',
      principal: s.policy.store.lookupPrincipal(pat.id)!.principal,
    };
    const run = await s.runtime.engine.run(
      'updateResource',
      { path: { resourceId: 'res1' }, body: { name: 'Kingdom, edited' } },
      { project: PROJECT, origin },
    );
    expect(run.status).toBe('succeeded');
    expect((await revoke(pat.id)).status).toBe(200);

    const r = await del(p.id);
    expect(r.status, r.text).toBe(200);

    // Hidden from the lists and pickers.
    expect(await liveIds()).not.toContain(p.id);
    expect(s.policy.store.listProfiles().some((x) => x.id === p.id)).toBe(false);
    expect(s.policy.store.getProfile(p.id)).toBeUndefined();
    expect(s.policy.store.getProfileByLabel('del history')).toBeUndefined();
    expect(s.policy.commands.listProfiles('owner').some((x) => x.id === p.id)).toBe(false);
    const options = s.services.profiles?.options() ?? [];
    expect(options.some((o) => o.id === p.id)).toBe(false);

    // But the row, its id and its label stay.
    expect(row(p.id)).toMatchObject({ id: p.id, label: 'del history' });
    expect(s.policy.store.getProfileIncludingDeleted(p.id)).toMatchObject({
      label: 'del history',
      deletedAt: expect.any(Number),
    });

    // The revoked connection is still listed with the profile's id and label.
    const conn = (await s.get('/api/admin/clients')).json.connections.find((c: any) => c.id === pat.id);
    expect(conn).toMatchObject({ profileId: p.id, profile: 'del history', active: false });
    expect(s.policy.store.lookupPrincipal(pat.id)?.principal.profile).toBe('del history');

    // The journal and the jobs still show the label of who wrote.
    const journal = (await s.get('/api/admin/journal')).json;
    const entry = journal.entries.find((e: any) => e.principalId === pat.id);
    expect(entry, JSON.stringify(journal.entries.slice(0, 2))).toBeTruthy();
    expect(entry.profile).toBe('del history');
    expect(journal.principals[pat.id].name).toBe('History agent');
    const job = (await s.get('/api/admin/jobs')).json.jobs.find((j: any) => j.principalId === pat.id);
    expect(job?.profile).toBe('del history');

    // Removing the revoked connection afterwards keeps the profile's label in its tombstone.
    expect((await s.post(`/api/admin/clients/connections/${pat.id}/remove`, {})).status).toBe(200);
    expect(s.policy.store.getTombstone(pat.id)).toMatchObject({
      profileId: p.id,
      profileLabel: 'del history',
    });

    // Audited, with who and what.
    const audit = s.audit('profile.delete').find((a) => a.target === p.id);
    expect(audit).toMatchObject({ actor: 'owner', action: 'profile.delete', target: p.id });
    expect(audit?.before).toMatchObject({ id: p.id, label: 'del history', scope: 'write' });
    expect(audit?.after).toEqual({ deleted: true });
    // The earlier audit rows about the profile are untouched.
    expect(s.audit('profile.create').some((a) => a.target === p.id)).toBe(true);
  });

  it('cannot be given to a deleted profile: no new token, no move, no scope change', async () => {
    reauth();
    const p = make('del gone');
    expect((await del(p.id)).status).toBe(200);
    expect((await del(p.id)).status).toBe(404); // already gone
    const token = await s.post('/api/admin/clients/pats', { name: 'x', profileId: p.id });
    expect(token.status).toBe(404);
    const live = make('del live');
    const pat = s.services.pats.create({ name: 'mover', profileId: live.id }).pat;
    const move = await s.put(`/api/admin/clients/connections/${pat.id}/profile`, { profileId: p.id });
    expect(move.status).toBe(404);
    expect(
      (await s.put(`/api/admin/clients/profiles/${p.id}/scope`, { scope: 'write', confirmRaise: true }))
        .status,
    ).toBe(404);
    expect((await del('prof_doesnotexist')).status).toBe(404);
  });

  it('frees the label: a profile of the same name can be made again, as a new profile', async () => {
    reauth();
    const first = make('del reuse');
    expect((await del(first.id)).status).toBe(200);
    const second = make('Del Reuse');
    expect(second.id).not.toBe(first.id);
    expect(s.policy.store.getProfileByLabel('del reuse')?.id).toBe(second.id);
    // Two live profiles of one label still cannot exist.
    expect(() => make('DEL REUSE')).toThrow(/already exists/);
    expect(row(first.id)?.deleted_at).toBeTypeOf('number');
  });
});

describe('the default personal-access-token profile', () => {
  it('can be deleted, and is recreated on next use', async () => {
    reauth();
    // Made as a token without a profile makes it, or as `ensureProfile` does for the CLI and the consent page.
    const first = ensureProfile(s.policy.store, DEFAULT_PAT_PROFILE, 'claude-code');
    expect(DEFAULT_PAT_PROFILE).toBe('claude-code');
    expect((await s.get('/api/admin/clients')).json.defaultPatProfile).toBe('claude-code');
    const r = await del(first.id);
    expect(r.status, r.text).toBe(200);
    expect(await liveIds()).not.toContain(first.id);

    // A new token with no profile named recreates it.
    const made = s.services.pats.create({ name: 'new laptop' }).pat;
    expect(made.profileId).toBeTruthy();
    expect(made.profileId).not.toBe(first.id);
    const recreated = s.policy.store.getProfile(made.profileId!);
    expect(recreated).toMatchObject({ label: 'claude-code', kind: 'claude-code' });
    expect(await liveIds()).toContain(recreated!.id);
    // The deleted one is still there, for history, under the old id.
    expect(row(first.id)).toMatchObject({ label: 'claude-code' });
    expect(row(first.id)?.deleted_at).toBeTypeOf('number');
    // Audited as created, as ensureProfile always has.
    expect(s.audit('profile.create').some((a) => a.target === recreated!.id)).toBe(true);

    // And it can be deleted again once its token is revoked.
    expect((await del(recreated!.id)).status).toBe(409);
    await revoke(made.id);
    expect((await del(recreated!.id)).status).toBe(200);
    // The CLI's path (`ensureProfile` by label) makes it a third time.
    const third = ensureProfile(s.policy.store, DEFAULT_PAT_PROFILE, 'claude-code');
    expect(third.created).toBe(true);
    expect(third.id).not.toBe(recreated!.id);
  });
});
