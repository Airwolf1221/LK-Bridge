/**
 * R4 A5-04 (ADR 0076 amendment 1's rule: background work is awaited on stop): three pieces of background work were not,
 * so a stop inside the process (the sandbox harness, the tests) could let them write after the database had closed,
 * the class of F6a.1's publish race (publish-race.test.ts):
 *
 * - the F7c archive worker's pass (`ArchiveService.stop()` did not wait for it);
 * - the image sweeps the intervals start, a CLI-requested migrate-staging among them;
 * - the snapshot store's start (`snapshots.start()`: its reindex, then the backfill and the owed change snapshots).
 *
 * Each is held while the bridge stops, and let go when the database closes (what a stop that does not wait meets) or,
 * for a stop that waits, a while later. The order of what happened is the test: the work ended, then the database
 * closed, and nothing logged a failure.
 */
import { writeFile } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { SnapshotService } from '../../src/snapshots/service.js';
import { PROJECT, startAdminStack, until, type AdminStack } from '../admin/helpers.js';
import { tinyImage, zip } from '../f7c/zip.js';

afterEach(() => {
  vi.restoreAllMocks();
});

/** A gate the held work waits on: let go when the database closes, or after `fallbackMs` once the stop has begun. */
function heldUntilStop(stack: AdminStack, fallbackMs = 1500) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const events: string[] = [];
  const db = stack.db as unknown as { close: () => void };
  const close = db.close.bind(db);
  db.close = () => {
    close();
    events.push('database closed');
    release();
  };
  return {
    gate,
    events,
    /** Stops the bridge as the tests do (shutdown, then the database closes). */
    async stop() {
      const timer = setTimeout(release, fallbackMs);
      await stack.close();
      clearTimeout(timer);
      await new Promise((r) => setTimeout(r, 200)); // anything let go at the close has run by now
    },
  };
}

const failures = (stack: AdminStack) =>
  stack.logs.filter((l) =>
    /database connection is not open|worker failed|sweep failed|could not be prepared/.test(l),
  );

it('a stop during an archive worker pass waits for it: the pass ends before the database closes', async () => {
  const stack = await startAdminStack({ captureLogs: true });
  const images = stack.runtime.images;
  const tmpPath = await images.archives.tempPath();
  await writeFile(tmpPath, zip([{ name: 'Rei/front.png', data: await tinyImage('png', 16) }]));
  const { archive } = await images.archives.ingest({
    projectId: PROJECT,
    principalId: 'owner',
    source: 'dashboard',
    fileName: 'rei.zip',
    tmpPath,
  });
  const h = heldUntilStop(stack);
  const convert = images.convert.bind(images);
  let converting = false;
  vi.spyOn(images, 'convert').mockImplementation(async (bytes) => {
    converting = true;
    await h.gate;
    const img = await convert(bytes);
    h.events.push('pass converted');
    return img;
  });
  const update = images.archives.store.updateEntry.bind(images.archives.store);
  vi.spyOn(images.archives.store, 'updateEntry').mockImplementation((...a) => {
    if (h.events.includes('database closed')) h.events.push('pass wrote after the close');
    return update(...a);
  });
  images.archives.request(archive.id, 'all');
  await until(() => converting);
  await h.stop();
  expect(h.events).toEqual(['pass converted', 'database closed']);
  expect(failures(stack)).toEqual([]);
});

it('a stop during an image sweep (a CLI-requested migrate-staging) waits for it', async () => {
  const stack = await startAdminStack({ captureLogs: true });
  const images = stack.runtime.images;
  // The service as the runtime starts it, its intervals caught so the test can fire the minute sweep now.
  await images.stop();
  const timers = vi.spyOn(globalThis, 'setInterval');
  images.start();
  const ticks = timers.mock.calls.filter(([, ms]) => ms === 60_000).map(([fn]) => fn);
  timers.mockRestore();
  const h = heldUntilStop(stack);
  const id = images.store.requestMigration(PROJECT, 'owner (images CLI)'); // what the CLI writes
  const migrate = images.migrateStaging.bind(images);
  let migrating = false;
  vi.spyOn(images, 'migrateStaging').mockImplementation(async (...a) => {
    migrating = true;
    await h.gate;
    return migrate(...a);
  });
  const finish = images.store.finishMigration.bind(images.store);
  vi.spyOn(images.store, 'finishMigration').mockImplementation((...a) => {
    h.events.push(`migration ${a[1]}`);
    return finish(...a);
  });
  for (const tick of ticks) tick(); // the archive worker's kick and the image sweep, as their intervals would
  await until(() => migrating);
  expect(images.store.migration(id)?.state).toBe('running');
  await h.stop();
  expect(h.events).toEqual(['migration done', 'database closed']);
  expect(failures(stack)).toEqual([]);
});

it('a stop during the snapshot store’s start (its reindex) waits for it, and the start writes nothing more', async () => {
  let held: ReturnType<typeof heldUntilStop> | null = null;
  let reindexing = false;
  let release!: () => void;
  const early = new Promise<void>((r) => (release = r));
  vi.spyOn(SnapshotService.prototype, 'reindex').mockImplementationOnce(async function (
    this: SnapshotService,
  ) {
    reindexing = true;
    await early; // until the test holds the stop
    await held!.gate;
    return this.reindex(); // the spy's one-time stand-in is used up: this is the real reindex
  });
  const stack = await startAdminStack({ captureLogs: true });
  held = heldUntilStop(stack);
  release();
  const h = held;
  const backfill = vi.spyOn(stack.runtime.snapshots, 'scheduleBackfill');
  void stack.runtime.snapshots.start().then(() => h.events.push('start ended'));
  await until(() => reindexing);
  await h.stop();
  expect(h.events).toEqual(['start ended', 'database closed']);
  // Stopped during its reindex, it schedules no backfill (it would read the database the stop is closing).
  expect(backfill).not.toHaveBeenCalled();
  expect(failures(stack)).toEqual([]);
});
