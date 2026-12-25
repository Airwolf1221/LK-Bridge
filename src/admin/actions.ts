/**
 * Every state-changing admin action, in one place. A route never touches the database itself: it validates its input
 * and calls one of these, and each one goes through the owner command layer (`policy.commands`) or the runtime settings
 * functions, and leaves an `audit_log` row (which also emits a `policy` event on the dashboard's stream). The commands
 * audit themselves; settings are audited here. W7a.5 (ADR 0145): the job engine's actions (jobs, errors, writers, the
 * writes brakes, read-only mode), the proposals' and the LegendKeeper models' (tree, assets, canon rules) went with it.
 */
import { randomToken, safeEqual } from '../auth/crypto.js';
import { MIN_PASSWORD_LENGTH } from '../auth/cli/setup-owner.js';
import { hashPassword } from '../auth/password.js';
import type { PatView } from '../auth/pats.js';
import { verifyTotp } from '../auth/totp.js';
import { plausibleApiKey } from '../config/check.js';
import { ProjectChangeError, type KeyProbe } from '../projects/registry.js';
import { keyHint } from '../secrets/crypto.js';
import { readWikiRecord } from '../wiki/installation.js';
import type { Profile, Scope } from '../policy/index.js';
import { SettingValueError, assertSettingApplies, parseSettingValue } from '../projects/index.js';
import { bulkOrderMessage } from '../config/floors.js';
import { AdminHttpError } from './http.js';
import {
  SETTING_KEYS,
  contactEmailSchema,
  readStoredSettings,
  dayFloorsSchema,
  reserveFloorsSchema,
  tierLimitsSchema,
  withBulk,
  writeStoredSetting,
  type FloorsInForce,
  type DayReserveFloors,
  type ReserveFloors,
  type TierLimitOverrides,
} from './runtime-settings.js';
import type { AdminDeps } from './types.js';

const OWNER = 'owner' as const;
const SCOPE_RANK: Readonly<Record<Scope, number>> = { read: 0, write: 1 };

export type AdminActions = ReturnType<typeof createAdminActions>;

const archivedError = (name: string) =>
  new AdminHttpError(
    409,
    'PROJECT_ARCHIVED',
    `Project "${name}" was removed: its history is kept read-only. Add it again (with a key of the same LegendKeeper project) to change it.`,
  );

/** OPS2: a checked key waits this long for the owner's confirmation (in memory only, bound to the session). */
const KEY_CHECK_TTL_MS = 5 * 60_000;

/** A checked key waiting for confirmation. The key itself never leaves the server again. */
interface PendingKeyCheck {
  readonly id: string;
  readonly sessionHash: string;
  readonly kind: 'add' | 'replace';
  readonly name: string;
  readonly apiKey: string;
  readonly probe: KeyProbe;
  readonly expiresAt: number;
}

/** What a key check shows the owner before anything is stored: never the key, only its last four characters. */
export interface KeyCheckView {
  readonly checkId: string;
  readonly kind: 'add' | 'replace';
  readonly name: string;
  readonly lkProjectId: string;
  readonly lkProjectName: string | null;
  readonly role: KeyProbe['role'];
  readonly keyHint: string;
  readonly expiresAt: number;
}

