// Every Roblox call the gateway makes. The write paths are ports of the
// rbx-upload scripts (same endpoints, same multipart shapes, same operation
// polling). The read paths exist only to enrich an approval card, so they all
// fail soft: a card must still render when a lookup times out.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { fetchFailure, fetchWithCause } from "../fetch-failure.js";
import { mimeFor } from "./media.js";

const ASSETS_URL = "https://apis.roblox.com/assets/v1/assets";
const OPERATION_URL = "https://apis.roblox.com/assets/v1";
const GAMEPASS_URL = (universeId) => `https://apis.roblox.com/game-passes/v1/universes/${universeId}/game-passes`;
const PRODUCT_URL = (universeId) => `https://apis.roblox.com/developer-products/v2/universes/${universeId}/developer-products`;
const BADGE_CREATE_URL = (universeId) => `https://apis.roblox.com/legacy-badges/v1/universes/${universeId}/badges`;
const BADGE_PATCH_URL = (badgeId) => `https://apis.roblox.com/legacy-badges/v1/badges/${badgeId}`;
const BADGE_QUOTA_URL = (universeId) => `https://badges.roblox.com/v1/universes/${universeId}/free-badges-quota`;
const BADGE_METADATA_URL = "https://badges.roblox.com/v1/badges/metadata";
const BADGE_ICON_URL = (badgeId) => `https://publish.roblox.com/v1/badges/${badgeId}/icon`;
const CSRF_URL = "https://auth.roblox.com/v2/logout";

export const PAYMENT_SOURCES = { user: 1, group: 2 };
// Roblox keeps 30% of every gamepass and developer product sale.
export const MARKETPLACE_CUT = 0.3;

export class RobloxError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

