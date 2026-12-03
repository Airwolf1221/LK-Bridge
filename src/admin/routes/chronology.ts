/**
 * Chronology sync on the dashboard (v2 D1, ADR 0038; docs/dashboard.md):
 *
 * - each project's chronology settings: what a lookup by naming convention finds in the tree (free), "Read the
 *   chronology" (reads the calendar, the Main table, each age table and timeline: about 3 requests per age) and the
 *   owner's confirmation of what it found, including how the tables write dates and KCY values (learned from the rows),
 *   which needs no fresh code (ADR 0081); every change audited (`project.set_chronology`).
 *   Until confirmed, the chronology tools refuse;
 * - the chronology changes (the record each timeline tool's job writes), newest first, with "Mark resolved" for a
 *   change that stopped part-way and was fixed by hand (audited `chronology.resolve`);
 * - the chronology check's last findings, and a button that runs it now (findings only, never repairs);
 * - "Propose a fix" for a finding (a row without an event, or a row and its event disagreeing about the date): ONE
 *   `sync_timeline_event` proposal for the owner to approve as normal on the Proposals page (v2 D1.1, ADR 0039).
 */
import * as z from 'zod';
import { ChronologyError, chronologySchema, normaliseAge } from '../../chronology/index.js';
import { tableDocumentIds } from '../../chronology/parts.js';
import { AdminHttpError } from '../http.js';
import { limitSchema, parseInput, projectParam, type Register, projectFor } from './util.js';
import { buildMigrationMap, mapCandidates, MapBuildError } from '../../chronology/map-build.js';
import { decisions } from '../../chronology/undated.js';
import { kinds } from '../../chronology/undated-scan.js';
import { PROSE_CODES } from '../../chronology/prose.js';

const nameParam = z.object({ name: z.string().min(1).max(64) });

