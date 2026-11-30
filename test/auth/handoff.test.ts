import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Browser,
  PUBLIC_URL,
  type TestBridge,
  authorizeUrl,
  consentDefaults,
  logEvents,
  pkcePair,
  reachConsent,
  registerClient,
  startBridge,
  tokenRequest,
} from './helpers.js';

/**
 * ADR 0008 amendment 2. Chrome checks every redirect after a form POST against the page's `form-action`, and Gemini's
 * callback redirects on to another origin, so a 303 to it left the browser on the consent page. A client whose callback
 * is not Claude's, ChatGPT's or loopback is answered with a 200 hand-off page (a meta refresh and a link, `form-action
 * 'none'`); those three keep the 303. The consent pages also name the bridge's own public origin in `form-action`.
 */

const GEMINI =
  'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-1234567890-lk_example_test';
const GEMINI_ORIGIN = 'https://oauth-redirect.googleusercontent.com';
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const CHATGPT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const CHATGPT_CONNECTOR = 'https://chatgpt.com/connector/oauth/a1B2-c3_D4';
const LOOPBACK = 'http://localhost:3118/callback';

let bridge: TestBridge;
beforeAll(async () => {
  bridge = await startBridge({ authOverrides: { registrationLimit: { limit: 100, windowMs: 3600_000 } } });
});
afterAll(() => bridge.close());

const register = async (redirect_uri: string, client_name?: string): Promise<string> => {
  const res = await registerClient(bridge, {
    redirect_uris: [redirect_uri],
    token_endpoint_auth_method: 'none',
    ...(client_name ? { client_name } : {}),
  });
  expect(res.status, await res.clone().text()).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
};

async function consentPage(clientId: string, redirectUri: string, browser = new Browser(bridge)) {
  const { verifier, challenge } = pkcePair();
  const page = await reachConsent(
    browser,
    authorizeUrl({
      clientId,
      redirectUri,
      challenge,
      method: 'S256',
      state: 'st-1',
      resource: bridge.mcpUrl,
    }),
  );
  if (page instanceof Response) throw new Error(`expected the consent page, got ${page.status}`);
  return { page, browser, verifier };
}

/** One POST of the consent form (what the browser sends), without following anything. */
const post = (
  browser: Browser,
  page: { html: string; requestId: string; csrf: string },
  decision: 'approve' | 'deny' = 'approve',
) =>
  browser.post(`${browser.base}/oauth/consent`, {
    request_id: page.requestId,
    csrf_token: page.csrf,
    decision,
    ...consentDefaults(page.html),
  });

const formAction = (res: Response): string =>
  /form-action ([^;]*)/.exec(res.headers.get('content-security-policy') ?? '')?.[1] ?? '';

async function consentPageHeaders(clientId: string, redirectUri: string): Promise<Response> {
  const browser = new Browser(bridge);
  const { challenge } = pkcePair();
  await reachConsent(browser, authorizeUrl({ clientId, redirectUri, challenge, method: 'S256' }));
  return browser.request(authorizeUrl({ clientId, redirectUri, challenge, method: 'S256' }));
}

