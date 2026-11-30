import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAllowedRedirectUri } from '../../src/auth/redirect-uris.js';
import { suggestKind } from '../../src/policy/consent.js';
import {
  Browser,
  type TestBridge,
  consentDefaults,
  authorizeUrl,
  logEvents,
  pkcePair,
  reachConsent,
  registerClient,
  startBridge,
} from './helpers.js';

/**
 * Gemini (the consumer app's custom MCP apps) as a client, ADR 0008 amendment 1. Its dynamic registration sends six
 * redirect_uris on three Google hosts; the bridge accepts the production host's and drops the rest, as it does for a
 * client metadata document, and refuses a registration only when none is accepted.
 */

const PROD = 'https://oauth-redirect.googleusercontent.com';
const SANDBOX = 'https://oauth-redirect-sandbox.googleusercontent.com';
const TEST = 'https://oauth-redirect-test.googleusercontent.com';
/** The documented shape: `/r/user_bound_custom-mcp-<digits>-<host_with_underscores>`. */
const ID = 'user_bound_custom-mcp-1234567890-lk_example_test';
const KEPT = `${PROD}/r/${ID}`;
/** Six, as Gemini sends them: one on the production host and five on the sandbox and test hosts. */
const SIX = [
  KEPT,
  `${SANDBOX}/r/${ID}`,
  `${SANDBOX}/a/${ID}`,
  `${TEST}/r/${ID}`,
  `${TEST}/a/${ID}`,
  `${SANDBOX}/r/user_bound_custom-mcp-1234567891-lk_example_test`,
];
const DROPPED = SIX.slice(1);

let bridge: TestBridge;
beforeAll(async () => {
  bridge = await startBridge({ authOverrides: { registrationLimit: { limit: 100, windowMs: 3600_000 } } });
});
afterAll(() => bridge.close());

const gemini = (redirect_uris: string[]) =>
  registerClient(bridge, {
    client_name: 'Gemini',
    redirect_uris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  });

describe('the redirect policy for Google’s hosts', () => {
  it.each([KEPT, `${PROD}/a/${ID}`, `${PROD}/r/abc.def_ghi-1`])('allows %s', (uri) => {
    expect(isAllowedRedirectUri(uri)).toBe(true);
  });

  it.each([
    ...DROPPED,
    // Lookalike hosts and shapes
    `https://oauth-redirect.googleusercontent.com.evil.example/r/${ID}`,
    `https://evil.example/https://oauth-redirect.googleusercontent.com/r/${ID}`,
    `https://oauth-redirectXgoogleusercontent.com/r/${ID}`,
    `https://xoauth-redirect.googleusercontent.com/r/${ID}`,
    `http://oauth-redirect.googleusercontent.com/r/${ID}`,
    `https://user@oauth-redirect.googleusercontent.com/r/${ID}`,
    `https://user:pw@oauth-redirect.googleusercontent.com/r/${ID}`,
    `https://oauth-redirect.googleusercontent.com:8443/r/${ID}`,
    `https://OAUTH-REDIRECT.googleusercontent.com/r/${ID}`,
    `${PROD}/r/${ID}/extra`,
    `${PROD}/r/a/b`,
    `${PROD}/r/${ID}/`,
    `${PROD}/r/${ID}?x=1`,
    `${PROD}/r/${ID}#f`,
    `${PROD}/r/`,
    `${PROD}/r`,
    `${PROD}/r/..`,
    `${PROD}/r/%2e%2e`,
    `${PROD}/r/a%2Fb`,
    `${PROD}/x/${ID}`,
    `${PROD}/${ID}`,
    `${PROD}/`,
  ])('refuses %s', (uri) => {
    expect(isAllowedRedirectUri(uri)).toBe(false);
  });

  it('adds the sandbox and test hosts only as exact URIs from OAUTH_EXTRA_REDIRECT_URIS', () => {
    const extra = [`${SANDBOX}/r/${ID}`];
    expect(isAllowedRedirectUri(`${SANDBOX}/r/${ID}`, extra)).toBe(true);
    expect(isAllowedRedirectUri(`${SANDBOX}/a/${ID}`, extra)).toBe(false);
    expect(isAllowedRedirectUri(`${TEST}/r/${ID}`, extra)).toBe(false);
  });

  it('suggests the gemini profile kind for the production host only', () => {
    expect(suggestKind(KEPT)).toBe('gemini');
    expect(suggestKind(`${PROD}/a/${ID}`)).toBe('gemini');
    expect(suggestKind(`${SANDBOX}/r/${ID}`)).toBe('other');
    expect(suggestKind(`https://oauth-redirect.googleusercontent.com.evil.example/r/${ID}`)).toBe('other');
    // The older kinds are untouched.
    expect(suggestKind('https://claude.ai/api/mcp/auth_callback')).toBe('claude');
    expect(suggestKind('https://chatgpt.com/connector_platform_oauth_redirect')).toBe('chatgpt');
    expect(suggestKind('http://localhost:3118/callback')).toBe('claude-code');
  });
});

