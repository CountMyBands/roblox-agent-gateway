// Naming a Studio the gateway cannot ask. A Studio MCP proxy lists every
// window it is connected to, but its name can be missing (the window has no
// title yet) and the place read through execute_luau fails when the Studio
// does not answer. What is left is the machine's Studio processes (pid, window
// title, the place or file on its command line, how long it has run). The
// proxy's GUID does not appear in any of them, so a process is matched to an
// unknown Studio by elimination: processes that belong to the Studios whose
// place is known are set aside, and what remains is the answer (one process)
// or the candidates (several).

const baseName = (file) => String(file || "").split(/[\\/]/).pop();
const lower = (text) => String(text || "").toLowerCase();

export function formatDuration(totalSeconds) {
  const s = Math.max(0, Math.round(Number(totalSeconds) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h${m % 60 ? `${m % 60}m` : ""}`;
  return `${Math.floor(h / 24)}d${h % 24 ? `${h % 24}h` : ""}`;
}

// What a proxy's own name says: "Name (placeId: 123)" or a place file name.
export function placeFromListedName(name) {
  const text = String(name || "");
  const id = /\(placeId:\s*(\d+)\)/i.exec(text);
  return { placeId: id ? Number(id[1]) : null, file: /\.rbxlx?$/i.test(text.trim()) ? baseName(text.trim()) : null };
}

const namesOf = (studio) => (studio.names || []).filter(Boolean);
const isKnown = (studio) => Boolean(studio.placeId || studio.file || namesOf(studio).length);

// Does this process belong to a Studio whose place is known?
export function claimsProcess(studio, proc) {
  if (studio.placeId && proc.placeId === studio.placeId) return true;
  if (studio.file && proc.file && lower(baseName(proc.file)) === lower(studio.file)) return true;
  // Windows titles a window "<place or file> - Roblox Studio".
  if (proc.title && namesOf(studio).some((name) => lower(proc.title).startsWith(`${lower(name)} - `))) return true;
  if (proc.title && studio.file && lower(proc.title).includes(lower(studio.file))) return true;
  return false;
}

export function processSummary(proc) {
  return {
    pid: proc.pid,
    ...(proc.title ? { title: proc.title } : {}),
    ...(proc.file ? { file: proc.file } : {}),
    ...(proc.placeId ? { launchPlaceId: proc.placeId } : {}),
    ...(proc.age !== null && proc.age !== undefined ? { processUptimeSeconds: proc.age } : {}),
  };
}

// studios: [{ target_studio_id, placeId?, file?, names? }] - every Studio
// listed on one machine; names are what its window title may start with
// (place name, DataModel name, the proxy's name for it). processes: that
// machine's Studio processes (see place-hosts.js). Returns Map
// target_studio_id -> identity for each Studio with nothing known about it:
// { pid, ... } when one process is left, { candidates: [...] } when several are.
export function identifyStudios(studios, processes) {
  const identities = new Map();
  if (!Array.isArray(processes) || !processes.length) return identities;
  const known = studios.filter(isKnown);
  const unknown = studios.filter((s) => !isKnown(s));
  if (!unknown.length) return identities;
  const left = processes.filter((proc) => !known.some((studio) => claimsProcess(studio, proc)));
  if (!left.length) return identities;
  if (unknown.length === 1 && left.length === 1) {
    identities.set(unknown[0].target_studio_id, processSummary(left[0]));
    return identities;
  }
  const candidates = left.slice(0, 6).map(processSummary);
  for (const studio of unknown) identities.set(studio.target_studio_id, { candidates });
  return identities;
}

// The name a process gives its place: the file it opened, else its window
// title ("<place or file path> - Roblox Studio"). Null when it says nothing.
export function processPlaceName(proc) {
  if (proc?.file) return baseName(proc.file);
  const title = String(proc?.title || "").replace(/\s+-\s+Roblox Studio$/i, "").trim();
  return title && lower(title) !== "roblox studio" ? baseName(title) : null;
}

// An unpublished place reports the DataModel's generic name ("Game"), so it is
// named after its file instead. studios as for identifyStudios, with
// unpublished: true on those whose place is unpublished. The same elimination:
// processes claimed by the other known Studios, or launched for a published
// place, are set aside; a name is given only when one unpublished Studio and
// one process are left. Returns Map target_studio_id -> name.
export function nameUnpublishedStudios(studios, processes) {
  const names = new Map();
  if (!Array.isArray(processes) || !processes.length) return names;
  const unpublished = studios.filter((s) => s.unpublished);
  if (unpublished.length !== 1) return names;
  const known = studios.filter((s) => !s.unpublished && isKnown(s));
  const left = processes.filter((proc) => !proc.placeId && !known.some((studio) => claimsProcess(studio, proc)));
  const name = left.length === 1 ? processPlaceName(left[0]) : null;
  if (name) names.set(unpublished[0].target_studio_id, name);
  return names;
}

function processLabel(proc) {
  const parts = [`pid ${proc.pid}`];
  if (proc.title) parts.push(`"${proc.title}"`);
  if (proc.file) parts.push(baseName(proc.file));
  else if (proc.launchPlaceId) parts.push(`launched for place ${proc.launchPlaceId}`);
  if (proc.processUptimeSeconds !== undefined) parts.push(`up ${formatDuration(proc.processUptimeSeconds)}`);
  return parts.join(" ");
}

// A name for a Studio that has none, built only from what the gateway knows
// without asking the Studio. Never just the GUID.
export function describeUnknownStudio({ unresponsive, identity, listedForSeconds }) {
  const details = [];
  if (identity?.pid) details.push(processLabel(identity));
  else if (identity?.candidates?.length) details.push(`one of: ${identity.candidates.map(processLabel).join("; ")}`);
  if (listedForSeconds !== null && listedForSeconds !== undefined) details.push(`listed for ${formatDuration(listedForSeconds)}`);
  return `${unresponsive ? "Unresponsive" : "Unidentified"} Studio${details.length ? ` (${details.join(", ")})` : ""}`;
}