describe('a client whose callback a 303 cannot safely reach (Gemini)', () => {
  it('is answered with a 200 hand-off page: a meta refresh and a link to the redirect URI, no redirect', async () => {
    const clientId = await register(GEMINI, 'Gemini');
    const { page, browser, verifier } = await consentPage(clientId, GEMINI);
    const res = await post(browser, page);

    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('content-type')).toMatch(/^text\/html/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('same-origin');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    // form-action 'none': no form-action allows the redirect, or anything else.
    expect(formAction(res)).toBe("'none'");
    expect(res.headers.get('content-security-policy')).not.toContain('googleusercontent');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");

    const html = await res.text();
    const meta = /<meta http-equiv="refresh" content="0;url=([^"]+)">/.exec(html);
    const link = /<a href="([^"]+)">Continue to Gemini<\/a>/.exec(html);
    expect(meta, html).toBeTruthy();
    expect(link, html).toBeTruthy();
    const unescape = (v: string) => v.replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)));
    expect(unescape(meta![1]!)).toBe(unescape(link![1]!));
    const target = new URL(unescape(link![1]!));
    expect(`${target.origin}${target.pathname}`).toBe(GEMINI);
    expect(target.searchParams.get('state')).toBe('st-1');
    expect(target.searchParams.get('iss')).toBe(bridge.config.issuer);
    expect(target.searchParams.get('code')).toBeTruthy();
    expect(html).not.toMatch(/<form|<script/i);
    expect(logEvents(bridge, 'consent.handoff')).toContainEqual(
      expect.objectContaining({ client_id: clientId, outcome: 'code' }),
    );

    // The code is the usual single-use code, with its usual lifetime.
    const exchange = () =>
      tokenRequest(bridge, {
        grant_type: 'authorization_code',
        code: target.searchParams.get('code') ?? undefined,
        redirect_uri: GEMINI,
        code_verifier: verifier,
        client_id: clientId,
        resource: bridge.mcpUrl,
      });
    const first = await exchange();
    expect(first.res.status, JSON.stringify(first.body)).toBe(200);
    const second = await exchange();
    expect(second.res.status).toBe(400);
    expect(second.body.error).toBe('invalid_grant');
  });

  it('is not given a code that outlives its lifetime', async () => {
    const clientId = await register(GEMINI, 'Gemini');
    const { page, browser, verifier } = await consentPage(clientId, GEMINI);
    const html = await (await post(browser, page)).text();
    const href = /<a href="([^"]+)">/.exec(html)![1]!.replace(/&#38;/g, '&');
    bridge.clock.advance(bridge.config.ttl.authCodeSeconds + 1);
    const late = await tokenRequest(bridge, {
      grant_type: 'authorization_code',
      code: new URL(href).searchParams.get('code') ?? undefined,
      redirect_uri: GEMINI,
      code_verifier: verifier,
      client_id: clientId,
      resource: bridge.mcpUrl,
    });
    expect(late.res.status).toBe(400);
    expect(late.body.error).toBe('invalid_grant');
  });

  it('answers a denial with the same hand-off page, carrying access_denied', async () => {
    const clientId = await register(GEMINI, 'Gemini');
    const { page, browser } = await consentPage(clientId, GEMINI);
    const res = await post(browser, page, 'deny');
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
    expect(formAction(res)).toBe("'none'");
    const href = /<a href="([^"]+)">/.exec(await res.text())![1]!.replace(/&#38;/g, '&');
    const target = new URL(href);
    expect(target.searchParams.get('error')).toBe('access_denied');
    expect(target.searchParams.get('code')).toBeNull();
    expect(target.searchParams.get('state')).toBe('st-1');
  });

  it('shows the name as text only: a hostile client name cannot add markup to the page', async () => {
    const clientId = await register(GEMINI, '<img src=x onerror=alert(1)>');
    const { page, browser } = await consentPage(clientId, GEMINI);
    const html = await (await post(browser, page)).text();
    expect(html).not.toContain('<img');
    expect(html).toContain('Continue to &#60;img');
  });

  it('names the redirect host when the client has no name', async () => {
    const clientId = await register(GEMINI);
    const { page, browser } = await consentPage(clientId, GEMINI);
    expect(await (await post(browser, page)).text()).toContain(
      'Continue to oauth-redirect.googleusercontent.com',
    );
  });

  it('has a consent page that needs no form-action for the redirect origin', async () => {
    const clientId = await register(GEMINI, 'Gemini');
    const res = await consentPageHeaders(clientId, GEMINI);
    expect(res.status).toBe(200);
    expect(formAction(res)).toBe(`'self' ${PUBLIC_URL}`);
    expect(res.headers.get('content-security-policy')).not.toContain(GEMINI_ORIGIN);
  });

  it('gets the hand-off page for an exact URI from OAUTH_EXTRA_REDIRECT_URIS too', async () => {
    const extra = 'https://other-client.example/callback';
    const b = await startBridge({ env: { OAUTH_EXTRA_REDIRECT_URIS: extra } });
    try {
      const reg = await registerClient(b, { redirect_uris: [extra], token_endpoint_auth_method: 'none' });
      const clientId = ((await reg.json()) as { client_id: string }).client_id;
      const browser = new Browser(b);
      const { challenge } = pkcePair();
      const page = await reachConsent(
        browser,
        authorizeUrl({ clientId, redirectUri: extra, challenge, method: 'S256' }),
      );
      if (page instanceof Response) throw new Error('no consent page');
      const res = await post(browser, page);
      expect(res.status).toBe(200);
      expect(formAction(res)).toBe("'none'");
    } finally {
      await b.close();
    }
  });
});