export const registerChronology: Register = (api, ctx) => {
  const { projects } = ctx.deps.runtime;
  const chronology = () => {
    const c = ctx.deps.runtime.chronology;
    if (!c) throw new AdminHttpError(503, 'CHRONOLOGY_UNAVAILABLE', 'Chronology sync is not running.');
    return c;
  };
  const projectByName = (name: string) => {
    const p = projects.find(name);
    if (!p?.id) throw new AdminHttpError(404, 'UNKNOWN_PROJECT', `No project ${name} with stored data`);
    if (p.status === 'archived') throw new AdminHttpError(409, 'PROJECT_ARCHIVED', `${p.name} is removed.`);
    return { id: p.id, name: p.name };
  };
  const view = (id: string, name: string) => {
    const c = chronology();
    const config = c.config(id);
    return {
      project: name,
      config,
      find: c.find(id),
      ready: c.readiness(id),
      calendarCached: config.calendarId ? c.calendar(id) !== null : false,
    };
  };
  const wrap = <T>(f: () => T): T => {
    try {
      return f();
    } catch (e) {
      if (e instanceof ChronologyError) throw new AdminHttpError(400, e.code, e.message);
      throw e;
    }
  };

  /** The settings, what the lookup by name finds in the tree, and whether the confirmed settings still hold. */
  api.get('/projects/:name/chronology', (req) => {
    const p = projectByName(parseInput(nameParam, req.params).name);
    return view(p.id, p.name);
  });

  /** "Read the chronology": the calendar, the Main table, each age table and timeline (about 3 reads per age). */
  api.post('/projects/:name/chronology/lookup', async (req) => {
    const p = projectByName(parseInput(nameParam, req.params).name);
    const found = await chronology().lookup(p.id, 'P1');
    return { project: p.name, ...found };
  });

  /**
   * The owner's confirmation (`settings` as the lookup proposed them, perhaps edited) or `reset: true`. Audited.
   * CR-2026-11-R4 (SE-16) had them ask for the step-up as a project's settings; ADR 0081: neither confirming nor a
   * reset (which makes the tools refuse until the owner confirms again) asks for a fresh code.
   */
  api.put('/projects/:name/chronology', async (req) => {
    const p = projectByName(parseInput(nameParam, req.params).name);
    const body = parseInput(
      z
        .object({
          confirm: z.literal(true),
          reset: z.boolean().optional(),
          settings: chronologySchema.optional(),
        })
        .strict(),
      req.body,
    );
    if (body.reset === true) wrap(() => chronology().update('owner', p.id, null));
    else if (body.settings) {
      // v3 F14 (ADR 0084, E1): an age whose table document changed: the new document's row ids (one read each), so its
      // links and table-only marks follow it in the confirmation's transaction; the screen says how many moved.
      const was = chronology().config(p.id);
      // v3 F15 (ADR 0090): per part: every table document of an age that was not one of its parts before.
      const changed = (body.settings.ages ?? []).flatMap((a) => {
        const old = was.ages.find((x) => x.name.toLowerCase() === a.name.toLowerCase());
        if (!old) return [];
        const then = new Set(tableDocumentIds(old));
        const now = tableDocumentIds(normaliseAge(a));
        return now.some((x) => !then.has(x)) && [...then].some((x) => !now.includes(x))
          ? now.filter((x) => !then.has(x))
          : [];
      });
      const read = changed.length > 0 ? await chronology().tableRowIds(p.id, changed) : new Map();
      const rowIds = new Map([...read].filter(([, v]) => v !== null) as [string, ReadonlySet<string>][]);
      let moved: unknown[] = [];
      wrap(() =>
        chronology().update('owner', p.id, body.settings!, {
          rowIds,
          moved: (m) => {
            moved = [...m];
          },
        }),
      );
      return { ...view(p.id, p.name), ...(moved.length > 0 ? { moved } : {}) };
    } else throw new AdminHttpError(400, 'INVALID_INPUT', 'Send settings to confirm, or reset: true.');
    return view(p.id, p.name);
  });

  /** The chronology changes of the `project` query parameter's project, newest first. */
  api.get('/chronology/records', (req) => {
    const q = parseInput(
      z.object({
        project: projectParam,
        limit: limitSchema(100, 500),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      req.query,
    );
    const p = ctx.project(q.project);
    const store = chronology().store;
    const rows = store.recent(p.id, { limit: q.limit, offset: q.offset });
    return {
      project: p,
      total: store.count(p.id),
      incomplete: store.incomplete(p.id).length,
      records: rows.map((r) => ({
        id: r.id,
        tool: r.tool,
        summary: r.summary,
        ages: r.ages,
        state: r.state,
        jobId: r.jobId,
        jobs: r.jobs,
        principalId: r.principalId,
        approver: r.approver,
        proposalId: r.proposalId,
        writes: r.target.writes.map((w) => w.kind),
        detail: r.detail,
        createdAt: r.createdAt,
        completedAt: r.completedAt,
      })),
      principals: ctx.principals(rows.map((r) => r.principalId)),
    };
  });

  /** "Mark resolved": a change that stopped part-way and was finished or undone by hand. Audited. */
  api.post('/chronology/records/:id/resolve', (req) => {
    const id = parseInput(z.object({ id: z.coerce.number().int().min(1) }), req.params).id;
    const b = parseInput(z.object({ confirm: z.literal(true), project: projectParam }), req.body);
    const p = projectFor(ctx, req, b.project);
    wrap(() => chronology().resolve('owner', p.id, id));
    return { ok: true, record: chronology().store.get(p.id, id) };
  });

  /** The chronology check's last run (findings only). */
  /**
   * v3 F10 (ADR 0078, C5): what the automation's chronology codes did (the rows and events it synced or proposed), and
   * when the automation last ran.
   */
  api.get('/chronology/automation', (req) => {
    const q = parseInput(z.object({ project: projectParam }), req.query);
    const p = ctx.project(q.project);
    const a = ctx.deps.runtime.automation;
    if (!a) return { project: p, available: false };
    return { project: p, available: true, ...a.chronologyView(p.id) };
  });

  api.get('/chronology/check', (req) => {
    const q = parseInput(z.object({ project: projectParam }), req.query);
    const p = ctx.project(q.project);
    const store = chronology().store;
    // R4 A5-05: the page shows the newest check with its state (running, failed with its error); the audit folds in the
    // newest that succeeded. A check a stop left running was closed when the bridge started.
    return { project: p, last: store.lastCheck(p.id), running: store.runningCheck(p.id) !== null };
  });

  /** Runs the chronology check now (in the background; GET /chronology/check follows it). Reads only. */
  api.post('/chronology/check', (req) => {
    const b = parseInput(z.object({ confirm: z.literal(true), project: projectParam }), req.body);
    const p = projectFor(ctx, req, b.project);
    const c = chronology();
    if (c.store.runningCheck(p.id))
      throw new AdminHttpError(409, 'CHECK_RUNNING', 'A chronology check is already running.');
    const ready = c.readiness(p.id);
    if (!ready.ok) throw new AdminHttpError(409, ready.code, ready.message);
    // v3 F6a.1: owned by the runtime (a stop waits for it before the database closes).
    const run = c.check(p.id, 'manual', 'P2');
    if (ctx.deps.runtime.background)
      void ctx.deps.runtime.background.track('the chronology check (Check now)', run);
    else void run.catch(() => undefined);
    return { started: true };
  });

  /**
   * "Apply fix" for one finding of the check: `sync_timeline_event` for that table row, or (v2 E5 hotfix,
   * `kind: 'count'`) the age's Main count set to its table's row count. v3 F12 (ADR 0081): the owner confirms it in its
   * dialog and it runs at once as one job (no proposal to approve next). Reads about 3 requests to plan (the count fix: the calendar, the Main document,
   * the age table and one page of events per 100); writes nothing. Audited `chronology.propose_fix`.
   */
  api.post('/chronology/propose-fix', async (req) => {
    const b = parseInput(
      z
        .object({
          confirm: z.literal(true),
          project: projectParam,
          age: z.string().min(1).max(200),
          // v2 E5 hotfix: `count` proposes the Main count of the age set to its table's row count (no row).
          // v2 E6 (ADR 0048): `orphan` proposes deleting an event without a row (only the event).
          // v3 F10 (ADR 0078): `kcy`, `style` (a row), `uri` (an event) and `order` (an age), the four repairs.
          // v3 F15 (ADR 0090): `part` moves a row to the part of a split age its start year belongs in.
          // v3 F15.1: `label` gives an age's Main links their documents' names; `tabs` puts its parts in range order.
          kind: z
            .enum(['sync', 'count', 'orphan', 'kcy', 'style', 'uri', 'order', 'part', 'label', 'tabs'])
            .optional(),
          // v3 F15: the part of a split age a count or order fix is of (default the first part found wanting).
          tableDocumentId: z.string().min(1).max(64).optional(),
          rowId: z.string().min(1).max(64).optional(),
          eventId: z.string().min(1).max(64).optional(),
          // v2 E6: a repair that turns a range into a single date (or the reverse) is confirmed by the owner.
          confirmShapeChange: z.boolean().optional(),
          // v3 F2.1: "Make a new event" (a sync fix whose candidates the owner passes over). With `eventId` on a sync
          // fix: "Use this event" / "Pair with this row".
          createNew: z.boolean().optional(),
        })
        .strict()
        .refine((x) => !(x.createNew === true && x.eventId !== undefined), {
          message: 'createNew and eventId cannot be given together',
          path: ['createNew'],
        })
        .refine(
          (x) =>
            x.kind === 'count' ||
            x.kind === 'orphan' ||
            x.kind === 'uri' ||
            x.kind === 'order' ||
            x.kind === 'label' ||
            x.kind === 'tabs' ||
            x.rowId !== undefined,
          {
            message: 'rowId is required unless kind is count, orphan, uri, order, label or tabs',
            path: ['rowId'],
          },
        )
        .refine((x) => (x.kind !== 'orphan' && x.kind !== 'uri') || x.eventId !== undefined, {
          message: 'eventId is required when kind is orphan or uri',
          path: ['eventId'],
        }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    try {
      return await chronology().proposeFix(
        'owner',
        p.id,
        b.kind === 'part'
          ? { kind: 'part', age: b.age, rowId: b.rowId! }
          : b.kind === 'label' || b.kind === 'tabs'
            ? { kind: b.kind, age: b.age }
            : b.kind === 'count'
              ? {
                  kind: 'count',
                  age: b.age,
                  ...(b.tableDocumentId ? { tableDocumentId: b.tableDocumentId } : {}),
                }
              : b.kind === 'orphan'
                ? { kind: 'orphan', age: b.age, eventId: b.eventId! }
                : b.kind === 'uri'
                  ? { kind: 'uri', age: b.age, eventId: b.eventId! }
                  : b.kind === 'order'
                    ? {
                        kind: 'order',
                        age: b.age,
                        ...(b.tableDocumentId ? { tableDocumentId: b.tableDocumentId } : {}),
                      }
                    : b.kind === 'kcy' || b.kind === 'style'
                      ? { kind: b.kind, age: b.age, rowId: b.rowId! }
                      : {
                          age: b.age,
                          rowId: b.rowId!,
                          ...(b.confirmShapeChange === true ? { confirmShapeChange: true } : {}),
                          ...(b.eventId !== undefined ? { eventId: b.eventId } : {}),
                          ...(b.createNew === true ? { createNew: true } : {}),
                        },
        // v3 F12 (ADR 0081): confirmed in its dialog (`confirm: true`), the owner's fix runs at once as one job.
        { ownerConfirmed: true },
      );
    } catch (e) {
      if (e instanceof ChronologyError) throw chronologyHttpError(e);
      throw e;
    }
  });

  // ----------------------------------------------------------------------------- v3 F15 (ADR 0090): splits

  const cutsSchema = z.array(z.union([z.string().min(1).max(64), z.number().int()])).max(50);
  const splitError = (e: unknown): never => {
    if (e instanceof ChronologyError) throw chronologyHttpError(e);
    throw e;
  };

  /** The splits of the `project` query parameter's project, newest first (running, stopped, complete, cancelled). */
  api.get('/chronology/splits', (req) => {
    const q = parseInput(z.object({ project: projectParam }), req.query);
    const p = ctx.project(q.project);
    return { project: p, splits: chronology().splits.list(p.id) };
  });

  /**
   * The split plan of an age's table (or one named part): free of writes, one read of the table (each part's, without
   * `tableDocumentId` on a split age) and the calendar. `cuts` (comma-separated years or KCY values): the owner's own.
   */
  api.get('/chronology/split-plan', async (req) => {
    const q = parseInput(
      z.object({
        project: projectParam,
        age: z.string().min(1).max(200),
        tableDocumentId: z.string().min(1).max(64).optional(),
        cuts: z.string().max(2000).optional(),
      }),
      req.query,
    );
    const p = ctx.project(q.project);
    const cuts = q.cuts
      ?.split(',')
      .map((x) => x.trim())
      .filter((x) => x.length > 0);
    try {
      return {
        project: p,
        plan: await chronology().planSplit(p.id, {
          age: q.age,
          ...(q.tableDocumentId ? { tableDocumentId: q.tableDocumentId } : {}),
          ...(cuts && cuts.length > 0 ? { cuts } : {}),
        }),
      };
    } catch (e) {
      return splitError(e);
    }
  });

  /** The owner's approval of a split plan (its `planKey` and cuts, as reviewed): runs in the background. Audited. */
  api.post('/chronology/split', async (req) => {
    const b = parseInput(
      z
        .object({
          confirm: z.literal(true),
          project: projectParam,
          age: z.string().min(1).max(200),
          tableDocumentId: z.string().min(1).max(64).optional(),
          cuts: cutsSchema.min(1),
          planKey: z.string().min(8).max(128),
        })
        .strict(),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    try {
      const split = await chronology().startSplit('owner', p.id, {
        age: b.age,
        cuts: b.cuts,
        planKey: b.planKey,
        ...(b.tableDocumentId ? { tableDocumentId: b.tableDocumentId } : {}),
      });
      return { started: true, split };
    } catch (e) {
      return splitError(e);
    }
  });

  /** A stopped split run again from where it stopped (in the background). Audited. */
  api.post('/chronology/splits/:id/resume', (req) => {
    const { id } = parseInput(z.object({ id: z.coerce.number().int().positive() }), req.params);
    const b = parseInput(z.object({ confirm: z.literal(true), project: projectParam }).strict(), req.body);
    const p = projectFor(ctx, req, b.project);
    const c = chronology();
    try {
      const run = c.resumeSplit('owner', p.id, id);
      if (ctx.deps.runtime.background)
        void ctx.deps.runtime.background.track(`the chronology split ${id}`, run);
      else void run.catch(() => undefined);
      return { resumed: true, split: c.splits.get(p.id, id) };
    } catch (e) {
      return splitError(e);
    }
  });

  /** A stopped split given up (only before it touched anything but its new documents). Audited. */
  api.post('/chronology/splits/:id/cancel', (req) => {
    const { id } = parseInput(z.object({ id: z.coerce.number().int().positive() }), req.params);
    const b = parseInput(z.object({ confirm: z.literal(true), project: projectParam }).strict(), req.body);
    const p = projectFor(ctx, req, b.project);
    try {
      return { split: chronology().cancelSplit('owner', p.id, id) };
    } catch (e) {
      return splitError(e);
    }
  });

  /** v2 E6 (ADR 0048): the table-only marks of the `project` query parameter's project. */
  api.get('/chronology/table-only', (req) => {
    const q = parseInput(z.object({ project: projectParam }), req.query);
    const p = ctx.project(q.project);
    return { project: p, marks: chronology().store.tableOnly(p.id) };
  });

  /**
   * v2 E6 (ADR 0048): marks a row table-only (the owner never wants it on the timeline), or clears the mark
   * (`tableOnly: false`). Marking reads the age table once (the row's cells are kept with the mark: it holds while
   * they are unchanged). Audited `chronology.table_only`.
   */
  api.post('/chronology/table-only', async (req) => {
    const b = parseInput(
      z
        .object({
          confirm: z.literal(true),
          project: projectParam,
          age: z.string().min(1).max(200),
          rowId: z.string().min(1).max(64),
          tableOnly: z.boolean(),
          reason: z.string().max(500).optional(),
        })
        .strict(),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    try {
      if (!b.tableOnly) {
        chronology().unmarkTableOnly('owner', p.id, { age: b.age, rowId: b.rowId });
        return { ok: true, mark: null };
      }
      const mark = await chronology().markTableOnly('owner', p.id, {
        age: b.age,
        rowId: b.rowId,
        reason: b.reason ?? null,
      });
      return { ok: true, mark };
    } catch (e) {
      if (e instanceof ChronologyError) throw chronologyHttpError(e);
      throw e;
    }
  });

  // ============================================================================================ v3 F14 (ADR 0084)

  /** E3: "This is row N's event": the rows an event without a row could be, nearest first (two reads, P1). */
  api.get('/chronology/event-rows', async (req) => {
    const q = parseInput(
      z.object({
        project: projectParam,
        age: z.string().min(1).max(200),
        eventId: z.string().min(1).max(64),
      }),
      req.query,
    );
    const p = ctx.project(q.project);
    try {
      return {
        project: p,
        ...(await chronology().eventRowCandidates(p.id, { age: q.age, eventId: q.eventId })),
      };
    } catch (e) {
      if (e instanceof ChronologyError) throw chronologyHttpError(e);
      throw e;
    }
  });

  /** E3: the owner confirms "This is row N's event": the link is recorded; the date-mismatch fix then does the rest. */
  api.post('/chronology/event-row', async (req) => {
    const b = parseInput(
      z.object({
        confirm: z.literal(true),
        project: projectParam,
        age: z.string().min(1).max(200),
        eventId: z.string().min(1).max(64),
        rowId: z.string().min(1).max(64),
        tableDocumentId: z.string().min(1).max(64).optional(),
      }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    try {
      await chronology().linkEventToRow('owner', p.id, {
        age: b.age,
        eventId: b.eventId,
        rowId: b.rowId,
        ...(b.tableDocumentId ? { tableDocumentId: b.tableDocumentId } : {}),
      });
    } catch (e) {
      if (e instanceof ChronologyError) throw chronologyHttpError(e);
      throw e;
    }
    return {
      ok: true,
      hint: 'Linked. Run the chronology check: the pair is then one event, and a date that differs is the date-mismatch fix’s.',
    };
  });

  const maps = () => {
    const m = ctx.deps.runtime.migrationMaps;
    if (!m) throw new AdminHttpError(503, 'MAPS_UNAVAILABLE', 'The migration maps are not running.');
    return m;
  };
  const snapshotsSource = () => {
    const s = ctx.deps.runtime.snapshots;
    if (!s) throw new AdminHttpError(503, 'SNAPSHOTS_UNAVAILABLE', 'Snapshots are not running.');
    return {
      index: s.index,
      piece: (sha: string) => s.store.getJson<unknown>(sha),
      retention: { keepFullDays: s.settings.keepFullDays, keepWeekly: s.settings.keepWeekly },
    };
  };

  /**
   * The Migration map panel: the active map (its counts and notes), the full snapshots holding the chronology page
   * (newest first, with their expiry: the oldest still kept and those within 7 days of expiry are flagged), and the
   * maps built before. Free: the bridge's own database.
   */
  api.get('/chronology/migration-map', (req) => {
    const q = parseInput(z.object({ project: projectParam }), req.query);
    const p = ctx.project(q.project);
    const config = chronology().config(p.id);
    const now = Date.now();
    const candidates = config.resourceId ? mapCandidates(snapshotsSource(), p.id, config, now) : [];
    const active = maps().active(p.id);
    const chosen = active ? candidates.find((c) => c.snapshotId === active.before.snapshotId) : undefined;
    return {
      project: p,
      confirmed: config.confirmed,
      active,
      ...(active && !chosen
        ? {
            activeNote:
              'The snapshot this map was built from is no longer kept; the map is stored, so it still holds.',
          }
        : {}),
      candidates,
      history: maps().list(p.id, 10),
      // v3 F14.1: which old dates the structural reader could not read (the count's rows), so the owner can see them.
      ...(active
        ? {
            oldUnreadable: maps()
              .rows(active.id)
              .filter((r) => r.oldDateText !== null && !r.oldShape)
              .slice(0, 100)
              .map((r) => ({
                rowId: r.rowId,
                age: r.age,
                text: r.oldDateText,
                kcy: r.oldKcyText ? r.oldKcyText : null,
              })),
          }
        : {}),
    };
  });

  /**
   * "Build the map" (or rebuild it) from the full snapshot the owner picked: snapshots only, no LegendKeeper request.
   * The previous active map is kept (replaced). Audited `chronology.migration_map`.
   */
  api.post('/chronology/migration-map', async (req) => {
    const b = parseInput(
      z.object({ confirm: z.literal(true), project: projectParam, snapshotId: z.string().min(1).max(200) }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    const c = chronology();
    const config = c.config(p.id);
    const cal = c.calendar(p.id);
    if (!config.confirmed || !cal)
      throw new AdminHttpError(
        409,
        'CHRONOLOGY_NOT_CONFIGURED',
        'Confirm the chronology (and let its check read the calendar once) before building the map.',
      );
    try {
      const built = await buildMigrationMap(snapshotsSource(), {
        lastWrite: (ids) => maps().lastWrite(p.id, ids),
        projectId: p.id,
        config,
        calendar: cal,
        beforeSnapshotId: b.snapshotId,
      });
      const map = maps().save(p.id, { ...built, actor: 'owner' });
      ctx.deps.runtime.policy.store.audit('owner', 'chronology.migration_map', p.id, null, {
        map: map.id,
        before: map.before.snapshotId,
        now: map.now.snapshotId,
        counts: map.counts,
        previous: map.previousMapId,
      });
      return { ok: true, map };
    } catch (e) {
      if (e instanceof MapBuildError) throw new AdminHttpError(409, e.code, e.message);
      throw e;
    }
  });

  /** "Discard the map": the active map ends (kept, discarded). Audited. */
  api.post('/chronology/migration-map/discard', (req) => {
    const b = parseInput(
      z.object({ confirm: z.literal(true), project: projectParam, mapId: z.string().min(1).max(100) }),
      req.body,
    );
    const p = projectFor(ctx, req, b.project);
    if (!maps().discard(p.id, b.mapId))
      throw new AdminHttpError(404, 'NOT_FOUND', 'No active map with that id.');
    ctx.deps.runtime.policy.store.audit(
      'owner',
      'chronology.migration_map_discard',
      p.id,
      { map: b.mapId },
      null,
    );
    return { ok: true };
  });

  const undatedQueue = () => {
    const service = ctx.deps.runtime.undatedEvents;
    if (!service) throw new AdminHttpError(503, 'UNAVAILABLE', 'The undated-event queue is unavailable.');
    return service;
  };
  api.get('/chronology/undated', (req) => {
    const q = parseInput(
      z.object({
        project: projectParam,
        page: z.string().optional(),
        kind: z.enum(kinds).optional(),
        decision: z.enum([...decisions, 'undecided']).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(25),
        offset: z.coerce.number().int().nonnegative().default(0),
      }),
      req.query,
    );
    const p = ctx.project(q.project);
    const { decision, ...filter } = q;
    const queue = undatedQueue();
    return {
      ...queue.counts(p.id),
      ...queue.list(p.id, { ...filter, ...(decision === 'undecided' ? { decided: false } : { decision }) }),
    };
  });
  api.post('/chronology/undated/run', async (req) => {
    const b = parseInput(z.object({ project: projectParam, confirm: z.literal(true) }), req.body);
    const p = projectFor(ctx, req, b.project);
    try {
      return await undatedQueue().scan(p.id);
    } catch (e) {
      if (e instanceof Error && 'code' in e) throw new AdminHttpError(409, String(e.code), e.message);
      throw e;
    }
  });

  /** The prose check's newest run (coverage and counts) and its open findings by page. Free. */
  api.get('/chronology/prose', (req) => {
    const q = parseInput(z.object({ project: projectParam }), req.query);
    const p = ctx.project(q.project);
    const prose = ctx.deps.runtime.chronologyProse;
    const audits = ctx.deps.runtime.audits;
    const open = audits
      ? audits.store.list(p.id, { code: [...PROSE_CODES], state: 'open', limit: 500 }).findings
      : [];
    const byPage = new Map<string, { page: { id: string; name: string | null }; findings: unknown[] }>();
    for (const f of open) {
      const k = f.pageId ?? '';
      const e = byPage.get(k) ?? { page: { id: k, name: f.pageName }, findings: [] };
      e.findings.push({
        id: f.id,
        code: f.code,
        message: f.message,
        fix: f.fix ? f.fix.summary : null,
        old: f.evidence.old ?? f.evidence.mention ?? null,
        new: f.evidence.new ?? null,
        suggestions: f.evidence.suggestions ?? null,
      });
      byPage.set(k, e);
    }
    return {
      project: p,
      last: prose?.lastRun(p.id) ?? null,
      running: (prose?.isRunning(p.id) ?? false) || (audits?.isRunning(p.id) ?? false),
      pages: [...byPage.values()],
    };
  });

  /**
   * "Run the prose check now": the audit runs now (in the background), the prose check with it: free, seconds. One run
   * at a time: a second press while one runs is refused.
   */
  api.post('/chronology/prose/run', (req) => {
    const b = parseInput(z.object({ confirm: z.literal(true), project: projectParam }), req.body);
    const p = projectFor(ctx, req, b.project);
    const audits = ctx.deps.runtime.audits;
    const prose = ctx.deps.runtime.chronologyProse;
    if (!audits || !prose)
      throw new AdminHttpError(503, 'PROSE_UNAVAILABLE', 'The prose check is not running.');
    if (audits.isRunning(p.id) || prose.isRunning(p.id))
      throw new AdminHttpError(409, 'CHECK_RUNNING', 'An audit (and its prose check) is already running.');
    const run = audits.run(p.id, 'manual');
    if (ctx.deps.runtime.background)
      void ctx.deps.runtime.background.track('the chronology prose check (Run now)', run);
    else void run.catch(() => undefined);
    return { started: true };
  });
};

/** A chronology refusal as the dashboard gets it: 409 when the state is the reason, 404 for what is gone. */
function chronologyHttpError(e: ChronologyError): AdminHttpError {
  const conflict = [
    'PAIRING_AMBIGUOUS',
    'EVENT_AMBIGUOUS',
    'CHRONOLOGY_INCOMPLETE',
    'CHRONOLOGY_NOT_CONFIGURED',
    'CHRONOLOGY_CHANGED',
    'EVENT_TAKEN',
    'MAIN_ROW_NOT_FOUND',
    'COUNT_UNREADABLE',
    // v2 E6 (ADR 0048)
    'SHAPE_CHANGE_UNCONFIRMED',
    'EVENT_HAS_ROW',
    'ROW_TABLE_ONLY',
    // v3 F15 (ADR 0090)
    'ROW_IN_TWO_PARTS',
    'CHRONOLOGY_SPLITTING',
    'SPLIT_IN_PROGRESS',
    'PLAN_CHANGED',
    'PLAN_REFUSED',
    'NOT_STOPPED',
    'SPLIT_PAST_RETURN',
  ];
  const gone = ['ROW_NOT_FOUND', 'NOT_FOUND', 'EVENT_NOT_FOUND', 'AGE_NOT_FOUND', 'PART_NOT_FOUND'];
  return new AdminHttpError(
    conflict.includes(e.code) ? 409 : gone.includes(e.code) ? 404 : 400,
    e.code,
    e.message,
    e.details,
  );
}
