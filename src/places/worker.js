// @ts-check
// One job on one place file (index.js starts it), on a thread of its own: the gateway answers other calls meanwhile, and
// the thread's memory goes with it.
import { parentPort, workerData } from 'node:worker_threads';
import { errorText } from '../core/text.js';
import { PlaceFile, PlaceFileError, outline, search, take } from './pieces.js';

const { file, job, query, paths } = workerData;

async function run() {
  const place = new PlaceFile(file);
  try {
    const o = await outline(place);
    if (job === 'search') return search(o, query);
    return await take(place, o, paths);
  } finally { place.close(); }
}

parentPort?.postMessage(await run().then((answer) => ({ answer }), (e) => ({ error: errorText(e), known: e instanceof PlaceFileError })));
