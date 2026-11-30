import { needsBounce, queryOf, sendBounce } from '../../admin/bounce.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { CimdError, isCimdClientId, validateCimdUrl } from '../cimd.js';
import { CODE_CHALLENGE_S256 } from '../crypto.js';
import { OAuthError } from '../errors.js';
import { FormBody } from '../form.js';
import { clientIp, originAllowed, rawQuery, redirectWith, sendErrorPage, sendHtml } from '../http.js';
import { stepUpWindowInWords } from '../owner.js';
import { renderConsent, renderConsentStepUp, renderHandoff, renderScopeConfirm } from '../pages.js';
import {
  findRegisteredRedirect,
  isAllowedRedirectUri,
  isLoopbackRedirect,
  redirectsDirectly,
} from '../redirect-uris.js';
import { ScopeSyntaxError, grantableScopes, parseScope } from '../scopes.js';
import type { AuthServices } from '../services.js';
import type { ClientRecord } from '../store.js';
import { resolveResource } from '../tokens.js';
import { displayHost } from '../url.js';
import { LEGACY_ALIASES, OAUTH_PATHS } from './metadata.js';

/**
 * Authorization endpoint (RFC 6749 §4.1.1, OAuth 2.1, RFC 7636, RFC 8707, RFC 9207) and the
 * owner's consent decision.
 *
 * Problems with `client_id` or `redirect_uri` are shown as an error page and never redirected
 * (RFC 6749 §4.1.2.1). Every other error is returned to the client's redirect URI with `state`
 * and `iss`.
 */

const SINGLE_PARAMS = [
  'client_id',
  'redirect_uri',
  'response_type',
  'state',
  'scope',
  'code_challenge',
  'code_challenge_method',
  'response_mode',
  'prompt',
];

class RedirectError extends Error {
  constructor(
    readonly error: string,
    readonly description: string,
  ) {
    super(description);
  }
}

