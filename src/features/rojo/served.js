// @ts-check
// What a Rojo server serves, read from its own API: every script, and where what is kept changes. Its answers are
// MessagePack; a big game's is near 100 MB, so the gateway reads it on a thread of its own (servedWorker.js).
import http from 'node:http';
import { ROJO_START_TIMEOUT_MS } from '../../constants/rojo.js';
import { sourceHash } from '../scripted/layers.js';

/** @typedef {import('../scripted/scriptList.js').ScriptNode} ScriptNode */

const SCRIPTS = new Set(['ModuleScript', 'Script', 'LocalScript']);

/**
 * Just enough MessagePack for Rojo's answers (the current protocol answers in it):
 * maps, arrays, strings, binaries, numbers, booleans and nil. value: the next value; mapSize: the size of the map that
 * starts here, whose keys and values follow (a big one read piece by piece).
 * @param {Buffer} buffer @returns {{value: () => *, mapSize: () => number}}
 */
export function msgpackReader(buffer) {
  let at = 0;
  /** @param {number} n */
  const take = (n) => { const slice = buffer.subarray(at, at + n); at += n; if (slice.length < n) throw new Error('truncated'); return slice; };
  /** @param {number} n */
  const map = (n) => { /** @type {Record<string, *>} */ const value = {}; for (let i = 0; i < n; i++) { const key = read(); value[String(key)] = read(); } return value; };
  /** @param {number} n */
  const array = (n) => Array.from({ length: n }, () => read());
  /** @returns {*} */
  function read() {
    const byte = take(1)[0];
    if (byte <= 0x7f) return byte; // not-a-rule: msgpack format byte
    if (byte >= 0xe0) return byte - 0x100; // not-a-rule: msgpack format byte
    if ((byte & 0xf0) === 0x80) return map(byte & 0x0f); // not-a-rule: msgpack format byte
    if ((byte & 0xf0) === 0x90) return array(byte & 0x0f); // not-a-rule: msgpack format byte
    if ((byte & 0xe0) === 0xa0) return take(byte & 0x1f).toString('utf8'); // not-a-rule: msgpack format byte
    switch (byte) {
      case 0xc0: return null; // not-a-rule: msgpack format byte
      case 0xc2: return false; // not-a-rule: msgpack format byte
      case 0xc3: return true; // not-a-rule: msgpack format byte
      case 0xc4: return take(take(1)[0]).toString('hex'); // not-a-rule: msgpack format byte
      case 0xc5: return take(take(2).readUInt16BE(0)).toString('hex'); // not-a-rule: msgpack format byte
      case 0xc6: return take(take(4).readUInt32BE(0)).toString('hex'); // not-a-rule: msgpack format byte
      case 0xca: return take(4).readFloatBE(0); // not-a-rule: msgpack format byte
      case 0xcb: return take(8).readDoubleBE(0); // not-a-rule: msgpack format byte
      case 0xcc: return take(1)[0]; // not-a-rule: msgpack format byte
      case 0xcd: return take(2).readUInt16BE(0); // not-a-rule: msgpack format byte
      case 0xce: return take(4).readUInt32BE(0); // not-a-rule: msgpack format byte
      case 0xcf: return Number(take(8).readBigUInt64BE(0)); // not-a-rule: msgpack format byte
      case 0xd0: return take(1).readInt8(0); // not-a-rule: msgpack format byte
      case 0xd1: return take(2).readInt16BE(0); // not-a-rule: msgpack format byte
      case 0xd2: return take(4).readInt32BE(0); // not-a-rule: msgpack format byte
      case 0xd3: return Number(take(8).readBigInt64BE(0)); // not-a-rule: msgpack format byte
      case 0xd9: return take(take(1)[0]).toString('utf8'); // not-a-rule: msgpack format byte
      case 0xda: return take(take(2).readUInt16BE(0)).toString('utf8'); // not-a-rule: msgpack format byte
      case 0xdb: return take(take(4).readUInt32BE(0)).toString('utf8'); // not-a-rule: msgpack format byte
      case 0xdc: return array(take(2).readUInt16BE(0)); // not-a-rule: msgpack format byte
      case 0xdd: return array(take(4).readUInt32BE(0)); // not-a-rule: msgpack format byte
      case 0xde: return map(take(2).readUInt16BE(0)); // not-a-rule: msgpack format byte
      case 0xdf: return map(take(4).readUInt32BE(0)); // not-a-rule: msgpack format byte
      default: throw new Error(`unsupported msgpack byte 0x${byte.toString(16)}`); // not-a-rule: hex radix
    }
  }
  const mapSize = () => {
    const byte = take(1)[0];
    if ((byte & 0xf0) === 0x80) return byte & 0x0f; // not-a-rule: msgpack format byte
    if (byte === 0xde) return take(2).readUInt16BE(0); // not-a-rule: msgpack format byte
    if (byte === 0xdf) return take(4).readUInt32BE(0); // not-a-rule: msgpack format byte
    throw new Error('not a msgpack map');
  };
  return { value: read, mapSize };
}

