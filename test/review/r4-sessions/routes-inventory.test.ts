/**
 * CR-2026-11 round 4 (sessions): every mutating admin route, checked against ADR 0081 (the owner, 26 November 2026: "A
 * code at sign-in is enough"), which narrowed ADR 0062 decisions 5 and 6.
 *
 * - SE-13: every mutating route the admin plugin registers is classified below (so a route added later without a
 *   decision fails this test): `asks` (a credential change: the fresh code, always; exactly the routes of
 *   test/auth/stepup-routes.ts), `was-asked` (asked, always or for a loosening, under ADR 0062; now it does not) or `no`
 *   (never asked).
 * - SE-13 also sends each `asks` route, on a session that has NOT stepped up, a body that would pass its input checks:
 *   each must answer 403 REAUTH_REQUIRED; and each `was-asked` route, with the body the review gave it, must not.
 * - SE-14: the routes that asked only for a loosening under ADR 0062, both directions: a connection's scope asks both
 *   ways now; the others ask neither way.
 *
 * W7a.2 (ADR 0145): the LegendKeeper-era areas' routes went with their pages (snapshots, staging, audits, automation,
 * chronology, clean-up, inconsistencies, tagging, packs, the tree and assets among them); their entries went with them.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startAdminStack, type AdminStack } from '../../admin/helpers.js';
import { STEP_UP_ROUTES } from '../../auth/stepup-routes.js';
import { notSteppedUp, type Owner } from './helpers.js';

type Kind = 'asks' | 'was-asked' | 'no';
interface Route {
  readonly kind: Kind;
  /** Values for the route's parameters (default: `r4x`). */
  readonly params?: Record<string, string>;
  readonly body?: unknown;
}

