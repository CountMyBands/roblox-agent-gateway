// @ts-check
import { unreadable } from '../core/files.js';

/** The secret store cannot be used here (e.g. no OS keychain in plain node). */
export class SecretsUnavailable extends Error {}

/**
 * The secrets file is there but could not be read (another program holds it, or it is damaged). Not SecretsUnavailable:
 * nothing may fall back to new secrets for it.
 */
export class SecretsUnreadable extends Error {
  /** @param {string} file @param {unknown} cause */
  constructor(file, cause) {
    super(`The saved keys and tokens in ${file} could not be read (${cause instanceof Error ? cause.message : cause}). Nothing in it was changed.`, { cause });
    /** For the Activity event that tells of it (PROBLEMS_SERIOUS). */
    this.serious = { ...unreadable(file), detail: `${this.message} Check access or restore the file, then restart the gateway.` };
  }
}
