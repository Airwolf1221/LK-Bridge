import * as z from 'zod';
import { DEFAULT_PAT_PROFILE, PROFILE_KINDS, SCOPES } from '../../policy/index.js';
import { redactDeep } from '../redact.js';
import { requireReauth } from '../guard.js';
import { idSchema, parseInput, type Register } from './util.js';

const scope = z.enum(SCOPES);

export const registerPolicy: Register = (api, ctx) => {
  const { policy } = ctx.deps.runtime;
  const { actions } = ctx;
  const cmd = policy.commands;
  // W7a.5 (ADR 0145): the proposals, their decisions and their bulk forms went with the job engine.

  // --------------------------------------------------------------------------------------- clients & access

  /** Profiles, the default scope, and grants and PATs (each with its profile, last use and expiry). */
  api.get('/clients', () => ({
    profiles: cmd.listProfiles('owner'),
    defaultScope: cmd.getDefaultScope('owner'),
    connections: redactDeep(policy.connections.withHistory(cmd.listGrantsAndPats('owner'))),
    kinds: PROFILE_KINDS,
    scopes: SCOPES,
    // ADR 0081 amendment 6: the profile a new personal access token gets by default; the dialog says it comes back.
    defaultPatProfile: DEFAULT_PAT_PROFILE,
    // Hotfix (ADR 0033): the connection settings, in days (0 = never).
    settings: {
      autoRemoveDays: cmd.getAutoRemoveDays('owner'),
      staleAfterDays: cmd.getStaleAfterDays('owner'),
    },
  }));

  api.post('/clients/profiles', (req) => {
    // ADR 0081: a profile holds its connections' scope: making one asks for a fresh code (whether a scope is given or
    // the default is taken).
    requireReauth(ctx.deps.services, req);
    const b = parseInput(
      z.object({ label: z.string().min(1).max(64), kind: z.enum(PROFILE_KINDS), scope: scope.optional() }),
      req.body,
    );
    return {
      profile: actions.createProfile({
        label: b.label,
        kind: b.kind,
        ...(b.scope ? { scope: b.scope } : {}),
      }),
    };
  });

  // ADR 0081 amendment 6: deleting a profile (it is hidden; its history keeps its id and label) asks for a fresh code, as
  // every other change to a profile does. Refused with 409 PROFILE_IN_USE while any active connection uses it.
  api.delete('/clients/profiles/:id', (req) => {
    requireReauth(ctx.deps.services, req);
    const { id } = parseInput(z.object({ id: idSchema }), req.params);
    return { deleted: actions.deleteProfile(id) };
  });

  api.put('/clients/profiles/:id/scope', (req) => {
    // ADR 0081: a profile's scope is every one of its connections' scope: any change, a raise or a lowering, asks.
    requireReauth(ctx.deps.services, req);
    const { id } = parseInput(z.object({ id: idSchema }), req.params);
    const b = parseInput(z.object({ scope, confirmRaise: z.boolean().default(false) }), req.body);
    return { profile: actions.setScope(id, b.scope, b.confirmRaise) };
  });

  /** v2 B2: whether the profile's connections are shown the low-level tools (hiding is cosmetic; policy is unchanged). */
  api.put('/clients/profiles/:id/low-level-tools', (req) => {
    // ADR 0081: no fresh code (what the tool list shows, not what a connection may do).
    const { id } = parseInput(z.object({ id: idSchema }), req.params);
    const b = parseInput(z.object({ show: z.boolean() }), req.body);
    return { profile: actions.setShowLowLevelTools(id, b.show) };
  });

  api.put('/clients/default-scope', (req) => {
    // ADR 0081: the scope new connections start at: any change asks for a fresh code.
    requireReauth(ctx.deps.services, req);
    const b = parseInput(z.object({ scope, confirmRaise: z.boolean().default(false) }), req.body);
    return { defaultScope: actions.setDefaultScope(b.scope, b.confirmRaise) };
  });

  api.put('/clients/connections/:id/profile', (req) => {
    // ADR 0081: moving a connection to another profile changes what it may do: any move asks for a fresh code.
    requireReauth(ctx.deps.services, req);
    const { id } = parseInput(z.object({ id: idSchema }), req.params);
    const b = parseInput(z.object({ profileId: idSchema }), req.body);
    return { connection: redactDeep(actions.setConnectionProfile(id, b.profileId)) };
  });

  // ADR 0081 (the owner listed revoking): revoking or removing a connection asks for a fresh code, as making one does.
  api.post('/clients/connections/:id/revoke', (req) => {
    requireReauth(ctx.deps.services, req);
    const { id } = parseInput(z.object({ id: idSchema }), req.params);
    return { revoked: actions.revokeConnection(id) };
  });

  // ADR 0033: removing revoked and expired connections. An active connection is refused (409 CONNECTION_ACTIVE).
  // The fixed path is registered before `:id/remove`, so `remove-inactive` is never read as an id.
  api.post('/clients/connections/remove-inactive', (req) => {
    requireReauth(ctx.deps.services, req); // ADR 0081: a revoke in bulk
    return actions.removeInactiveConnections();
  });

  api.post('/clients/connections/:id/remove', (req) => {
    requireReauth(ctx.deps.services, req); // ADR 0081
    const { id } = parseInput(z.object({ id: idSchema }), req.params);
    return { removed: actions.removeConnection(id) };
  });

  /** Revokes the stale connections of one profile (unused for `settings.staleAfterDays`). */
  api.post('/clients/connections/revoke-stale', (req) => {
    requireReauth(ctx.deps.services, req); // ADR 0081: a revoke in bulk
    const b = parseInput(z.object({ profileId: idSchema }), req.body);
    return actions.revokeStaleConnections(b.profileId);
  });

  const days = z.object({ days: z.number().int().min(0).max(3650) });
  // ADR 0081: the clean-up settings revoke nothing (they remove the records of connections already dead, or mark stale
  // ones): no fresh code.
  api.put('/clients/settings/auto-remove-days', (req) => {
    const b = parseInput(days, req.body);
    return { autoRemoveDays: actions.setAutoRemoveDays(b.days) };
  });
  api.put('/clients/settings/stale-after-days', (req) => {
    const b = parseInput(days, req.body);
    return { staleAfterDays: actions.setStaleAfterDays(b.days) };
  });

  /** The one response that carries a token value, once. Nothing stores or logs it; only its hash is kept. */
  api.post('/clients/pats', (req, reply) => {
    // R2-50, ADR 0062, ADR 0081: a new credential (a key), at any scope.
    requireReauth(ctx.deps.services, req);
    const b = parseInput(
      z.object({
        name: z.string().min(1).max(100),
        profileId: idSchema,
        expiresInDays: z.number().int().min(1).max(3650).optional(),
      }),
      req.body,
    );
    const created = actions.createPat({
      name: b.name,
      profileId: b.profileId,
      ...(b.expiresInDays !== undefined ? { expiresInDays: b.expiresInDays } : {}),
    });
    return reply.code(201).send({ token: created.token, pat: created.pat, shownOnce: true });
  });
};