const ROUTES: Record<string, Route> = {
  // ---- jobs and errors
  // ADR 0066 part B, questions 3 and 4 had releasing a stopped or paused job ask; ADR 0081: it does not. W7a.4 (ADR
  // 0145): resuming a stopped job went with the resume engine.
  'POST /api/admin/jobs/:id/cancel': { kind: 'no' },
  'POST /api/admin/jobs/:id/pause': { kind: 'no' },
  'POST /api/admin/jobs/:id/resume': { kind: 'was-asked', params: { id: 'job_r4x' } }, // a paused job's brake released (asked before ADR 0081)
  'POST /api/admin/jobs/:id/steps/:stepNo/retry': { kind: 'was-asked' }, // a forced retry asked: SE-14
  'POST /api/admin/errors/resolve': { kind: 'no' },
  // ---- budgets and writers
  'PUT /api/admin/budgets/reserve-floors': { kind: 'was-asked', body: { reset: true, confirm: true } },
  // v3 F9 amendment 1 (ADR 0074): the daily tier's floors, a setting.
  'PUT /api/admin/budgets/reserve-day-floors': { kind: 'was-asked', body: { reset: true, confirm: true } },
  'PUT /api/admin/writers/max': { kind: 'was-asked', body: { value: 2, confirm: true } },
  'POST /api/admin/writes/pause': { kind: 'no' },
  'POST /api/admin/writes/resume': { kind: 'was-asked' },
  'POST /api/admin/writes/drain': { kind: 'no' },
  'POST /api/admin/writes/undrain': { kind: 'was-asked' },
  // ---- proposals (approvals: test/review/r4-sessions/approvals-*.test.ts)
  'POST /api/admin/proposals/:id/approve': { kind: 'was-asked' },
  'POST /api/admin/proposals/:id/approve-as-canon': { kind: 'was-asked' },
  'POST /api/admin/proposals/:id/repropose': { kind: 'no' }, // makes a proposal
  'POST /api/admin/proposals/:id/reject': { kind: 'no' },
  'POST /api/admin/proposals/bulk': { kind: 'was-asked' },
  // v3 F5a (ADR 0067, H4): a decision over a filter (approving asked when guarded, before ADR 0081).
  'POST /api/admin/proposals/bulk-matching': { kind: 'was-asked' },
  // ---- clients and access
  'POST /api/admin/clients/profiles': { kind: 'asks' },
  'PUT /api/admin/clients/profiles/:id/scope': { kind: 'asks' },
  'DELETE /api/admin/clients/profiles/:id': { kind: 'asks' },
  'PUT /api/admin/clients/profiles/:id/low-level-tools': { kind: 'was-asked', body: { show: true } },
  'PUT /api/admin/clients/default-scope': { kind: 'asks' },
  'PUT /api/admin/clients/connections/:id/profile': { kind: 'asks' },
  'POST /api/admin/clients/connections/:id/revoke': { kind: 'asks' },
  'POST /api/admin/clients/connections/remove-inactive': { kind: 'asks' },
  'POST /api/admin/clients/connections/:id/remove': { kind: 'asks' },
  'POST /api/admin/clients/connections/revoke-stale': { kind: 'asks' },
  'PUT /api/admin/clients/settings/auto-remove-days': { kind: 'was-asked', body: { days: 0 } },
  'PUT /api/admin/clients/settings/stale-after-days': { kind: 'was-asked', body: { days: 0 } },
  'POST /api/admin/clients/pats': { kind: 'asks', body: { name: 'r4 key', profileId: 'prof_r4x' } },
  // ---- the bridge's settings
  'PUT /api/admin/settings/read-only': { kind: 'was-asked' },
  'PUT /api/admin/settings/expose-per-op-tools': { kind: 'was-asked', body: { value: true, confirm: true } },
  'PUT /api/admin/settings/member-admin': { kind: 'was-asked', body: { value: true, confirm: true } },
  'PUT /api/admin/settings/contact-email': { kind: 'was-asked', body: { value: null, confirm: true } },
  'PUT /api/admin/settings/journal-retention': { kind: 'was-asked', body: { value: null, confirm: true } },
  'PUT /api/admin/settings/tier-limits': { kind: 'was-asked', body: { value: null, confirm: true } },
  // v3 F8 (ADR 0073): every registry setting's edit and reset, and "Restart the bridge" (asked before ADR 0081).
  'PUT /api/admin/settings/config/:key': {
    kind: 'was-asked',
    params: { key: 'IMAGE_MAX_PIXELS' },
    body: { value: 2000, confirm: true },
  },
  'POST /api/admin/settings/config/:key/reset': {
    kind: 'was-asked',
    params: { key: 'IMAGE_MAX_PIXELS' },
    body: { confirm: true },
  },
  // C1.2 (ADR 0100): a list setting's additions and removals, and acknowledging changed defaults (never asked).
  'PUT /api/admin/settings/config/:key/list': {
    kind: 'no',
    params: { key: 'CLEANUP_PHRASE_PATTERNS' },
    body: { value: { add: [], remove: [] }, confirm: true },
  },
  'POST /api/admin/settings/config/:key/acknowledge': {
    kind: 'no',
    params: { key: 'CLEANUP_PHRASE_PATTERNS' },
  },
  'POST /api/admin/bridge/restart': { kind: 'was-asked', body: { confirm: true } },
  'POST /api/admin/maintenance/:id/enable': { kind: 'was-asked', params: { id: 'journal-prune' } },
  'POST /api/admin/maintenance/:id/disable': { kind: 'was-asked' },
  'PUT /api/admin/maintenance/:id/schedule': {
    kind: 'was-asked',
    params: { id: 'journal-prune' },
    body: { schedule: null },
  },
  'POST /api/admin/maintenance/:id/run': { kind: 'no' },
  // OPS2 (ADR 0112): measures the database's largest tables (read-only, in a worker thread).
  'POST /api/admin/maintenance/database/measure': { kind: 'no' },
  // ---- projects and keys
  'POST /api/admin/projects/check': { kind: 'asks', body: { name: 'r4x', apiKey: 'not-a-key' } },
  'POST /api/admin/projects/:name/key/check': { kind: 'asks', body: { apiKey: 'not-a-key' } },
  'POST /api/admin/projects/confirm': { kind: 'asks', body: { checkId: 'r4x', confirm: true } },
  'PUT /api/admin/projects/:name/draining': { kind: 'was-asked' },
  'POST /api/admin/projects/:name/remove': { kind: 'asks', body: { confirm: true } },
  'POST /api/admin/projects/:name/default': { kind: 'was-asked', body: { confirm: true } },
  'PUT /api/admin/projects/:name/read-only': { kind: 'was-asked' },
  'PUT /api/admin/projects/:name/settings': { kind: 'was-asked' },
  'POST /api/admin/projects/:name/verify': { kind: 'no' }, // a read
  // ---- the owner's account
  'POST /api/admin/security/reauth': { kind: 'no' },
  'POST /api/admin/security/sessions/revoke-all': { kind: 'no' },
  'POST /api/admin/security/password': {
    kind: 'asks',
    body: { currentPassword: 'not-it', newPassword: 'not-it-either-x' },
  },
  'POST /api/admin/security/totp/enrol': { kind: 'asks' },
  'POST /api/admin/security/totp/confirm': { kind: 'asks', body: { code: '123456' } },
  'POST /api/admin/security/totp/remove': { kind: 'asks', body: { confirm: true } },
  'POST /api/admin/security/recovery-codes': { kind: 'asks', body: { confirm: true } },
  // W2b.1 (ADR 0109)'s "Catch up now" went with the shadow sync's Wiki page (W4f, ADR 0135).
  // W3a (ADR 0113): the Wiki review page; wiki writes, each revertible, never a credential change. (W4f, ADR 0135: the
  // trial wiki's clone and discard routes went with the trial.)
  'POST /api/admin/wiki/revisions/:revision/revert': { kind: 'no' },
  // W4c.5 (ADR 0126): Review for the wiki.
  'POST /api/admin/wiki/review/mark': { kind: 'no' },
  'POST /api/admin/wiki/review/mark-all': { kind: 'no' },
  'POST /api/admin/wiki/revisions/revert-together': { kind: 'no' },
  'POST /api/admin/wiki/questions/:question/settle': { kind: 'no' },
  'POST /api/admin/wiki/findings/:finding/dismiss': { kind: 'no' },
  'POST /api/admin/wiki/findings/:finding/reopen': { kind: 'no' }, // W5b.2 (ADR 0141): forgets a pair, checks again
  'POST /api/admin/wiki/questions/:question/answer': { kind: 'no' },
  'POST /api/admin/wiki/questions/:question/to-carry-out': { kind: 'no' }, // W5b.3 (ADR 0144): sets an answer back
  // W4d.4 (ADR 0131): the feedback log (never canon): the owner's note and status, and the Markdown brief.
  'POST /api/admin/wiki/feedback/:entry/note': { kind: 'no' },
  'POST /api/admin/wiki/feedback/brief': { kind: 'no' },
  // W4f (ADR 0135): the owner undoes a change an agent made to an entry on the owner's instruction.
  'POST /api/admin/wiki/feedback/:entry/changes/:change/undo': { kind: 'no' },
  // OPS5 (ADR 0148): "Upload now", a request to the off-site runner, as the Off-site copy page's "Copy now".
  'POST /api/admin/wiki/feedback/export/upload': { kind: 'no' },
  // W4f (ADR 0135): the reader's Types page: one type change, a revision by the owner (revertible).
  'POST /api/admin/wiki/types/change': { kind: 'no' },
  // W4c.1 (ADR 0122): the owner's editor in the reader; reads of changes, names and references, and the save (one
  // revision, revertible), never a credential change.
  'POST /api/admin/wiki/edit/changes': { kind: 'no' },
  'POST /api/admin/wiki/edit/save': { kind: 'no' },
  'POST /api/admin/wiki/edit/names': { kind: 'no' },
  'POST /api/admin/wiki/edit/refs': { kind: 'no' },
  // W4c.2 (ADR 0123): the owner's facts, names, links, new entities and documents (each save a wiki revision).
  'POST /api/admin/wiki/edit/date': { kind: 'no' },
  'POST /api/admin/wiki/edit/facts': { kind: 'no' },
  'POST /api/admin/wiki/edit/rename': { kind: 'no' },
  'POST /api/admin/wiki/edit/link': { kind: 'no' },
  'POST /api/admin/wiki/edit/entity': { kind: 'no' },
  'POST /api/admin/wiki/edit/document': { kind: 'no' },
  // W4c.3 (ADR 0124): collections, each an owner revision in the wiki (no LegendKeeper request).
  'POST /api/admin/wiki/edit/collection': { kind: 'no' },
  'POST /api/admin/wiki/edit/collection/change': { kind: 'no' },
  'POST /api/admin/wiki/edit/collection/add': { kind: 'no' },
  'POST /api/admin/wiki/edit/collection/delete': { kind: 'no' },
  // W5c.1 (ADR 0142): a map's scale and speeds, one owner revision.
  'POST /api/admin/wiki/edit/map/scale': { kind: 'no' },
  // W5b.1 (ADR 0140): saved timelines, each an owner revision in the wiki (no LegendKeeper request).
  'POST /api/admin/wiki/edit/timeline': { kind: 'no' },
  'POST /api/admin/wiki/edit/timeline/change': { kind: 'no' },
  'POST /api/admin/wiki/edit/timeline/add': { kind: 'no' },
  'POST /api/admin/wiki/edit/timeline/delete': { kind: 'no' },
  // W5c.2 (ADR 0143): the owner's map editor, each one owner revision.
  'POST /api/admin/wiki/edit/map/save': { kind: 'no' },
  'POST /api/admin/wiki/edit/map/moment': { kind: 'no' },
  'POST /api/admin/wiki/edit/map/new': { kind: 'no' },
  'POST /api/admin/wiki/edit/map/painted': { kind: 'no' },
  // W4e (ADR 0132): retiring a document, one owner revision in the wiki (revertible; no LegendKeeper request).
  'POST /api/admin/wiki/edit/retire': { kind: 'no' },
  // R2.1, R2.2 (ADR 0152): the owner's controls in the reader, each one owner revision in the wiki made with the version read
  // (revertible; no LegendKeeper request, never a credential change).
  'POST /api/admin/wiki/edit/description': { kind: 'no' },
  'POST /api/admin/wiki/edit/document/rename': { kind: 'no' },
  'POST /api/admin/wiki/edit/documents/order': { kind: 'no' },
  'POST /api/admin/wiki/edit/entity/delete': { kind: 'no' },
  'POST /api/admin/wiki/edit/map/art': { kind: 'no' },
  'POST /api/admin/wiki/edit/map/painted/remove': { kind: 'no' },
  // W5a.2 (ADR 0134): the gallery's owner edits (one revision each) and the art import; never a credential change.
  'POST /api/admin/wiki/gallery/note': { kind: 'no' },
  'POST /api/admin/wiki/gallery/link': { kind: 'no' },
  'POST /api/admin/wiki/gallery/main-portrait': { kind: 'no' },
  'POST /api/admin/wiki/gallery/bulk': { kind: 'no' },
  'POST /api/admin/wiki/gallery/import/file': { kind: 'no' },
  'POST /api/admin/wiki/gallery/import/discard': { kind: 'no' },
  'POST /api/admin/wiki/gallery/import/start': { kind: 'no' },
  // ---- the off-site copy (ADR 0081: its credentials ask; its settings and folders do not)
  'PUT /api/admin/offsite/client': { kind: 'asks', body: { clientId: 'x', clientSecret: 'y' } },
  'POST /api/admin/offsite/connect': { kind: 'asks' },
  'POST /api/admin/offsite/disconnect': { kind: 'asks', body: { confirm: true } },
  'POST /api/admin/offsite/check': { kind: 'no' },
  'POST /api/admin/offsite/keys/generate': { kind: 'asks' },
  'POST /api/admin/offsite/keys/confirm': { kind: 'asks' },
  'PUT /api/admin/offsite/keys': { kind: 'asks' },
  'PUT /api/admin/offsite/settings': { kind: 'was-asked' },
  'POST /api/admin/offsite/copy': { kind: 'no' },
  'POST /api/admin/offsite/verify': { kind: 'no' },
  'POST /api/admin/offsite/folders/:generation/delete': {
    kind: 'was-asked',
    params: { generation: '1' },
    body: { confirm: true },
  },
  'POST /api/admin/offsite/adopt': { kind: 'was-asked', body: { confirm: true } },
  'PUT /api/admin/tool-calls/retention': { kind: 'was-asked', body: { days: 30, confirm: true } },
};

