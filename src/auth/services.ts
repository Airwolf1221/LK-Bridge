import type { FastifyBaseLogger } from 'fastify';
import type { AuthConfig } from '../config/auth.js';
import type { Db } from '../db/open.js';
import type { ApplicationRef } from './application.js';
import { BearerGuard } from './bearer.js';
import { CimdFetcher } from './cimd.js';
import { ClientAssertionVerifier, JwksCache, createJwksFetcher } from './client-assertion.js';
import { ClientService } from './clients.js';
import { OwnerCredentials } from './credentials.js';
import type { SecretStore } from '../secrets/store.js';
import { type KeyRing, deriveKeys, hashSecret, randomToken } from './crypto.js';
import { type AuthEventLogger, createAuthEventLogger } from './events.js';
import { type LoginLimits, OwnerAuth } from './owner.js';
import { PatService } from './pats.js';
import { SlidingWindowLimiter } from './rate-limit.js';
import { type JsonFetcher, createSafeJsonFetcher } from './safe-fetch.js';
import { AuthStore } from './store.js';
import { TokenService } from './tokens.js';

/** An authorization request waiting for the owner's decision. Held in memory only. */
export interface PendingConsent {
  readonly id: string;
  readonly sessionHash: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly redirectUriProvided: boolean;
  readonly codeChallenge: string;
  readonly scopes: readonly string[];
  readonly resource: string;
  readonly state: string | undefined;
  readonly expiresAt: number;
}

/** Who a consent request that is no longer waiting was for (to name the application on the error page). */
export interface EndedConsent {
  readonly sessionHash: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly endedAt: number;
}

/** How long, in seconds, the bridge remembers whom a finished consent request was for. */
const ENDED_KEEP_SECONDS = 3600;

export class PendingConsents {
  private readonly items = new Map<string, PendingConsent>();
  private readonly ended = new Map<string, EndedConsent>();

  constructor(
    private readonly ttlSeconds: number,
    private readonly now: () => number,
  ) {}

  create(p: Omit<PendingConsent, 'id' | 'expiresAt'>): PendingConsent {
    this.sweep();
    if (this.items.size >= 1000) {
      const oldest = this.items.keys().next().value;
      if (oldest !== undefined) this.items.delete(oldest);
    }
    const item = { ...p, id: randomToken(18), expiresAt: this.now() + this.ttlSeconds };
    this.items.set(item.id, item);
    return item;
  }

  get(id: string | undefined): PendingConsent | undefined {
    if (!id) return undefined;
    const item = this.items.get(id);
    if (!item) return undefined;
    if (item.expiresAt <= this.now()) {
      this.finish(item);
      return undefined;
    }
    return item;
  }

  /** The request was answered (or abandoned): it is gone, and only whom it was for is kept, for a while. */
  delete(id: string): void {
    const item = this.items.get(id);
    if (item) this.finish(item);
  }

  /** Whom a request that is no longer waiting was for, if it was this session's and is still remembered. */
  endedFor(id: string | undefined, sessionHash: string): EndedConsent | undefined {
    if (!id) return undefined;
    const e = this.ended.get(id);
    if (!e) return undefined;
    if (e.endedAt + ENDED_KEEP_SECONDS <= this.now()) {
      this.ended.delete(id);
      return undefined;
    }
    return e.sessionHash === sessionHash ? e : undefined;
  }

  private finish(item: PendingConsent): void {
    this.items.delete(item.id);
    if (this.ended.size >= 1000) {
      const oldest = this.ended.keys().next().value;
      if (oldest !== undefined) this.ended.delete(oldest);
    }
    this.ended.set(item.id, {
      sessionHash: item.sessionHash,
      clientId: item.clientId,
      redirectUri: item.redirectUri,
      endedAt: this.now(),
    });
  }

  private sweep(): void {
    const now = this.now();
    for (const item of [...this.items.values()]) if (item.expiresAt <= now) this.finish(item);
    for (const [id, e] of this.ended) if (e.endedAt + ENDED_KEEP_SECONDS <= now) this.ended.delete(id);
  }
}

/** A profile the owner can pick on the consent screen. */
export interface ProfileOption {
  readonly id: string;
  readonly label: string;
  readonly kind: string;
  readonly scope: string;
  /** Active connections (grants and PATs) on this profile, for the scope-change warning. */
  readonly connections?: number;
}

/** An active connection of the application being approved, offered for replacement on the consent page. */
export interface ExistingConnection {
  readonly id: string;
  readonly label: string;
  readonly type: 'grant' | 'pat';
  /** The profile's label, or null for a connection without one. */
  readonly profile: string | null;
  /** Unix milliseconds. */
  readonly createdAt: number;
  readonly lastUsedAt: number | null;
}

/** The scope the consent form submits when the owner does not choose one: the chosen profile's current scope. */
export const KEEP_SCOPE = 'keep';

