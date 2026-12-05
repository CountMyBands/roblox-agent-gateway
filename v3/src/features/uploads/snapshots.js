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

/**
 * A copy's file name: its position and a plain extension, never the agent's
 * own name. The copies reach a screening program's command line, which can
 * pass through cmd.exe (an npm .cmd shim), so nothing an agent chose may be
 * in them (bug hunt G1). The name people and the model see is kept apart, as
 * the request's fileLabels.
 * @param {number} index @param {string} file
 */
export function stagedName(index, file) {
  const extension = path.extname(file).toLowerCase();
  return `${index}${/^\.[a-z0-9]{1,10}$/.test(extension) ? extension : ''}`; // not-a-rule: regex character class
}

export class Snapshots {
  /** @param {string} root the snapshots folder */
  constructor(root) {
    this.root = root;
  }

  /**
   * Copies the files in; each must still match the hash it was probed with.
   * Each copy is named stagedName(index); fileLabels keeps the name to show
   * (labels[index] when given, else the file's own name).
   * @param {string[]} files @param {string[]} expectedHashes @param {(string|undefined)[]} [labels]
   * @returns {{files: string[], fileHashes: string[], fileLabels: string[]}}
   */
  capture(files, expectedHashes, labels = []) {
    if (!files.length) return { files: [], fileHashes: [], fileLabels: [] };
    if (expectedHashes.length !== files.length) throw new Error('Missing media hashes; submit the request again.');
    const directory = path.join(this.root, crypto.randomUUID());
    fs.mkdirSync(directory, { recursive: true, mode: OWNER_DIR });
    const captured = [];
    try {
      for (const [index, file] of files.entries()) {
        const bytes = fs.readFileSync(file);
        if (UPLOADS_SNAPSHOTS_VERIFY_HASH && sha256(bytes) !== expectedHashes[index]) throw new Error('Media changed while preparing the request; submit it again.');
        const target = path.join(directory, stagedName(index, file));
        fs.writeFileSync(target, bytes, { flag: 'wx', mode: OWNER_FILE });
        captured.push(target);
      }
      return { files: captured, fileHashes: [...expectedHashes], fileLabels: files.map((file, index) => labels[index] || path.basename(file)) };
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
