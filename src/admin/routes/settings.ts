import * as z from 'zod';
import { AdminHttpError } from '../http.js';
import {
  LIMITED_TIERS,
  contactEmailSchema,
  readStoredSettings,
  tierLimitsSchema,
  type StoredSettings,
} from '../runtime-settings.js';
import { createConfigSettings, type ConfigSettings } from '../config-settings.js';
import { RestartUnavailableError } from '../restart.js';
import { parseInput, type Register } from './util.js';

const confirm = z.literal(true);

export const registerSettings: Register = (api, ctx) => {
  const { config, envConfig } = ctx.deps.runtime;
  const { actions } = ctx;
  const { db } = ctx.deps.runtime.policy.store;

  /** Each deferred setting: what is running, what is stored, and what applies if the stored value is cleared. */
  const view = () => {
    const stored: StoredSettings = readStoredSettings(db);
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const tierRunning = Object.fromEntries(LIMITED_TIERS.map((t) => [t, config.lk.tierLimits[t] ?? null]));
    const tierEnv = Object.fromEntries(LIMITED_TIERS.map((t) => [t, envConfig.lk.tierLimits[t] ?? null]));
    const tierWanted = Object.fromEntries(
      LIMITED_TIERS.map((t) => [t, stored.tierLimits?.[t] ?? envConfig.lk.tierLimits[t] ?? null]),
    );
    return {
      tierLimits: {
        running: tierRunning,
        stored: stored.tierLimits,
        environment: tierEnv,
        pendingRestart: !same(tierWanted, tierRunning),
        tiers: LIMITED_TIERS,
        appliesAt: 'restart',
      },
      contactEmail: { stored: stored.contactEmail, appliesAt: 'immediately' },
      reserveFloors: { appliesAt: 'immediately' },
    };
  };

  api.get('/settings', () => ({ settings: view() }));

  // ------------------------------------------------------------------ v3 F8 (ADR 0073): every setting, by group

  const cfg = ctx.deps.runtime.configSettings;
  const { credentials } = ctx.deps.services;
  const model: ConfigSettings | null = cfg
    ? createConfigSettings({
        runtime: ctx.deps.runtime,
        cfg,
        actions,
        db,
        now: ctx.now,
        ownerStored: () => {
          const pw = credentials.password();
          return { password: pw.ok && pw.source === 'store', totp: credentials.totp().state === 'on' };
        },
      })
    : null;
  const need = (): ConfigSettings => {
    if (!model)
      throw new AdminHttpError(503, 'SETTINGS_UNAVAILABLE', 'This runtime has no settings registry.');
    return model;
  };
  const keyParam = z.object({
    key: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z][A-Za-z0-9_]*$/),
  });
  const setBody = z.union([
    z.object({ value: z.union([z.number(), z.boolean(), z.string().max(4096)]), confirm }),
    z.object({ amount: z.number(), unit: z.string().max(16), confirm }),
  ]);

  /** Every registry entry with its value and source; secrets as "set" or "not set" only. */
  api.get('/settings/config', () => need().list());
  api.put('/settings/config/:key', (req) => {
    const { key } = parseInput(keyParam, req.params);
    const b = parseInput(setBody, req.body);
    return {
      entry: need().set(key, 'amount' in b ? { amount: b.amount, unit: b.unit } : { value: b.value }),
    };
  });
  /**
   * C1.2 (ADR 0100): a list setting layered over its defaults: `{ add: [{ value, note }], remove: [...] }`, or a plain
   * list (converted: an entry in the defaults is implied, one not in them added, a default missing from it removed).
   */
  const listBody = z.object({
    value: z.union([
      z.object({
        add: z
          .array(
            z.union([
              z.string().max(1_000),
              z.object({ value: z.string().max(1_000), note: z.string().max(500).nullish() }).strict(),
            ]),
          )
          .max(1_000)
          .optional(),
        remove: z.array(z.string().max(1_000)).max(1_000).optional(),
      }),
      z.array(z.string().max(1_000)).max(1_000),
      z.string().max(200_000),
    ]),
    confirm,
  });
  api.put('/settings/config/:key/list', (req) => {
    const { key } = parseInput(keyParam, req.params);
    const b = parseInput(listBody, req.body);
    return { entry: need().set(key, { value: b.value }) };
  });
  /** C1.2: the owner has looked at the defaults that changed (a list's new defaults, a scalar's changed default). */
  api.post('/settings/config/:key/acknowledge', (req) => {
    const { key } = parseInput(keyParam, req.params);
    return { entry: need().acknowledge(key) };
  });
  /** C1.2: the settings with news in their defaults (the Settings navigation badge). */
  api.get('/settings/attention', () => {
    const keys = model ? model.attention() : [];
    return { count: keys.length, keys };
  });
  api.post('/settings/config/:key/reset', (req) => {
    const { key } = parseInput(keyParam, req.params);
    parseInput(z.object({ confirm }), req.body);
    return { entry: need().reset(key) };
  });
  /** S7: drains, flushes and exits 75; systemd starts the bridge again. Under systemd only. */
  api.post('/bridge/restart', (req, reply) => {
    parseInput(z.object({ confirm }), req.body);
    if (!cfg) throw new AdminHttpError(503, 'RESTART_UNAVAILABLE', 'This runtime cannot restart.');
    try {
      cfg.restart.request('owner');
    } catch (e) {
      if (e instanceof RestartUnavailableError)
        throw new AdminHttpError(409, 'RESTART_UNAVAILABLE', e.message);
      throw e;
    }
    return reply.code(202).send({ restarting: true, restart: cfg.restart.status() });
  });

  api.put('/settings/contact-email', (req) => {
    const b = parseInput(z.object({ value: contactEmailSchema.nullable(), confirm }), req.body);
    actions.setContactEmail(b.value);
    return { settings: view() };
  });
  api.put('/settings/tier-limits', (req) => {
    const b = parseInput(z.object({ value: tierLimitsSchema.nullable(), confirm }), req.body);
    actions.setTierLimits(b.value);
    return { settings: view() };
  });
  // W7a.5 (ADR 0145): the write journal's pages (list and entry) went with the job engine.
};
