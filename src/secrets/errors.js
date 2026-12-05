// @ts-check
/** The secret store cannot be used here (e.g. no OS keychain in plain node). */
export class SecretsUnavailable extends Error {}