export function registerAuthorizeRoutes(app: FastifyInstance, s: AuthServices): void {
  const { config } = s;

  /**
   * The origins a form on a consent page may be redirected to: the client's own, but only where a `303` answers (Claude,
   * ChatGPT, loopback). Any other client is answered with a hand-off page, so the page needs none.
   */
  const redirectTargets = (redirectUri: string): string[] =>
    redirectsDirectly(redirectUri) ? [new URL(redirectUri).origin] : [];

  /** The application's registered name, else its redirect host: untrusted, shown as text only. */
  const clientLabel = (clientId: string, redirectUri: string): string => {
    const name = s.store.getClient(clientId)?.clientName?.trim();
    return name ? name.slice(0, 100) : displayHost(redirectUri);
  };

  /** The page for a consent request that is no longer waiting: names the application when the bridge still knows it. */
  const consentGone = (reply: FastifyReply, requestId: string | undefined, sessionToken: string) => {
    const ended = s.consents.endedFor(requestId, s.sessionHash(sessionToken));
    const who = ended ? clientLabel(ended.clientId, ended.redirectUri) : 'the application';
    return sendErrorPage(
      reply,
      400,
      'Request expired',
      `This sign-in has already been completed or has expired. Close this window and start again from ${who}.`,
    );
  };

  const authorize = async (req: FastifyRequest, reply: FastifyReply) => {
    // ADR 0062: Claude's redirect here is a cross-site navigation, which a SameSite=Strict cookie does not ride on: open
    // the same page again from the bridge, which carries it (never twice: that navigation is same-origin).
    if (needsBounce(req, s.owner.sessionCookie))
      return sendBounce(reply, `${OAUTH_PATHS.authorize}${queryOf(req)}`, s.owner.sessionCookie);
    const q = rawQuery(req);
    const repeated = SINGLE_PARAMS.filter((k) => q.getAll(k).length > 1);
    const get = (k: string) => {
      const v = q.get(k);
      return v === null || v === '' ? undefined : v;
    };

    // 1. Client and redirect URI. Failures here are never redirected.
    if (repeated.includes('client_id') || repeated.includes('redirect_uri')) {
      return sendErrorPage(reply, 400, 'Invalid request', 'client_id and redirect_uri must not be repeated.');
    }
    const clientId = get('client_id');
    if (!clientId) return sendErrorPage(reply, 400, 'Invalid request', 'The request has no client_id.');
    const sessionToken = req.cookies[s.owner.sessionCookie];
    const used = s.owner.useSession(sessionToken);
    const session = used?.session;
    // ADR 0062: a use of the session moves its end 30 days on; its cookie is renewed with it.
    if (used?.renewed && sessionToken)
      reply.setCookie(s.owner.sessionCookie, sessionToken, s.owner.sessionCookieOptions());
    const toLogin = () => {
      const returnTo = req.url.startsWith(OAUTH_PATHS.authorize)
        ? req.url
        : `${OAUTH_PATHS.authorize}${req.url.slice(LEGACY_ALIASES.authorize.length)}`;
      return reply
        .header('cache-control', 'no-store')
        .redirect(`${OAUTH_PATHS.login}?${new URLSearchParams({ return_to: returnTo }).toString()}`, 302);
    };
    let client: ClientRecord | undefined;
    try {
      if (isCimdClientId(clientId)) {
        validateCimdUrl(clientId);
        // Fetch a metadata document only for the signed-in owner, so that nobody else can make the
        // bridge fetch URLs of their choosing. A fresh cached document may be used before sign-in.
        if ((!session || !sessionToken) && !s.clients.freshCimd(clientId)) {
          if (get('prompt') === 'none') {
            return sendErrorPage(reply, 400, 'Sign-in required', 'Sign in to LK-Bridge, then try again.');
          }
          return toLogin();
        }
      }
      client = await s.clients.resolveForAuthorization(clientId);
    } catch (err) {
      if (!(err instanceof CimdError)) throw err;
      s.event(
        'authorize.rejected',
        {
          client_id: clientId,
          reason: 'client_metadata',
          detail: err.message,
          field: err.field,
          value: err.value,
        },
        'warn',
      );
      return sendErrorPage(
        reply,
        400,
        'Application not accepted',
        `The application could not be verified: ${err.message}.`,
      );
    }
    if (!client) {
      s.event('authorize.rejected', { client_id: clientId, reason: 'unknown_client' }, 'warn');
      return sendErrorPage(
        reply,
        400,
        'Unknown application',
        'This application is not registered with LK-Bridge. In Claude, remove the connector and add it again.',
      );
    }
    const requestedRedirect = get('redirect_uri');
    let redirectUri: string;
    if (requestedRedirect === undefined) {
      const only = client.redirectUris.length === 1 ? client.redirectUris[0] : undefined;
      if (only === undefined || isLoopbackRedirect(only)) {
        return sendErrorPage(reply, 400, 'Invalid request', 'The request has no redirect_uri.');
      }
      redirectUri = only;
    } else {
      if (
        !findRegisteredRedirect(requestedRedirect, client.redirectUris) ||
        !isAllowedRedirectUri(requestedRedirect, config.extraRedirectUris)
      ) {
        s.event(
          'authorize.rejected',
          { client_id: clientId, reason: 'redirect_uri', redirect_uri: requestedRedirect.slice(0, 300) },
          'warn',
        );
        return sendErrorPage(
          reply,
          400,
          'Invalid redirect',
          'The redirect_uri is not registered for this application, so LK-Bridge will not send you there.',
        );
      }
      redirectUri = requestedRedirect;
    }

    // 2. Everything else is reported to the client.
    const state = get('state');
    const sendBack = (params: Record<string, string | undefined>) =>
      reply
        .code(302)
        .header('cache-control', 'no-store')
        .redirect(redirectWith(redirectUri, { ...params, state, iss: config.issuer }), 302);
    try {
      if (repeated.length > 0)
        throw new RedirectError('invalid_request', `Parameter repeated: ${repeated.join(', ')}`);
      if (q.has('request'))
        throw new RedirectError('request_not_supported', 'Request objects are not supported');
      if (q.has('request_uri'))
        throw new RedirectError('request_uri_not_supported', 'request_uri is not supported');
      const responseType = get('response_type');
      if (!responseType) throw new RedirectError('invalid_request', 'response_type is required');
      if (responseType !== 'code' || !client.responseTypes.includes('code')) {
        throw new RedirectError('unsupported_response_type', 'Only response_type=code is supported');
      }
      const responseMode = get('response_mode');
      if (responseMode !== undefined && responseMode !== 'query') {
        throw new RedirectError('invalid_request', 'Only response_mode=query is supported');
      }
      const codeChallenge = get('code_challenge');
      if (!codeChallenge)
        throw new RedirectError('invalid_request', 'code_challenge is required (PKCE with S256)');
      if (get('code_challenge_method') !== 'S256') {
        throw new RedirectError('invalid_request', 'code_challenge_method must be S256');
      }
      if (!CODE_CHALLENGE_S256.test(codeChallenge)) {
        throw new RedirectError(
          'invalid_request',
          'code_challenge must be a base64url SHA-256 digest (43 characters)',
        );
      }
      let scopes: string[];
      try {
        scopes = grantableScopes(parseScope(get('scope')));
      } catch (err) {
        if (err instanceof ScopeSyntaxError) throw new RedirectError('invalid_scope', err.message);
        throw err;
      }
      let resource: string;
      try {
        resource = resolveResource(
          q.getAll('resource').filter((r) => r !== ''),
          config,
        );
      } catch (err) {
        if (err instanceof OAuthError) throw new RedirectError(err.error, err.description);
        throw err;
      }

      // 3. The owner must be signed in.
      const prompt = get('prompt');
      if (!session || !sessionToken) {
        if (prompt === 'none') throw new RedirectError('login_required', 'The owner is not signed in');
        return toLogin();
      }
      if (prompt === 'none')
        throw new RedirectError('consent_required', 'Approval is required for every connection');

      // 4. Ask for consent.
      const pending = s.consents.create({
        sessionHash: s.sessionHash(sessionToken),
        clientId: client.clientId,
        redirectUri,
        redirectUriProvided: requestedRedirect !== undefined,
        codeChallenge,
        scopes,
        resource,
        state,
      });
      s.event('consent.shown', { client_id: client.clientId, redirect_host: displayHost(redirectUri) });
      const html = renderConsent({
        action: OAUTH_PATHS.consent,
        requestId: pending.id,
        csrf: s.owner.csrfToken(sessionToken, `consent:${pending.id}`),
        owner: config.owner.username,
        kind: client.kind,
        clientId: client.clientId,
        clientName: client.clientName,
        clientHost: client.kind === 'cimd' ? displayHost(client.clientId) : null,
        redirectUri,
        redirectHost: displayHost(redirectUri),
        redirectIsLoopback: isLoopbackRedirect(redirectUri),
        onlyLoopback: client.redirectUris.every((u) => isLoopbackRedirect(u)),
        scopes,
        ...(s.profiles
          ? {
              profiles: {
                options: s.profiles.options(),
                suggested: s.profiles.suggest(redirectUri),
                kinds: s.profiles.kinds,
                defaultScope: s.profiles.defaultScope(),
              },
              // ADR 0033: this application's other active connections, offered for replacement (ticked by default).
              existing: s.profiles.existingConnections({
                clientId: client.clientId,
                kind: client.kind,
                redirectUri,
              }),
            }
          : {}),
      });
      return sendHtml(reply, 200, html, redirectTargets(redirectUri));
    } catch (err) {
      if (!(err instanceof RedirectError)) throw err;
      s.event('authorize.rejected', { client_id: clientId, reason: err.error }, 'warn');
      return sendBack({ error: err.error, error_description: err.description });
    }
  };

  const consent = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!originAllowed(req, config.publicUrl)) {
      return sendErrorPage(
        reply,
        403,
        'Request refused',
        'This form must be submitted from LK-Bridge itself.',
      );
    }
    if (!(req.body instanceof FormBody)) {
      return sendErrorPage(reply, 400, 'Invalid request', 'The consent form was not submitted correctly.');
    }
    const form = req.body;
    const sessionToken = req.cookies[s.owner.sessionCookie];
    const session = s.owner.getSession(sessionToken);
    if (!session || !sessionToken) {
      return sendErrorPage(
        reply,
        401,
        'Signed out',
        'Your sign-in has expired. Start the connection again from Claude.',
      );
    }
    const requestId = form.get('request_id');
    const pending = s.consents.get(requestId);
    if (!pending || !requestId || pending.sessionHash !== s.sessionHash(sessionToken)) {
      return consentGone(reply, requestId, sessionToken);
    }
    if (!s.owner.verifyCsrf(sessionToken, `consent:${requestId}`, form.get('csrf_token'))) {
      return sendErrorPage(
        reply,
        403,
        'Request refused',
        'The form token was not valid. Start again from Claude.',
      );
    }
    const decision = form.get('decision');
    if (decision !== 'approve' && decision !== 'deny') {
      return sendErrorPage(reply, 400, 'Invalid request', 'Choose Approve or Deny.');
    }
    // The owner's choice of profile and scope (policy layer). Checked before the request is used up, so a mistake
    // can be corrected with the browser's Back button.
    let profileId: string | undefined;
    // ADR 0033: the existing connections the owner left ticked. Only ids still offered for THIS application are kept
    // (a submitted id is never trusted); they are revoked later, when the code is exchanged, never now.
    let replaces: string[] = [];
    if (decision === 'approve' && s.profiles) {
      const client = s.store.getClient(pending.clientId);
      if (client) {
        const offered = new Set(
          s.profiles
            .existingConnections({
              clientId: client.clientId,
              kind: client.kind,
              redirectUri: pending.redirectUri,
            })
            .map((c) => c.id),
        );
        replaces = [...new Set(form.getAll('replace'))].filter((id) => offered.has(id));
      }
    }
    if (decision === 'approve' && s.profiles) {
      const choice = form.get('profile');
      const scope = form.get('scope');
      if (!choice || !scope) {
        return sendErrorPage(
          reply,
          400,
          'Choose a profile',
          'Choose a profile and a scope for this connection.',
        );
      }
      const newLabel = form.get('new_label');
      const newKind = form.get('new_kind');
      const confirmScopeChange = form.get('confirm_scope_change');
      const asked = {
        profileId: choice,
        scope,
        ...(newLabel !== undefined ? { newLabel } : {}),
        ...(newKind !== undefined ? { newKind } : {}),
        ...(confirmScopeChange !== undefined ? { confirmScopeChange } : {}),
      };
      // CR-2026-11-R4 (ADR 0062 decision 5): a choice that lets the connection do more (a raise, a new profile above
      // the default, a connection at scope write) needs the step-up within its window, as on the dashboard. Without it,
      // nothing is applied: this page asks for it, and the same pending request goes on once it succeeds.
      let applied = s.profiles.apply({ ...asked, steppedUp: s.owner.reauthUntil(session) !== null });
      if (!applied.ok && 'stepUp' in applied) {
        const need = applied.stepUp;
        const stepUpPage = (status: number, error?: string) =>
          sendHtml(
            reply,
            status,
            renderConsentStepUp({
              action: OAUTH_PATHS.consent,
              requestId,
              csrf: form.get('csrf_token') ?? '',
              redirectHost: displayHost(pending.redirectUri),
              fields: {
                profile: choice,
                scope,
                new_label: newLabel,
                new_kind: newKind,
                confirm_scope_change: confirmScopeChange,
              },
              replace: replaces,
              need,
              totp: s.owner.totpRequired,
              window: stepUpWindowInWords(s.owner.stepUpWindowSeconds),
              ...(error !== undefined ? { error } : {}),
            }),
            redirectTargets(pending.redirectUri),
          );
        const password = form.get('stepup_password');
        const code = form.get('stepup_totp');
        if (password === undefined && code === undefined) {
          s.event('consent.step_up_asked', { client_id: pending.clientId, why: need.why, scope: need.to });
          return stepUpPage(200);
        }
        // Counted against the sign-in limits, as the dashboard's step-up is (OwnerAuth.reauthenticate).
        const r = await s.owner.reauthenticate({ sessionToken, password, totp: code, ip: clientIp(req) });
        s.profiles.recordStepUp?.(r.ok ? { ok: true } : { ok: false, reason: r.reason });
        if (!r.ok) {
          if (r.reason === 'rate_limited') {
            reply.header('retry-after', String(r.retryAfterSeconds));
            return stepUpPage(
              429,
              `Too many failed attempts. Try again in ${Math.ceil(r.retryAfterSeconds / 60)} minute(s).`,
            );
          }
          if (r.reason === 'unavailable')
            return stepUpPage(503, `The check is not possible right now. ${r.message}`);
          if (r.reason === 'invalid') return stepUpPage(401, 'Those details were not recognised.');
        }
        // The check took a moment: the session must still be live and stepped up, and the request still waiting for it.
        const now = s.owner.peekSession(sessionToken);
        if (!now || s.owner.reauthUntil(now) === null) {
          return sendErrorPage(
            reply,
            401,
            'Signed out',
            'Your sign-in has ended. Start the connection again from Claude.',
          );
        }
        const still = s.consents.get(requestId);
        if (!still || still.sessionHash !== s.sessionHash(sessionToken)) {
          return consentGone(reply, requestId, sessionToken);
        }
        applied = s.profiles.apply({ ...asked, steppedUp: true });
      }
      if (!applied.ok && 'stepUp' in applied) {
        // Never with the step-up just made; refused rather than applied without it.
        return sendErrorPage(reply, 403, 'Request refused', 'Confirm it is you first, then try again.');
      }
      if (!applied.ok && 'confirm' in applied) {
        // A change to an existing profile's scope: ask once more, with the warning, before anything changes. The
        // request is not used up; the confirmation form posts it again with the same CSRF token.
        s.event('consent.scope_change_confirm', {
          client_id: pending.clientId,
          profile_id: applied.confirm.profileId,
          from: applied.confirm.from,
          to: applied.confirm.to,
        });
        return sendHtml(
          reply,
          200,
          renderScopeConfirm({
            action: OAUTH_PATHS.consent,
            requestId,
            csrf: form.get('csrf_token') ?? '',
            redirectHost: displayHost(pending.redirectUri),
            ...applied.confirm,
            replace: replaces,
          }),
          redirectTargets(pending.redirectUri),
        );
      }
      if (!applied.ok) return sendErrorPage(reply, 400, 'Choose a profile', applied.error);
      profileId = applied.profileId;
    }
    s.consents.delete(requestId);
    const back = (params: Record<string, string | undefined>) => {
      const target = redirectWith(pending.redirectUri, {
        ...params,
        state: pending.state,
        iss: config.issuer,
      });
      if (redirectsDirectly(pending.redirectUri)) {
        return reply.header('cache-control', 'no-store').redirect(target, 303);
      }
      // ADR 0008 amendment 2: Chrome checks every redirect after a form POST against `form-action`, and Gemini's callback
      // redirects on to another origin. A 200 page whose own navigation (a meta refresh, or its link) is not a form
      // redirect gets there. The code is the same single-use code, and the page is `no-store`.
      s.event('consent.handoff', {
        client_id: pending.clientId,
        redirect_host: displayHost(pending.redirectUri),
        outcome: params.error === undefined ? 'code' : 'error',
      });
      return sendHtml(
        reply,
        200,
        renderHandoff({ clientName: clientLabel(pending.clientId, pending.redirectUri), target }),
        [],
        'none',
      );
    };
    if (decision === 'deny') {
      s.event('consent.denied', { client_id: pending.clientId });
      return back({ error: 'access_denied', error_description: 'The owner denied the request' });
    }
    const code = s.tokens.issueCode({
      clientId: pending.clientId,
      redirectUri: pending.redirectUri,
      redirectUriProvided: pending.redirectUriProvided,
      codeChallenge: pending.codeChallenge,
      scopes: pending.scopes,
      resource: pending.resource,
      ...(profileId !== undefined ? { profileId } : {}),
      ...(replaces.length > 0 ? { replaces } : {}),
    });
    s.event('consent.granted', {
      client_id: pending.clientId,
      scope: pending.scopes.join(' '),
      redirect_host: displayHost(pending.redirectUri),
      ...(profileId !== undefined ? { profile_id: profileId } : {}),
      ...(replaces.length > 0 ? { replaces: replaces.length } : {}),
    });
    return back({ code });
  };

  app.get(OAUTH_PATHS.authorize, authorize);
  app.get(LEGACY_ALIASES.authorize, authorize);
  app.post(OAUTH_PATHS.consent, consent);
}