/** The owner's choice on the consent screen: an existing profile, or a new one; and its scope. */
export interface ConsentProfileChoice {
  /** An existing profile id, or `new`. */
  readonly profileId: string;
  readonly newLabel?: string;
  readonly newKind?: string;
  /**
   * `read`, `propose` or `write`, or `keep` (hotfix, ADR 0033): the chosen existing profile's current scope, or the
   * default scope for a new profile. `keep` never asks for the scope-change confirmation.
   */
  readonly scope: string;
  /**
   * Set by the confirmation page: `<profileId>:<from>:<to>`. A change to an EXISTING profile's scope is applied only
   * when this matches exactly (v1.0.1, F-15), so it always takes an explicit, confirmed choice.
   */
  readonly confirmScopeChange?: string;
  /**
   * CR-2026-11-R4 (ADR 0062 decision 5): the owner has stepped up on this session within the window (the authenticator
   * code, or the password without one). Without it, a choice that lets a connection do more (`StepUpToConfirm`) is not
   * applied: the result asks for the step-up.
   */
  readonly steppedUp?: boolean;
}

/**
 * CR-2026-11-R4 (ADR 0062 decision 5): a choice on the consent page that needs the step-up first, as the dashboard's own
 * routes do: `raise`, an existing profile's scope raised; `new_profile`, a new profile given a scope above the default
 * for new connections; `write`, a connection on a profile at scope `write` (a credential that writes, like a token).
 */
export interface StepUpToConfirm {
  readonly why: 'raise' | 'new_profile' | 'write';
  /** The profile's label (a new profile's, as entered). */
  readonly label: string;
  /** Its scope now; null for a new profile. */
  readonly from: string | null;
  /** The connection's scope once the choice is applied. */
  readonly to: string;
  /** The scope new connections start at (the configured default). */
  readonly defaultScope: string;
}

/** A scope change on an existing profile that the owner has not yet confirmed. */
export interface ScopeChangeToConfirm {
  readonly profileId: string;
  readonly label: string;
  readonly from: string;
  readonly to: string;
  /** Active connections on the profile (all of them change). */
  readonly connections: number;
  /** The value the confirmation form sends back as `confirm_scope_change`. */
  readonly token: string;
}

export type ConsentApplyResult =
  | { ok: true; profileId: string }
  | { ok: false; error: string }
  | { ok: false; confirm: ScopeChangeToConfirm }
  /** CR-2026-11-R4: nothing was applied; the owner steps up first (`ConsentProfileChoice.steppedUp`). */
  | { ok: false; stepUp: StepUpToConfirm };

/**
 * The policy layer's side of consent (implemented in src/policy/consent.ts). The owner, signed in, picks the profile
 * a new connection acts under and that profile's scope. Without it, consent behaves as in chunk 4 (no profile).
 */
export interface ConsentProfiles {
  readonly kinds: readonly string[];
  readonly scopes: readonly string[];
  options(): readonly ProfileOption[];
  /** The scope a NEW profile gets unless the owner chooses another (the configured default, `read` out of the box). */
  defaultScope(): string;
  /** The suggested profile for a redirect URI (claude.ai/claude.com → claude, chatgpt.com → chatgpt, loopback → claude-code). */
  suggest(redirectUri: string): { readonly kind: string; readonly label: string };
  /**
   * Applies the owner's choice (creates the profile, or sets an existing profile's scope, audited). A change to an
   * existing profile's scope without a matching `confirmScopeChange` is not applied: the result asks for confirmation.
   * CR-2026-11-R4: nor is a choice that needs the step-up, without `steppedUp`: the result asks for the step-up.
   */
  apply(choice: ConsentProfileChoice): ConsentApplyResult;
  /** CR-2026-11-R4: records a step-up made on the consent page (audited `owner.reauth`, as the dashboard's). */
  recordStepUp?(r: { readonly ok: boolean; readonly reason?: string }): void;
  /** The profile id a PAT created without one gets. */
  defaultPatProfileId(): string;
  /**
   * Hotfix (ADR 0033): the ACTIVE grants of the same application as `app` (see ./application.ts), newest first, which
   * the consent page offers to replace.
   */
  existingConnections(app: ApplicationRef): readonly ExistingConnection[];
  /**
   * Hotfix (ADR 0033): called once, when an `authorization_code` exchange has succeeded and `newFamilyId` exists.
   * Revokes each listed grant that is still active and still of the same application (`replaced by <newFamilyId>`),
   * audited as `connection.revoke` with `via: 'replaced'`. Anything else on the list is skipped. Returns the ids revoked.
   */
  replaceConnections(r: {
    readonly newFamilyId: string;
    readonly app: ApplicationRef;
    readonly replaces: readonly string[];
    /** The token endpoint's clock, Unix seconds (the time the revocations are stamped with). */
    readonly now: number;
  }): readonly string[];
}

