# ADR 0008: ChatGPT as a supported client

Status: Accepted (chunk 4 follow-up, 7 November 2026). Amends PLAN (amendment 1) and supersedes the redirect-URI and client-pruning parts of ADR 0007. The context's assumption that ChatGPT authenticates as a public client (`none`) was wrong for its metadata document, which uses `private_key_jwt`: see [ADR 0021](0021-private-key-jwt-client-authentication.md).

## Context

ChatGPT, through a Developer Mode custom connector, is now a supported client alongside Claude. It connects with OAuth only: it cannot send API keys or custom headers, so personal access tokens do not help it. It registers through Dynamic Client Registration (or identifies itself with a Client ID Metadata Document), sends PKCE S256 and the RFC 8707 `resource` parameter on both the authorization and the token request, authenticates as a public client (`none`), and returns to a chatgpt.com callback. It registers once per connection and then reuses that client.

## Decisions

1. **Redirect URIs.** Besides the Claude and loopback URIs, the bridge accepts `https://chatgpt.com/connector_platform_oauth_redirect` exactly, and any URI matching `^https://chatgpt\.com/connector/oauth/[A-Za-z0-9_-]+$`. The dots are literal: the pattern as first written (`chatgpt.com`, unescaped) would also have matched hosts such as `chatgptXcom`.
2. **`OAUTH_EXTRA_REDIRECT_URIS`** (comma-separated) adds exact URIs without a code change, so the owner can add whatever callback ChatGPT shows. It replaces chunk 4's testing-only `AUTH_EXTRA_REDIRECT_URIS`, which was never deployed. Each entry is validated at start-up: absolute, `https` (plain `http` only on loopback), no credentials, no fragment, no wildcard, and written in normalised form (because redirect URIs are compared as exact strings, a value such as `https://ChatGPT.com/cb` could never match; the error names the form to use). Loopback entries keep RFC 8252's any-port matching. Refused registrations log the full redirect URI, so the owner can copy it.
3. **RFC 9207.** The metadata advertises `authorization_response_iss_parameter_supported: true`, and every authorization response (code, `access_denied`, and every error redirect, including `login_required` and `consent_required`) carries `iss`, equal to the metadata `issuer`. Errors that cannot be redirected (unknown client, unregistered redirect URI) are error pages, as RFC 6749 requires, and so carry no `iss`.
4. **Scopes.** The bridge advertises only `mcp` and `offline_access`, never `openid` or `email`. Requested scopes the bridge does not support are ignored, at the authorization endpoint (as before) and now also on refresh, where they used to cause `invalid_scope`. A supported scope beyond the original grant is still refused on refresh.
5. **Client retention.** Client registrations, DCR and CIMD, are never expired or garbage-collected; only explicit deletion removes them. Chunk 4 had pruned DCR clients unused for 24 hours; that is removed. Registration stays rate-limited (30 an hour per address), which bounds growth. Codes, tokens, grants and sessions are still pruned when they expire.
6. **`/mcp` Origin allowlist** now includes `https://chatgpt.com` by default. ChatGPT's servers normally send no `Origin`; this only matters if a browser-side request ever appears.
7. **No per-tool auth metadata.** ChatGPT's per-tool `securitySchemes` and `_meta["mcp/www_authenticate"]` exist for servers that mix public and authenticated tools. Every bridge tool needs authentication and `/mcp` answers 401 before any tool runs, so neither is implemented.
8. **Tool annotations** (`title`, `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) pass through the tool seam to `tools/list`. Both Claude and ChatGPT use them to decide what needs confirmation; chunk 3 sets them (PLAN amendment 2).

## Consequences

- Tests in `test/auth/chatgpt.test.ts` follow ChatGPT's documented behaviour; ChatGPT itself was not reachable from the build environment, and neither was its documentation site. The live check in `docs/auth-live-checklist.md` §9 records the real callback and client identity.
- The database keeps every client ever registered until the owner deletes it (dashboard, chunk 5).

## Amendment 1 (30 November 2026): Gemini's callbacks, and a registration keeps the redirect URIs it can

- Status: **Proposed**, the owner's fix list. Built and tested against the mock only; the live check is below.
- **The live symptom.** Adding the bridge as a custom MCP app in the consumer Gemini app failed with "The Google
  redirect URL was rejected by the server. Enter your OAuth client ID and client secret to connect." Gemini registers
  dynamically (RFC 7591) and sends six `redirect_uris`: three hosts, `oauth-redirect.googleusercontent.com`,
  `oauth-redirect-sandbox.googleusercontent.com` and `oauth-redirect-test.googleusercontent.com`, each of the form
  `https://<host>/r/user_bound_custom-mcp-<digits>-<host_with_underscores>` (Google also documents `/a/` paths). The
  bridge refused the whole registration at the first URI it did not accept, so Gemini fell back to asking for a client
  id and secret.
- **Decision 1 (supersedes the redirect list of decision 1 above, for Google).** The bridge accepts
  `^https://oauth-redirect\.googleusercontent\.com/(r|a)/[A-Za-z0-9_.-]+$` (`HOSTED_CALLBACK_PATTERNS`). The one
  addition to Google's character set is that a segment of dots only (`/r/..`) is refused. The **production host only**:
  the sandbox and test hosts stay refused, and each can still be added as an exact URI in `OAUTH_EXTRA_REDIRECT_URIS`
  (decision 2 above, unchanged). The dots are literal; `http`, a `user@` prefix, a port, a lookalike host
  (`oauth-redirect.googleusercontent.com.evil.example`), an extra path segment, a query and a fragment are refused.
- **Decision 2: a registration is treated as a client metadata document is** (`src/auth/cimd.ts`). The allowed URIs are
  kept, the others dropped, and the registration is refused (`invalid_redirect_uri`) only when none is allowed. The
  response lists the kept URIs, which RFC 7591 §3.2.1 allows (the server may replace what was requested). Each dropped
  URI is logged as `client.registration_rejected` at `warn`, with `redirect_uri` (its address), `dropped: true` and
  `registration_refused` (true when none was kept and the registration was refused), so one line each says what to add
  to `OAUTH_EXTRA_REDIRECT_URIS`. **This is a change for every client, not only Gemini**: a registration that lists an
  allowed URI beside a disallowed one used to be refused whole, and is now accepted with the disallowed one dropped.
  The one existing test case that said so (`registration.test.ts`: a Claude URI and `https://evil.example/callback`)
  moved to `gemini.test.ts` and now expects 201 with the Claude URI kept.
- **What did not change.** Authorisation still needs an exact match (loopback: any port) against the client's _kept_
  URIs, and the URI must still be allowed by the policy, so a dropped URI is refused exactly as before: an error page, no
  redirect, `authorize.rejected` at `warn` with the URI. A request without a `redirect_uri` still falls back only to a
  single, non-loopback kept URI.
- **Decision 3: a profile kind `gemini`** (`PROFILE_KINDS`; migration `5300`, which rebuilds `agent_profiles` for the
  new CHECK). `suggestKind` maps `oauth-redirect.googleusercontent.com` (the production host only) to `gemini`; the
  consent page and the Clients page show it as "Gemini". The other kinds still show as stored (`claude`,
  `claude-code`): see the fix list.
- **Decision 4: the "Redirect URI not accepted. Allowed: …" message** lists the Gemini forms
  (`ALLOWED_REDIRECTS_TEXT`), and `docs/auth.md`, `docs/policy.md` and PLAN §9.6's amendment list them.
- **Not verified live.** The real digits and host spelling in Gemini's `user_bound_custom-mcp-…` ids come from the
  report above and Google's documentation, not from a capture: the tests use a representative id. The live check
  (`docs/auth-live-checklist.md` §11) records what Gemini really sends; `client.registration_rejected` with
  `dropped: true` shows any URI the pattern misses.
- Tests: `test/auth/gemini.test.ts` (the pattern, the lookalikes, `OAUTH_EXTRA_REDIRECT_URIS`, `suggestKind`, a
  six-URI registration kept to one with five logged, authorisation with the kept URI and the refusal of each dropped
  one, a registration of sandbox and test URIs only refused), with the Claude, ChatGPT and loopback tests unchanged.

## Amendment 2 (30 November 2026): a hand-off page for clients a 303 cannot reach

- Status: **Proposed**, the owner's fix list. Built and tested against the mock only; Gemini itself not yet re-tried.
- **The live symptom.** Adding the bridge to Gemini got as far as `consent.granted` and `POST /oauth/consent` answering
  `303` to `https://oauth-redirect.googleusercontent.com/r/…`, and the browser stayed on the consent page. A second click
  got `400` (the request was used), and Google never called `/oauth/token`. The browser console said: "Sending form data
  to '…/oauth/consent' violates the following Content Security Policy directive: "form-action 'self'
  https://oauth-redirect.googleusercontent.com". The request has been blocked."
- **Cause.** Chrome checks every redirect that follows a form POST against `form-action`. The consent page allowed the
  client's redirect origin (so Claude's final redirect was not blocked), but Google's callback itself redirects on to
  another origin, and that hop was blocked. Either that, or Gemini's window has an opaque origin, where `'self'` does
  not match the bridge's own address; this amendment covers both.
