/**
 * Redirect URI policy (PLAN §9.6, ADR 0008).
 *
 * - Exact-match hosted callbacks for Claude and ChatGPT.
 * - ChatGPT's per-connector callbacks, `https://chatgpt.com/connector/oauth/<id>`.
 * - RFC 8252 loopback callbacks where only the port may vary. Claude Code's Client ID Metadata
 *   Document declares `http://localhost/callback` and `http://127.0.0.1/callback` and then uses an
 *   ephemeral port, so both hostnames are matched with the port ignored.
 * - Gemini's per-connector callbacks on Google's production host,
 *   `https://oauth-redirect.googleusercontent.com/(r|a)/<id>` (ADR 0008 amendment 1). The sandbox and test hosts
 *   (`oauth-redirect-sandbox.` and `oauth-redirect-test.googleusercontent.com`) are refused; each stays addable as an
 *   exact URI in `OAUTH_EXTRA_REDIRECT_URIS`.
 * - Exact URIs from `OAUTH_EXTRA_REDIRECT_URIS`.
 * A client's own registered or declared URIs must also match the requested one exactly.
 */

export const HOSTED_CALLBACKS: readonly string[] = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
  'https://chatgpt.com/connector_platform_oauth_redirect',
];

/** ChatGPT's per-connector callbacks. The dots are literal. */
const CHATGPT_CONNECTOR_CALLBACK = /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]+$/;

/** Hosted callbacks with a variable final segment. The dots are literal. */
export const HOSTED_CALLBACK_PATTERNS: readonly RegExp[] = [
  CHATGPT_CONNECTOR_CALLBACK,
  // Gemini: `/r/user_bound_custom-mcp-<digits>-<host_with_underscores>`, and Google documents `/a/` paths too. Production
  // host only; the dots are literal, and the last segment is not only dots (`/r/..`) and holds no slash, query or fragment.
  /^https:\/\/oauth-redirect\.googleusercontent\.com\/(r|a)\/(?!\.+$)[A-Za-z0-9_.-]+$/,
];

/** Gemini's callback host: the consent page suggests the `gemini` profile kind for it (policy/consent.ts). */
export const GEMINI_CALLBACK_HOST = 'oauth-redirect.googleusercontent.com';

/** What the bridge accepts, in words, for the "Redirect URI not accepted" message. Keep it in step with the above. */
export const ALLOWED_REDIRECTS_TEXT =
  'https://claude.ai/api/mcp/auth_callback, https://claude.com/api/mcp/auth_callback, ' +
  'https://chatgpt.com/connector_platform_oauth_redirect, https://chatgpt.com/connector/oauth/<id>, ' +
  `https://${GEMINI_CALLBACK_HOST}/r/<id>, https://${GEMINI_CALLBACK_HOST}/a/<id>, ` +
  'http://localhost[:port]/callback, http://127.0.0.1[:port]/callback, ' +
  'and any listed in OAUTH_EXTRA_REDIRECT_URIS';

export const LOOPBACK_CALLBACKS: readonly string[] = [
  'http://localhost/callback',
  'http://127.0.0.1/callback',
];

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1']);

interface LoopbackParts {
  readonly hostname: string;
  readonly path: string;
  readonly search: string;
}

/** Parses `uri` as an RFC 8252 loopback redirect (`http://localhost|127.0.0.1[:port]/...`). */
function loopbackParts(uri: string): LoopbackParts | undefined {
  if (uri.includes('#')) return undefined;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'http:' || u.username || u.password) return undefined;
  if (!LOOPBACK_HOSTNAMES.has(u.hostname)) return undefined;
  // Reject anything the URL parser had to normalise, so string and parsed forms agree.
  const reconstructed = `http://${u.hostname}${u.port ? `:${u.port}` : ''}${u.pathname}${u.search}`;
  if (reconstructed !== uri) return undefined;
  return { hostname: u.hostname, path: u.pathname, search: u.search };
}

export function isLoopbackRedirect(uri: string): boolean {
  return loopbackParts(uri) !== undefined;
}

/**
 * Whether `requested` matches `registered`: exact string equality, or for loopback URIs equality
 * of everything except the port (RFC 8252 §7.3).
 */
export function redirectUriMatches(requested: string, registered: string): boolean {
  if (requested === registered) return true;
  const a = loopbackParts(requested);
  const b = loopbackParts(registered);
  return (
    a !== undefined &&
    b !== undefined &&
    a.hostname === b.hostname &&
    a.path === b.path &&
    a.search === b.search
  );
}

/** Whether the bridge accepts `uri` at all, for any client. */
export function isAllowedRedirectUri(uri: string, extra: readonly string[] = []): boolean {
  if (uri.length > 2048 || uri.includes('#')) return false;
  if (HOSTED_CALLBACKS.includes(uri)) return true;
  if (HOSTED_CALLBACK_PATTERNS.some((re) => re.test(uri))) return true;
  if (LOOPBACK_CALLBACKS.some((allowed) => redirectUriMatches(uri, allowed))) return true;
  return extra.some((allowed) => redirectUriMatches(uri, allowed));
}

/** Hosts whose callbacks a form POST's redirect reaches directly: Claude's and ChatGPT's own (https only). */
const DIRECT_HOSTS = new Set(['claude.ai', 'claude.com', 'chatgpt.com']);

/**
 * Whether a granted (or denied) consent may answer with a plain `303` to this redirect URI: Claude's and ChatGPT's
 * callbacks (the exact ones, ChatGPT's per-connector form, and any other allowed URI on their hosts, such as a custom
 * GPT's from `OAUTH_EXTRA_REDIRECT_URIS`, which has always been answered that way) and loopback. Chrome checks every
 * redirect that follows a form POST against the page's `form-action`, so a callback that itself redirects to another
 * origin (Google's does) is blocked that way. Every other redirect URI (Gemini's, and any other in
 * `OAUTH_EXTRA_REDIRECT_URIS`) is answered with a hand-off page instead, which the browser leaves by a navigation of its
 * own (ADR 0008 amendment 2).
 */
export function redirectsDirectly(uri: string): boolean {
  if (HOSTED_CALLBACKS.includes(uri) || CHATGPT_CONNECTOR_CALLBACK.test(uri) || isLoopbackRedirect(uri))
    return true;
  try {
    const u = new URL(uri);
    return u.protocol === 'https:' && DIRECT_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

/** Finds the registered URI that `requested` matches, or `undefined`. */
export function findRegisteredRedirect(requested: string, registered: readonly string[]): string | undefined {
  return registered.find((r) => redirectUriMatches(requested, r));
}