export interface AuthServices {
  readonly config: AuthConfig;
  readonly store: AuthStore;
  readonly keys: KeyRing;
  readonly event: AuthEventLogger;
  readonly now: () => number;
  readonly clients: ClientService;
  readonly tokens: TokenService;
  readonly owner: OwnerAuth;
  /** OPS2: the owner's password hash, authenticator secret and recovery codes (encrypted store, or the env file). */
  readonly credentials: OwnerCredentials;
  /** OPS2: the owner's env variables imported into the encrypted store at this start (names only). */
  readonly importedCredentials: readonly string[];
  readonly pats: PatService;
  readonly bearer: BearerGuard;
  readonly consents: PendingConsents;
  /** Profile choice at consent (policy layer). Undefined: consent issues grants without a profile. */
  readonly profiles: ConsentProfiles | undefined;
  readonly registrationLimiter: SlidingWindowLimiter;
  readonly sessionHash: (sessionToken: string) => string;
  /** Deletes expired rows; called periodically. */
  readonly prune: () => number;
}

export interface CreateAuthServicesOptions {
  readonly config: AuthConfig;
  readonly db: Db;
  readonly log: FastifyBaseLogger;
  /** Clock in Unix seconds. Tests inject a controllable clock. */
  readonly now?: () => number;
  /** Replaces the SSRF-safe HTTPS fetcher used for Client ID Metadata Documents (tests only). */
  readonly fetchJson?: JsonFetcher;
  /** Replaces the SSRF-safe HTTPS fetcher used for private_key_jwt clients' key sets (tests only). */
  readonly fetchJwks?: JsonFetcher;
  readonly loginLimits?: LoginLimits;
  readonly registrationLimit?: { readonly limit: number; readonly windowMs: number };
  /** The policy layer's consent hooks (profiles and scopes). */
  readonly profiles?: ConsentProfiles;
  /**
   * OPS2: the encrypted secret store. With it, the owner's credentials live there (imported from the env file once);
   * without it (tests of the auth surface alone), the env file's values are used, as in v1.
   */
  readonly secrets?: SecretStore;
}

export function createAuthServices(o: CreateAuthServicesOptions): AuthServices {
  const now = o.now ?? (() => Math.floor(Date.now() / 1000));
  const { config } = o;
  const store = new AuthStore(o.db);
  const keys = deriveKeys(config.sessionSecret, config.jwtSigningKey);
  const event = createAuthEventLogger(o.log);
  const fetchJson =
    o.fetchJson ??
    createSafeJsonFetcher({
      timeoutMs: config.cimd.timeoutMs,
      maxBytes: config.cimd.maxBytes,
      ...(config.outboundExtraPorts ? { allowedPorts: config.outboundExtraPorts } : {}),
    });
  const cimd = new CimdFetcher(fetchJson, {
    extraRedirectUris: config.extraRedirectUris,
    defaultCacheSeconds: config.cimd.defaultCacheSeconds,
    maxCacheSeconds: config.cimd.maxCacheSeconds,
  });
  const fetchJwks =
    o.fetchJwks ??
    createJwksFetcher({
      timeoutMs: config.cimd.timeoutMs,
      ...(config.outboundExtraPorts ? { allowedPorts: config.outboundExtraPorts } : {}),
    });
  const assertions = new ClientAssertionVerifier({
    config,
    store,
    jwks: new JwksCache({ fetchJson: fetchJwks, now, event }),
    now,
  });
  const clients = new ClientService({ store, config, cimd, assertions, event, now });
  const tokens = new TokenService({
    store,
    config,
    keys,
    event,
    now,
    ...(o.profiles ? { replace: (r) => o.profiles!.replaceConnections(r) } : {}),
  });
  const credentials = new OwnerCredentials({
    db: o.db,
    store: o.secrets,
    env: { passwordHash: config.owner.passwordHash, totpSecret: config.owner.totpSecret },
    now,
  });
  // OPS2: OWNER_PASSWORD_HASH and OWNER_TOTP_SECRET move into the encrypted store on the first start with a master key.
  const imported = credentials.importFromEnv();
  if (imported.length > 0) event('secrets.imported', { variables: imported.join(',') });
  const owner = new OwnerAuth({
    store,
    config,
    keys,
    event,
    now,
    credentials,
    ...(o.loginLimits ? { limits: o.loginLimits } : {}),
  });
  const profiles = o.profiles;
  const pats = new PatService({
    store,
    event,
    now,
    ...(profiles ? { defaultProfileId: () => profiles.defaultPatProfileId() } : {}),
  });
  const bearer = new BearerGuard({ config, tokens, pats });
  const reg = o.registrationLimit ?? { limit: 30, windowMs: 3600_000 };
  return {
    config,
    store,
    keys,
    event,
    now,
    clients,
    tokens,
    owner,
    credentials,
    importedCredentials: imported,
    pats,
    bearer,
    consents: new PendingConsents(config.ttl.consentSeconds, now),
    profiles,
    registrationLimiter: new SlidingWindowLimiter(reg.limit, reg.windowMs, () => now() * 1000),
    sessionHash: hashSecret,
    prune: () => store.prune(now()),
  };
}
