/**
 * Maintenance Jobs page API (chunk 6, docs/maintenance.md). Every change goes through the owner commands
 * (`runtime.maintenance.commands`), which audit it and emit a `policy` event; a route only validates and calls.
 */
import * as z from 'zod';
import { AdminHttpError } from '../http.js';
import { idSchema, parseInput, projectParam, type Register, projectFor } from './util.js';

export const registerMaintenance: Register = (api, ctx) => {
  const { maintenance } = ctx.deps.runtime;
  const cmd = maintenance.commands;
  const params = z.object({ id: idSchema });

  // ------------------------------------------------------------------------------ OPS2 (ADR 0112): the Database card

  /**
   * The bridge database: the file's size, its free pages and auto-vacuum mode, the largest tables (the last measurement,
   * `db:sizes`' view), each prune's last result, the last vacuum, the write journal's settings and size, and the
   * retention settings. Cheap: nothing is scanned here (the measurement runs after the nightly prune, or on request).
   */
  api.get('/maintenance/database', () => {
    const u = maintenance.upkeep;
    if (!u) return { database: null };
    const files = u.fileBytes();
    const last = u.lastResults();
    const pages = u.pageState();
    return {
      database: {
        file: files.file,
        fileBytes: files.main,
        walBytes: files.wal,
        ...pages,
        autoVacuum: u.autoVacuum(),
        sizes: last.sizes,
        measuring: u.measuringNow,
        prunes: last.prunes,
        vacuum: last.vacuum,
        journal: u.journalState(),
        jobsWindow: u.journalWindowStart(),
        settings: {
          budgetSampleRetentionDays: u.settings.budgetSampleRetentionDays,
          retagRunsKept: u.settings.retagRunsKept,
        },
      },
    };
  });

  /** Measures the largest tables again now (in a worker thread). Answers at once; the card shows it when done. */
  api.post('/maintenance/database/measure', (_req, reply) => {
    const u = maintenance.upkeep;
    if (!u)
      throw new AdminHttpError(409, 'NOT_RUNNING', 'The database upkeep is not running on this bridge.');
    const already = u.measuringNow;
    u.measureSizes().catch(() => undefined); // a failure leaves the last measurement in place
    return reply.code(202).send({ measuring: true, already });
  });

  api.get('/maintenance', () => ({
    jobs: cmd.list('owner'),
    schedulerEnabled: maintenance.scheduler.enabled,
    now: ctx.now(),
  }));

  /** v2 E5.1: `?project=` narrows the history to that project's runs; without it, every project's (each row names it). */
  api.get('/maintenance/:id', (req) => {
    const { id } = parseInput(params, req.params);
    const q = parseInput(z.object({ project: projectParam }), req.query);
    const p = q.project !== undefined ? ctx.project(q.project) : null;
    return { job: cmd.get('owner', id, p?.id) };
  });

  api.post('/maintenance/:id/enable', (req) => {
    const { id } = parseInput(params, req.params);
    return { job: cmd.enable('owner', id) };
  });

  api.post('/maintenance/:id/disable', (req) => {
    const { id } = parseInput(params, req.params);
    return { job: cmd.disable('owner', id) };
  });

  /** `schedule: null` restores the default. The schedule itself is validated by the scheduler. */
  api.put('/maintenance/:id/schedule', (req) => {
    const { id } = parseInput(params, req.params);
    const body = parseInput(
      z.object({ schedule: z.unknown() }).refine((b) => b.schedule !== undefined, 'schedule is required'),
      req.body,
    );
    return { job: cmd.setSchedule('owner', id, body.schedule) };
  });

  /**
   * Starts the run and answers at once with the job as `running`; the page follows it on its next refresh. v2 E5.1: an
   * optional `project` (in the body) runs a per-project job for that project only; a bridge-wide job ignores it.
   */
  api.post('/maintenance/:id/run', (req, reply) => {
    const { id } = parseInput(params, req.params);
    const body = parseInput(z.object({ project: projectParam }).strict(), req.body ?? {});
    const address = parseInput(z.object({ project: projectParam }).loose(), req.query ?? {}).project;
    const project =
      body.project !== undefined || address !== undefined ? projectFor(ctx, req, body.project) : undefined;
    const { job, done } = cmd.runNow('owner', id, project);
    done.catch(() => undefined); // failures are recorded on the run; nothing is left unhandled
    return reply.code(202).send({ job });
  });
};
