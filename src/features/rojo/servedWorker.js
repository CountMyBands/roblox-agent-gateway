// @ts-check
// One read of what a Rojo server serves (served.js), on a thread of its own: adapters.js readScripts starts it, and it ends
// with its answer, its memory with it.
import { parentPort, workerData } from 'node:worker_threads';
import { errorText } from '../../core/text.js';
import { servedScripts } from './served.js';

const { port, hashed } = workerData;
parentPort?.postMessage(await servedScripts(port, hashed).then((tree) => ({ tree }), (e) => ({ error: errorText(e) })));
