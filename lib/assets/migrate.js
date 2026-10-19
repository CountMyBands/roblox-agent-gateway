// One-time import of the state the standalone Roblox Asset Gateway kept, so
// deleting that app loses nothing: accounts (keys and cookies), the upload
// ledger, the request history with its media snapshots, and the screening
// settings. Runs only when this gateway has no accounts.json of its own.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const CONFIG_KEYS = ["approvalWaitMs", "requestTtlHours", "maxHistory", "notify", "review", "autoDecide", "uploadsLocked"];

export function legacyCandidates() {
  const dirs = [];
  if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, "rbx-asset-gateway"));
  dirs.push(path.join(ROOT, "..", "rbx-asset-gateway"));
  return dirs;
}

function newest(dirs) {
  let best = null;
  for (const dir of dirs) {
    const file = path.join(dir, "accounts.json");
    try {
      const mtime = fs.statSync(file).mtimeMs;
      if (!best || mtime > best.mtime) best = { dir, mtime };
    } catch {}
  }
  return best?.dir || null;
}

// Copies the state files across, rewrites snapshot paths inside the request
// history so previews keep working after the old folder is gone, and returns
// the config keys worth keeping. Returns null when there was nothing to import.
export function importLegacyState(dataRoot, { candidates = legacyCandidates(), log = () => {} } = {}) {
  if (fs.existsSync(path.join(dataRoot, "accounts.json"))) return null;
  const source = newest(candidates);
  if (!source) return null;
  const sourceReal = path.resolve(source);
  if (sourceReal === path.resolve(dataRoot)) return null;

  const copied = [];
  const copyFile = (name, mode) => {
    const from = path.join(source, name);
    if (!fs.existsSync(from)) return;
    fs.copyFileSync(from, path.join(dataRoot, name));
    if (mode) fs.chmodSync(path.join(dataRoot, name), mode);
    copied.push(name);
  };
  copyFile("accounts.json", 0o600);
  copyFile("ledger.json");

  const oldSnapshots = path.join(source, "snapshots");
  const newSnapshots = path.join(dataRoot, "snapshots");
  if (fs.existsSync(oldSnapshots)) {
    fs.cpSync(oldSnapshots, newSnapshots, { recursive: true });
    copied.push("snapshots/");
  }

  const requestsFile = path.join(source, "requests.json");
  if (fs.existsSync(requestsFile)) {
    try {
      const saved = JSON.parse(fs.readFileSync(requestsFile, "utf8"));
      const items = Array.isArray(saved.items) ? saved.items : [];
      for (const item of items) {
        item.files = (item.files || []).map((file) => {
          const relative = path.relative(oldSnapshots, file);
          return relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? path.join(newSnapshots, relative) : file;
        });
        if (item.preview?.url) item.preview.url = String(item.preview.url).replace("/api/requests/", "/api/assets/requests/");
        if (Array.isArray(item.preview?.urls)) item.preview.urls = item.preview.urls.map((url) => String(url).replace("/api/requests/", "/api/assets/requests/"));
        for (const row of item.batch || []) {
          for (const key of ["url", "newIcon"]) if (row[key]) row[key] = String(row[key]).replace("/api/requests/", "/api/assets/requests/");
        }
        // The old process is gone and with it every runner, so a request that
        // was still waiting can never run here. Say so instead of leaving a
        // card whose Approve button can only fail.
        if (item.state === "pending" || item.state === "approved" || item.state === "running") {
          item.state = "expired";
          item.finishedAt = new Date().toISOString();
          item.error = "Imported from the standalone Roblox Asset Gateway while still undecided; ask the agent to submit it again.";
        }
        item.imported = true;
      }
      fs.writeFileSync(path.join(dataRoot, "requests.json"), JSON.stringify({ nextId: saved.nextId, items }, null, 2));
      copied.push("requests.json");
    } catch (error) {
      log({ type: "assets", message: `could not import requests.json from ${source}: ${error.message}` });
    }
  }

  let config = {};
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(source, "config.json"), "utf8"));
    for (const key of CONFIG_KEYS) if (saved[key] !== undefined) config[key] = saved[key];
  } catch {}

  log({ type: "assets", message: `imported ${copied.join(", ") || "nothing"} from the standalone asset gateway at ${source}` });
  return { source, copied, config };
}