- **Decision 0: `form-action` names the bridge's public origin as well as `'self'`**, on every HTML page (sign-in,
  consent, sign-out, the step-up and scope-confirmation pages, errors): `htmlHeaders` takes it from the configured
  public URL (`authPublicOrigin`, set by the auth plugin), never from the request's Host header.
- **Decision 1: a hand-off page, not a 303**, when the answer to a consent (granted or denied) goes to a client whose
  redirect URI is not Claude's, ChatGPT's or loopback (`redirectsDirectly`: the exact hosted callbacks, ChatGPT's
  per-connector form, any other allowed URI on `claude.ai`, `claude.com` or `chatgpt.com` (a custom GPT's callback from
  `OAUTH_EXTRA_REDIRECT_URIS`, as before), and loopback keep the `303`, unchanged). Everything else, Gemini's callbacks
  and any other exact URI in `OAUTH_EXTRA_REDIRECT_URIS`, is answered with `200` and a page holding:
  - a meta refresh (`<meta http-equiv="refresh" content="0;url=…">`) to the client's redirect URI with `code` (or
    `error`), `state` and `iss`;
  - a plain "Continue to <client>" link to the same URI;
  - the same security headers as every page, with `form-action 'none'`: the page has no form, and a navigation the page
    starts itself (a meta refresh, a link) is not a form-submission redirect, so `form-action` does not apply to it.
    The consent page of such a client no longer allows its redirect origin in `form-action` (nothing is redirected to it).
    A denial gets the same page, with `error=access_denied`. Logged as `consent.handoff` (client, host, `code` or `error`).