/** One whole MessagePack value (msgpackReader). @param {Buffer} buffer @returns {*} */
export const decodeMsgpack = (buffer) => msgpackReader(buffer).value();

/**
 * Everything a Rojo server serves, one instance at a time (GET /api/read of its root).
 * @param {number} port @param {(id: string, instance: *) => void} take @returns {Promise<string>} the root's id
 */
export async function readInstances(port, take) {
  const get = (/** @type {string} */ route) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: route, headers: { host: `localhost:${port}` }, signal: AbortSignal.timeout(ROJO_START_TIMEOUT_MS) }, (res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      res.on('data', (chunk) => { chunks.push(chunk); });
      res.on('error', reject);
      res.on('end', () => (res.statusCode === 200 ? resolve(Buffer.concat(chunks)) : reject(new Error(`Rojo answered ${res.statusCode} for ${route}`)))); // not-a-rule: HTTP OK
    }).on('error', reject);
  });
  const root = decodeMsgpack(/** @type {Buffer} */ (await get('/api/rojo'))).rootInstanceId;
  const reader = msgpackReader(/** @type {Buffer} */ (await get(`/api/read/${root}`)));
  for (let left = reader.mapSize(); left > 0; left--) {
    if (reader.value() !== 'instances') { reader.value(); continue; }
    for (let n = reader.mapSize(); n > 0; n--) take(String(reader.value()), reader.value());
  }
  return String(root);
}

/**
 * Every script the Rojo server on a port serves, and what is kept beside them.
 * @param {number} port @param {boolean} hashed  with each source's hash; otherwise hash is ''
 * @param {(port: number, take: (id: string, instance: *) => void) => Promise<string>} [instances]  answers its root's id
 * @returns {Promise<ScriptNode>}
 */
export async function servedScripts(port, hashed, instances = readInstances) {
  /** @type {Map<string, ScriptNode & {ids: string[]}>} */
  const all = new Map();
  const root = await instances(port, (id, i) => {
    const script = SCRIPTS.has(i.ClassName);
    all.set(id, { name: i.Name, className: i.ClassName, keeps: i.Metadata?.ignoreUnknownInstances === true, hash: script ? hashed ? sourceHash(String(i.Properties?.Source?.String ?? '')) : '' : null, children: [], ids: i.Children ?? [] });
  });
  /** What is worth keeping of an instance: its scripts, and where what is kept changes. @param {string} id @param {boolean|null} above @returns {ScriptNode|null} */
  const pruned = (id, above) => {
    const n = all.get(id);
    if (!n) return null;
    const children = n.ids.map((c) => pruned(c, n.keeps)).filter((c) => c !== null);
    return n.hash !== null || children.length || n.keeps !== above ? { name: n.name, className: n.className, keeps: n.keeps, hash: n.hash, children } : null;
  };
  const tree = pruned(root, null);
  if (!tree) throw new Error('Rojo served nothing');
  return tree;
}
