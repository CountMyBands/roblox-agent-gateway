// The Assets tab: pending approval requests, their history, the Roblox
// accounts that sign uploads, and the screening settings. Talks to /api/assets/*.
window.Assets = (() => {
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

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
  let sub = "requests";
  let sortBy = "newest";
  let visible = false;
  let detailId = null;
  let formDirty = false;
  let lastSignature = "";
  let lastPending = -1;
  const expanded = new Set();

  const toast = (message, bad = false) => window.toast?.(message, bad);

  const ago = (iso) => {
    const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (seconds < 60) return `${Math.floor(seconds)}s ago`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
    return new Date(iso).toLocaleDateString();
  };

  const BLANK_AVATAR = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='16' fill='%232c2c2a'/%3E%3Ccircle cx='16' cy='13' r='5' fill='%23898781'/%3E%3Cpath d='M6 30c0-5.5 4.5-9 10-9s10 3.5 10 9z' fill='%23898781'/%3E%3C/svg%3E";
  const CHEVRON = '<svg class="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="m9 6 6 6-6 6"/></svg>';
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

  // The asset's own name is the title: the names in a batch, or the legacy
  // "Create thing: Name" title with its prefix dropped.
  const displayTitle = (request) => {
    const names = (request.batch || []).map((row) => row.name).filter(Boolean);
    if (names.length) return names.join(", ");
    const title = String(request.title || "");
    return title.includes(": ") ? title.slice(title.indexOf(": ") + 2) : title;
  };
  const gameName = (request) => {
    const name = request.project?.game?.name;
    return name && !/^\[.*\]$/.test(name) ? name : request.project?.name || "";
  };
  // One asset's kind, singular, as it reads on a row: the batch type on new
  // requests, or the legacy per-request type as it was.
  const TYPE_WORDS = { Images: "Image", Audios: "Audio", Videos: "Video", Models: "Model", Meshes: "Mesh", Animations: "Animation", Gamepasses: "Gamepass", Products: "Developer Product", Badges: "Badge", "Badge edits": "Badge Edit", "Product edits": "Developer Product Edit", "Gamepass edits": "Gamepass Edit", "Developer product": "Developer Product" };
  const typeWord = (request) => TYPE_WORDS[request.type] || request.type || "";
  // The same label - value lines the Studio rows use.
  function factLines(request) {
    const pair = (label, value) => `<div><span class="k">${esc(label)}</span> - <span class="v">${esc(value)}</span></div>`;
    return pair("Type", typeWord(request)) + pair("Game", gameName(request) || "unknown");
  }
  const metaLine = (request) => [typeWord(request), gameName(request)].filter(Boolean).join(" · ");
  const fieldValue = (request, label) => (request.fields || []).find((field) => field.label === label)?.value;
  const findRequest = (id) => state.pending.find((item) => item.id === id) || state.history.find((item) => item.id === id);

  // ------------------------------------------------------------ the card

  // The small square on a row: one image, a 2x2 of a batch, a player glyph,
  // or the game's icon when there is nothing to show.
  function thumbHtml(request) {
    const preview = request.preview;
    if (preview?.kind === "gallery") {
      const urls = (preview.urls || []).slice(0, 4);
      return `<div class="thumb grid" style="--n:${urls.length > 1 ? 2 : 1}">${urls.map((url) => `<img src="${esc(url)}" alt="">`).join("")}</div>`;
    }
    if (preview?.kind === "image") return `<div class="thumb"><img src="${esc(preview.url)}" alt=""></div>`;
    if (preview?.kind === "audio") return `<div class="thumb glyph">${MEDIA_ICONS.audio}</div>`;
    if (preview?.kind === "video") return `<div class="thumb glyph">${MEDIA_ICONS.video}</div>`;
    const icon = request.project?.game?.icon;
    return `<div class="thumb glyph">${icon ? `<img src="${esc(icon)}" alt="">` : MEDIA_ICONS.file}</div>`;
  }

  // The media at full size, in the opened record.
  function mediaHtml(request) {
    const preview = request.preview;
    if (preview?.kind === "gallery") {
      const urls = preview.urls || [];
      return `<div class="media gallery" style="--cols:${Math.min(6, Math.max(2, Math.ceil(Math.sqrt(urls.length))))}">${urls.map((url) => `<img src="${esc(url)}" alt="">`).join("")}</div>`;
    }
    if (preview?.kind === "image") return `<div class="media"><img src="${esc(preview.url)}" alt=""></div>`;
    if (preview?.kind === "video") return `<div class="media"><video controls preload="metadata" src="${esc(preview.url)}"></video></div>`;
    if (preview?.kind === "audio") return `<div class="media audio"><audio controls preload="metadata" src="${esc(preview.url)}"></audio></div>`;
    return "";
  }

  const MEDIA_ICONS = {
    audio: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
    video: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m22 8-6 4 6 4V8Z"/><rect width="14" height="12" x="2" y="6" rx="2" ry="2"/></svg>',
    file: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/></svg>',
  };

  const REVIEW_WORDS = { clear: "Uploaded", caution: "Worth a look", violation: "Not Uploaded" };

  function reviewPill(request) {
    const review = request.review;
    if (!review) return "";
    if (review.state === "running") return `<span class="chip">${SPIN}Screening the artwork…</span>`;
    if (review.state === "error") return `<span class="chip" title="${esc(screeningProblem(review.error))}">Screening skipped</span>`;
    const count = review.concerns?.length || 0;
    return `<span class="chip verdict-${esc(review.verdict)}" title="${esc(review.summary)}">${esc(REVIEW_WORDS[review.verdict] || review.verdict)}${count ? ` · ${count}` : ""}</span>`;
  }

  function reviewStampHtml(request) {
    const review = request.review;
    if (!review || review.state !== "done" || !review.verdict) return "";
    return `<div class="rv-stamp">
      <span class="vd ${esc(review.verdict)}">${esc(review.verdict)}</span>
      <span class="by">${esc(review.model)} · ${esc(review.effort)} · saw ${review.sawImages || 0} image(s)${review.calls > 1 ? ` in ${review.calls} calls` : ""}</span>
      ${review.fellBackFrom ? `<span class="by fb" title="${esc(review.fallbackReason || "")}">${esc(review.fellBackFrom)} was out of usage</span>` : ""}
    </div>`;
  }

  function reviewBoxHtml(request) {
    const review = request.review;
    if (!review) return "";
    if (review.state === "running") return `<div class="rv-text">Screening the artwork against the Roblox Community Standards…</div>`;
    if (review.state === "error") return `<div class="section-label screening">Screening - <span class="vd">skipped</span></div><div class="rv-text" title="${esc(review.error)}">${esc(screeningProblem(review.error))} Judge the artwork yourself.</div>`;
    const stamp = review.verdict ? ` - <span class="vd ${esc(review.verdict)}">${esc(review.verdict)}</span> <span class="by" title="${esc([review.fellBackFrom ? `${review.fellBackFrom} was out of usage` : "", `saw ${review.sawImages || 0} image(s)`].filter(Boolean).join(" · "))}">(${esc(review.model)}[${esc(review.effort)}])</span>` : "";
    return `${review.mediaComplete === false ? '<div class="rv-text">Some files could not be screened (only images are). Inspect everything before approving.</div>' : ""}
      <div class="section-label screening">Screening${stamp}</div>${review.summary ? `<div class="rv-text">${esc(review.summary)}</div>` : ""}
      ${(review.concerns || []).map((concern) => `<div class="rv-concern">
        <div class="rv-label"><span class="vd ${esc(concern.severity)}">${esc(concern.severity)}</span>-<span class="area">${esc(concern.area)}</span>${concern.image ? `<span class="img">${esc(concern.image)}</span>` : ""}</div>
        <div class="rv-text">${esc(concern.detail)}</div>
      </div>`).join("")}`;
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

  const SCREENED_OUT = "screening: ";
  const screenedItems = (request) => (request.result?.items || []).filter((item) => item && item.ok === false && String(item.error || "").startsWith(SCREENED_OUT));

  const scanCleared = (request) => !request.review || (request.review.state === "done" && request.review.verdict === "clear");

  const STATE_WORDS = { completed: "Done", denied: "Denied", failed: "Failed", expired: "Expired" };

  // What actually happened, for a decided request: the chip is the outcome,
  // not the screening's opinion.
  function outcomeChip(request) {
    if (request.state === "completed") return screenedItems(request).length ? '<span class="chip verdict-caution">Partly Uploaded</span>' : '<span class="chip verdict-clear">Uploaded</span>';
    if (request.state === "failed") return `<span class="chip bad" title="${esc(request.error || "")}">Upload Failed</span>`;
    if (request.state === "denied") return `<span class="chip bad" title="${esc(request.denyReason || "")}">Not Uploaded</span>`;
    if (request.state === "expired") return '<span class="chip">Expired</span>';
    return "";
  }

  function rowHtml(request, isPending) {
    const danger = (request.banners || []).find((banner) => banner.level === "danger");
    const quick = isPending && !state.config?.uploadsLocked && scanCleared(request) && !request.blocked;
    const facts = [];
    const side = isPending
      ? (quick
        ? `<button class="small approve" data-action="approve" data-id="${request.id}">Approve</button><button class="small danger" data-action="deny" data-id="${request.id}">Deny</button>`
        : request.review?.state === "running" ? "" : `<button class="small primary" data-open-btn="${request.id}">Review</button>`)
      : "";
    return `<div class="req" data-open="${request.id}">
      ${thumbHtml(request)}
      <div class="main">
        <div class="t">${esc(displayTitle(request))}</div>
        <div class="rfacts">${factLines(request)}</div>
        <div class="chips">
          ${isPending ? reviewPill(request) : outcomeChip(request)}
          ${danger ? `<span class="chip bad" title="${esc(danger.text)}">${esc(danger.text.length > 60 ? `${danger.text.slice(0, 58)}…` : danger.text)}</span>` : ""}
          ${request.progress ? `<span class="chip warn">${esc(request.progress)}</span>` : ""}
        </div>
      </div>
      <div class="side">
        <div class="when">${esc(ago(request.createdAt))}</div>
        ${side ? `<div class="acts">${side}</div>` : ""}
      </div>
    </div>`;
  }

  // ---------------------------------------------------- the opened record

  const resultFor = (request, index) => request.result?.items?.[index] || null;
  const resultCell = (request, index) => {
    const entry = resultFor(request, index);
    if (!entry) return "<td></td>";
    return entry.ok
      ? `<td class="ok">${esc(entry.reference || entry.id || "done")}${entry.icon && entry.icon.ok === false ? `<span class="sub">icon failed: ${esc(entry.icon.error)}</span>` : ""}</td>`
      : `<td class="bad">${esc(entry.error || "failed")}</td>`;
  };
  const showResults = (request) => Boolean(request.result?.items?.length);

  function mediaCell(row) {
    if (row.kind === "image") return `<img src="${esc(row.url)}" alt="">`;
    if (row.kind === "audio") return `<audio controls preload="metadata" src="${esc(row.url)}"></audio>`;
    if (row.kind === "video") return `<video controls preload="metadata" src="${esc(row.url)}"></video>`;
    return `<span class="sub">${esc(row.fileName)}</span>`;
  }

  function batchHtml(request) {
    const rows = request.batch || [];
    if (!rows.length) return "";
    const results = showResults(request);
    const head = (cells) => `<tr>${cells.map((cell) => `<th>${cell}</th>`).join("")}${results ? "<th>Result</th>" : ""}</tr>`;
    const rewrite = (row) => (row.rewrite ? `<span class="diff">${esc(row.rewrite.file.split(/[\\/]/).pop())}:${row.rewrite.line}<br><span class="b">${esc(row.rewrite.before)}</span><br><span class="a">${esc(row.rewrite.after)}</span></span>` : "");

    if (request.batchKind === "media") {
      return `<table class="batch">${head(["", "Uploads as", "File", "Description"])}
        ${rows.map((row, index) => `<tr>
          <td>${mediaCell(row)}</td>
          <td><b>${esc(row.name)}</b>${row.asset && row.asset !== row.fileName && /^game\./.test(row.asset) ? `<span class="sub">${esc(row.asset)}</span>` : ""}</td>
          <td>${esc(row.fileName)}<span class="sub">${esc([row.dimensions, row.duration, row.bytesLabel].filter(Boolean).join(" · "))}</span></td>
          <td><span class="sub" style="white-space:pre-wrap">${esc(row.description || "")}</span></td>
          ${results ? resultCell(request, index) : ""}
        </tr>`).join("")}</table>`;
    }
    if (request.batchKind === "monetization") {
      return `<table class="batch">${head(["Icon", "Roblox name", "Price", "Definition"])}
        ${rows.map((row, index) => `<tr>
          <td>${row.url ? `<img src="${esc(row.url)}" alt="">` : '<span class="sub">no icon</span>'}</td>
          <td><b>${esc(row.name)}</b>${row.duplicate ? '<span class="sub" style="color:#ffb3b2">name already exists in this universe</span>' : ""}${row.option !== "Default" ? `<span class="sub">option ${esc(row.option)}</span>` : ""}</td>
          <td>${esc(row.priceLabel)}<span class="sub">you receive ${esc(row.net)}</span></td>
          <td>${rewrite(row)}</td>
          ${results ? resultCell(request, index) : ""}
        </tr>`).join("")}</table>`;
    }
    if (request.batchKind === "badges") {
      return `<table class="batch">${head(["Icon", "Badge", "Definition"])}
        ${rows.map((row, index) => `<tr>
          <td>${row.url ? `<img src="${esc(row.url)}" alt="">` : '<span class="sub">no icon</span>'}</td>
          <td><b>${esc(row.name)}</b><span class="sub" style="white-space:pre-wrap">${esc(row.description || "")}</span></td>
          <td>${rewrite(row)}</td>
          ${results ? resultCell(request, index) : ""}
        </tr>`).join("")}</table>`;
    }
    if (request.batchKind === "badge-edits") {
      const diff = (before, after) => (after == null ? `<span class="sub">unchanged</span>` : `<span class="diff"><span class="b">${esc(before || "(empty)")}</span><br><span class="a">${esc(after)}</span></span>`);
      return `<table class="batch">${head(["Badge", "Name", "Description"])}
        ${rows.map((row, index) => `<tr>
          <td><b>${esc(row.name)}</b><span class="sub">${esc(row.badgeId)}</span></td>
          <td>${diff(row.nameBefore, row.nameAfter)}</td>
          <td>${diff(row.descriptionBefore, row.descriptionAfter)}</td>
          ${results ? resultCell(request, index) : ""}
        </tr>`).join("")}</table>`;
    }
    if (request.batchKind === "monetization-edits") {
      const diff = (before, after) => (after == null ? `<span class="sub">unchanged</span>` : `<span class="diff"><span class="b">${esc(before || "(empty)")}</span><br><span class="a">${esc(after)}</span></span>`);
      const noun = request.type === "Gamepass edits" ? "Gamepass" : "Product";
      return `<table class="batch">${head(["Icon", noun, "Name", "Price", "Sale", "Description"])}
        ${rows.map((row, index) => `<tr>
          <td>${row.url ? `<img src="${esc(row.url)}" alt="">` : '<span class="sub">unchanged</span>'}</td>
          <td><b>${esc(row.name)}</b><span class="sub">${esc(row.id)}</span></td>
          <td>${diff(row.nameBefore, row.nameAfter)}${row.duplicate ? `<span class="sub" style="color:#ffb3b2">name already used by another ${noun.toLowerCase()}</span>` : ""}</td>
          <td>${diff(row.priceBefore, row.priceAfter)}${row.net ? `<span class="sub">you receive ${esc(row.net)}</span>` : ""}</td>
          <td>${diff(row.saleBefore, row.saleAfter)}</td>
          <td>${diff(row.descriptionBefore, row.descriptionAfter)}</td>
          ${results ? resultCell(request, index) : ""}
        </tr>`).join("")}</table>`;
    }
    return "";
  }

  function uploadsAsHtml(request) {
    const label = state.activeAccount?.label || "no account (add one under Accounts)";
    const switched = request.accountId ? request.accountId !== state.activeAccount?.id : Boolean(state.activeAccount);
    return `<div class="banner ${switched ? "warn" : ""}">${BANNER_ICONS[switched ? "warn" : "info"]}<span>
      Approving uploads as <b>${esc(label)}</b> under the place's creator.${switched ? ` The agent asked while <b>${esc(request.account)}</b> was active - switch back at the top if that was the one you meant.` : ""}
    </span></div>`;
  }

  function resultHtml(request) {
    // A batch that went through with some entries refused by Roblox lists
    // those here too, so every upload problem lands in the same place. Entries
    // the screening left out are listed apart: nothing went wrong with those.
    const screened = screenedItems(request);
    const failedItems = (request.result?.items || []).filter((item) => item && item.ok === false && !screened.includes(item));
    const list = (items, strip = "") => items.map((item) => esc(`${item.name || item.asset}: ${String(item.error || "failed").replace(strip, "")}`)).join("<br>");
    const skippedHtml = screened.length ? `<div class="section-label bad">Left Out by the Screening</div><div class="prose bad">${list(screened, SCREENED_OUT)}</div>` : "";
    if (request.state === "completed" && (failedItems.length || screened.length)) {
      return `${skippedHtml}${failedItems.length ? `<div class="section-label bad">Upload Failed</div><div class="prose bad">${list(failedItems)}</div>` : ""}`;
    }
    if (request.state === "denied") {
      if (request.decidedBy === "screening") return "";
      return `<div class="section-label">Denied</div><div class="prose">${esc(request.denyReason || "No reason given.")}</div>`;
    }
    if (request.error) {
      const locked = /LOCKED/.test(request.error);
      return `<div class="section-label bad">Upload Failed</div><div class="prose bad">${esc(locked ? "Uploads were locked, so nothing was sent to Roblox. Unlock uploads under Settings and ask the agent to submit it again." : request.error)}</div>`;
    }
    return "";
  }

  function gateHtml(request) {
    const review = request.review;
    const denyButton = `<button class="danger" data-action="deny" data-id="${request.id}">Deny</button>`;
    const close = "";
    if (state.config?.uploadsLocked) {
      return `<div class="detail-gate locked"><span>Uploads are LOCKED in the Assets settings. Nothing can reach Roblox, so there is nothing to approve.</span></div>
        <div class="detail-actions">${denyButton}${close}</div>`;
    }
    if (review?.state === "running") {
      return `<div class="detail-gate waiting">${SPIN}<span>Screening the artwork against the Roblox Community Standards. Approve appears when it finishes.</span></div>
        <div class="detail-actions"><button class="approve" disabled>Approve</button>${denyButton}${close}</div>`;
    }
    if (request.blocked) {
      return `<div class="detail-gate locked"><span>${esc(request.blockedReason || "Roblox would refuse this, so it cannot be approved.")}</span></div>
        <div class="detail-actions"><button class="approve" disabled>Approve</button>${denyButton}${close}</div>`;
    }
    const gate = review?.state === "error" ? `<div class="detail-gate waiting"><span>The screening could not run, so nothing was checked for you. Judge it yourself.</span></div>` : "";
    return `${gate}<div class="detail-actions"><button class="approve" data-action="approve" data-id="${request.id}">Approve</button>${denyButton}${close}</div>`;
  }

  function detailHtml(request) {
    const isPending = request.state === "pending";
    const description = fieldValue(request, "Description");
    return `<div class="panel-dialog ${isPending ? "pending" : "done"}" role="dialog" aria-modal="true">
      <div class="head">
        <div class="titles">
          <h2>${esc(displayTitle(request))}</h2>
          <div class="meta">${esc(typeWord(request))}</div>
        </div>
        <button class="ghost small" data-close-detail title="Close">${CLOSE}</button>
      </div>
      <div class="body">
        ${mediaHtml(request)}
        ${resultHtml(request)}
        <div class="section-label">Game</div><div class="prose">${esc(gameName(request) || "unknown")}</div>
        ${request.batch?.length ? `<div class="section-label">Items</div>${batchHtml(request)}` : description ? `<div class="section-label">Description</div><div class="prose">${esc(description)}</div>` : ""}
        ${(request.banners || []).filter((banner) => !/go on sale immediately|are permanent|cannot be updated after upload/.test(banner.text)).map((banner) => `<div class="banner ${esc(banner.level)}">${BANNER_ICONS[banner.level] || BANNER_ICONS.info}<span>${esc(banner.text)}</span></div>`).join("")}
        ${isPending ? uploadsAsHtml(request) : ""}
        ${reviewBoxHtml(request)}
      </div>
      ${isPending ? gateHtml(request) : ""}
    </div>`;
  }

  // --------------------------------------------------------------- pages

  // Newest first within whatever the list is grouped by.
  function sorted(list) {
    const byTime = (a, b) => new Date(b.createdAt) - new Date(a.createdAt);
    const key = sortBy === "type" ? typeWord : sortBy === "game" ? gameName : null;
    const items = [...list];
    return key ? items.sort((a, b) => String(key(a)).localeCompare(String(key(b)), undefined, { sensitivity: "base" }) || byTime(a, b)) : items.sort(byTime);
  }

  function renderRequests() {
    $("assets-hint").textContent = state.pending.length ? "Agents are blocked on these. Click a card for the full record." : "Uploads, gamepasses, products and badges an agent asks for land here for your decision.";
    if (!state.pending.length) {
      $("assets-content").innerHTML = `<div class="empty-block"><h3>Nothing waiting</h3><p>When an agent asks to upload assets or create gamepasses, products or badges for an open Studio, the request shows up here with everything you need to judge it.</p></div>`;
      return;
    }
    $("assets-content").innerHTML = `<div class="req-list">${sorted(state.pending).map((request) => rowHtml(request, true)).join("")}</div>`;
  }

  function renderHistory() {
    $("assets-hint").textContent = "Every decision, and what Roblox returned.";
    if (!state.history.length) {
      $("assets-content").innerHTML = `<div class="empty-block"><h3>No decisions yet</h3><p>Approved and denied requests are kept here with their results.</p></div>`;
      return;
    }
    $("assets-content").innerHTML = `<div class="req-list">${sorted(state.history).map((request) => rowHtml(request, false)).join("")}</div>`;
  }

  function keyRowHtml(accountId, key) {
    const uses = state.keyUses || [];
    return `<div class="keyrow" data-key-row="${esc(key.id)}" data-account="${esc(accountId)}">
      <div class="keyrow-top">
        <input type="text" data-key="label" value="${esc(key.label)}" placeholder="Label, e.g. Assets">
        <div class="secret">
          <input type="password" data-key="value" autocomplete="off" spellcheck="false" placeholder="${key.present ? `set, ${key.length} characters — type to replace` : "paste the key"}">
          ${key.present ? `<button class="small ghost eye" type="button" title="Show the key" data-reveal="/api/assets/accounts/${esc(accountId)}/keys/${esc(key.id)}/reveal">${EYE}</button>` : ""}
        </div>
        <button class="small danger" data-key-remove="${esc(key.id)}" data-account="${esc(accountId)}">Remove</button>
      </div>
      <div class="uses">${uses.map((use) => `<label><input type="checkbox" data-key-use="${esc(use.id)}" ${key.uses.includes(use.id) ? "checked" : ""}>${esc(use.label)}</label>`).join("")}</div>
      <div class="hint">${key.uses.length ? "" : "Nothing ticked, so this key is used for everything."}</div>
    </div>`;
  }

  function accountRow(account) {
    const key = `a${account.id}`;
    const open = expanded.has(key);
    const who = account.userId ? `user ${account.userId}` : "no user id set";
    const handle = account.identity ? `@${account.identity.name}` : who;
    return `<section class="acard ${account.isActive ? "is-active" : ""} ${open ? "open" : ""}">
      <div class="row" data-toggle="${esc(key)}">
        <img class="avatar" src="${esc(account.avatar || BLANK_AVATAR)}" alt="">
        <div class="text"><div class="title">${esc(account.label)}</div><div class="meta">${esc(handle)}${account.identity ? ` · ${esc(who)}` : ""}</div></div>
        <div class="side">
          ${account.isActive ? '<span class="pill good">active</span>' : ""}
          ${account.hasApiKey ? '<span class="pill good">key</span>' : '<span class="pill danger">no key</span>'}
          ${account.hasCookie ? `<span class="pill ${account.cookieValid === false ? "danger" : "good"}">cookie</span>` : '<span class="pill">no cookie</span>'}
          ${account.isActive ? "" : `<button class="small primary" data-activate="${esc(account.id)}">Switch to this</button>`}
          ${CHEVRON}
        </div>
      </div>
      ${open ? `<div class="body">
        ${account.cookieValid === false ? `<div class="banner danger">${BANNER_ICONS.danger}<span>This cookie no longer authenticates - the session was probably logged out. Paste a fresh one.</span></div>` : ""}
        <div class="aedit" style="border-top:none;padding-top:4px">
          <div><label class="field">Label</label><input type="text" data-acc="label" data-id="${esc(account.id)}" value="${esc(account.label)}"></div>
          <div>
            <label class="field">Roblox user id &mdash; who these credentials belong to. Filled in automatically from a valid cookie. A user-owned place can only be uploaded to by this same user; group places work for any account with rights in the group.</label>
            <input type="text" data-acc="userId" data-id="${esc(account.id)}" value="${esc(account.userId || "")}" placeholder="user id">
          </div>
          <div>
            <label class="field">Open Cloud keys &mdash; one key can cover everything, or give each kind of asset its own</label>
            ${(account.keys || []).map((entry) => keyRowHtml(account.id, entry)).join("")}
            <button class="small" data-key-add="${esc(account.id)}">Add key</button>
          </div>
          <div>
            <label class="field">.ROBLOSECURITY cookie &mdash; only badge icons need it. Paste without quotes; it grants full account access</label>
            <div class="secret">
              <input type="password" data-acc="cookie" data-id="${esc(account.id)}" autocomplete="off" spellcheck="false" placeholder="${account.hasCookie ? `set, ${account.cookieLength} characters — type to replace` : "not set"}">
              ${account.hasCookie ? `<button class="small ghost eye" type="button" title="Show the cookie" data-reveal="/api/assets/accounts/${esc(account.id)}/cookie/reveal">${EYE}</button>` : ""}
            </div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <button class="primary" data-acc-save="${esc(account.id)}">Save account</button>
            ${account.hasCookie ? `<button class="small" data-acc-verify="${esc(account.id)}">Check cookie</button>` : ""}
            <button class="small danger" data-acc-delete="${esc(account.id)}">Delete</button>
            <span class="hint">${account.cookieCheckedAt ? `Cookie last checked ${esc(ago(account.cookieCheckedAt))}.` : ""} Secrets are stored locally; click the eye to see one.</span>
          </div>
        </div>
      </div>` : ""}
    </section>`;
  }

  function renderAccounts() {
    $("assets-hint").textContent = "One account signs uploads at a time. Whichever is active when you approve is the one that uploads.";
    $("assets-content").innerHTML = state.accounts.length
      ? `<div style="margin-bottom:12px"><button class="primary" id="add-account">Add account</button></div>${state.accounts.map(accountRow).join("")}`
      : `<div class="card plain" style="padding:22px"><h3 style="margin:0 0 6px;font-size:1rem">No accounts yet</h3>
         <p class="hint" style="margin:0 0 14px;max-width:60ch">Add the Roblox account you upload as: an Open Cloud API key covers every place it owns or has group rights for, and a .ROBLOSECURITY cookie lets it set badge icons.</p>
         <button class="primary" id="add-account">Add account</button></div>`;
    $("add-account").onclick = addAccount;
  }

  function renderSettings() {
    $("assets-hint").textContent = "";
    const config = state.config || {};
    const toggle = (id, label, note, on, sub = false) => `<div class="setting${sub ? " sub" : ""}" data-row="${id}">
        <div class="info"><div class="n">${label}</div><div class="s">${note}</div></div>
        <div class="control"><input type="checkbox" id="${id}" ${on ? "checked" : ""}></div>
      </div>`;
    const number = (id, label, note, value, unit, min, max, sub = false) => `<div class="setting${sub ? " sub" : ""}" data-row="${id}">
        <div class="info"><div class="n">${label}</div><div class="s">${note}</div></div>
        <div class="control"><input type="number" id="${id}" min="${min}" max="${max}" value="${value}"><span class="hint">${unit}</span></div>
      </div>`;
    const text = (id, label, note, value, placeholder, sub = false) => `<div class="setting${sub ? " sub" : ""}" data-row="${id}">
        <div class="info"><div class="n">${label}</div><div class="s">${note}</div></div>
        <div class="control"><input type="text" id="${id}" value="${esc(value || "")}" placeholder="${esc(placeholder)}" spellcheck="false" autocomplete="off"></div>
      </div>`;
    const select = (id, label, note, value, options, sub = false) => `<div class="setting${sub ? " sub" : ""}" data-row="${id}">
        <div class="info"><div class="n">${label}</div><div class="s">${note}</div></div>
        <div class="control"><select id="${id}">${options.map((option) => `<option value="${esc(option)}" ${option === value ? "selected" : ""}>${esc(option)}</option>`).join("")}</select></div>
      </div>`;
    const group = (title, rows) => `<div class="set-group"><h3>${title}</h3>${rows.join("")}</div>`;

    $("assets-content").innerHTML = `<section class="card plain">
      ${config.forcedLock ? `<div class="banner danger">${BANNER_ICONS.danger}<span>Uploads are locked by the --lock-uploads launch flag; that cannot be changed here.</span></div>` : ""}
      ${config.migratedFrom ? `<div class="banner">${BANNER_ICONS.info}<span>Accounts, history and settings were imported from the standalone Roblox Asset Gateway at ${esc(config.migratedFrom)}. That app can be uninstalled.</span></div>` : ""}
      ${config.review?.enabled && config.reviewerFound === false ? `<div class="banner warn">${BANNER_ICONS.warn}<span>Screening is on but '${esc(config.review.command)}' was not found on PATH, so every request will wait for you.</span></div>` : ""}
      ${group("Uploads", [
        toggle("set-locked", "Lock uploads", "A hard stop. Requests still arrive and are still screened, but approving one sends nothing to Roblox.", config.uploadsLocked),
        toggle("set-bleed", "Bleed transparent edges (chipng)", "Run every PNG - uploaded images and the icons on gamepasses, products and badges - through chipng's alpha bleeding before the request is made. Fully transparent pixels take the colour of their visible neighbours, so edges do not turn dark when Roblox scales the image. Nothing visible changes, and the card previews the bled file that will upload.", config.bleedImages !== false),
      ])}
      ${group("Screening", [
        toggle("set-review", "Screen artwork", `Looks at every image in a request - uploaded images and the icons on gamepasses, products and badges; only the images, never the titles or descriptions - and judges it against the Roblox Community Standards with Codex (${esc(config.review?.model || "")}, ${esc(config.review?.effort || "")} reasoning) while it waits. Costs tokens per request. With this off, every request carrying an image waits for you.`, config.review?.enabled),
        text("set-review-model", "Screening model", `The Codex model that judges the artwork, passed to codex as -m. ${config.review?.fallbackModel ? `If it is out of usage, ${esc(config.review.fallbackModel)} judges instead; the card always says which model actually saw the images.` : "The card always says which model saw the images."}`, config.review?.model, "gpt-5.6-luna", true),
        select("set-review-effort", "Reasoning effort", "How hard the model thinks about each batch. Higher is more careful and slower; max can take several minutes on a small batch.", config.review?.effort, config.review?.efforts || ["minimal", "low", "medium", "high", "xhigh", "max"], true),
        number("set-review-timeout", "Screening time limit", "One screening call that runs longer than this is stopped and the request waits for you. A batch of more than 12 images makes several calls, each with this limit.", Math.round((config.review?.timeoutMs || 240000) / 1000), "seconds", 30, 1800, true),
        toggle("set-auto-clear", "Auto-approve when clear", "Upload without asking when the screening finds nothing of concern in any image. This is the setting that lets artwork reach Roblox with no human in the loop.", config.autoDecide?.approveClear, true),
        toggle("set-auto-violation", "Auto-deny a violation", "Leave out, without asking, each image the screening says would breach the standards (and the gamepass, product or badge it is the icon of). The rest go on as their own verdict allows: uploaded when clear and auto-approve is on, otherwise they wait for you. A request is refused outright only when every image is flagged. A 'worth a look' always waits for you either way.", config.autoDecide?.denyViolations, true),
        toggle("set-auto-no-images", "Auto-approve anything without images", "Go straight through when a request carries no image at all - audio, video, models, products or gamepasses with no icons, badge renames. Only images are ever screened, so these have nothing to wait for. Any request with an image still needs the screening's verdict or you.", config.autoDecide?.approveWithoutImages !== false),
        toggle("set-auto-unreviewable", "Skip asking when there is nothing to see or play", "The narrower rule when the one above is off: go straight through only when a request carries no artwork, sound or footage - products or gamepasses with no icons, badge renames, model or animation files. Audio and video then wait for you, because those you can still play.", config.autoDecide?.approveUnreviewable !== false),
      ])}
      ${group("Waiting", [
        number("set-wait", "Approval wait window", "How long a tool call blocks before telling the agent to poll instead. The request stays pending either way.", Math.round((config.approvalWaitMs || 110000) / 1000), "seconds", 10, 600),
        number("set-ttl", "Request lifetime", "Undecided requests expire after this long, so nothing lingers forever.", config.requestTtlHours || 24, "hours", 1, 168),
      ])}
      ${group("Alerts", [
        toggle("set-sound", "Notification sound", "Play the system sound when a new request arrives.", config.notify?.sound !== false),
        toggle("set-front", "Bring window to front", "Pop the window open on every new request instead of just flashing the taskbar.", config.notify?.bringToFront),
      ])}
      <button class="primary" id="save-settings">Save settings</button>
    </section>`;

    const syncScreening = () => {
      const on = $("set-review").checked;
      for (const id of ["set-review-model", "set-review-effort", "set-review-timeout", "set-auto-clear", "set-auto-violation"]) {
        $(id).disabled = !on;
        document.querySelector(`[data-row="${id}"]`).classList.toggle("off", !on);
      }
    };
    $("set-review").onchange = syncScreening;
    syncScreening();
    if (config.forcedLock) $("set-locked").disabled = true;

    $("save-settings").onclick = async () => {
      try {
        await api("/api/assets/config", "POST", {
          approvalWaitMs: Number($("set-wait").value) * 1000,
          requestTtlHours: Number($("set-ttl").value),
          uploadsLocked: $("set-locked").checked,
          bleedImages: $("set-bleed").checked,
          notify: { sound: $("set-sound").checked, bringToFront: $("set-front").checked },
          review: { enabled: $("set-review").checked, model: $("set-review-model").value.trim(), effort: $("set-review-effort").value, timeoutMs: Number($("set-review-timeout").value) * 1000 },
          autoDecide: { approveClear: $("set-auto-clear").checked, denyViolations: $("set-auto-violation").checked, approveWithoutImages: $("set-auto-no-images").checked, approveUnreviewable: $("set-auto-unreviewable").checked },
        });
        toast("Asset settings saved");
        await refresh(true);
      } catch (error) { toast(error.message, true); }
    };
  }

  function renderHeader() {
    const active = state.activeAccount;
    $("account-name").textContent = active ? active.label : "No account";
    $("account-avatar").src = active?.avatar || BLANK_AVATAR;
    $("account-switch").className = `account-switch${active ? "" : " none"}`;
    $("assets-lockbar").hidden = !state.config?.uploadsLocked;
    $("assets-lockbar").textContent = "Uploads are LOCKED - approvals will not reach Roblox. Turn this off under Settings when you are ready.";
    const count = $("assets-count-requests");
    count.textContent = state.pending.length;
    count.className = `count${state.pending.length ? " hot" : ""}`;
    $("assets-count-history").textContent = state.history.length;
    $("assets-count-accounts").textContent = state.accounts.length;
    if (lastPending !== state.pending.length) {
      lastPending = state.pending.length;
      window.dispatchEvent(new CustomEvent("assets-pending", { detail: state.pending.length }));
    }
  }

  function renderMenu() {
    const menu = $("account-menu");
    menu.innerHTML = `<div class="m-title">Upload as</div>
      ${state.accounts.map((account) => `<div class="item" data-switch="${esc(account.id)}">
        <img class="avatar" style="width:26px;height:26px" src="${esc(account.avatar || BLANK_AVATAR)}" alt="">
        <div><div class="n">${esc(account.label)}</div><div class="s">${esc(account.identity ? `@${account.identity.name}` : account.userId ? `user ${account.userId}` : "no user id set")}</div></div>
        ${account.isActive ? TICK : ""}
      </div>`).join("") || '<div class="item"><div class="s">No accounts yet.</div></div>'}
      <hr>
      <div class="item" data-manage><div class="n">Manage accounts</div></div>`;
    menu.querySelectorAll("[data-switch]").forEach((item) => {
      item.onclick = async () => {
        menu.hidden = true;
        try {
          const result = await api(`/api/assets/accounts/${item.dataset.switch}/activate`, "POST", {});
          state.accounts = result.accounts;
          state.activeAccount = result.active;
          lastSignature = "";
          render();
          toast(`Now uploading as ${result.active.label}`);
        } catch (error) { toast(error.message, true); }
      };
    });
    menu.querySelector("[data-manage]").onclick = () => { menu.hidden = true; setSub("accounts"); };
  }

  function renderDetail() {
    const modal = $("assets-detail");
    const request = detailId && findRequest(detailId);
    if (!request) { modal.hidden = true; modal.innerHTML = ""; return; }
    modal.innerHTML = detailHtml(request);
    modal.hidden = false;
    bind();
  }

  function render() {
    renderHeader();
    if (!visible) return;
    document.querySelectorAll("#assets-tabs .tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.sub === sub));
    $("assets-sort").hidden = !(sub === "requests" || sub === "history");
    if (sub === "requests") renderRequests();
    else if (sub === "history") renderHistory();
    else if (sub === "accounts") renderAccounts();
    else renderSettings();
    bind();
    renderDetail();
  }

  function bind() {
    document.querySelectorAll("#assets-page [data-open], #assets-detail [data-open]").forEach((card) => {
      card.onclick = (event) => {
        if (event.target.closest("button, input, textarea, select, audio, video, a")) return;
        detailId = Number(card.dataset.open);
        renderDetail();
      };
    });
    document.querySelectorAll("[data-close-detail]").forEach((button) => { button.onclick = () => { detailId = null; renderDetail(); }; });
    document.querySelectorAll("#assets-content [data-open-btn]").forEach((button) => {
      button.onclick = (event) => { event.stopPropagation(); detailId = Number(button.dataset.openBtn); renderDetail(); };
    });
    document.querySelectorAll("#assets-content [data-toggle]").forEach((row) => {
      row.onclick = (event) => {
        if (event.target.closest("button, input, textarea, select, audio, video, a")) return;
        const key = row.dataset.toggle;
        if (expanded.has(key)) expanded.delete(key); else expanded.add(key);
        lastSignature = "";
        render();
      };
    });
    document.querySelectorAll("#assets-page [data-action], #assets-detail [data-action]").forEach((button) => {
      button.onclick = (event) => { event.stopPropagation(); act(Number(button.dataset.id), button.dataset.action); };
    });
    document.querySelectorAll("#assets-content [data-acc], #assets-content .keyrow input").forEach((input) => { input.oninput = () => { formDirty = true; }; });
    // The eye shows the stored secret in its own field; a second click hides
    // it again and leaves the field blank, so saving keeps what is stored.
    document.querySelectorAll("#assets-content [data-reveal]").forEach((button) => {
      button.onclick = async (event) => {
        event.stopPropagation();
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
      };
    });
    document.querySelectorAll("#assets-content [data-activate]").forEach((button) => {
      button.onclick = async (event) => {
        event.stopPropagation();
        try {
          const result = await api(`/api/assets/accounts/${button.dataset.activate}/activate`, "POST", {});
          state.accounts = result.accounts;
          state.activeAccount = result.active;
          lastSignature = "";
          render();
          toast(`Now uploading as ${result.active.label}`);
        } catch (error) { toast(error.message, true); }
      };
    });
    document.querySelectorAll("#assets-content [data-key-add]").forEach((button) => {
      button.onclick = async (event) => {
        event.stopPropagation();
        await api("/api/assets/accounts", "POST", { id: button.dataset.keyAdd, key: { label: "", uses: [] } });
        await loadAccounts();
      };
    });
    document.querySelectorAll("#assets-content [data-key-remove]").forEach((button) => {
      button.onclick = async (event) => {
        event.stopPropagation();
        await api("/api/assets/accounts", "POST", { id: button.dataset.account, key: { id: button.dataset.keyRemove, remove: true } });
        await loadAccounts();
        toast("Key removed");
      };
    });
    document.querySelectorAll("#assets-content [data-acc-save]").forEach((button) => {
      button.onclick = (event) => { event.stopPropagation(); saveAccount(button.dataset.accSave); };
    });
    document.querySelectorAll("#assets-content [data-acc-verify]").forEach((button) => {
      button.onclick = async (event) => {
        event.stopPropagation();
        try {
          const result = await api(`/api/assets/accounts/${button.dataset.accVerify}/verify`, "POST", {});
          toast(result.ok ? `Cookie is live: ${result.identity.displayName} (@${result.identity.name})` : "That cookie no longer authenticates", !result.ok);
          await loadAccounts();
        } catch (error) { toast(error.message, true); }
      };
    });
    document.querySelectorAll("#assets-content [data-acc-delete]").forEach((button) => {
      button.onclick = async (event) => {
        event.stopPropagation();
        if (!confirm("Delete this account from the gateway? Its key and cookie are forgotten. Nothing on Roblox changes.")) return;
        await api(`/api/assets/accounts/${button.dataset.accDelete}`, "DELETE");
        await loadAccounts();
        toast("Account deleted");
      };
    });
  }

  async function act(id, action) {
    if (action === "deny") {
      detailId = null;
      renderDetail();
      try {
        await api(`/api/assets/requests/${id}/deny`, "POST", {});
        toast("Denied. Nothing was sent to Roblox.");
      } catch (error) { toast(error.message, true); }
      await refresh(true);
      return;
    }
    if (action === "approve") {
      detailId = null;
      renderDetail();
      toast(`Approved - uploading as ${state.activeAccount?.label || "no account"}…`);
      try {
        const result = await api(`/api/assets/requests/${id}/approve`, "POST", {});
        toast(result.request.state === "completed" ? "Done." : `Failed: ${result.request.error}`, result.request.state !== "completed");
      } catch (error) { toast(error.message, true); }
      await refresh(true);
    }
  }

  async function addAccount() {
    try {
      const result = await api("/api/assets/accounts", "POST", { label: "New account" });
      state.accounts = result.accounts;
      state.activeAccount = result.active;
      expanded.add(`a${result.account.id}`);
      lastSignature = "";
      render();
    } catch (error) { toast(error.message, true); }
  }

  async function saveAccount(id) {
    const payload = { id };
    for (const input of document.querySelectorAll(`[data-acc][data-id="${CSS.escape(id)}"]`)) {
      if (input.readOnly) continue;
      if (input.type === "password" && input.value === "") continue;
      payload[input.dataset.acc] = input.value;
    }
    try {
      for (const row of document.querySelectorAll(`.keyrow[data-account="${CSS.escape(id)}"]`)) {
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
      formDirty = false;
      state.accounts = result.accounts;
      state.activeAccount = result.active;
      lastSignature = "";
      render();
      toast(result.account.identity ? `Saved - cookie belongs to @${result.account.identity.name}` : "Account saved");
    } catch (error) { toast(error.message, true); }
  }

  async function loadAccounts() {
    try {
      const view = await api("/api/assets/accounts");
      state.accounts = view.accounts;
      state.activeAccount = view.active;
      state.keyUses = view.keyUses || state.keyUses;
      lastSignature = "";
      render();
    } catch {}
  }

  async function refresh(force = false) {
    let data;
    try { data = await api("/api/assets/state"); }
    catch { return; }
    const signature = JSON.stringify([
      data.pending.map((request) => [request.id, request.state, request.progress, request.review?.state, request.review?.verdict]),
      data.history.map((request) => [request.id, request.state, request.review?.state, request.review?.verdict]),
      data.activeAccount?.id, data.accounts.length, data.config?.uploadsLocked, sub, detailId, [...expanded], visible,
    ]);
    const before = detailId && findRequest(detailId)?.review?.state;
    state = { ...state, ...data };
    if (detailId && before !== findRequest(detailId)?.review?.state) renderDetail();
    if (formDirty && !force) { renderHeader(); return; }
    if (force || signature !== lastSignature) {
      lastSignature = signature;
      render();
    } else {
      renderHeader();
    }
  }

  function setSub(next) {
    sub = next;
    lastSignature = "";
    render();
  }

  function init() {
    document.querySelectorAll("#assets-tabs .tab").forEach((tab) => { tab.onclick = () => setSub(tab.dataset.sub); });
    $("assets-sort").onchange = () => { sortBy = $("assets-sort").value; lastSignature = ""; render(); };
    $("account-switch").onclick = (event) => {
      event.stopPropagation();
      const menu = $("account-menu");
      if (menu.hidden) {
        renderMenu();
        // Opens under the switch, right edges aligned, wherever the page puts it.
        const box = $("account-switch").getBoundingClientRect();
        menu.style.top = `${Math.round(box.bottom + 8)}px`;
        menu.style.right = `${Math.round(window.innerWidth - box.right)}px`;
        menu.hidden = false;
      } else menu.hidden = true;
    };
    document.addEventListener("click", (event) => {
      if (!event.target.closest("#account-menu, #account-switch")) $("account-menu").hidden = true;
    });
    $("assets-detail").onclick = (event) => { if (event.target === $("assets-detail")) { detailId = null; renderDetail(); } };
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (detailId) { detailId = null; renderDetail(); }
      $("account-menu").hidden = true;
    });
    refresh(true);
    setInterval(refresh, 1500);
  }

  return {
    init,
    setVisible(next) { visible = next; if (next) { lastSignature = ""; render(); } },
    pendingCount: () => state.pending.length,
    refresh: () => refresh(true),
  };
})();