describe('Claude, ChatGPT and loopback keep the 303', () => {
  it.each([
    ['Claude', CLAUDE],
    ['ChatGPT (platform callback)', CHATGPT],
    ['ChatGPT (connector callback)', CHATGPT_CONNECTOR],
    ['a loopback client, any port', LOOPBACK],
  ])('%s', async (_name, uri) => {
    const clientId = await register(uri, 'Some client');
    const { page, browser } = await consentPage(clientId, uri);
    // The consent page still allows the client's own origin, as before.
    const pageRes = await browser.request(
      authorizeUrl({ clientId, redirectUri: uri, challenge: pkcePair().challenge, method: 'S256' }),
    );
    expect(formAction(pageRes)).toBe(`'self' ${PUBLIC_URL} ${new URL(uri).origin}`);
    const res = await post(browser, page);
    expect(res.status).toBe(303);
    const location = new URL(res.headers.get('location')!);
    expect(location.searchParams.get('code')).toBeTruthy();
    expect(location.searchParams.get('state')).toBe('st-1');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(`${location.protocol}//${location.host}${location.pathname}`).toBe(
      uri.replace(/:\d+/, location.port ? `:${location.port}` : ''),
    );
  });
});

describe('a consent request that was already answered or has expired', () => {
  it('a second POST of the same consent gets the neutral message, naming the application', async () => {
    const clientId = await register(GEMINI, 'Gemini');
    const { page, browser } = await consentPage(clientId, GEMINI);
    expect((await post(browser, page)).status).toBe(200);
    const again = await post(browser, page);
    expect(again.status).toBe(400);
    const html = await again.text();
    expect(html).toContain(
      'This sign-in has already been completed or has expired. Close this window and start again from Gemini.',
    );
    expect(html).not.toContain('Claude');
    expect(again.headers.get('content-security-policy')).toContain("form-action 'self'");
  });

  it('names the redirect host when the registration has no name', async () => {
    const clientId = await register(GEMINI);
    const { page, browser } = await consentPage(clientId, GEMINI);
    await post(browser, page);
    expect(await (await post(browser, page)).text()).toContain(
      'start again from oauth-redirect.googleusercontent.com.',
    );
  });

  it('names a Claude client too, and a request that expired unanswered', async () => {
    const clientId = await register(CLAUDE, 'Claude');
    const { page, browser } = await consentPage(clientId, CLAUDE);
    expect((await post(browser, page)).status).toBe(303);
    expect(await (await post(browser, page)).text()).toContain('start again from Claude.');

    const other = await register(GEMINI, 'Gemini');
    const waiting = await consentPage(other, GEMINI);
    bridge.clock.advance(bridge.config.ttl.consentSeconds + 1);
    const expired = await post(waiting.browser, waiting.page);
    expect(expired.status).toBe(400);
    expect(await expired.text()).toContain('start again from Gemini.');
  });

  it('does not say who it was for to another session, or when the request is unknown', async () => {
    const clientId = await register(GEMINI, 'Gemini');
    const { page, browser } = await consentPage(clientId, GEMINI);
    await post(browser, page);
    const stranger = new Browser(bridge);
    expect((await stranger.login('')).status).toBe(200);
    const other = await post(stranger, page);
    expect(other.status).toBe(400);
    const text = await other.text();
    expect(text).toContain('start again from the application.');
    expect(text).not.toContain('Gemini');
    const unknown = await post(browser, { ...page, requestId: 'does-not-exist' });
    expect(await unknown.text()).toContain('start again from the application.');
  });
});

describe('the bridge’s public origin in form-action', () => {
  it('is written out beside self on the sign-in page, the consent page and the sign-out page', async () => {
    const expected = `'self' ${PUBLIC_URL}`;
    const anon = new Browser(bridge);
    const login = await anon.request(`${PUBLIC_URL}/oauth/login`);
    expect(login.status).toBe(200);
    expect(formAction(login)).toBe(expected);

    const clientId = await register(CLAUDE, 'Claude');
    const consent = await consentPageHeaders(clientId, CLAUDE);
    expect(formAction(consent)).toContain(expected);

    const browser = new Browser(bridge);
    expect((await browser.login('')).status).toBe(200);
    const session = browser.cookies.get(bridge.services.owner.sessionCookie)!;
    const out = await browser.post(`${PUBLIC_URL}/oauth/logout`, {
      csrf_token: bridge.services.owner.csrfToken(session, 'logout'),
    });
    expect(out.status).toBe(200);
    expect(formAction(out)).toBe(expected);
  });
});