let s: AdminStack;
let owner: Owner;
let project: string;
beforeAll(async () => {
  s = await startAdminStack();
  await s.runtime.ready;
  owner = notSteppedUp(s);
  project = s.runtime.projects.defaultProject().name;
});
afterAll(async () => {
  await s?.close();
});

const fill = (url: string, params: Record<string, string> = {}) =>
  url.replace(/:([A-Za-z]+)/g, (_, k: string) => params[k] ?? (k === 'name' ? project : 'r4x'));

const asked = (r: { status: number; json?: { error?: { code?: string } } }) =>
  r.status === 403 && r.json?.error?.code === 'REAUTH_REQUIRED';

describe('every mutating admin route, against ADR 0081', () => {
  it('SE-13: every mutating route is classified; those that ask are the list, and nothing else asks', async () => {
    const registered = s.routes.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.url}`);
    expect(new Set(registered).size).toBe(registered.length);
    expect(registered.filter((r) => !(r in ROUTES))).toEqual([]);
    expect(Object.keys(ROUTES).filter((r) => !registered.includes(r))).toEqual([]);
    const asks = Object.entries(ROUTES)
      .filter(([, r]) => r.kind === 'asks')
      .map(([k]) => k);
    expect([...asks].sort()).toEqual([...STEP_UP_ROUTES].sort());
    const wrong: string[] = [];
    for (const [key, r] of Object.entries(ROUTES)) {
      if (r.kind === 'no' || !registered.includes(key)) continue;
      const [method, url] = key.split(' ') as [string, string];
      const res = await owner.call(method, fill(url, r.params), r.body ?? {});
      if (asked(res) !== (r.kind === 'asks'))
        wrong.push(`${key} (${r.kind}) → ${res.status} ${res.text.slice(0, 160)}`);
    }
    expect(wrong).toEqual([]);
  });

  it('SE-14: what asked only for a loosening: a connection’s scope now asks both ways, the rest neither way', async () => {
    const out: Record<string, number | string> = {};
    const code = async (method: string, path: string, body: unknown) => {
      const r = await owner.call(method, `/api/admin${path}`, body);
      return asked(r) ? 'asks' : r.status;
    };
    const read = s.policy.commands.createProfile('owner', {
      label: 'r4 se14 read',
      kind: 'other',
      scope: 'read',
    });
    const write = s.policy.commands.createProfile('owner', {
      label: 'r4 se14 write',
      kind: 'other',
      scope: 'write',
    });
    const pat = s.services.pats.create({ name: 'r4 se14', profileId: read.id });
    // A connection's scope, either way (ADR 0081: it is a credential change).
    out.defaultScopeRaise = await code('PUT', '/clients/default-scope', {
      scope: 'write',
      confirmRaise: true,
    });
    out.defaultScopeLower = await code('PUT', '/clients/default-scope', { scope: 'read' });
    out.connectionToWrite = await code('PUT', `/clients/connections/${pat.pat.id}/profile`, {
      profileId: write.id,
    });
    out.connectionDown = await code('PUT', `/clients/connections/${pat.pat.id}/profile`, {
      profileId: read.id,
    });
    out.newProfileWithScope = await code('POST', '/clients/profiles', {
      label: 'r4 se14 new',
      kind: 'other',
      scope: 'propose',
    });
    out.newProfileAtDefault = await code('POST', '/clients/profiles', {
      label: 'r4 se14 new 2',
      kind: 'other',
    });
    // The rest: neither way.
    out.sweepOverrideOn = await code('PUT', '/maintenance/assign-block-ids-sweep/override', { on: true });
    out.sweepOverrideOff = await code('PUT', '/maintenance/assign-block-ids-sweep/override', { on: false });
    out.backupJobOff = await code('POST', '/maintenance/snapshot-full/disable', {});
    out.ordinaryJobOff = await code('POST', '/maintenance/journal-prune/disable', {});
    out.projectSetting = await code('PUT', `/projects/${project}/settings`, {
      key: 'charactersRootId',
      value: 'r4root001',
    });
    out.fileSourceBackToDefault = await code('PUT', `/projects/${project}/settings`, {
      key: 'fileSourceEnabled',
      value: null,
    });
    out.fileSourceOff = await code('PUT', `/projects/${project}/settings`, {
      key: 'fileSourceEnabled',
      value: false,
    });
    out.forcedRetry = await code('POST', `/jobs/job_r4x/steps/0/retry?project=${project}`, { force: true });
    out.normalRetry = await code('POST', `/jobs/job_r4x/steps/0/retry?project=${project}`, { force: false });
    out.retagBatchOf11 = await code('POST', '/tagging/batches', {
      runId: 'rtg_0123456789abcdef',
      pageIds: Array.from({ length: 11 }, (_, i) => `r4page${i}`),
      confirm: true,
    });
    const credential = [
      'defaultScopeRaise',
      'defaultScopeLower',
      'connectionToWrite',
      'connectionDown',
      'newProfileWithScope',
      'newProfileAtDefault',
    ];
    for (const k of credential) expect(out[k], k).toBe('asks');
    for (const k of Object.keys(out).filter((k) => !credential.includes(k)))
      expect(out[k], k).not.toBe('asks');
  });
});
