/**
 * OPS2 (ADR 0112): `databaseSizes` in a worker thread, for the Maintenance page's Database card. It opens the file
 * read-only on its own connection, so a `dbstat` scan of a large database never holds up the bridge's event loop.
 */
import { parentPort, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';
import { databaseSizes } from './sizes.js';

const { file, top } = workerData as { file: string; top: number };
try {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    parentPort?.postMessage({ ok: true, report: databaseSizes(db, file, top) });
  } finally {
    db.close();
  }
} catch (e) {
  parentPort?.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) });
}