describe('Gemini’s dynamic registration', () => {
  it('accepts six URIs, keeps the production one, drops five and logs each of the five', async () => {
    const before = logEvents(bridge, 'client.registration_rejected').length;
    const res = await gemini(SIX);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { client_id: string; redirect_uris: string[]; client_name: string };
    expect(body.redirect_uris).toEqual([KEPT]);
    expect(bridge.services.store.getClient(body.client_id)?.redirectUris).toEqual([KEPT]);

    const logged = logEvents(bridge, 'client.registration_rejected').slice(before);
    expect(logged).toHaveLength(5);
    expect(logged.map((l) => l.redirect_uri).sort()).toEqual([...DROPPED].sort());
    for (const l of logged) {
      expect(l).toMatchObject({
        level: 40,
        error: 'invalid_redirect_uri',
        field: 'redirect_uris',
        dropped: true,
        registration_refused: false,
        client_name: 'Gemini',
      });
    }
    // The registration itself is logged with the kept URI only.
    expect(logEvents(bridge, 'client.registered')).toContainEqual(
      expect.objectContaining({ client_id: body.client_id, redirect_uris: KEPT }),
    );
  });

  it('authorises with the kept URI and shows the Gemini kind on the consent page', async () => {
    const reg = (await (await gemini(SIX)).json()) as { client_id: string };
    const { challenge } = pkcePair();
    const page = await reachConsent(
      new Browser(bridge),
      authorizeUrl({ clientId: reg.client_id, redirectUri: KEPT, challenge, method: 'S256' }),
    );
    if (page instanceof Response) throw new Error(`expected the consent page, got ${page.status}`);
    expect(page.html).toContain('<option value="gemini" selected>Gemini</option>');
    // Gemini's callback is reached through a hand-off page, not a 303 (ADR 0008 amendment 2; test/auth/handoff.test.ts).
    const browser = new Browser(bridge);
    const consent = await reachConsent(
      browser,
      authorizeUrl({ clientId: reg.client_id, redirectUri: KEPT, challenge, method: 'S256' }),
    );
    if (consent instanceof Response) throw new Error(`expected the consent page, got ${consent.status}`);
    const res = await browser.post(`${browser.base}/oauth/consent`, {
      request_id: consent.requestId,
      csrf_token: consent.csrf,
      decision: 'approve',
      ...consentDefaults(consent.html),
    });
    expect(res.status).toBe(200);
    const href = /<a href="([^"]+)">/.exec(await res.text())![1]!.replace(/&#38;/g, '&');
    const done = new URL(href);
    expect(`${done.origin}${done.pathname}`).toBe(KEPT);
    expect(done.searchParams.get('code')).toBeTruthy();
  });

  it('refuses authorisation with a dropped URI, and logs the refusal', async () => {
    const reg = (await (await gemini(SIX)).json()) as { client_id: string };
    const { challenge } = pkcePair();
    for (const dropped of DROPPED) {
      const browser = new Browser(bridge);
      const res = await browser.request(
        authorizeUrl({ clientId: reg.client_id, redirectUri: dropped, challenge, method: 'S256' }),
      );
      expect(res.status, dropped).toBe(400);
      expect(res.headers.get('location')).toBeNull();
      expect(await res.text()).toContain('not registered');
      expect(logEvents(bridge, 'authorize.rejected')).toContainEqual(
        expect.objectContaining({
          level: 40,
          client_id: reg.client_id,
          reason: 'redirect_uri',
          redirect_uri: dropped,
        }),
      );
    }
  });

  it.each([
    ['the sandbox and test URIs only', DROPPED],
    ['one sandbox URI', [`${SANDBOX}/r/${ID}`]],
    ['one test URI', [`${TEST}/a/${ID}`]],
  ])('refuses a registration with %s, logging each URI', async (_name, uris) => {
    const before = logEvents(bridge, 'client.registration_rejected').length;
    const res = await gemini(uris);
    expect(res.status).toBe(400);
    const err = (await res.json()) as { error: string; error_description: string };
    expect(err.error).toBe('invalid_redirect_uri');
    expect(err.error_description).toContain('Redirect URI not accepted. Allowed:');
    expect(err.error_description).toContain(`${PROD}/r/<id>`);
    expect(err.error_description).toContain(`${PROD}/a/<id>`);
    const logged = logEvents(bridge, 'client.registration_rejected').slice(before);
    expect(logged.map((l) => l.redirect_uri).sort()).toEqual([...uris].sort());
    expect(logged.every((l) => l.dropped === true && l.registration_refused === true)).toBe(true);
  });

  it.each([
    [`https://oauth-redirect.googleusercontent.com.evil.example/r/${ID}`],
    [`http://oauth-redirect.googleusercontent.com/r/${ID}`],
    [`https://user@oauth-redirect.googleusercontent.com/r/${ID}`],
    [`${PROD}/r/${ID}/extra`],
  ])('refuses a lookalike alone: %s', async (uri) => {
    const res = await gemini([uri]);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_redirect_uri');
  });

  it('keeps a lookalike out of a registration that has a good URI beside it', async () => {
    const lookalike = `https://oauth-redirect.googleusercontent.com.evil.example/r/${ID}`;
    const res = await gemini([lookalike, KEPT]);
    expect(res.status).toBe(201);
    expect(((await res.json()) as { redirect_uris: string[] }).redirect_uris).toEqual([KEPT]);
  });

  it('applies the same rule to Claude’s registration: the allowed URI is kept, the rest dropped', async () => {
    const claude = 'https://claude.ai/api/mcp/auth_callback';
    const res = await registerClient(bridge, {
      redirect_uris: [claude, 'https://evil.example/callback'],
      token_endpoint_auth_method: 'none',
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { redirect_uris: string[] }).redirect_uris).toEqual([claude]);
  });
});
