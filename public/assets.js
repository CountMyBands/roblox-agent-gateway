// The Assets page: pending approval requests and their history. It also
// renders the Roblox accounts that sign uploads and the upload settings into
// whatever container the Settings page hands it. Talks to /api/assets/*.
window.Assets = (() => {
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const setText = (id, text) => { const node = $(id); if (node) node.textContent = text; };

  async function api(path, method = "GET", body) {
    const response = await fetch(path, {
      method,
      headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(40000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  }

  let state = { pending: [], history: [], accounts: [], activeAccount: null, config: {}, keyUses: [], endpoint: "" };
  let loaded = false;
  let sub = "requests";
  let sortBy = "newest";
  let historyFilter = "all"; // all | uploaded | declined | failed
  let historyQuery = "";
  let visible = false;
  let detailId = null;
  let lastSignature = "";
  let lastPending = -1;
  const expanded = new Set();

  // The containers the Settings page hands over, and what they last showed.
  let accountsHost = null;
  let accountsSig = "";
  let formDirty = false;
  let settingsHost = null;
  let settingsDrawn = false;
  let settingsDirty = false;

  const toast = (message, bad = false) => window.toast?.(message, bad);

  const ago = (iso) => {
    const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (seconds < 60) return `${Math.floor(seconds)}s ago`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
    return new Date(iso).toLocaleDateString();
  };

  const BLANK_AVATAR = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='16' fill='%232e3036'/%3E%3Ccircle cx='16' cy='13' r='5' fill='%238b8c90'/%3E%3Cpath d='M6 30c0-5.5 4.5-9 10-9s10 3.5 10 9z' fill='%238b8c90'/%3E%3C/svg%3E";
  const TICK = '<svg class="tick" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M20 6 9 17l-5-5"/></svg>';
  const EYE = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="m1 1 22 22"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/></svg>';
  const CLOSE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>';
  const SPIN = '<svg class="spin" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M12 3a9 9 0 1 0 9 9"/></svg>';
  const BANNER_ICONS = {
    danger: '<svg class="b-ic" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>',
    warn: '<svg class="b-ic" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>',
    info: '<svg class="b-ic" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/></svg>',
  };
  const MEDIA_ICONS = {
    audio: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
    video: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m22 8-6 4 6 4V8Z"/><rect width="14" height="12" x="2" y="6" rx="2" ry="2"/></svg>',
    file: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/></svg>',
  };

  // A pill in the dashboard's .tag style: good, warn, bad or dim.
  const tag = (cls, html, title = "") => `<span class="tag ${cls}"${title ? ` title="${esc(title)}"` : ""}>${html}</span>`;
  const banner = (level, html) => `<div class="banner ${level}">${BANNER_ICONS[level] || BANNER_ICONS.info}<span>${html}</span></div>`;

  // The asset's own name is the title: the names in a batch, or the legacy
  // "Create thing: Name" title with its prefix dropped.
  const batchNames = (request) => (Array.isArray(request.batch) ? request.batch : []).map((row) => row?.name).filter(Boolean);
  const displayTitle = (request) => {
    const names = batchNames(request);
    if (names.length) return names.join(", ");
    const title = String(request.title || "");
    return title.includes(": ") ? title.slice(title.indexOf(": ") + 2) : title;
  };
  const rowTitleHtml = (request) => {
    const names = batchNames(request);
    if (names.length > 2) {
      const shown = names.slice(0, 2).join(", ");
      const rest = names.length - 2;
      return `<span class="t-name">${esc(shown)}</span><span class="tag dim">+${rest} more</span>`;
    }
    return `<span class="t-name">${esc(titleOf(request))}</span>`;
  };
  const gameName = (request) => {
    const name = request.project?.game?.name;
    return name && !/^\[.*\]$/.test(name) ? name : request.project?.name || "";
  };
  // One asset's kind, singular, as it reads on a row: the batch type on new
  // requests, or the legacy per-request type as it was.
  const TYPE_WORDS = { Images: "Image", Audios: "Audio", Videos: "Video", Models: "Model", Meshes: "Mesh", Animations: "Animation", Gamepasses: "Gamepass", Products: "Developer Product", Badges: "Badge", "Badge edits": "Badge Edit", "Product edits": "Developer Product Edit", "Gamepass edits": "Gamepass Edit", "Developer product": "Developer Product" };
  const typeWord = (request) => TYPE_WORDS[request.type] || request.type || "";
  const typeWithCount = (request) => {
    const word = typeWord(request);
    const n = Array.isArray(request.batch) ? request.batch.filter(Boolean).length : 0;
    if (n > 1) return `${n} ${request.type || `${word}s`}`;
    return word;
  };
  // "9 Images · Game", like the facts line under a Studio row.
  const metaHtml = (request) => [typeWithCount(request), gameName(request) || "Unknown game"].filter(Boolean).map(esc).join('<span class="sep">·</span>');
  const fieldValue = (request, label) => (request.fields || []).find((field) => field.label === label)?.value;
  const findRequest = (id) => state.pending.find((item) => item.id === id) || state.history.find((item) => item.id === id);

  // ------------------------------------------------------------- status

  const SCREENED_OUT = "screening: ";
  const resultItems = (request) => (Array.isArray(request.result?.items) ? request.result.items.filter(Boolean) : []);
  const isScreenedOut = (item) => item.ok === false && String(item.error || "").startsWith(SCREENED_OUT);
  const screenedItems = (request) => resultItems(request).filter(isScreenedOut);
  const failedItems = (request) => resultItems(request).filter((item) => item.ok === false && !isScreenedOut(item));
  const okItems = (request) => resultItems(request).filter((item) => item.ok);
  const bannerList = (request) => (Array.isArray(request.banners) ? request.banners : []).filter((entry) => entry && entry.text);
  const reviewRunning = (request) => request.review?.state === "running";
  const scanCleared = (request) => !request.review || (request.review.state === "done" && request.review.verdict === "clear");
  const lockedNow = () => Boolean(state.config?.uploadsLocked);
  const capFirst = (text) => (text ? text[0].toUpperCase() + text.slice(1) : "");

  // What the active account lacks for this request, from the "cannot be
  // uploaded yet" banner, without its preamble.
  const CREDENTIAL = /^This cannot be uploaded yet:\s*/i;
  function credentialProblem(request) {
    const entry = bannerList(request).find((item) => CREDENTIAL.test(item.text));
    return entry ? String(entry.text).replace(CREDENTIAL, "").replace(/\s*The request is still here.*$/is, "").replace(/\.\s*$/, "") : "";
  }

  // Why Approve is held back, if it is.
  function approveBlock(request) {
    if (lockedNow()) return "Uploads are locked";
    if (reviewRunning(request)) return "Screening…";
    if (request.blocked) return request.blockedReason || "Roblox would refuse this";
    return "";
  }

  const VERDICT_WORDS = { clear: "Clear", caution: "Worth a look", violation: "Flagged" };
  const VERDICT_TAG = { clear: "good", caution: "warn", violation: "bad" };

  // The one tag that says where a request stands. On a row a pending request
  // shows what holds it up or what the screening thought; in the window's
  // header it shows just the state, and the band below says why.
  function statusTag(request, onRow = false) {
    switch (request.state) {
      case "pending": {
        if (onRow && request.blocked) return tag("bad", "Blocked", request.blockedReason || "");
        if (onRow && credentialProblem(request)) return tag("warn", "Can't upload yet", capFirst(credentialProblem(request)));
        if (reviewRunning(request)) return tag("dim", `${SPIN}Screening`);
        if (onRow && request.review?.state === "done") {
          const verdict = request.review.verdict;
          return tag(VERDICT_TAG[verdict] || "dim", esc(VERDICT_WORDS[verdict] || verdict || "Screened"), request.review.summary || "");
        }
        if (onRow && request.review?.state === "error") return tag("dim", "Not screened", screeningProblem(request.review.error));
        return tag("warn", "Waiting");
      }
      case "approved":
      case "running":
        return tag("dim", `${SPIN}Uploading`, request.progress || "");
      case "completed": {
        const items = resultItems(request);
        const ok = okItems(request).length;
        if (items.length && !ok) return tag("bad", "Failed");
        return ok < items.length ? tag("warn", "Partly uploaded") : tag("good", "Uploaded");
      }
      case "failed": return tag("bad", "Failed", onRow ? request.error || "" : "");
      case "denied": return tag("bad", "Declined", onRow ? request.denyReason || "" : "");
      case "expired": return tag("dim", "Expired");
      case "cancelled": return tag("dim", "Cancelled", onRow ? request.cancelReason || "" : "");
      default: return request.state ? tag("dim", esc(capFirst(String(request.state)))) : "";
    }
  }

  const BAND_ICONS = {
    good: '<svg class="b-ic" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    warn: BANNER_ICONS.warn,
    bad: BANNER_ICONS.danger,
    info: BANNER_ICONS.info,
    dim: BANNER_ICONS.info,
  };

  // The one place a request's state and its reason are said: a colored band
  // under the window's header.
  function bandHtml(request) {
    const band = (cls, title, reasons = []) => {
      const lines = reasons.filter(Boolean);
      return `<div class="st-band ${cls}">${BAND_ICONS[cls] || BAND_ICONS.info}<div class="b-txt"><b>${title}</b>${lines.map((line) => `<div class="why">${line}</div>`).join("")}</div></div>`;
    };
    const items = resultItems(request);
    const ok = okItems(request).length;
    const screened = screenedItems(request).length;
    const failed = failedItems(request).length;
    const counts = () => [
      items.length ? `${ok} of ${items.length} uploaded` : "",
      screened ? `${screened} left out by the screening` : "",
      failed ? `${failed} failed` : "",
    ].filter(Boolean).join('<span class="sep">·</span>');

    switch (request.state) {
      case "pending": {
        const credential = credentialProblem(request);
        const duplicates = (request.batch || []).some((row) => row?.duplicate);
        const notes = bannerList(request)
          .filter((entry) => entry.level === "danger" || entry.level === "warn")
          .filter((entry) => !CREDENTIAL.test(entry.text) && entry.text !== request.blockedReason)
          .filter((entry) => !(duplicates && /already (exists|named|used)/i.test(entry.text)));
        const reasons = [
          request.blocked ? esc(request.blockedReason || "Roblox would refuse this.") : "",
          credential ? `Can't upload yet: ${esc(credential)}.` : "",
          ...notes.map((entry) => esc(entry.text)),
        ];
        if (lockedNow()) return band("bad", "Uploads are locked", reasons);
        if (request.blocked) return band("bad", "Can't be approved", reasons);
        const cls = notes.some((entry) => entry.level === "danger") ? "bad" : credential || notes.length ? "warn" : "info";
        if (reviewRunning(request)) return band(cls === "info" ? "dim" : cls, `${SPIN}Screening`, reasons);
        return band(cls, "Waiting for you", reasons);
      }
      case "approved":
      case "running":
        return band("dim", `${SPIN}Uploading`, [esc(request.progress || "")]);
      case "completed": {
        const notInserted = items.filter((item) => item.ok && item.inserted && item.inserted.ok === false).length;
        const extra = notInserted ? `${notInserted} not inserted into the place` : "";
        if (items.length && !ok) return band("bad", "Upload failed", [counts(), extra]);
        if (screened || failed) return band("warn", "Partly uploaded", [counts(), extra]);
        return band(extra ? "warn" : "good", "Uploaded", [items.length > 1 ? `${ok} items` : "", extra]);
      }
      case "failed": {
        const raw = String(request.error || "");
        // An error the items already carry is not said again here.
        const repeated = raw && failedItems(request).some((item) => String(item.error || "") === raw);
        const reason = repeated ? counts()
          : /LOCKED/.test(raw) ? "Uploads were locked, so nothing was sent to Roblox."
          : esc(capFirst(raw.replace(/^Cannot upload:\s*/i, "")));
        return band("bad", "Upload failed", [reason, !repeated && ok ? counts() : ""]);
      }
      case "denied": {
        const reason = String(request.denyReason || "");
        if (request.decidedBy === "screening") {
          // The screening's own summary is right below; it is not repeated.
          return band("bad", "Declined by the screening", [reason && reason !== request.review?.summary ? esc(reason) : ""]);
        }
        return band("bad", "Declined", [reason ? esc(reason) : "Nothing was sent to Roblox."]);
      }
      case "expired":
        return band("dim", "Expired", [esc(request.error || "Nothing was sent to Roblox.")]);
      case "cancelled": {
        const who = request.cancelledBy?.model ? `the agent (${request.cancelledBy.model})` : "the agent";
        return band("dim", `Cancelled by ${esc(who)}`, [request.cancelReason ? esc(request.cancelReason) : "", "Withdrawn before approval. Nothing was sent to Roblox."]);
      }
      default:
        return band("dim", esc(capFirst(String(request.state || "Unknown"))));
    }
  }

  // The screening's own failure text is a wall of CLI output; say what
  // happened in one line and keep the raw text in the tooltip.
  function screeningProblem(error) {
    const text = String(error || "");
    const reset = text.match(/try again at ([^.)]+)/i);
    if (/usage limit|insufficient quota|429/i.test(text)) return `Codex usage limit reached${reset ? ` (resets ${reset[1].trim()})` : ""}${/timed out/i.test(text) ? ", and the reserve model timed out" : ""}.`;
    if (/timed out/i.test(text)) return "The screening timed out.";
    if (/not found on PATH|Could not run/i.test(text)) return "Codex is not installed or not on PATH.";
    if (/No screening instructions|No Community Standards/i.test(text)) return "The screening prompt files are missing.";
    return "The screening could not run.";
  }

  // ------------------------------------------------------------ the row

  const KIND_ICONS = {
    Image: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/></svg>',
    Audio: MEDIA_ICONS.audio,
    Video: MEDIA_ICONS.video,
    Gamepass: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9a3 3 0 0 0 0 6v3a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-3a3 3 0 0 0 0-6V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2z"/><path d="M13 5v2m0 4v2m0 4v2"/></svg>',
    "Developer Product": '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M15 9.5c-.5-1-1.6-1.5-3-1.5-1.7 0-3 .9-3 2s1.3 1.7 3 2 3 .9 3 2-1.3 2-3 2c-1.4 0-2.5-.5-3-1.5M12 6v2m0 8v2"/></svg>',
    Badge: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="6"/><path d="M15.5 13 17 22l-5-3-5 3 1.5-9"/></svg>',
    Edit: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  };
  const kindIcon = (request) => {
    const word = typeWord(request);
    if (/Edit$/.test(word)) return KIND_ICONS.Edit;
    return KIND_ICONS[word] || MEDIA_ICONS.file;
  };

  // The small square on a row: one image, a 2x2 of a batch, or the kind's glyph.
  function thumbHtml(request) {
    const preview = request.preview;
    if (preview?.kind === "gallery" && preview.urls?.length) {
      const urls = preview.urls.filter(Boolean).slice(0, 4);
      return `<div class="thumb grid" style="--n:${urls.length > 1 ? 2 : 1}">${urls.map((url) => `<img src="${esc(url)}" alt="" loading="lazy">`).join("")}</div>`;
    }
    if (preview?.kind === "image" && preview.url) return `<div class="thumb"><img src="${esc(preview.url)}" alt="" loading="lazy"></div>`;
    return `<div class="thumb glyph">${kindIcon(request)}</div>`;
  }

  const fullDate = (iso) => {
    const date = iso ? new Date(iso) : null;
    return date && !Number.isNaN(date.getTime()) ? date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
  };
  const when = (iso) => (iso && fullDate(iso) ? `<span title="${esc(fullDate(iso))}">${esc(ago(iso))}</span>` : "");
  const titleOf = (request) => displayTitle(request) || `Request #${request.id}`;

  function rowHtml(request, isPending) {
    const id = esc(request.id);
    let acts = "";
    if (isPending) {
      const held = approveBlock(request);
      const approve = held
        ? `<button class="link white" disabled title="${esc(held)}">Approve</button>`
        : scanCleared(request)
          ? `<button class="link white" data-action="approve" data-id="${id}">Approve</button>`
          : `<button class="link" data-open-btn="${id}" title="Look at the screening first">Review</button>`;
      acts = `<div class="acts">${approve}<button class="link danger" data-action="deny" data-id="${id}">Decline</button></div>`;
    }
    const stamp = when(request.createdAt);
    const byModel = isPending && request.model ? `<span class="sep">·</span>${esc(request.model)}` : "";
    let noteHtml = "";
    if (isPending) {
      const cred = credentialProblem(request);
      if (request.blocked) noteHtml = `<div class="req-note bad">${esc(request.blockedReason || "Blocked before upload")}</div>`;
      else if (cred) noteHtml = `<div class="req-note warn">Can't upload yet: ${esc(cred)}</div>`;
      else if (request.review?.state === "done" && request.review.summary) {
        const cls = request.review.verdict === "violation" ? " bad" : request.review.verdict === "caution" ? " warn" : "";
        noteHtml = `<div class="req-note${cls}">${esc(request.review.summary)}</div>`;
      }
    }
    return `<div class="req${isPending ? " has-acts" : ""}" data-open="${id}" tabindex="0">
      ${thumbHtml(request)}
      <div class="txt">
        <div class="t" title="${esc(titleOf(request))}">${rowTitleHtml(request)}</div>
        <div class="s">${metaHtml(request)}${stamp ? `<span class="sep">·</span>${stamp}` : ""}${byModel}</div>
        ${noteHtml}
      </div>
      <div class="st">${statusTag(request, true)}</div>
      ${acts}
    </div>`;
  }

  // ---------------------------------------------------- the opened request

  // What the window's left column shows: every image, sound and video the
  // request carries, named; or the legacy single preview.
  function previewItems(request) {
    const playable = (kind) => kind === "image" || kind === "audio" || kind === "video";
    const rows = Array.isArray(request.batch) ? request.batch.filter(Boolean) : [];
    if (rows.length) {
      return rows.filter((row) => row.url && playable(row.kind || "image"))
        .map((row) => ({ url: row.url, kind: row.kind || "image", name: row.name || row.fileName || "" }));
    }
    const preview = request.preview;
    if (preview?.kind === "gallery") return (preview.urls || []).filter(Boolean).map((url) => ({ url, kind: "image", name: "" }));
    if (preview?.url && playable(preview.kind)) return [{ url: preview.url, kind: preview.kind, name: "" }];
    return [];
  }

  function previewHtml(items) {
    const caption = (name) => (name ? `<span class="cap" title="${esc(name)}">${esc(name)}</span>` : "");
    const images = items.filter((item) => item.kind === "image");
    const size = images.length === 1 ? " one" : images.length > 4 ? " many" : "";
    const gallery = images.length
      ? `<div class="pv-gallery${size}">${images.map((item) => `<figure><div class="pv-img"><img src="${esc(item.url)}" alt="" loading="lazy"></div>${caption(item.name)}</figure>`).join("")}</div>`
      : "";
    const players = items.filter((item) => item.kind !== "image").map((item) => (item.kind === "video"
      ? `<figure class="pv-video"><video controls preload="metadata" src="${esc(item.url)}"></video>${caption(item.name)}</figure>`
      : `<figure class="pv-audio">${caption(item.name)}<audio controls preload="metadata" src="${esc(item.url)}"></audio></figure>`)).join("");
    return gallery + players;
  }

  // One description shared by every item is said once, among the details.
  function sharedDescription(request) {
    const rows = Array.isArray(request.batch) ? request.batch.filter(Boolean) : [];
    if (!rows.length) return fieldValue(request, "Description") || "";
    const first = rows[0].description;
    return rows.length > 1 && first && rows.every((row) => row.description === first) ? first : "";
  }

  function factsHtml(request) {
    const project = request.project || {};
    const rows = [];
    const add = (label, value, sub = "", subCls = "") => {
      if (!value) return;
      rows.push(`<div class="f-row"><span class="k">${label}</span><span class="v">${value}${sub ? `<span class="sub${subCls ? ` ${subCls}` : ""}">${sub}</span>` : ""}</span></div>`);
    };
    if (request.state === "pending") {
      const active = state.activeAccount;
      const switched = request.accountId && active && request.accountId !== active.id;
      add("Account", esc(active?.label || "No account"), switched && request.account ? `requested as ${esc(request.account)}` : "", "warn");
    } else {
      add("Account", esc(request.result?.account || request.account || ""));
    }
    const rawCreator = fieldValue(request, "Creator") || (project.creatorType ? `${project.creatorType} ${project.creatorId ?? ""}`.trim() : "");
    const creator = String(rawCreator).replace(/\s*·\s*from the place$/i, "");
    add("Creator", esc(creator));
    const game = project.game?.name && !/^\[.*\]$/.test(project.game.name) ? project.game.name : "";
    const place = fieldValue(request, "Place") || (project.name ? `${project.name}${project.placeId ? ` (${project.placeId})` : ""}` : "");
    add("Game", esc(game));
    add("Place", esc(place));
    if (!game && !place) add("Studio", esc(request.target || ""));
    add("Cost", esc(fieldValue(request, "Cost") || ""));
    const description = sharedDescription(request);
    if (description) rows.push(`<div class="f-row"><span class="k">Description</span><span class="v pre">${esc(description)}</span></div>`);
    return rows.length ? `<div class="d-facts">${rows.join("")}</div>` : "";
  }

  function screeningHtml(request) {
    const review = request.review;
    if (!review || review.state === "running") return "";
    if (review.state === "error") {
      return `<div class="d-sec"><div class="d-label">Screening ${tag("dim", "Skipped")}</div><div class="rv-text" title="${esc(review.error)}">${esc(screeningProblem(review.error))}</div></div>`;
    }
    const verdict = review.verdict;
    const fallback = review.fellBackFrom ? `${review.fellBackFrom} was out of usage` : "";
    const by = [review.model, review.effort].filter(Boolean).join(" · ");
    const concerns = Array.isArray(review.concerns) ? review.concerns.filter(Boolean) : [];
    return `<div class="d-sec">
      <div class="d-label">Screening ${verdict ? tag(VERDICT_TAG[verdict] || "dim", esc(VERDICT_WORDS[verdict] || verdict)) : ""}${by ? `<span class="by${fallback ? " fb" : ""}" title="${esc([fallback, `saw ${review.sawImages || 0} image(s)`].filter(Boolean).join(" · "))}">${esc(by)}</span>` : ""}</div>
      ${review.mediaComplete === false ? '<div class="rv-text warn">Only images were screened.</div>' : ""}
      ${review.summary ? `<div class="rv-text">${esc(review.summary)}</div>` : ""}
      ${concerns.length ? `<ul class="rv-list">${concerns.map((concern) => `<li>
        <span class="vd ${esc(concern.severity)}">${esc(concern.severity)}</span>${concern.area ? `<span class="area">${esc(concern.area)}</span>` : ""}${concern.image ? `<span class="img">${esc(concern.image)}</span>` : ""}
        ${concern.detail ? `<div class="rv-text">${esc(concern.detail)}</div>` : ""}
      </li>`).join("")}</ul>` : ""}
    </div>`;
  }

  // What the screening said about one item of a declined request - the reason
  // the agent is handed for it too - or "" when it said nothing about it.
  function declineReasonFor(request, index) {
    const images = request.review?.state === "done" && Array.isArray(request.review.images) ? request.review.images : null;
    if (!images) return "";
    const row = (request.batch || []).filter(Boolean)[index];
    const at = row ? row.fileIndex ?? row.index ?? -1 : -1;
    const image = at >= 0 ? images.find((entry) => entry.index === at) : null;
    return image && image.verdict !== "clear" ? `${VERDICT_WORDS[image.verdict] || image.verdict}: ${image.reason || "no reason given"}` : "";
  }

  // An item's outcome, in the table's last column.
  function statusCell(request, index, edits) {
    if (request.state === "denied") {
      const why = declineReasonFor(request, index);
      return `<td class="res">${why ? `${tag("bad", "Declined")}<span class="sub">${esc(why)}</span>` : ""}</td>`;
    }
    const entry = Array.isArray(request.result?.items) ? request.result.items[index] : null;
    if (!entry) return "<td></td>";
    if (entry.ok) {
      const ref = entry.reference || (entry.id != null ? String(entry.id) : "");
      const refHtml = ref ? `<div class="ref-line"><span class="ref-id">${esc(ref)}</span><button class="ref-copy" type="button" data-copy-ref="${esc(ref)}">Copy</button></div>` : "";
      const icon = entry.icon && typeof entry.icon === "object" && entry.icon.ok === false ? `<span class="sub bad">Icon failed: ${esc(entry.icon.error || "")}</span>` : "";
      const inserted = entry.inserted && entry.inserted.ok === false ? `<span class="sub bad">Not inserted: ${esc(entry.inserted.error || "")}</span>` : "";
      return `<td class="res">${tag("good", edits ? "Updated" : "Uploaded")}${refHtml}${icon}${inserted}</td>`;
    }
    const text = String(entry.error || "");
    if (text.startsWith(SCREENED_OUT)) return `<td class="res">${tag("warn", "Left out")}<span class="sub">${esc(text.slice(SCREENED_OUT.length))}</span></td>`;
    return `<td class="res">${tag("bad", "Failed")}${text ? `<span class="sub bad">${esc(text)}</span>` : ""}</td>`;
  }

  function itemsHtml(request) {
    const rows = Array.isArray(request.batch) ? request.batch.filter(Boolean) : [];
    const results = resultItems(request).length > 0 || (request.state === "denied" && rows.some((_, index) => declineReasonFor(request, index)));
    const shared = sharedDescription(request);
    const edits = /edits$/.test(request.batchKind || "");
    const sub = (text, cls = "") => (text ? `<span class="sub${cls ? ` ${cls}` : ""}">${esc(text)}</span>` : "");
    const description = (row) => (!shared && row.description ? sub(row.description, "pre") : "");
    const diff = (before, after) => (after == null ? '<span class="sub">unchanged</span>' : `<span class="diff"><span class="b">${esc(before || "(empty)")}</span><br><span class="a">${esc(after)}</span></span>`);
    const table = (heads, body) => `<div class="d-sec">
      <div class="d-label">Items <span class="n">${body.length}</span></div>
      <div class="d-table"><table class="batch"><tr>${heads.map((head) => `<th>${head}</th>`).join("")}${results ? "<th>Status</th>" : ""}</tr>
        ${body.map((cells, index) => `<tr>${cells.join("")}${results ? statusCell(request, index, edits) : ""}</tr>`).join("")}
      </table></div>
    </div>`;
    const name = (row, extra = "") => `<td><b>${esc(row.name || row.fileName || "Untitled")}</b>${extra}</td>`;

    if (!rows.length) {
      // Old requests: the outcome of each item, if there is one.
      const items = Array.isArray(request.result?.items) ? request.result.items : [];
      return items.length ? table(["Item"], items.map((item) => [name({ name: item?.name || item?.asset })])) : "";
    }
    switch (request.batchKind) {
      case "media":
        return table(["Item"], rows.map((row) => [name(row, `${row.asset && row.asset !== row.fileName && /^game\./.test(row.asset) ? sub(row.asset, "mono") : ""}${sub([row.fileName, row.dimensions, row.duration, row.bytesLabel].filter(Boolean).join(" · "))}${description(row)}`)]));
      case "monetization":
        return table(["Item", "Price"], rows.map((row) => [
          name(row, `${row.duplicate ? sub("Name already taken in this universe", "bad") : ""}${description(row)}`),
          `<td class="num">${esc(row.priceLabel || (row.price != null ? `${row.price} Robux` : ""))}${row.net ? sub(`you get ${row.net}`) : ""}</td>`,
        ]));
      case "badges":
        return table(["Badge"], rows.map((row) => [name(row, description(row))]));
      case "badge-edits":
        return table(["Badge", "Name", "Description"], rows.map((row) => [
          name(row, sub(row.badgeId != null ? String(row.badgeId) : "", "mono")),
          `<td>${diff(row.nameBefore, row.nameAfter)}</td>`,
          `<td>${diff(row.descriptionBefore, row.descriptionAfter)}</td>`,
        ]));
      case "monetization-edits": {
        const noun = request.type === "Gamepass edits" ? "Gamepass" : "Product";
        return table([noun, "Name", "Price", "Sale", "Description"], rows.map((row) => [
          name(row, `${sub(row.id != null ? String(row.id) : "", "mono")}${row.url ? sub("New icon") : ""}`),
          `<td>${diff(row.nameBefore, row.nameAfter)}${row.duplicate ? sub(`Name already used by another ${noun.toLowerCase()}`, "bad") : ""}</td>`,
          `<td>${diff(row.priceBefore, row.priceAfter)}${row.net ? sub(`you get ${row.net}`) : ""}</td>`,
          `<td>${diff(row.saleBefore, row.saleAfter)}</td>`,
          `<td>${diff(row.descriptionBefore, row.descriptionAfter)}</td>`,
        ]));
      }
      default:
        return table(["Item"], rows.map((row) => [name(row, description(row))]));
    }
  }

  function footHtml(request) {
    const id = esc(request.id);
    const held = approveBlock(request);
    const who = state.activeAccount?.label;
    const approveText = !held && who ? `Approve & upload as ${esc(who)}` : "Approve";
    return `<div class="d-foot">
      <button class="white" ${held ? `disabled title="${esc(held)}"` : `data-action="approve" data-id="${id}"`}>${approveText}</button>
      <button class="danger" data-action="deny" data-id="${id}">Decline</button>
    </div>`;
  }

  function detailHtml(request) {
    const preview = previewHtml(previewItems(request));
    const meta = [
      esc(typeWord(request)),
      esc(gameName(request) || "Unknown game"),
      when(request.createdAt),
      request.model ? `requested by ${esc(request.model)}` : "",
    ].filter(Boolean).join('<span class="sep">·</span>');
    return `<div class="panel-dialog req-window" role="dialog" aria-modal="true" aria-label="${esc(titleOf(request))}">
      <div class="d-head">
        <div class="txt">
          <h2 title="${esc(titleOf(request))}">${esc(titleOf(request))}</h2>
          <div class="s">${meta}</div>
        </div>
        ${statusTag(request)}
        <button class="ghost icon" data-close-detail title="Close (Esc)" aria-label="Close">${CLOSE}</button>
      </div>
      <div class="d-body">
        ${bandHtml(request)}
        <div class="d-cols${preview ? "" : " solo"}">
          ${preview ? `<div class="d-preview">${preview}</div>` : ""}
          <div class="d-info">${factsHtml(request)}${screeningHtml(request)}${itemsHtml(request)}</div>
        </div>
      </div>
      ${request.state === "pending" ? footHtml(request) : ""}
    </div>`;
  }

  // --------------------------------------------------- requests and history

  // Newest first within whatever the list is grouped by.
  const groupKey = () => (sortBy === "type" ? typeWord : sortBy === "game" ? (request) => gameName(request) || "Unknown game" : null);
  function sorted(list) {
    const byTime = (a, b) => new Date(b.createdAt) - new Date(a.createdAt);
    const key = groupKey();
    const items = [...list];
    return key ? items.sort((a, b) => String(key(a)).localeCompare(String(key(b)), undefined, { sensitivity: "base" }) || byTime(a, b)) : items.sort(byTime);
  }

  // One panel of rows, or one per type or game when sorted that way.
  function listHtml(list, isPending) {
    const items = sorted(list);
    const key = groupKey();
    if (!key) return `<div class="panel-box group reqs">${items.map((request) => rowHtml(request, isPending)).join("")}</div>`;
    const groups = new Map();
    for (const request of items) {
      const name = String(key(request) || "Other");
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(request);
    }
    return [...groups].map(([name, rows]) => `<div class="panel-box group reqs">
      <div class="g-head"><span class="t">${esc(name)}</span><span class="l">${rows.length}</span></div>
      ${rows.map((request) => rowHtml(request, isPending)).join("")}
    </div>`).join("");
  }

  function historyBucket(request) {
    if (request.state === "completed") {
      const items = resultItems(request);
      if (items.length && !okItems(request).length) return "failed";
      return "uploaded";
    }
    if (request.state === "denied" || request.state === "cancelled" || request.state === "expired") return "declined";
    if (request.state === "failed") return "failed";
    return "other";
  }

  function filteredHistory() {
    const q = historyQuery.trim().toLowerCase();
    return state.history.filter((request) => {
      if (historyFilter !== "all" && historyBucket(request) !== historyFilter) return false;
      if (!q) return true;
      const hay = [titleOf(request), typeWord(request), gameName(request), request.model, request.error, request.denyReason].filter(Boolean).join(" ").toLowerCase();
      return hay.includes(q);
    });
  }

  function renderList(content, list, isPending) {
    const filtered = !isPending && (historyFilter !== "all" || historyQuery.trim());
    if (!list.length) {
      const checkSvg = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
      const upSvg = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/></svg>';
      if (isPending) {
        content.innerHTML = `<div class="empty-state"><div class="es-ic">${checkSvg}</div><div class="es-title">All caught up</div><div class="es-desc">No asset uploads waiting. Requests from AI agents will appear here for your approval.</div></div>`;
      } else if (filtered) {
        content.innerHTML = `<div class="empty-state"><div class="es-ic">${upSvg}</div><div class="es-title">No matching uploads</div><div class="es-desc">Try a different search term or clear your status filter.</div><button class="small" type="button" data-clear-history-filter>Clear filters</button></div>`;
        const clearBtn = content.querySelector("[data-clear-history-filter]");
        if (clearBtn) clearBtn.onclick = () => {
          historyFilter = "all";
          historyQuery = "";
          const search = $("assets-search");
          if (search) search.value = "";
          lastSignature = "";
          render();
        };
      } else {
        content.innerHTML = `<div class="empty-state"><div class="es-ic">${upSvg}</div><div class="es-title">No upload history yet</div><div class="es-desc">Approved, declined, and failed upload requests will be logged here.</div></div>`;
      }
      return;
    }
    content.innerHTML = listHtml(list, isPending);
    bindRequests(content);
  }

  function bindRequests(root) {
    root.querySelectorAll("[data-open]").forEach((card) => {
      card.onclick = (event) => {
        if (event.target.closest("button, input, textarea, select, audio, video, a")) return;
        openDetail(Number(card.dataset.open));
      };
      card.onkeydown = (event) => {
        if (event.target !== card || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        openDetail(Number(card.dataset.open));
      };
    });
    root.querySelectorAll("[data-open-btn]").forEach((button) => {
      button.onclick = (event) => { event.stopPropagation(); openDetail(Number(button.dataset.openBtn)); };
    });
    root.querySelectorAll("[data-action]").forEach((button) => {
      button.onclick = (event) => { event.stopPropagation(); act(Number(button.dataset.id), button.dataset.action); };
    });
    root.querySelectorAll("[data-close-detail]").forEach((button) => { button.onclick = closeDetail; });
    root.querySelectorAll("[data-copy-ref]").forEach((button) => {
      button.onclick = async (event) => {
        event.stopPropagation();
        const ref = button.dataset.copyRef;
        try {
          await navigator.clipboard.writeText(ref);
          const prev = button.textContent;
          button.textContent = "Copied";
          setTimeout(() => { button.textContent = prev; }, 1400);
          toast(`Copied ${ref}`);
        } catch { toast("Copy failed", true); }
      };
    });
  }

  function openDetail(id) { detailId = id; renderDetail(); }
  function closeDetail() { detailId = null; renderDetail(); }

  // Redraws the open window only when what it shows changed, and keeps its
  // scroll position, so a refresh does not cut off a playing sound.
  let detailShown = "";
  function renderDetail() {
    const modal = $("assets-detail");
    if (!modal) return;
    const request = detailId && findRequest(detailId);
    if (!request) {
      modal.hidden = true;
      modal.innerHTML = "";
      detailShown = "";
      return;
    }
    const html = detailHtml(request);
    if (html === detailShown && !modal.hidden) return;
    const sameRequest = modal.dataset.id === String(request.id) && !modal.hidden;
    const scroll = sameRequest ? modal.querySelector(".d-body")?.scrollTop || 0 : 0;
    modal.innerHTML = html;
    modal.dataset.id = String(request.id);
    modal.hidden = false;
    detailShown = html;
    const body = modal.querySelector(".d-body");
    if (body && scroll) body.scrollTop = scroll;
    bindRequests(modal);
  }

  async function act(id, action) {
    if (action === "deny") {
      closeDetail();
      try {
        await api(`/api/assets/requests/${id}/deny`, "POST", {});
        toast("Declined. Nothing was sent to Roblox.");
      } catch (error) { toast(error.message, true); }
      await refresh(true);
      return;
    }
    if (action === "approve") {
      closeDetail();
      toast(`Approved - uploading as ${state.activeAccount?.label || "no account"}…`);
      try {
        const result = await api(`/api/assets/requests/${id}/approve`, "POST", {});
        toast(result.request.state === "completed" ? "Done." : `Failed: ${result.request.error}`, result.request.state !== "completed");
      } catch (error) { toast(error.message, true); }
      await refresh(true);
    }
  }

  // --------------------------------------------------------------- accounts

  const accountsSignature = () => JSON.stringify([loaded, state.accounts, state.keyUses, [...expanded]]);
  // True while the user has the cursor in one of the host's fields.
  const typingIn = (host) => {
    const active = document.activeElement;
    return Boolean(active && host.contains(active) && active.matches("input, textarea, select"));
  };

  function keyRowHtml(accountId, key) {
    const uses = state.keyUses || [];
    const account = esc(accountId);
    return `<div class="key" data-key-row="${esc(key.id)}" data-account="${account}">
      <div class="key-top">
        <input type="text" data-key="label" value="${esc(key.label)}" placeholder="Label" spellcheck="false">
        <div class="secret">
          <input type="password" data-key="value" autocomplete="off" spellcheck="false" placeholder="${key.present ? `Saved · ${key.length} characters` : "Paste the key"}"${key.present ? ' title="Type to replace the saved key"' : ""}>
          ${key.present ? `<button class="ghost icon eye" type="button" title="Show the key" data-reveal="/api/assets/accounts/${account}/keys/${esc(key.id)}/reveal">${EYE}</button>` : ""}
        </div>
        <button class="link danger" type="button" data-key-remove="${esc(key.id)}" data-account="${account}">Remove</button>
      </div>
      <div class="uses${key.uses.length ? "" : " none"}" title="A key with nothing ticked is used for everything">
        ${uses.map((use) => `<label class="use"><input type="checkbox" data-key-use="${esc(use.id)}" ${key.uses.includes(use.id) ? "checked" : ""}><span>${esc(use.label)}</span></label>`).join("")}
        <span class="all">Used for everything</span>
      </div>
    </div>`;
  }

  function accountEditHtml(account) {
    const id = esc(account.id);
    const checked = account.cookieCheckedAt
      ? `${account.cookieValid === false ? "Invalid · " : account.cookieValid ? "Valid · " : ""}checked ${ago(account.cookieCheckedAt)}`
      : "";
    return `<div class="acct-body">
      <div class="srow">
        <div class="txt"><div class="t">Label</div></div>
        <input type="text" class="acct-in" data-acc="label" data-id="${id}" value="${esc(account.label)}" spellcheck="false">
      </div>
      <div class="srow">
        <div class="txt">
          <div class="t">Roblox user ID</div>
          <div class="s">Auto-filled from cookie; required for user-owned places</div>
        </div>
        <input type="text" class="acct-in" data-acc="userId" data-id="${id}" value="${esc(account.userId || "")}" placeholder="User ID" spellcheck="false">
      </div>
      <div class="srow wrap">
        <div class="txt">
          <div class="t">Open Cloud keys</div>
          <div class="s">One key can cover all uploads, or scope keys to specific asset types</div>
        </div>
        <button class="link" type="button" data-key-add="${id}">Add key</button>
        <div class="keys">${(account.keys || []).map((entry) => keyRowHtml(account.id, entry)).join("") || '<div class="hint">No keys</div>'}</div>
      </div>
      <div class="srow">
        <div class="txt">
          <div class="t">.ROBLOSECURITY cookie</div>
          <div class="s${account.cookieValid === false ? " err" : ""}">${esc(checked || "Only needed for badge icons · grants full account access")}</div>
        </div>
        <div class="secret acct-in">
          <input type="password" data-acc="cookie" data-id="${id}" autocomplete="off" spellcheck="false" placeholder="${account.hasCookie ? `Saved · ${account.cookieLength} characters` : "Not set"}"${account.hasCookie ? ' title="Type to replace the saved cookie"' : ""}>
          ${account.hasCookie ? `<button class="ghost icon eye" type="button" title="Show the cookie" data-reveal="/api/assets/accounts/${id}/cookie/reveal">${EYE}</button>` : ""}
        </div>
        ${account.hasCookie ? `<button class="link" type="button" data-acc-verify="${id}">Check</button>` : ""}
      </div>
    </div>
    <div class="acct-foot">
      <button class="link danger" type="button" data-acc-delete="${id}">Delete</button>
      <button class="link primary" type="button" data-acc-save="${id}">Save</button>
    </div>`;
  }

  function accountCard(account) {
    const key = `a${account.id}`;
    const open = expanded.has(key);
    const id = esc(account.id);
    const who = [account.identity ? `@${account.identity.name}` : "", account.userId ? String(account.userId) : ""].filter(Boolean).join(" · ") || "No user ID";
    const tags = [
      account.isActive ? tag("good", "Active") : "",
      account.hasApiKey ? tag("dim", "Key") : tag("warn", "No key"),
      account.hasCookie ? (account.cookieValid === false ? tag("bad", "Cookie", "The cookie no longer works") : tag("dim", "Cookie")) : "",
    ].join("");
    return `<div class="panel-box acct${account.isActive ? " is-active" : ""}${open ? " open" : ""}">
      <div class="g-head" data-toggle="${esc(key)}" role="button" tabindex="0" aria-expanded="${open}">
        <img class="avatar" src="${esc(account.avatar || BLANK_AVATAR)}" alt="">
        <span class="t">${esc(account.label)}</span>
        <span class="l">${esc(who)}</span>
        ${tags}
        <div class="acts">
          ${account.isActive ? "" : `<button class="link" type="button" data-activate="${id}">Use</button>`}
          <button class="link" type="button" data-toggle-btn="${esc(key)}">${open ? "Close" : "Edit"}</button>
        </div>
      </div>
      ${open ? accountEditHtml(account) : ""}
    </div>`;
  }

  function drawAccounts() {
    const host = accountsHost;
    if (!host) return;
    accountsSig = accountsSignature();
    formDirty = false;
    if (!loaded) { host.innerHTML = '<div class="empty">Loading…</div>'; return; }
    const standalone = host.closest("#settings-page") == null;
    host.innerHTML = `<div class="acct-list">
      ${standalone ? '<div class="acct-top"><button class="white" type="button" data-acc-add>Add account</button></div>' : ""}
      ${state.accounts.length ? state.accounts.map(accountCard).join("") : '<div class="empty">No accounts configured. Click Add account to set up a Roblox uploader.</div>'}
    </div>`;
    bindAccounts(host);
  }

  // Redraws after a change from elsewhere (the poll, the switch menu), but
  // never under the user's cursor or over unsaved edits.
  function syncAccounts() {
    const host = accountsHost;
    if (!host?.isConnected) return;
    if (accountsSignature() === accountsSig) return;
    if (formDirty || typingIn(host)) return;
    drawAccounts();
  }

  function applyAccounts(result) {
    state.accounts = result.accounts;
    state.activeAccount = result.active;
    if (result.keyUses) state.keyUses = result.keyUses;
    lastSignature = "";
    render();
  }

  function bindAccounts(host) {
    const on = (selector, handler) => host.querySelectorAll(selector).forEach((node) => {
      node.onclick = (event) => { event.stopPropagation(); handler(node, event); };
    });
    const toggle = (key) => {
      if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
      drawAccounts();
    };
    on("[data-acc-add]", () => addAccount());
    host.querySelectorAll("[data-toggle]").forEach((head) => {
      head.onclick = (event) => {
        if (event.target.closest("button, input, textarea, select, a")) return;
        toggle(head.dataset.toggle);
      };
      head.onkeydown = (event) => {
        if (event.target === head && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); toggle(head.dataset.toggle); }
      };
    });
    on("[data-toggle-btn]", (button) => toggle(button.dataset.toggleBtn));
    host.querySelectorAll("[data-acc], [data-key-row] input").forEach((input) => {
      input.oninput = () => { formDirty = true; };
    });
    host.querySelectorAll("[data-key-use]").forEach((box) => {
      box.onchange = () => {
        formDirty = true;
        const uses = box.closest(".uses");
        uses?.classList.toggle("none", !uses.querySelector("[data-key-use]:checked"));
      };
    });
    // The eye shows the stored secret in its own field; a second click hides
    // it again and leaves the field blank, so saving keeps what is stored.
    on("[data-reveal]", async (button) => {
      const input = button.parentElement.querySelector("input");
      if (button.dataset.shown === "1") {
        input.type = "password";
        input.value = "";
        input.readOnly = false;
        button.dataset.shown = "";
        button.innerHTML = EYE;
        button.title = button.title.replace("Hide", "Show");
        return;
      }
      try {
        const { value } = await api(button.dataset.reveal);
        input.type = "text";
        input.value = value;
        input.readOnly = true;
        button.dataset.shown = "1";
        button.innerHTML = EYE_OFF;
        button.title = button.title.replace("Show", "Hide");
        formDirty = true;
      } catch (error) { toast(error.message, true); }
    });
    on("[data-activate]", async (button) => {
      if (await activate(button.dataset.activate)) drawAccounts();
    });
    on("[data-key-add]", async (button) => {
      try {
        await api("/api/assets/accounts", "POST", { id: button.dataset.keyAdd, key: { label: "", uses: [] } });
        await loadAccounts();
      } catch (error) { toast(error.message, true); }
    });
    on("[data-key-remove]", async (button) => {
      try {
        await api("/api/assets/accounts", "POST", { id: button.dataset.account, key: { id: button.dataset.keyRemove, remove: true } });
        await loadAccounts();
        toast("Key removed");
      } catch (error) { toast(error.message, true); }
    });
    on("[data-acc-save]", (button) => saveAccount(button.dataset.accSave));
    on("[data-acc-verify]", async (button) => {
      try {
        const result = await api(`/api/assets/accounts/${button.dataset.accVerify}/verify`, "POST", {});
        toast(result.ok ? `Cookie is live: ${result.identity.displayName} (@${result.identity.name})` : "That cookie no longer authenticates", !result.ok);
        await loadAccounts();
      } catch (error) { toast(error.message, true); }
    });
    on("[data-acc-delete]", async (button) => {
      if (!confirm("Delete this account from the gateway? Its keys and cookie are forgotten. Nothing on Roblox changes.")) return;
      try {
        await api(`/api/assets/accounts/${button.dataset.accDelete}`, "DELETE");
        await loadAccounts();
        toast("Account deleted");
      } catch (error) { toast(error.message, true); }
    });
  }

  // Makes an account the one that signs uploads; true when it worked.
  async function activate(id) {
    try {
      const result = await api(`/api/assets/accounts/${id}/activate`, "POST", {});
      applyAccounts(result);
      toast(`Now uploading as ${result.active.label}`);
      return true;
    } catch (error) {
      toast(error.message, true);
      return false;
    }
  }

  async function addAccount() {
    try {
      const result = await api("/api/assets/accounts", "POST", { label: "New account" });
      expanded.add(`a${result.account.id}`);
      applyAccounts(result);
      drawAccounts();
    } catch (error) { toast(error.message, true); }
  }

  async function saveAccount(id) {
    const root = accountsHost || document;
    const payload = { id };
    for (const input of root.querySelectorAll(`[data-acc][data-id="${CSS.escape(id)}"]`)) {
      if (input.readOnly) continue;
      if (input.type === "password" && input.value === "") continue;
      payload[input.dataset.acc] = input.value;
    }
    try {
      for (const row of root.querySelectorAll(`[data-key-row][data-account="${CSS.escape(id)}"]`)) {
        const valueInput = row.querySelector('[data-key="value"]');
        // A revealed value is read-only and must not be re-submitted as an edit.
        const value = valueInput.readOnly ? "" : valueInput.value;
        await api("/api/assets/accounts", "POST", {
          id,
          key: {
            id: row.dataset.keyRow,
            label: row.querySelector('[data-key="label"]').value,
            uses: [...row.querySelectorAll("[data-key-use]")].filter((box) => box.checked).map((box) => box.dataset.keyUse),
            ...(value ? { value } : {}),
          },
        });
      }
      const result = await api("/api/assets/accounts", "POST", payload);
      applyAccounts(result);
      drawAccounts();
      toast(result.account.identity ? `Saved - cookie belongs to @${result.account.identity.name}` : "Account saved");
    } catch (error) { toast(error.message, true); }
  }

  async function loadAccounts() {
    try {
      applyAccounts(await api("/api/assets/accounts"));
      drawAccounts();
    } catch {}
  }

  // Renders the accounts into `container` (the Settings page's Accounts card)
  // and keeps them fresh there. Handing over the same container again keeps
  // unsaved edits in it.
  function renderAccounts(container) {
    if (!container) return;
    if (container === accountsHost && formDirty && container.querySelector(".acct-list")) return;
    accountsHost = container;
    drawAccounts();
  }

  // --------------------------------------------------------------- settings

  function drawSettings() {
    const host = settingsHost;
    if (!host) return;
    settingsDrawn = loaded;
    settingsDirty = false;
    if (!loaded) { host.innerHTML = '<div class="empty">Loading…</div>'; return; }
    const config = state.config || {};
    const review = config.review || {};
    const auto = config.autoDecide || {};
    const row = (key, label, control, { sub = false, desc = "", title = "" } = {}) => `<div class="srow${sub ? " sub" : ""}" data-row="${key}">
        <div class="txt"><div class="t"${title ? ` title="${esc(title)}"` : ""}>${label}</div>${desc ? `<div class="s">${esc(desc)}</div>` : ""}</div>${control}
      </div>`;
    const toggle = (key, on) => `<label class="switch"><input type="checkbox" data-set="${key}" ${on ? "checked" : ""}><span class="track"></span></label>`;
    const number = (key, value, unit, min, max) => `<div class="ctl"><input type="number" data-set="${key}" min="${min}" max="${max}" value="${esc(value)}"><span class="unit">${unit}</span></div>`;
    const text = (key, value, placeholder) => `<div class="ctl"><input type="text" data-set="${key}" value="${esc(value || "")}" placeholder="${esc(placeholder)}" spellcheck="false" autocomplete="off"></div>`;
    const select = (key, value, options) => `<div class="ctl"><select data-set="${key}">${options.map((option) => `<option value="${esc(option)}" ${option === value ? "selected" : ""}>${esc(option)}</option>`).join("")}</select></div>`;
    const group = (title, rows) => `<div class="as-group"><h3 class="sec">${title}</h3><div class="as-box">${rows.join("")}</div></div>`;

    host.innerHTML = `<div class="asset-settings">
      ${config.forcedLock ? banner("danger", "Locked by the --lock-uploads launch flag") : ""}
      ${review.enabled && config.reviewerFound === false ? banner("warn", `Screening is on, but ${esc(review.command)} is not on PATH`) : ""}
      ${group("Uploads", [
        row("locked", "Lock all uploads", toggle("locked", config.uploadsLocked), { desc: "Queue and screen requests, but block sending anything to Roblox" }),
        row("bleed", "Fix transparent PNG fringes", toggle("bleed", config.bleedImages !== false), { desc: "Bleed alpha edges so transparent icons don't show dark halos when scaled" }),
      ])}
      ${group("AI screening", [
        row("review", "Screen images before upload", toggle("review", review.enabled), { desc: "Checks images against Roblox Community Standards using Codex" }),
        row("review-model", "Model", text("review-model", review.model, "gpt-5.6-luna"), { sub: true, desc: review.fallbackModel ? `Falls back to ${review.fallbackModel} if out of usage` : "" }),
        row("review-effort", "Reasoning effort", select("review-effort", review.effort, review.efforts || ["minimal", "low", "medium", "high", "xhigh", "max"]), { sub: true }),
        row("review-timeout", "Time limit", number("review-timeout", Math.round((review.timeoutMs || 240000) / 1000), "seconds", 30, 1800), { sub: true }),
        row("auto-clear", "Auto-approve clear images", toggle("auto-clear", auto.approveClear), { sub: true, desc: "Upload automatically when screening finds no issues" }),
        row("auto-violation", "Auto-decline flagged images", toggle("auto-violation", auto.denyViolations), { sub: true, desc: "Skip flagged items; other items in the batch continue" }),
      ])}
      ${group("Non-image uploads", [
        row("auto-no-images", "Auto-approve non-image uploads", toggle("auto-no-images", auto.approveWithoutImages !== false), { desc: "Audio, video, models, meshes, and items without icons" }),
        row("auto-unreviewable", "Still auto-approve models & meshes", toggle("auto-unreviewable", auto.approveUnreviewable !== false), { sub: true, desc: "Audio and video wait for your approval; non-media items upload immediately" }),
      ])}
      ${group("Timeouts", [
        row("wait", "Agent wait time", number("wait", Math.round((config.approvalWaitMs || 110000) / 1000), "seconds", 10, 600), { desc: "How long a tool call waits before switching to polling" }),
        row("ttl", "Request expiration", number("ttl", config.requestTtlHours || 24, "hours", 1, 168), { desc: "Expire unanswered requests after this many hours" }),
      ])}
      ${group("Notifications", [
        row("sound", "Notification sound", toggle("sound", config.notify?.sound !== false), { desc: "Play a chime when an upload needs approval" }),
        row("front", "Bring window to front", toggle("front", config.notify?.bringToFront), { desc: "Focus RAG automatically when an approval arrives" }),
      ])}
      <div class="as-foot" data-set-foot>
        <span class="as-status" data-set-status>All changes saved</span>
        <button class="link dim" type="button" data-set-discard hidden>Discard</button>
        <button class="white" type="button" data-set-save disabled>Save changes</button>
      </div>
    </div>`;

    const field = (key) => host.querySelector(`[data-set="${key}"]`);
    const foot = host.querySelector("[data-set-foot]");
    const statusEl = host.querySelector("[data-set-status]");
    const discardBtn = host.querySelector("[data-set-discard]");
    const saveBtn = host.querySelector("[data-set-save]");
    const syncDirty = () => {
      foot.classList.toggle("dirty", settingsDirty);
      statusEl.textContent = settingsDirty ? "You have unsaved changes" : "All changes saved";
      discardBtn.hidden = !settingsDirty;
      saveBtn.disabled = !settingsDirty;
    };
    const syncVisibility = () => {
      const on = field("review").checked;
      for (const key of ["review-model", "review-effort", "review-timeout", "auto-clear", "auto-violation"]) {
        const r = host.querySelector(`[data-row="${key}"]`);
        if (r) r.hidden = !on;
      }
      const unrevRow = host.querySelector('[data-row="auto-unreviewable"]');
      if (unrevRow) unrevRow.hidden = field("auto-no-images").checked;
    };
    field("review").addEventListener("change", syncVisibility);
    field("auto-no-images").addEventListener("change", syncVisibility);
    syncVisibility();
    syncDirty();
    if (config.forcedLock) field("locked").disabled = true;
    host.querySelectorAll("[data-set]").forEach((input) => {
      input.addEventListener("input", () => { settingsDirty = true; syncDirty(); });
      input.addEventListener("change", () => { settingsDirty = true; syncDirty(); });
    });
    discardBtn.onclick = () => drawSettings();

    saveBtn.onclick = async () => {
      try {
        await api("/api/assets/config", "POST", {
          approvalWaitMs: Number(field("wait").value) * 1000,
          requestTtlHours: Number(field("ttl").value),
          uploadsLocked: field("locked").checked,
          bleedImages: field("bleed").checked,
          notify: { sound: field("sound").checked, bringToFront: field("front").checked },
          review: { enabled: field("review").checked, model: field("review-model").value.trim(), effort: field("review-effort").value, timeoutMs: Number(field("review-timeout").value) * 1000 },
          autoDecide: { approveClear: field("auto-clear").checked, denyViolations: field("auto-violation").checked, approveWithoutImages: field("auto-no-images").checked, approveUnreviewable: field("auto-unreviewable").checked },
        });
        toast("Upload settings saved");
        await refresh(true);
        drawSettings();
      } catch (error) { toast(error.message, true); }
    };
  }

  // Renders the upload, screening, waiting and alert settings into
  // `container`, with their own Save button. Handing over the same container
  // again keeps unsaved changes in it.
  function renderSettings(container) {
    if (!container) return;
    if (container === settingsHost && settingsDirty && container.querySelector(".asset-settings")) return;
    settingsHost = container;
    drawSettings();
  }

  // ------------------------------------------------- page head and menu

  function renderHeader() {
    const active = state.activeAccount;
    setText("account-name", active ? active.label : "No account");
    const avatar = $("account-avatar");
    const src = active?.avatar || BLANK_AVATAR;
    if (avatar && avatar.getAttribute("src") !== src) avatar.src = src;
    const switcher = $("account-switch");
    if (switcher) switcher.className = `account-switch${active ? "" : " none"}`;
    const lockbar = $("assets-lockbar");
    if (lockbar) {
      const locked = Boolean(state.config?.uploadsLocked);
      lockbar.hidden = !locked;
      if (locked && !lockbar.dataset.built) {
        lockbar.dataset.built = "1";
        lockbar.innerHTML = `<span>Uploads are locked — requests are still queued and screened, but nothing will be sent to Roblox.</span><button class="small" type="button">Upload rules</button>`;
        lockbar.querySelector("button").onclick = () => openSettings("uploads");
      }
    }
    const count = $("assets-count-requests");
    if (count) {
      count.textContent = state.pending.length;
      count.className = `count${state.pending.length ? " hot" : ""}`;
    }
    setText("assets-count-history", state.history.length);
    setText("assets-count-accounts", state.accounts.length);
    if (lastPending !== state.pending.length) {
      lastPending = state.pending.length;
      window.dispatchEvent(new CustomEvent("assets-pending", { detail: state.pending.length }));
    }
  }

  // Accounts and upload settings live on the Settings page; without one,
  // they render here instead.
  function openSettings(section) {
    if (typeof window.Settings?.open === "function") { window.Settings.open(section); return; }
    setSub(section === "accounts" ? "accounts" : "settings");
  }

  function renderMenu(menu) {
    menu.innerHTML = `<div class="m-title">Upload as</div>
      ${state.accounts.map((account) => `<div class="item" data-switch="${esc(account.id)}">
        <img class="avatar sm" src="${esc(account.avatar || BLANK_AVATAR)}" alt="">
        <div><div class="n">${esc(account.label)}</div><div class="s">${esc(account.identity ? `@${account.identity.name}` : account.userId ? `User ${account.userId}` : "No user ID")}</div></div>
        ${account.isActive ? TICK : ""}
      </div>`).join("") || '<div class="item"><div class="s">No accounts</div></div>'}
      <hr>
      <div class="item" data-manage><div class="n">Manage accounts</div></div>`;
    menu.querySelectorAll("[data-switch]").forEach((item) => {
      item.onclick = async () => {
        menu.hidden = true;
        if (await activate(item.dataset.switch)) syncAccounts();
      };
    });
    menu.querySelector("[data-manage]").onclick = () => { menu.hidden = true; openSettings("accounts"); };
  }

  // ------------------------------------------------------------- the page

  function render() {
    renderHeader();
    if (!visible) return;
    document.querySelectorAll("#assets-tabs .tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.sub === sub));
    const activeList = sub === "history" ? filteredHistory() : state.pending;
    const sort = $("assets-sort");
    if (sort) sort.hidden = !((sub === "requests" || sub === "history") && activeList.length > 0);
    const bar = $("assets-history-bar");
    if (bar) {
      bar.hidden = !(sub === "history" && state.history.length > 0);
      if (!bar.hidden) {
        const counts = { all: state.history.length, uploaded: 0, declined: 0, failed: 0 };
        for (const r of state.history) { const b = historyBucket(r); if (b in counts) counts[b]++; }
        const labels = { all: `All (${counts.all})`, uploaded: `Uploaded (${counts.uploaded})`, declined: `Declined (${counts.declined})`, failed: `Failed (${counts.failed})` };
        bar.querySelectorAll("button[data-afilter]").forEach((btn) => {
          btn.classList.toggle("on", btn.dataset.afilter === historyFilter);
          if (labels[btn.dataset.afilter]) btn.textContent = labels[btn.dataset.afilter];
        });
      }
    }
    const content = $("assets-content");
    if (content) {
      if (sub === "history") renderList(content, activeList, false);
      else if (sub === "accounts") { if (accountsHost !== content) renderAccounts(content); }
      else if (sub === "settings") { if (settingsHost !== content) renderSettings(content); }
      else renderList(content, state.pending, true);
    }
    renderDetail();
  }

  let lastRefreshAt = 0;
  async function refresh(force = false) {
    lastRefreshAt = Date.now();
    let data;
    try { data = await api("/api/assets/state"); }
    catch { return; }
    const signature = JSON.stringify([
      data.pending.map((request) => [request.id, request.state, request.progress, request.review?.state, request.review?.verdict]),
      data.history.map((request) => [request.id, request.state, request.review?.state, request.review?.verdict]),
      data.activeAccount?.id, data.accounts.length, data.config?.uploadsLocked, sub, sortBy, visible,
    ]);
    const before = detailId && findRequest(detailId)?.review?.state;
    state = { ...state, ...data };
    loaded = true;
    if (detailId && before !== findRequest(detailId)?.review?.state) renderDetail();
    if (force || signature !== lastSignature) {
      lastSignature = signature;
      render();
    } else {
      renderHeader();
    }
    syncAccounts();
    if (settingsHost?.isConnected && !settingsDrawn) drawSettings();
  }

  function setSub(next) {
    sub = next || "requests";
    // Whatever the content showed is replaced, so it no longer hosts these.
    const content = $("assets-content");
    if (content && accountsHost === content) accountsHost = null;
    if (content && settingsHost === content) settingsHost = null;
    lastSignature = "";
    render();
  }

  function init() {
    document.querySelectorAll("#assets-tabs .tab").forEach((tab) => {
      tab.onclick = () => {
        const next = tab.dataset.sub;
        if (next === "accounts" || next === "settings") openSettings(next);
        else setSub(next);
      };
    });
    const sort = $("assets-sort");
    if (sort) sort.onchange = () => { sortBy = sort.value; lastSignature = ""; render(); };
    const statusFilter = $("assets-status-filter");
    if (statusFilter) {
      statusFilter.onclick = (event) => {
        const btn = event.target.closest("button[data-afilter]");
        if (!btn) return;
        historyFilter = btn.dataset.afilter;
        lastSignature = "";
        render();
      };
    }
    const search = $("assets-search");
    if (search) {
      search.addEventListener("input", () => {
        historyQuery = search.value;
        lastSignature = "";
        render();
      });
    }
    const switcher = $("account-switch");
    if (switcher) {
      const toggleMenu = (event) => {
        event.stopPropagation();
        const menu = $("account-menu");
        if (!menu) return;
        if (menu.hidden) {
          renderMenu(menu);
          const box = switcher.getBoundingClientRect();
          menu.style.top = `${Math.round(box.bottom + 8)}px`;
          menu.style.right = `${Math.round(window.innerWidth - box.right)}px`;
          menu.hidden = false;
        } else menu.hidden = true;
      };
      switcher.onclick = toggleMenu;
      switcher.onkeydown = (event) => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggleMenu(event); }
      };
    }
    document.addEventListener("click", (event) => {
      const menu = $("account-menu");
      if (menu && !event.target.closest("#account-menu, #account-switch")) menu.hidden = true;
    });
    const modal = $("assets-detail");
    if (modal) modal.onclick = (event) => { if (event.target === modal) closeDetail(); };
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (detailId) closeDetail();
      const menu = $("account-menu");
      if (menu) menu.hidden = true;
    });
    refresh(true);
    // The state is large (every request's review), so: every 1.5 s while the
    // Assets page is showing, every 15 s behind another page (the dashboard
    // asks at once when its status shows the pending count change), and not
    // at all while the window is minimized or covered.
    setInterval(() => {
      if (document.hidden || (!visible && Date.now() - lastRefreshAt < 15_000)) return;
      void refresh();
    }, 1500);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh(); });
  }

  return {
    init,
    setVisible(next) { const was = visible; visible = next; if (next) { lastSignature = ""; render(); if (!was) void refresh(); } },
    pendingCount: () => state.pending.length,
    refresh: () => refresh(true),
    renderAccounts,
    renderSettings,
    addAccount,
  };
})();