- **Decision 2: nothing about the code changes.** It is the same single-use code with the same lifetime
  (`AUTH_CODE_TTL_SECONDS`, as before); the hand-off page is `no-store` and its `Referrer-Policy` stays `same-origin`. The client
  name is the registration's `client_name`, else the redirect host, shown as text only.
- **Decision 3: the error for a consent request that was already answered or has expired** names the application:
  "This sign-in has already been completed or has expired. Close this window and start again from <client>." (the
  registered `client_name`, else the redirect host; "the application" where the bridge no longer knows the request or it
  was another session's). The bridge remembers whom a finished request was for, in memory, for an hour.
- **Consequence for the tests.** `flow.test.ts`'s two assertions of the consent page's `form-action` now include the
  public origin; `gemini.test.ts`'s authorisation test reads the link on the hand-off page. No other existing test changed.
- **Not verified live.** Whether Chrome accepts the meta refresh from Gemini's window is the live check (§11 of
  `docs/auth-live-checklist.md`). If Gemini's window still stays on the page, the link on it is the fallback, and
  `consent.handoff` in the log says the bridge answered.
- Tests: `test/auth/handoff.test.ts` (a Gemini-shaped client gets the 200 page with the right URI, a meta refresh, a link,
  `form-action 'none'` and no redirect origin; a denial; a hostile name as text; the redirect host as the name; an extra
  URI; Claude, both ChatGPT forms and loopback keep the 303; the neutral error naming the application, another session,
  an unknown request and an expired one; the code single-use and not valid past its lifetime; the public origin in
  `form-action` on the sign-in, consent and sign-out pages).