export function createAdminActions(d: AdminDeps) {
  const { projects, policy } = d.runtime;
  const store = policy.store;
  const cmd = policy.commands;
  const audit = (action: string, target: string | null, before?: unknown, after?: unknown) =>
    store.audit(OWNER, action, target, before, after);
  // ------------------------------------------------------------------------------- OPS2: keys and the owner
  const { owner, credentials } = d.services;
  /** DASH-4 (brief #326): whether the project holds the wiki (the open one, or the one bridge.db records). */
  const holdsWiki = (name: string): boolean => {
    if (readWikiRecord(projects.store.db)?.slug === name) return true;
    const svc = d.runtime.wiki?.wiki();
    if (!svc) return false;
    try {
      svc.wiki(name);
      return true;
    } catch {
      return false;
    }
  };
  const nowMs = d.now ?? Date.now;
  const pendingChecks = new Map<string, PendingKeyCheck>();
  const sweepChecks = () => {
    const now = nowMs();
    for (const [k, v] of pendingChecks) if (v.expiresAt <= now) pendingChecks.delete(k);
  };
  /** The key as typed: surrounding whitespace removed; anything else wrong is refused without echoing it. */
  const cleanKey = (raw: string): string => {
    const key = raw.trim();
    if (!plausibleApiKey(key)) {
      throw new AdminHttpError(
        400,
        'INVALID_KEY_FORMAT',
        'That does not look like a LegendKeeper API key (one token of letters, digits and - . _ ~ + /, 16 to 512 characters). Paste it again, without spaces or quotes.',
      );
    }
    return key;
  };
  const checkKey = async (
    sessionHash: string,
    kind: 'add' | 'replace',
    name: string,
    rawKey: string,
  ): Promise<KeyCheckView> => {
    const apiKey = cleanKey(rawKey);
    let probe: KeyProbe;
    try {
      probe = await projects.probeKey(apiKey);
    } catch (e) {
      audit('project.key_check', name, undefined, {
        kind,
        keyHint: keyHint(apiKey),
        outcome: e instanceof ProjectChangeError ? e.code : 'ERROR',
      });
      throw e;
    }
    if (kind === 'replace') {
      const p = projects.find(name);
      if (p?.id && p.id !== probe.id) {
        audit('project.key_check', name, undefined, {
          kind,
          keyHint: keyHint(apiKey),
          lkProjectId: probe.id,
          outcome: 'KEY_WRONG_PROJECT',
        });
        throw new ProjectChangeError(
          'KEY_WRONG_PROJECT',
          `This key belongs to LegendKeeper project ${probe.id}${probe.displayName ? ` ("${probe.displayName}")` : ''}, not to "${name}" (LegendKeeper project ${p.id}). Nothing was changed.`,
        );
      }
    }
    sweepChecks();
    if (pendingChecks.size >= 20) pendingChecks.delete(pendingChecks.keys().next().value!);
    const check: PendingKeyCheck = {
      id: randomToken(18),
      sessionHash,
      kind,
      name,
      apiKey,
      probe,
      expiresAt: nowMs() + KEY_CHECK_TTL_MS,
    };
    pendingChecks.set(check.id, check);
    audit('project.key_check', name, undefined, {
      kind,
      keyHint: keyHint(apiKey),
      lkProjectId: probe.id,
      role: probe.role,
      outcome: 'ok',
    });
    return {
      checkId: check.id,
      kind,
      name,
      lkProjectId: probe.id,
      lkProjectName: probe.displayName,
      role: probe.role,
      keyHint: keyHint(apiKey),
      expiresAt: check.expiresAt,
    };
  };

  return {
    // ------------------------------------------------------------------------------------------- projects
    /** DASH-4 (brief #326): whether the project holds the wiki, so it can't be removed (the Projects page says so). */
    projectHoldsWiki: holdsWiki,
    /** v2 A1: a project's own read-only flag (true overrides the bridge-wide flag for that project). Audited. */
    setProjectReadOnly(projectId: string, value: boolean) {
      const before = projects.find(projectId);
      if (!before?.id) throw new AdminHttpError(404, 'UNKNOWN_PROJECT', `No project ${projectId}`);
      if (before.status === 'archived') throw archivedError(before.name);
      const after = projects.setReadOnly(before.id, value);
      audit(
        'project.set_read_only',
        before.name,
        { readOnly: before.readOnly },
        { readOnly: after?.readOnly ?? value },
      );
      return after;
    },
    /**
     * v3 F2 (ADR 0049 decision 3): stores the default project ("Make default"; the route asks for a fresh
     * re-authentication). Audited `project.make_default`. No restart: the registry answers from the stored default at
     * once, unless LK_DEFAULT_PROJECT overrides it (the page then says so).
     */
    makeDefaultProject(name: string) {
      const before = projects.find(name);
      if (!before || before.status === 'archived')
        throw new AdminHttpError(
          404,
          'UNKNOWN_PROJECT',
          `No project ${name.slice(0, 64)} to make the default`,
        );
      const was = projects.storedDefault;
      const after = projects.makeDefault(before.name);
      if (!after)
        throw new AdminHttpError(
          409,
          'PROJECT_NOT_SERVED',
          `Project "${before.name}" is not served now, so it cannot be the default.`,
        );
      audit('project.make_default', before.name, { storedDefault: was }, { storedDefault: before.name });
      return {
        project: after,
        default: projects.defaultProject().name,
        storedDefault: projects.storedDefault,
        envOverride: projects.envOverride,
      };
    },
    /** v2 A1: checks a configured project's key again now (after the owner fixed the env file and restarted, or LK). */
    async verifyProject(name: string) {
      const before = projects.byConfiguredName(name);
      if (!before) throw new AdminHttpError(404, 'UNKNOWN_PROJECT', `No configured project ${name}`);
      const after = await projects.verify(before.name);
      audit('project.verify', before.name, { status: before.status }, { status: after?.status ?? null });
      return after;
    },

    /**
     * v2 A2: one project setting (the AI REPOSITORY root, the names the tree reads, the sweep switch, …). `null` clears
     * it. Validated like `npm run projects -- set`; audited as `project.set_setting` with the old and new value.
     */
    setProjectSetting(ref: string, key: string, value: unknown) {
      const before = projects.find(ref);
      if (!before?.id) throw new AdminHttpError(404, 'UNKNOWN_PROJECT', `No project ${ref} with stored data`);
      if (before.status === 'archived') throw archivedError(before.name);
      let parsed: string | number | boolean | null;
      try {
        parsed = parseSettingValue(key, value);
        assertSettingApplies(key, parsed, before);
      } catch (e) {
        if (e instanceof SettingValueError) throw new AdminHttpError(400, 'INVALID_SETTING', e.message);
        throw e;
      }
      const old = (before.settings as Record<string, unknown>)[key];
      const after = projects.setSetting(before.id, key, parsed);
      audit('project.set_setting', before.name, { key, value: old ?? null }, { key, value: parsed });
      return after;
    },

    // ------------------------------------------------------------------------- OPS2: projects and their keys
    /** Checks a new project's key with LegendKeeper; nothing is stored until `confirmKeyCheck`. */
    checkNewProjectKey(sessionHash: string, name: string, apiKey: string): Promise<KeyCheckView> {
      const n = name.trim().toLowerCase();
      if (projects.find(n) && projects.find(n)?.status !== 'archived') {
        throw new ProjectChangeError('NAME_TAKEN', `There is already a project called "${n}".`);
      }
      return checkKey(sessionHash, 'add', n, apiKey);
    },
    /** Checks a replacement key: it must belong to the same LegendKeeper project. Nothing is stored yet. */
    checkReplacementKey(sessionHash: string, name: string, apiKey: string): Promise<KeyCheckView> {
      const p = projects.find(name);
      if (!p || p.status === 'archived') {
        throw new ProjectChangeError('NOT_FOUND', `There is no project "${name.slice(0, 64)}".`);
      }
      return checkKey(sessionHash, 'replace', p.name, apiKey);
    },
    /** Stores a checked key (adds the project, or replaces its key) after the owner confirmed what the check showed. */
    confirmKeyCheck(sessionHash: string, checkId: string) {
      sweepChecks();
      const c = pendingChecks.get(checkId);
      if (!c || !safeEqual(c.sessionHash, sessionHash)) {
        throw new AdminHttpError(
          404,
          'CHECK_NOT_FOUND',
          'That key check has expired or was already used. Paste the key and check it again.',
        );
      }
      pendingChecks.delete(checkId);
      if (c.kind === 'add') {
        const view = projects.addProject({ name: c.name, apiKey: c.apiKey, probe: c.probe });
        audit('project.add', view.name, undefined, {
          lkProjectId: c.probe.id,
          lkProjectName: c.probe.displayName,
          role: c.probe.role,
          keyHint: keyHint(c.apiKey),
        });
        return { project: view, reminder: null };
      }
      const { view, oldHint } = projects.replaceKey({ name: c.name, apiKey: c.apiKey, probe: c.probe });
      audit(
        'project.replace_key',
        view.name,
        { keyHint: oldHint },
        { keyHint: keyHint(c.apiKey), lkProjectId: c.probe.id, role: c.probe.role },
      );
      return {
        project: view,
        reminder: `Now revoke the old key${oldHint ? ` (ending ${oldHint})` : ''} in LegendKeeper: Project Settings, Developers, API Keys. The bridge no longer uses it, but it still works until it is revoked.`,
      };
    },
    /**
     * Removes (archives) a project and deletes its stored key. (W7a.5, ADR 0145: no jobs or proposals can keep it now.)
     */
    removeProject(name: string) {
      const before = projects.find(name);
      if (!before || before.status === 'archived') {
        throw new ProjectChangeError('NOT_FOUND', `There is no project "${name.slice(0, 64)}" to remove.`);
      }
      // DASH-4 (brief #326): the project that holds the wiki stays (removed, every agent call would fail).
      if (holdsWiki(before.name)) {
        throw new ProjectChangeError(
          'HOLDS_WIKI',
          `Project "${before.name}" holds the wiki, so it can’t be removed: the wiki is the canon, and every agent’s call goes to it. Nothing was changed.`,
        );
      }
      const after = projects.removeProject(before.name);
      audit(
        'project.remove',
        before.name,
        { keyHint: before.keyHint, keySource: before.keySource },
        {
          lkProjectId: before.id,
          archived: true,
          keyDeleted: true,
        },
      );
      return { project: after };
    },

    // ------------------------------------------------------------------------- OPS2: the owner's account
    /**
     * Re-confirms the owner on this session (OPS2). ADR 0062: the step-up, the authenticator code (or a recovery code)
     * when it is on, else the password; it lasts `AUTH_STEP_UP_WINDOW_SECONDS` (ADR 0081: 12 hours). Audited.
     */
    async reauthenticate(sessionToken: string, input: { password?: string; totp?: string }, ip: string) {
      const r = await owner.reauthenticate({
        sessionToken,
        password: input.password,
        totp: input.totp,
        ip,
      });
      if (r.ok) {
        audit('owner.reauth', null, undefined, { ok: true });
        return { until: (r.at + owner.stepUpWindowSeconds) * 1000 };
      }
      audit('owner.reauth', null, undefined, { ok: false, reason: r.reason });
      if (r.reason === 'rate_limited') {
        throw new AdminHttpError(
          429,
          'RATE_LIMITED',
          `Too many failed attempts. Try again in ${Math.ceil(r.retryAfterSeconds / 60)} minute(s).`,
          { retryAfterSeconds: r.retryAfterSeconds },
        );
      }
      if (r.reason === 'unavailable') throw new AdminHttpError(503, 'CREDENTIALS_UNAVAILABLE', r.message);
      if (r.reason === 'no_session') {
        throw new AdminHttpError(401, 'UNAUTHENTICATED', 'Sign in as the owner to use the dashboard.');
      }
      throw new AdminHttpError(401, 'REAUTH_FAILED', 'Those details were not recognised.');
    },
    /** Changes the owner's password; every other dashboard session is signed out. Audited (no value). */
    async changePassword(
      sessionToken: string,
      input: { currentPassword: string; newPassword: string },
      ip: string,
    ) {
      const pw = input.newPassword;
      if (pw.length < MIN_PASSWORD_LENGTH || pw.length > 1024) {
        throw new AdminHttpError(
          400,
          'WEAK_PASSWORD',
          `The new password must be at least ${MIN_PASSWORD_LENGTH} characters (and at most 1024).`,
        );
      }
      const current = await owner.checkPassword(input.currentPassword, ip);
      if (!current.ok) {
        audit('owner.password_change', null, undefined, { ok: false, reason: current.reason });
        if (current.reason === 'rate_limited') {
          throw new AdminHttpError(
            429,
            'RATE_LIMITED',
            `Too many failed attempts. Try again in ${Math.ceil(current.retryAfterSeconds / 60)} minute(s).`,
          );
        }
        if (current.reason === 'unavailable')
          throw new AdminHttpError(503, 'CREDENTIALS_UNAVAILABLE', current.message);
        throw new AdminHttpError(401, 'WRONG_PASSWORD', 'The current password is not right.');
      }
      if (input.newPassword === input.currentPassword) {
        throw new AdminHttpError(400, 'SAME_PASSWORD', 'The new password is the same as the current one.');
      }
      const hash = await hashPassword(pw);
      credentials.setPasswordHash(hash);
      const signedOut = owner.revokeOtherSessions(sessionToken);
      d.services.event('password.changed', { other_sessions_signed_out: signedOut });
      audit('owner.password_change', null, undefined, { ok: true, otherSessionsSignedOut: signedOut });
      return { otherSessionsSignedOut: signedOut };
    },
    /** Starts enrolling an authenticator: a new secret, shown once (QR code and text), held until confirmed. */
    beginTotp(sessionHash: string) {
      if (credentials.totp().state !== 'off') {
        throw new AdminHttpError(
          409,
          'TOTP_ALREADY_ON',
          'An authenticator is already set up. Remove it first to enrol another.',
        );
      }
      const secret = credentials.beginTotp(sessionHash);
      audit('owner.totp_enrol_start', null);
      return { secret, account: d.services.config.owner.username, issuer: 'LK-Bridge' };
    },
    /** Confirms the enrolment with a code from the app; returns the recovery codes, shown once. */
    confirmTotp(sessionHash: string, code: string) {
      const secret = credentials.pendingTotp(sessionHash);
      if (!secret) {
        throw new AdminHttpError(
          409,
          'NO_ENROLMENT',
          'There is no enrolment waiting (it lasts 10 minutes). Start again.',
        );
      }
      const now = d.services.now();
      const step = verifyTotp(secret, code.replace(/\s+/g, ''), now);
      if (step === undefined || !d.services.store.claimTotpStep(step, now)) {
        audit('owner.totp_enable', null, undefined, { ok: false });
        throw new AdminHttpError(
          400,
          'WRONG_CODE',
          'That code does not match. Check the time on your phone and try the next code.',
        );
      }
      const recoveryCodes = credentials.enableTotp(sessionHash);
      d.services.event('totp.enabled', { recovery_codes: recoveryCodes.length });
      audit('owner.totp_enable', null, undefined, { ok: true, recoveryCodes: recoveryCodes.length });
      return { recoveryCodes };
    },
    removeTotp() {
      if (credentials.totp().state === 'off') {
        throw new AdminHttpError(409, 'TOTP_OFF', 'No authenticator is set up.');
      }
      credentials.disableTotp();
      d.services.event('totp.removed', {});
      audit('owner.totp_remove', null, undefined, { ok: true });
    },
    regenerateRecoveryCodes() {
      if (credentials.totp().state !== 'on') {
        throw new AdminHttpError(
          409,
          'TOTP_OFF',
          'Recovery codes belong to an authenticator; set one up first.',
        );
      }
      const recoveryCodes = credentials.regenerateRecoveryCodes();
      d.services.event('recovery_codes.regenerated', { count: recoveryCodes.length });
      audit('owner.recovery_codes_regenerate', null, undefined, { count: recoveryCodes.length });
      return { recoveryCodes };
    },

    // ----------------------------------------------------------------------------------------- settings
    /**
     * Reserve floors are bridge-wide: every project's governor gets the same (v2 A1). v3 F9 (ADR 0074): a value without
     * `bulk` leaves the bulk floor to the environment (or the default, raised to the maintenance floor); an explicit
     * bulk floor (saved here, or the environment's) below the maintenance floor is refused, naming both. Returns the
     * four floors in force.
     */
    setReserveFloors(value: ReserveFloors | null): FloorsInForce {
      const refuse = (message: string) => new AdminHttpError(400, 'INVALID_INPUT', message);
      const env = d.runtime.envConfig.governor;
      let next: FloorsInForce;
      if (value === null) next = env.reserveFloors;
      else {
        const parsed = reserveFloorsSchema.safeParse(value);
        if (!parsed.success) throw refuse(parsed.error.issues.map((i) => i.message).join('; '));
        if (
          parsed.data.bulk === undefined &&
          env.bulkFloorSet !== null &&
          env.bulkFloorSet < parsed.data.maintenance
        )
          throw refuse(
            `${bulkOrderMessage(parsed.data.maintenance, env.bulkFloorSet)} The bulk floor is RESERVE_FLOOR_BULK in ` +
              'the environment: give a bulk floor here too, or lower the maintenance floor.',
          );
        next = withBulk(parsed.data, env.bulkFloorSet);
      }
      const governors = projects.clients().map((c) => c.client.governor);
      const before = governors[0]?.settings.reserveFloors ?? null;
      try {
        // Validated once (the same floors for all), then applied to each.
        for (const g of governors)
          g.setReserveFloors({ P1: next.interactive, P2: next.job, P3: next.maintenance, P4: next.bulk });
      } catch (e) {
        throw refuse(e instanceof Error ? e.message : 'Invalid reserve floors');
      }
      writeStoredSetting(store.db, SETTING_KEYS.reserveFloors, value, OWNER, store.now());
      audit('budget.set_reserve_floors', null, before, governors[0]?.settings.reserveFloors ?? next);
      return next;
    },
    /**
     * v3 F9 amendment 1 (ADR 0074): the daily tier's floors, bridge-wide like the floors (every project's governor gets
     * the same). All four together, in order (interactive <= job <= maintenance <= bulk), refused otherwise; `null`
     * goes back to the environment's (RESERVE_DAY_FLOOR_*, or the defaults). Returns the day floors in force.
     */
    setDayReserveFloors(value: DayReserveFloors | null): DayReserveFloors {
      const refuse = (message: string) => new AdminHttpError(400, 'INVALID_INPUT', message);
      let next: DayReserveFloors;
      if (value === null) next = d.runtime.envConfig.governor.dayReserveFloors;
      else {
        const parsed = dayFloorsSchema.safeParse(value);
        if (!parsed.success) throw refuse(parsed.error.issues.map((i) => i.message).join('; '));
        next = parsed.data;
      }
      const governors = projects.clients().map((c) => c.client.governor);
      const before = governors[0]?.settings.dayReserveFloors ?? null;
      try {
        for (const g of governors)
          g.setDayReserveFloors({ P1: next.interactive, P2: next.job, P3: next.maintenance, P4: next.bulk });
      } catch (e) {
        throw refuse(e instanceof Error ? e.message : 'Invalid day floors');
      }
      writeStoredSetting(store.db, SETTING_KEYS.dayReserveFloors, value, OWNER, store.now());
      audit('budget.set_day_reserve_floors', null, before, governors[0]?.settings.dayReserveFloors ?? next);
      return next;
    },
    /** The contact email on the public /privacy page. Applies at once; null removes the line. */
    setContactEmail(value: string | null): void {
      const v = value === null ? null : contactEmailSchema.parse(value);
      const before = writeStoredSetting(store.db, SETTING_KEYS.contactEmail, v, OWNER, store.now());
      audit(
        'settings.contact_email',
        null,
        { stored: before ?? null },
        { stored: v, appliesAt: 'immediately' },
      );
    },
    setTierLimits(value: TierLimitOverrides | null): void {
      const v = value === null ? null : tierLimitsSchema.parse(value);
      const stored = v && Object.keys(v).length > 0 ? v : null;
      const before = writeStoredSetting(store.db, SETTING_KEYS.tierLimits, stored, OWNER, store.now());
      audit('settings.tier_limits', null, { stored: before ?? null }, { stored, appliesAt: 'restart' });
    },
    storedSettings: () => readStoredSettings(store.db),

    // ------------------------------------------------------------------------------------ clients & access
    createProfile: (input: Parameters<typeof cmd.createProfile>[1]): Profile =>
      cmd.createProfile(OWNER, input),
    deleteProfile: (profileId: string): Profile => cmd.deleteProfile(OWNER, profileId),
    setScope(profileId: string, scope: Scope, confirmRaise: boolean): Profile {
      const current = cmd.listProfiles(OWNER).find((p) => p.id === profileId);
      if (current && SCOPE_RANK[scope] > SCOPE_RANK[current.scope] && !confirmRaise) {
        throw new AdminHttpError(
          409,
          'CONFIRMATION_REQUIRED',
          `Raising "${current.label}" from ${current.scope} to ${scope} changes what every connection on it can do. Confirm to continue.`,
        );
      }
      return cmd.setScope(OWNER, profileId, scope);
    },
    setShowLowLevelTools: (profileId: string, show: boolean): Profile =>
      cmd.setShowLowLevelTools(OWNER, profileId, show),
    setDefaultScope(scope: Scope, confirmRaise: boolean): Scope {
      const current = cmd.getDefaultScope(OWNER);
      if (SCOPE_RANK[scope] > SCOPE_RANK[current] && !confirmRaise) {
        throw new AdminHttpError(
          409,
          'CONFIRMATION_REQUIRED',
          `New connections would start at ${scope} instead of ${current}. Confirm to continue.`,
        );
      }
      return cmd.setDefaultScope(OWNER, scope);
    },
    setConnectionProfile: (connectionId: string, profileId: string) =>
      cmd.setConnectionProfile(OWNER, connectionId, profileId),
    revokeConnection: (connectionId: string) => cmd.revoke(OWNER, connectionId),
    // ADR 0033: removal (with tombstones, audited by the command layer), stale revocation and the two settings.
    removeConnection: (connectionId: string) => cmd.removeConnection(OWNER, connectionId),
    removeInactiveConnections: () => cmd.removeInactiveConnections(OWNER),
    revokeStaleConnections: (profileId: string) => {
      const revoked = cmd.revokeStaleConnections(OWNER, profileId);
      return { revoked: revoked.length, ids: revoked };
    },
    setAutoRemoveDays: (days: number) => cmd.setAutoRemoveDays(OWNER, days),
    setStaleAfterDays: (days: number) => cmd.setStaleAfterDays(OWNER, days),
    /** The token is in the result once and nowhere else: the audit row and events carry no secret. */
    createPat(input: { name: string; profileId: string; expiresInDays?: number }): {
      token: string;
      pat: PatView;
    } {
      if (!cmd.listProfiles(OWNER).some((p) => p.id === input.profileId)) {
        throw new AdminHttpError(404, 'PROFILE_NOT_FOUND', `No profile ${input.profileId}`);
      }
      let created;
      try {
        created = d.services.pats.create({
          name: input.name,
          profileId: input.profileId,
          ...(input.expiresInDays !== undefined ? { expiresInDays: input.expiresInDays } : {}),
        });
      } catch (e) {
        throw new AdminHttpError(
          400,
          'INVALID_INPUT',
          e instanceof Error ? e.message : 'Invalid token request',
        );
      }
      store.bump();
      audit('pat.create', created.pat.id, undefined, {
        name: created.pat.name,
        profileId: created.pat.profileId,
        expiresAt: created.pat.expiresAt,
        hint: created.pat.hint,
      });
      return created;
    },
  };
}
