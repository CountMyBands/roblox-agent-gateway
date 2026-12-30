// A test copy's scripts, for the run_playtest fakes: what check-sources.luau (SOURCES_CHECK) answers about them.
// The gateway ships no Luau runtime, so this reads the list out of the code it is sent and compares as that file does.
// And what a Rojo server would serve of a project file (served).
import fs from 'node:fs';
import path from 'node:path';
import { sourceHash } from '../src/features/scripted/layers.js';

const SEP = '\u0001';
const none = () => ({ Count: 0, Names: [] });
const some = (names) => ({ Count: names.length, Names: names.sort().slice(0, 10) });

/** What a SOURCES_CHECK call asks: {play, stamp, list: Map path -> {class, hash}[], keeps, listed: the project's list of place-only scripts, "path\tclass" -> how many, or null, liveOnly: what is taken out first, "path\tclass"}. */
export function readCheck(code) {
  const list = new Map();
  const keeps = new Map();
  const walk = ([name, cls, keep, hash, children], at) => {
    const own = at === null ? '' : at === '' ? cls : `${at}${SEP}${name}`;
    keeps.set(own, (keeps.get(own) ?? true) && keep === 1);
    if (hash) list.set(own, [...(list.get(own) ?? []), { class: cls, hash }]);
    for (const c of children) walk(c, own);
  };
  walk(JSON.parse(/flatten\(HttpService:JSONDecode\(\[(=*)\[\n([\s\S]*?)\]\1\]\), ""\)/.exec(code)[2]), null);
  const { Listed, Scripts } = JSON.parse(/local LIST_OF_PLACE = HttpService:JSONDecode\(\[(=*)\[\n([\s\S]*?)\]\1\]\)/.exec(code)[2]);
  const liveOnly = new Set(JSON.parse(/in HttpService:JSONDecode\(\[(=*)\[\n([\s\S]*?)\]\1\]\) do/.exec(code)[2]));
  return { liveOnly, listed: Listed ? new Map(Object.entries(Scripts)) : null, play: /local PLAY = true/.test(code), stamp: /SetAttribute\("GatewayTestedCode", "([^"]*)"\)/.exec(code)[1], list, keeps };
}

/** The answer of a copy that holds exactly the list; `more` changes it. */
export function allThere(code, more = {}) {
  const { stamp, list } = readCheck(code);
  const total = [...list.values()].flat().length;
  return JSON.stringify({ Ok: true, Total: total, Matched: total, Stamp: stamp, Different: none(), Unreadable: none(), Extra: none(), Missing: none(), Away: {}, PlaceOnly: none(), Unlisted: none(), NotThere: none(), LoadQueue: 0, Seconds: 0.2, ...more });
}

/**
 * The answer of a copy with these scripts: Map of 'Service.Folder.Name' -> {class, source}.
 * @param {string} code @param {Map<string, {class: string, source: string}>} scripts @param {{stamp?: string, scripts?: Map<string, *>}} copy its mark, set here in Edit when all is right, and its scripts, for those taken out
 */