function multipart(parts) {
  const boundary = `----RbxAssetGateway${crypto.randomBytes(12).toString("hex")}`;
  const chunks = [];
  for (const part of parts) {
    let header = `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"`;
    if (part.filename) header += `; filename="${part.filename}"`;
    header += "\r\n";
    if (part.contentType) header += `Content-Type: ${part.contentType}\r\n`;
    chunks.push(Buffer.from(`${header}\r\n`, "utf8"));
    chunks.push(Buffer.isBuffer(part.data) ? part.data : Buffer.from(String(part.data), "utf8"));
    chunks.push(Buffer.from("\r\n", "utf8"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

async function readBody(response) {
  const text = await response.text();
  try { return { text, json: JSON.parse(text) }; } catch { return { text, json: null }; }
}

async function call(url, { method = "GET", headers = {}, body, timeoutMs = 60000 } = {}) {
  let response;
  let parsed;
  try {
    response = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeoutMs) });
    parsed = await readBody(response);
  } catch (error) {
    throw fetchFailure(error, url, method);
  }
  if (!response.ok) {
    const detail = parsed.json?.message || parsed.json?.errors?.[0]?.message || parsed.text.slice(0, 300);
    throw new RobloxError(`HTTP ${response.status} from ${new URL(url).pathname}: ${detail}`, response.status, parsed.json ?? parsed.text);
  }
  return parsed.json ?? parsed.text;
}

// Read-only enrichment: never let a failure take down an approval card.
const soft = async (promise) => { try { return await promise; } catch { return null; } };

// --------------------------------------------------------------- assets v1

async function pollOperation(apiKey, operationPath, { timeoutMs = 5 * 60 * 1000, onTick } = {}) {
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;
  for (;;) {
    const data = await call(`${OPERATION_URL}/${operationPath}`, { headers: { "x-api-key": apiKey } });
    if (data.done) {
      if (data.response?.assetId) return String(data.response.assetId);
      const detail = data.error ? JSON.stringify(data.error) : JSON.stringify(data);
      throw new RobloxError(`Upload finished without an asset id: ${detail}`, 200, data);
    }
    if (Date.now() > deadline) {
      throw new RobloxError(`Upload is still processing after ${Math.round(timeoutMs / 1000)}s (operation ${operationPath}).`, 504, null);
    }
    attempt += 1;
    onTick?.(attempt);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

export async function createAsset({ apiKey, assetType, displayName, description, creator, filePath, fileContent, onTick }) {
  const request = {
    assetType,
    displayName,
    description,
    creationContext: {
      creator: creator.type === "group" ? { groupId: String(creator.id) } : { userId: String(creator.id) },
    },
  };

  const { body, contentType } = multipart([
    { name: "request", contentType: "application/json", data: JSON.stringify(request) },
    { name: "fileContent", filename: path.basename(filePath), contentType: mimeFor(filePath), data: fileContent ?? fs.readFileSync(filePath) },
  ]);

  const started = await call(ASSETS_URL, {
    method: "POST",
    headers: { "x-api-key": apiKey, "Content-Type": contentType },
    body,
    timeoutMs: 5 * 60 * 1000,
  });

  if (!started.path) throw new RobloxError(`Upload did not return an operation path: ${JSON.stringify(started)}`, 200, started);
  return pollOperation(apiKey, started.path, { onTick });
}

// ------------------------------------------------------ passes and products

export async function createGamePass({ apiKey, universeId, name, description, price, iconPath, iconContent }) {
  const { body, contentType } = multipart([
    { name: "name", data: name },
    { name: "description", data: description },
    { name: "isForSale", data: "true" },
    { name: "price", data: String(price) },
    // The creator dashboard posts the icon as part of creation; there is no
    // documented route to change it afterwards.
    ...(iconPath ? [{ name: "file", filename: path.basename(iconPath), contentType: mimeFor(iconPath), data: iconContent ?? fs.readFileSync(iconPath) }] : []),
  ]);
  const result = await call(GAMEPASS_URL(universeId), {
    method: "POST",
    headers: { "x-api-key": apiKey, "Content-Type": contentType, Accept: "application/json" },
    body,
  });
  if (!result.gamePassId) throw new RobloxError(`No gamePassId in response: ${JSON.stringify(result)}`, 200, result);
  return String(result.gamePassId);
}

export async function createDeveloperProduct({ apiKey, universeId, name, description, price, iconPath, iconContent }) {
  const { body, contentType } = multipart([
    { name: "name", data: name },
    { name: "description", data: description },
    { name: "isForSale", data: "true" },
    { name: "price", data: String(price) },
    ...(iconPath ? [{ name: "file", filename: path.basename(iconPath), contentType: mimeFor(iconPath), data: iconContent ?? fs.readFileSync(iconPath) }] : []),
  ]);
  const result = await call(PRODUCT_URL(universeId), {
    method: "POST",
    headers: { "x-api-key": apiKey, "Content-Type": contentType, Accept: "application/json" },
    body,
  });
  if (!result.productId) throw new RobloxError(`No productId in response: ${JSON.stringify(result)}`, 200, result);
  return String(result.productId);
}

// Gamepasses and products share one partial-update shape: only the fields
// sent change. Roblox answers 204 with no body, so callers read the item back
// to see what actually landed.
function updateMonetization(url, { apiKey, name, description, price, isForSale, iconPath, iconContent }) {
  const { body, contentType } = multipart([
    ...(name != null ? [{ name: "name", data: name }] : []),
    ...(description != null ? [{ name: "description", data: description }] : []),
    ...(price != null ? [{ name: "price", data: String(price) }] : []),
    ...(isForSale != null ? [{ name: "isForSale", data: String(isForSale) }] : []),
    ...(iconPath ? [{ name: "imageFile", filename: path.basename(iconPath), contentType: mimeFor(iconPath), data: iconContent ?? fs.readFileSync(iconPath) }] : []),
  ]);
  return call(url, {
    method: "PATCH",
    headers: { "x-api-key": apiKey, "Content-Type": contentType, Accept: "application/json" },
    body,
  });
}

const creatorView = (url, apiKey) => call(url, { headers: { "x-api-key": apiKey, Accept: "application/json" }, timeoutMs: 15000 });

export const updateGamePass = ({ universeId, gamePassId, ...fields }) => updateMonetization(`${GAMEPASS_URL(universeId)}/${gamePassId}`, fields);
export const updateDeveloperProduct = ({ universeId, productId, ...fields }) => updateMonetization(`${PRODUCT_URL(universeId)}/${productId}`, fields);
export const getGamePass = (apiKey, universeId, gamePassId) => creatorView(`${GAMEPASS_URL(universeId)}/${gamePassId}/creator`, apiKey);
export const getDeveloperProduct = (apiKey, universeId, productId) => creatorView(`${PRODUCT_URL(universeId)}/${productId}/creator`, apiKey);

// priceInformation is typed `any` in the Open Cloud spec; read it defensively.
export const priceOf = (item) =>
  item?.priceInformation?.defaultPriceInRobux ?? item?.priceInRobux ?? item?.price ?? null;

export const listGamePasses = (universeId) =>
  soft(call(`https://games.roblox.com/v1/games/${universeId}/game-passes?limit=100&sortOrder=Asc`, { timeoutMs: 15000 })
    .then((page) => page.data || []));

export const listDeveloperProducts = (apiKey, universeId) =>
  soft(call(`${PRODUCT_URL(universeId)}/creator?pageNumber=1&pageSize=100`, {
    headers: { "x-api-key": apiKey, Accept: "application/json" },
    timeoutMs: 15000,
  }).then((page) => page.developerProducts || page.data || []));

// ------------------------------------------------------------------ badges

export const badgeQuota = (universeId) => call(BADGE_QUOTA_URL(universeId), { timeoutMs: 15000 });
export const badgeCreationPrice = () =>
  call(BADGE_METADATA_URL, { timeoutMs: 15000 }).then((data) => data.badgeCreationPrice);

export async function createBadge({ apiKey, universeId, name, description, paymentSource, expectedCost }) {
  const { body, contentType } = multipart([
    { name: "name", data: name },
    { name: "description", data: description },
    { name: "paymentSourceType", data: String(paymentSource) },
    { name: "expectedCost", data: String(expectedCost) },
    { name: "isActive", data: "true" },
  ]);
  const result = await call(BADGE_CREATE_URL(universeId), {
    method: "POST",
    headers: { "x-api-key": apiKey, "Content-Type": contentType, Accept: "application/json" },
    body,
  });
  if (!result.id) throw new RobloxError(`No badge id in response: ${JSON.stringify(result)}`, 200, result);
  return String(result.id);
}

// Text runs through moderation and a rejection leaves the badge unchanged, so
// callers read the badge back afterwards to see what actually landed.
export const updateBadge = ({ apiKey, badgeId, name, description }) =>
  call(BADGE_PATCH_URL(badgeId), {
    method: "PATCH",
    headers: { "x-api-key": apiKey, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ ...(name != null ? { name } : {}), ...(description != null ? { description } : {}) }),
  });

export const getBadge = (badgeId) => call(`https://badges.roblox.com/v1/badges/${badgeId}`, { timeoutMs: 15000 });

export async function listUniverseBadges(universeId) {
  const badges = [];
  let cursor = "";
  do {
    const url = `https://badges.roblox.com/v1/universes/${universeId}/badges?limit=100&sortOrder=Asc${cursor ? `&cursor=${cursor}` : ""}`;
    const page = await call(url, { timeoutMs: 20000 });
    badges.push(...(page.data || []).map((badge) => ({ id: String(badge.id), name: badge.name, description: badge.description })));
    cursor = page.nextPageCursor || "";
  } while (cursor);
  return badges;
}

// Open Cloud has no badge-icon route - every api-key path 404s - so this is the
// one call that authenticates with a browser cookie plus a harvested CSRF
// token. The cookie grants full account access: never log it.
async function csrfToken(cookie) {
  const response = await fetchWithCause(CSRF_URL, {
    method: "POST",
    headers: { Cookie: `.ROBLOSECURITY=${cookie}`, "User-Agent": "Mozilla/5.0", Accept: "application/json" },
    signal: AbortSignal.timeout(30000),
  });
  const token = response.headers.get("x-csrf-token");
  if (!token) throw new RobloxError("Could not harvest an X-CSRF-TOKEN - the ROBLOSECURITY cookie is probably expired.", response.status, null);
  return token;
}

export async function setBadgeIcon({ cookie, badgeId, filePath, fileContent, token }) {
  const activeToken = token || (await csrfToken(cookie));
  const boundary = "----RbxAssetGatewayIcon";
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="request"; filename="${path.basename(filePath)}"\r\nContent-Type: image/png\r\n\r\n`, "utf8"),
    fileContent ?? fs.readFileSync(filePath),
    Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"),
  ]);

  const response = await fetchWithCause(BADGE_ICON_URL(badgeId), {
    method: "POST",
    headers: {
      Cookie: `.ROBLOSECURITY=${cookie}`,
      "User-Agent": "Mozilla/5.0",
      Accept: "application/json",
      "Content-Type": `multipart/form-data; boundary=${boundary}`,
      "X-CSRF-TOKEN": activeToken,
    },
    body,
    signal: AbortSignal.timeout(120000),
  });

  // A rotated token comes back attached to the rejection; retry once with it.
  const fresh = response.headers.get("x-csrf-token");
  if (response.status === 403 && fresh && fresh !== activeToken) {
    return setBadgeIcon({ cookie, badgeId, filePath, fileContent, token: fresh });
  }

  const parsed = await readBody(response);
  if (!response.ok) {
    throw new RobloxError(`Badge icon upload failed: HTTP ${response.status} ${parsed.text.slice(0, 200)}`, response.status, parsed.json);
  }
  return { assetId: String(parsed.json?.targetId ?? ""), token: activeToken };
}

// ------------------------------------------------------------- enrichment

export const gameInfo = (universeId) =>
  soft(call(`https://games.roblox.com/v1/games?universeIds=${universeId}`, { timeoutMs: 15000 })
    .then((page) => page.data?.[0] || null));

export const gameIcon = (universeId) =>
  soft(call(`https://thumbnails.roblox.com/v1/games/icons?universeIds=${universeId}&size=128x128&format=Png&isCircular=false`, { timeoutMs: 15000 })
    .then((page) => page.data?.[0]?.imageUrl || null));

export const badgeIcons = (badgeIds) =>
  soft(call(`https://thumbnails.roblox.com/v1/badges/icons?badgeIds=${badgeIds.join(",")}&size=150x150&format=Png&isCircular=false`, { timeoutMs: 20000 })
    .then((page) => Object.fromEntries((page.data || []).map((entry) => [String(entry.targetId), entry.imageUrl]))));

export const userInfo = (userId) =>
  soft(call(`https://users.roblox.com/v1/users/${userId}`, { timeoutMs: 15000 }));

// Who a .ROBLOSECURITY cookie actually belongs to. This is how the window can
// say which account you are logged in as instead of trusting a typed label.
export async function whoAmI(cookie) {
  try {
    const response = await fetch("https://users.roblox.com/v1/users/authenticated", {
      headers: { Cookie: `.ROBLOSECURITY=${cookie}`, "User-Agent": "Mozilla/5.0", Accept: "application/json" },
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) return null;
    const data = await response.json();
    return { id: String(data.id), name: data.name, displayName: data.displayName };
  } catch {
    return null;
  }
}

// An account's picture, shown on every Assets poll: kept for hours once found,
// asked again after a few minutes when Roblox did not give one.
const headshots = new Map(); // userId -> { at, ttl, value: Promise }
export const avatarHeadshot = (userId) => {
  const hit = headshots.get(userId);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.value;
  const entry = { at: Date.now(), ttl: 6 * 60 * 60_000, value: null };
  entry.value = soft(call(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${userId}&size=48x48&format=Png&isCircular=true`, { timeoutMs: 15000 })
    .then((page) => page.data?.[0]?.imageUrl || null))
    .then((url) => { if (!url) entry.ttl = 5 * 60_000; return url; });
  headshots.set(userId, entry);
  return entry.value;
};

export const groupIcon = (groupId) =>
  soft(call(`https://thumbnails.roblox.com/v1/groups/icons?groupIds=${groupId}&size=150x150&format=Png&isCircular=true`, { timeoutMs: 15000 })
    .then((page) => page.data?.[0]?.imageUrl || null));

export const groupInfo = (groupId) =>
  soft(call(`https://groups.roblox.com/v1/groups/${groupId}`, { timeoutMs: 15000 }));

// Just the name, for places where the id would be noise (account labels).
export async function creatorName(creator) {
  if (!creator) return null;
  if (creator.type === "group") return (await groupInfo(creator.id))?.name || null;
  const user = await userInfo(creator.id);
  return user?.displayName || user?.name || null;
}

export async function creatorLabel(creator) {
  if (!creator) return null;
  if (creator.type === "group") {
    const group = await groupInfo(creator.id);
    return group?.name ? `${group.name} (group ${creator.id})` : `group ${creator.id}`;
  }
  const user = await userInfo(creator.id);
  return user?.name ? `${user.displayName || user.name} @${user.name} (user ${creator.id})` : `user ${creator.id}`;
}
