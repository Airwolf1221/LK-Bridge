import { parentPort, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';
import { WikiService } from './service.js';
import { dueReader, type DueRequest } from './enrichment-due.js';

// No migrations, startup passes or writes on the reader.
const db = new Database(workerData as string, { readonly: true, fileMustExist: true });
db.pragma('cache_size = -65536');
db.pragma('temp_store = MEMORY');
const read = dueReader(new WikiService(db));
parentPort!.on('message', (job: DueRequest) => parentPort!.postMessage(read(job)));