export function compared(code, scripts, copy) {
  const { play, stamp, list, keeps, listed, liveOnly } = readCheck(code);
  const key = ([p, s]) => `${p.split('.').join(SEP)}\t${s.class}`;
  const removed = [];
  if (!play) for (const one of [...scripts]) {
    const inside = [...scripts].filter(([p]) => p.startsWith(`${one[0]}.`));
    if (liveOnly.has(key(one)) && inside.every((x) => liveOnly.has(key(x)) || list.has(x[0].split('.').join(SEP)))) { removed.push(key(one)); scripts.delete(one[0]); copy.scripts?.delete(one[0]); }
  }
  const left = new Map([...list].map(([p, all]) => [p, [...all]]));
  const [different, extra, own, unlisted] = [[], [], [], []];
  let matched = 0;
  for (const [shown, script] of scripts) {
    const at = shown.split('.').join(SEP);
    const wants = left.get(at);
    if (play && !wants) continue;
    const i = (wants ?? []).findIndex((w) => w.class === script.class && w.hash === sourceHash(script.source).slice(0, 16));
    if (i >= 0) { matched++; wants.splice(i, 1); continue; }
    if (wants?.length) { wants.pop(); different.push(at); continue; }
    const up = at.split(SEP);
    let keep;
    while (up.length && keep === undefined) { up.pop(); keep = keeps.get(up.join(SEP)); }
    if (wants || !keep) { extra.push(at); continue; }
    own.push(`${at}\t${script.class}`);
    const key = `${shown}\t${script.class}`;
    if (listed?.get(key) > 0) listed.set(key, listed.get(key) - 1);
    else if (listed) unlisted.push(`${at}\t${script.class}`);
  }
  const missing = [...left].flatMap(([p, all]) => all.map(() => p));
  const ok = !different.length && (play || (!extra.length && !missing.length && !unlisted.length));
  if (ok && !play) copy.stamp = stamp;
  const away = {};
  for (const p of missing) away[p.split(SEP)[0]] = (away[p.split(SEP)[0]] ?? 0) + 1;
  return JSON.stringify({
    Ok: ok, Total: [...list.values()].flat().length, Matched: matched, Stamp: copy.stamp, Different: some(different), Unreadable: none(), Extra: some(extra), Missing: some(missing), Away: away,
    PlaceOnly: { ...some(own.map((l) => l.split('\t')[0])), Scripts: own.sort(), ...(own.length ? { Hash: sourceHash(own.join('\n')).slice(0, 16) } : {}) },
    Removed: { Count: removed.length, Scripts: removed.sort() }, Unlisted: some(unlisted), NotThere: some(play ? [] : [...(listed ?? [])].flatMap(([key, n]) => Array.from({ length: n }, () => key))), LoadQueue: 0, Seconds: 0.2,
  });
}

const NAMES = /** @type {const} */ ([[/\.server\.luau?$/, 'Script'], [/\.client\.luau?$/, 'LocalScript'], [/\.luau?$/, 'ModuleScript']]);

/**
 * What Rojo serves of a project file: root (rojo/exports.js ScriptNode) and scripts ('Service.Folder.Name' -> {class, source}).
 * @param {string} projectFile
 */
export function served(projectFile) {
  const dir = path.dirname(projectFile);
  const scripts = new Map();
  const fromDisk = (name, file, at) => {
    const own = [...at, name];
    if (!fs.statSync(file).isDirectory()) {
      const kind = NAMES.find(([re]) => re.test(file));
      if (!kind) return null;
      const [short, source] = [name.replace(kind[0], ''), fs.readFileSync(file, 'utf8')];
      scripts.set([...at, short].join('.'), { class: kind[1], source });
      return { name: short, className: kind[1], keeps: false, hash: sourceHash(source), children: [] };
    }
    const meta = path.join(file, 'init.meta.json');
    const keeps = fs.existsSync(meta) && JSON.parse(fs.readFileSync(meta, 'utf8')).ignoreUnknownInstances === true;
    const init = path.join(file, 'init.luau');
    const source = fs.existsSync(init) ? fs.readFileSync(init, 'utf8') : null;
    if (source !== null) scripts.set(own.join('.'), { class: 'ModuleScript', source });
    return { name, className: source === null ? 'Folder' : 'ModuleScript', keeps, hash: source === null ? null : sourceHash(source), children: fs.readdirSync(file).filter((n) => n !== 'init.luau').map((n) => fromDisk(n, path.join(file, n), own)).filter(Boolean) };
  };
  const node = (name, spec, at) => {
    if (spec.$path) return fromDisk(name, path.join(dir, spec.$path), at.slice(0, -1));
    return { name, className: spec.$className ?? name, keeps: true, hash: null, children: Object.keys(spec).filter((k) => !k.startsWith('$')).map((k) => node(k, spec[k], [...at, k])) };
  };
  return { root: node('game', JSON.parse(fs.readFileSync(projectFile, 'utf8')).tree, []), scripts };
}
