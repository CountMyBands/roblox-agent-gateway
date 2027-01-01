// @ts-check
// The agent call at work, as the features' own code sees it without being handed it (callerFiles.js runs it): which paired
// PC it came from, and the files the gateway saved for it.
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';

/** Only calls from a paired PC: for the hub's own agents a path is the hub's already. @type {AsyncLocalStorage<{device: string, made: Set<string>}>} */
export const atWork = new AsyncLocalStorage();

/** The caller's path of each copy of its files on the hub's disk (callerFiles.js). @type {Map<string, string>} */
export const copies = new Map();

/**
 * Says that the gateway saved this file or folder for the call at work, so an agent on a paired PC gets it there. Only
 * what is said here is sent: a path that a Studio or a script printed is just text.
 * @param {string} file @returns {string} the same path
 */
export function made(file) { atWork.getStore()?.made.add(path.normalize(file)); return file; }

/** The paired PC the call at work came from, or null for the hub's own agents. @returns {string|null} */
export const callerDevice = () => atWork.getStore()?.device ?? null;

/** A path as the caller wrote it, for a copy of one of its files; any other path as it is. @param {string} file */
export const givenPath = (file) => copies.get(path.normalize(file)) ?? file;
