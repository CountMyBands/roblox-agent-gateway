// @ts-check
// Every file on a request is copied into the data folder when the request is
// made, and its hash checked, so what uploads is exactly what was reviewed
// (UPLOADS_SNAPSHOTS_VERIFY_HASH). The agent's own files are never read again
// after that. Snapshots are kept (UPLOADS_SNAPSHOTS_KEEP_DAYS: null = no
// cleanup, as in v2). v2: lib/assets/snapshots.js.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { UPLOADS_SNAPSHOTS_VERIFY_HASH, UPLOADS_STAGING_REMOVE_RETRIES, UPLOADS_STAGING_REMOVE_RETRY_DELAY_MS } from '../../constants/uploads.js';

const OWNER_DIR = 0o700; // not-a-rule: POSIX directory mode (owner only)
const OWNER_FILE = 0o600; // not-a-rule: POSIX file mode (owner read/write)

/** @param {Buffer} bytes */
export const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

export class Snapshots {
  /** @param {string} root the snapshots folder */
  constructor(root) {
    this.root = root;
  }

  /**
   * Copies the files in; each must still match the hash it was probed with.
   * @param {string[]} files @param {string[]} expectedHashes
   * @returns {{files: string[], fileHashes: string[]}}
   */
  capture(files, expectedHashes) {
    if (!files.length) return { files: [], fileHashes: [] };
    if (expectedHashes.length !== files.length) throw new Error('Missing media hashes; submit the request again.');
    const directory = path.join(this.root, crypto.randomUUID());
    fs.mkdirSync(directory, { recursive: true, mode: OWNER_DIR });
    const captured = [];
    try {
      for (const [index, file] of files.entries()) {
        const bytes = fs.readFileSync(file);
        if (UPLOADS_SNAPSHOTS_VERIFY_HASH && sha256(bytes) !== expectedHashes[index]) throw new Error('Media changed while preparing the request; submit it again.');
        const target = path.join(directory, `${index}-${path.basename(file)}`);
        fs.writeFileSync(target, bytes, { flag: 'wx', mode: OWNER_FILE });
        captured.push(target);
      }
      return { files: captured, fileHashes: [...expectedHashes] };
    } catch (error) {
      // Best effort: a scanner holding a half-written copy must not replace the real error.
      try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: UPLOADS_STAGING_REMOVE_RETRIES, retryDelay: UPLOADS_STAGING_REMOVE_RETRY_DELAY_MS }); } catch { /* left for later */ }
      throw error;
    }
  }

  /**
   * The bytes to upload, re-checked against the hashes taken at request time.
   * @param {{files?: string[], fileHashes?: string[]}} request @returns {Buffer[]}
   */
  read(request) {
    return (request.files || []).map((file, index) => {
      const relative = path.relative(this.root, file);
      if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Media has no saved snapshot; submit the request again.');
      const bytes = fs.readFileSync(file);
      if (UPLOADS_SNAPSHOTS_VERIFY_HASH && sha256(bytes) !== request.fileHashes?.[index]) throw new Error('Saved media changed; submit the request again for review.');
      return bytes;
    });
  }
}
