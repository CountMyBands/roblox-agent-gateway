// Whether a Node can pack and unpack zstd, as src/places does with saved places. For the start test of a packed build
// (smoke-start.mjs): its own Electron decides what node:zlib has, not the Node on this PC.
import { pipeline } from 'node:stream/promises';

/**
 * @param {*} zlib node:zlib of the Node that is asked
 * @returns {Promise<string|null>} what is wrong, in one line; null when it gives back what it packed
 */
export async function zstdProblem(zlib) {
  const missing = ['zstdCompressSync', 'zstdDecompressSync', 'createZstdDecompress'].filter((name) => typeof zlib[name] !== 'function');
  if (missing.length) return `its node:zlib has no ${missing.join(', ')}`;
  try {
    const bytes = Buffer.from('a saved place '.repeat(1000));
    const packed = zlib.zstdCompressSync(bytes);
    if (!zlib.zstdDecompressSync(packed).equals(bytes)) return 'zstdDecompressSync gave back something else';
    /** @type {Buffer[]} */
    const parts = [];
    await pipeline([packed], zlib.createZstdDecompress(), async (from) => { for await (const part of from) parts.push(part); });
    return Buffer.concat(parts).equals(bytes) ? null : 'createZstdDecompress gave back something else';
  } catch (e) { return `zstd failed: ${e instanceof Error ? e.message : e}`; }
}
