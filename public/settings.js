// The Settings window: a nav of sections on the left and one section at a
// time on the right (as T3 Code's settings), each a title over grouped rows.
// The dashboard calls Settings.update() on every status poll (3 s), so the page
// syncs in place: a field that is focused or holds unsaved text is never
// overwritten, and sections without text fields are rebuilt only on change.
window.Settings = (() => {
  const SECTIONS = [
    ["devices", "Machines"],
    ["tools", "Tools"],
    ["accounts", "Accounts"],
    ["uploads", "Uploads"],
    ["rojo", "Rojo"],
  ];
  const CSS = `
#settings-page { padding-top: 0; }
#settings-page .page-head { padding-top: 24px; margin-bottom: 18px; }
#settings-page .set-root { display: grid; grid-template-columns: 180px minmax(0, 1fr); gap: 32px; align-items: start; }
#settings-page .set-nav { position: sticky; top: 0; display: flex; flex-direction: column; gap: 2px; }
#settings-page .set-nav button { justify-content: flex-start; height: 34px; padding: 0 12px; border: none; border-radius: 6px; background: transparent; color: var(--ink-2); font-size: 14px; font-weight: 500; }
#settings-page .set-nav button:hover { background: var(--raised); color: var(--ink); }
#settings-page .set-nav button.active { background: var(--nav-on); color: #dfe4ee; }
#settings-page .set-nav .ic { color: var(--muted); }
#settings-page .set-nav button.active .ic { color: var(--nav-on-ic); }
#settings-page .set-card { display: none; min-width: 0; }
#settings-page .set-card.active { display: block; }
#settings-page .set-head { display: flex; align-items: center; gap: 10px; min-height: 32px; margin-bottom: 16px; }
#settings-page .set-head h3 { margin: 0; font-size: 20px; font-weight: 700; letter-spacing: -0.01em; }
#settings-page .set-head .acts { margin-left: auto; display: flex; gap: 8px; }
/* A group: a small title over one bordered box of rows. */
#settings-page .set-box { background: var(--panel); border: 1px solid var(--line-2); border-radius: var(--radius); padding: 0 18px; }
#settings-page .set-gtitle { font-size: 11.5px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); margin: 24px 0 8px 2px; }
#settings-page .set-gtitle:first-child { margin-top: 0; }
/* Setting names are regular weight; only titles are bold. */
#settings-page .srow .t, #settings-page .set-row .k { font-size: 14px; font-weight: 500; color: var(--ink); }
#settings-page .set-body.raw { padding: 0; }
/* Devices: a list first; one device's settings at a time. */
#settings-page .set-drow { display: flex; align-items: center; gap: 12px; padding: 13px 0; cursor: pointer; border-radius: 4px; }
#settings-page .set-drow:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
#settings-page .set-drow + .set-drow { border-top: 1px solid var(--hair); }
#settings-page .set-drow:hover .n { text-decoration: underline; text-underline-offset: 3px; }
#settings-page .set-drow .n { font-size: 14.5px; font-weight: 600; }
#settings-page .set-drow .l { font-size: 13px; color: var(--muted); }
#settings-page .set-drow .s { margin-left: auto; font-size: 12.5px; color: var(--muted); white-space: nowrap; }
#settings-page .set-drow .chev { color: var(--faint); display: flex; }
#settings-page .set-back { margin-bottom: 14px; }
#settings-page .set-device > .g-head { padding: 0 0 18px; border-bottom: none; }
#settings-page .set-device > .g-head .t { font-size: 17px; }
#settings-page .set-device > .g-err { border: 1px solid color-mix(in srgb, var(--critical) 45%, transparent); border-radius: var(--radius); margin-bottom: 14px; }
#settings-page .set-row { padding: 12px 0; }
#settings-page .set-row .k { width: 220px; flex: none; padding-right: 14px; }
#settings-page .set-row.wide-k .k { width: auto; flex: 1; }
#settings-page .set-row.wide-k .v { display: none; }
#settings-page .set-row .k .sub { display: block; font-size: 12px; font-weight: 400; color: var(--muted); margin-top: 2px; line-height: 1.4; }
#settings-page .set-row .v { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
#settings-page .set-row .v input[type="text"], #settings-page .set-row .v textarea { width: 100%; }
#settings-page .set-row .v input[type="number"] { width: 140px; }
#settings-page .set-row.top { align-items: flex-start; }
#settings-page .set-row.top .k { padding-top: 4px; }
#settings-page .set-row .btns { display: flex; gap: 8px; flex: none; align-items: center; }
#settings-page .val { font-size: 13.5px; color: var(--ink-2); overflow-wrap: anywhere; white-space: pre-wrap; }
#settings-page .val.mono { font-family: var(--mono); font-size: 12.5px; }
#settings-page .val.err { color: var(--critical); }
#settings-page .val.dim { color: var(--muted); }
#settings-page .set-row .env-input { display: none; }
#settings-page .set-row.editing .env-input { display: block; }
#settings-page .set-row.editing .env-keys { display: none; }
#settings-page .set-row.top .env-keys { padding-top: 6px; }
#settings-page .set-adv { margin-top: 24px; }
#settings-page .set-adv > summary {
  list-style: none; cursor: pointer; display: flex; align-items: center; gap: 6px;
  font-size: 11.5px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase;
  color: var(--muted); margin: 0 0 8px 2px; user-select: none; width: fit-content;
}
#settings-page .set-adv > summary::-webkit-details-marker { display: none; }
#settings-page .set-adv > summary:hover { color: var(--ink); }
#settings-page .set-adv > summary .chev { display: inline-flex; transition: transform .15s; }
#settings-page .set-adv[open] > summary .chev { transform: rotate(90deg); }
#settings-page .set-save {
  position: sticky; bottom: 0; z-index: 5;
  display: flex; gap: 10px; align-items: center;
  margin-top: 16px; padding: 12px 16px;
  background: var(--raised); border: 1px solid var(--accent); border-radius: var(--radius);
}
#settings-page .set-save .dirty-msg { font-size: 13px; font-weight: 500; color: var(--ink); margin-right: auto; }
#settings-page .set-save[hidden] { display: none; }
#settings-page .set-rrow { display: flex; align-items: center; gap: 12px; padding: 12px 0; }
#settings-page .set-rrow + .set-rrow { border-top: 1px solid var(--hair); }
#settings-page .set-rrow .txt { flex: 1; min-width: 0; }
#settings-page .set-rrow .n { font-size: 14px; font-weight: 500; }
#settings-page .set-rrow .sub { font-size: 12.5px; color: var(--muted); margin-top: 2px; }
#settings-page .set-rrow .d { font-family: var(--mono); font-size: 12px; color: var(--muted); margin-top: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#settings-page .set-rrow.off .n { color: var(--muted); }
#settings-page .set-rrow .btns { display: flex; align-items: center; gap: 8px; flex: none; }
#settings-page .set-rrow .btns .tag { margin-left: 0; }
#settings-page .set-rrow .switch { margin-left: 0; }
#settings-page .set-box-foot { display: flex; padding: 12px 0; border-top: 1px solid var(--hair); }
#settings-page .set-route { display: flex; align-items: center; gap: 10px; min-height: 30px; }
#settings-page .set-route .n { font-size: 13.5px; font-weight: 600; flex: none; }
#settings-page .set-route .d { font-family: var(--mono); font-size: 12px; color: var(--muted); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#settings-page .set-route .tag { margin-left: 0; }
#settings-page .set-route + .set-route { margin-top: 4px; }
#settings-page .set-foot { display: flex; gap: 8px; padding: 12px 0; }
#settings-page .set-foot:empty { display: none; }
#settings-page .set-empty { color: var(--muted); font-size: 13.5px; padding: 14px 4px 2px; }
#settings-page .flash { animation: set-flash 1.8s ease-out; }
@keyframes set-flash { 0%, 30% { box-shadow: 0 0 0 2px var(--accent); } 100% { box-shadow: 0 0 0 2px transparent; } }
`;

  let root = null;
  let current = "devices";  // the section shown
  let openDevice = null;    // the device whose settings are shown, or the list
  const sections = {};      // id -> { card, head, body }
  const cards = new Map();  // machine name -> device card
  const drafts = new Map(); // machine name -> { field: unsaved text }
  const network = {};
  let toolsPanel = null;    // index.html's Tools switches, hosted in the Tools section

  const byId = (id) => document.getElementById(id);
  const backendFor = (name) => state.status?.backends?.find((b) => b.name === name) || null;
  const shortCommit = (sha) => (sha ? String(sha).slice(0, 7) : "");

  function button(label, cls, onclick) {
    const node = el("button", cls, label);
    node.type = "button";
    node.onclick = onclick;
    return node;
  }
  // A label/value row (with optional 1-line subtitle); returns the row and its value cell.
  function row(label, cls = "", sub = "") {
    const node = el("div", `srow set-row${cls ? " " + cls : ""}`);
    const k = el("div", "k");
    k.appendChild(document.createTextNode(label));
    if (sub) k.appendChild(el("span", "sub", sub));
    const v = el("div", "v");
    node.append(k, v);
    return { row: node, v };
  }
  // A switch that runs `change(checked)` and ignores status syncs meanwhile.
  function toggle(change) {
    const label = el("label", "switch");
    label.innerHTML = `<input type="checkbox"><span class="track"></span>`;
    const box = label.querySelector("input");
    box.onchange = async () => {
      box.dataset.busy = "1";
      try { await change(box.checked); } finally { delete box.dataset.busy; }
    };
    return { label, box };
  }
  const setChecked = (box, value) => { if (!box.dataset.busy) box.checked = Boolean(value); };
  const safe = (fn) => { try { fn(); } catch (e) { console.error("Settings:", e); } };

  /* ---------- page skeleton ---------- */
  function build() {
    const host = byId("settings-content");
    if (!host) return false;
    if (root && host.contains(root)) return true;
    if (!byId("settings-style")) {
      const style = document.createElement("style");
      style.id = "settings-style";
      style.textContent = CSS;
      document.head.appendChild(style);
    }
    cards.clear();
    root = el("div", "set-root");
    const nav = el("nav", "set-nav");
    const NAV_ICON = { devices: "server", tools: "wrench", accounts: "user", uploads: "upload", rojo: "folder" };
    for (const [id, title] of SECTIONS) {
      const item = button("", "", () => show(id));
      item.innerHTML = `${icon(NAV_ICON[id] || "settings", 15)}<span></span>`;
      item.querySelector("span").textContent = title;
      item.dataset.id = id;
      nav.appendChild(item);
    }
    const main = el("div", "set-main");
    for (const [id, title] of SECTIONS) {
      const card = el("section", "set-card");
      card.dataset.section = id;
      const head = el("div", "set-head");
      head.appendChild(el("h3", "", title));
      const body = el("div", "set-body set-box");
      card.append(head, body);
      sections[id] = { card, head, body };
      main.appendChild(card);
    }
    root.append(nav, main);
    host.replaceChildren(root);
    buildDevices();
    buildTools();
    buildRojo();
    show(current, false);
    return true;
  }

  // Show one section; the window scrolls back to its top.
  function show(id, scroll = true) {
    if (!sections[id] || sections[id].card.hidden) id = "devices";
    current = id;
    if (id !== "devices") openDevice = null;
    for (const [sid, { card }] of Object.entries(sections)) card.classList.toggle("active", sid === id);
    for (const item of root.querySelectorAll(".set-nav button")) item.classList.toggle("active", item.dataset.id === id);
    if (id === "devices") safe(syncDevices);
    if (id === "tools") requestAnimationFrame(() => safe(() => renderToolsPage(true)));
    if (scroll) { const page = byId("settings-page"); if (page) page.scrollTop = 0; }
  }
  function flash(node) {
    node.classList.remove("flash");
    void node.offsetWidth;
    node.classList.add("flash");
    clearTimeout(node._flash);
    node._flash = setTimeout(() => node.classList.remove("flash"), 1800);
  }

  /* ---------- devices ---------- */
  const FIELDS = ["label", "name", "command", "args", "env"];
  function serverValue(b, field) {
    if (field === "label") return b.label && b.label !== b.name ? b.label : "";
    if (field === "args") return (b.args || []).join("\n");
    if (field === "env") return Object.entries(b.env || {}).map(([k, v]) => `${k}=${v}`).join("\n");
    return b[field] || "";
  }

  function buildDevices() {
    const { head, body } = sections.devices;
    body.className = "set-body";
    const acts = el("div", "acts");
    acts.appendChild(button("Add machine", "link", () => {
      if (typeof openAddDevice === "function") openAddDevice();
    }));
    head.appendChild(acts);
    sections.devices.back = button("‹ All machines", "link dim set-back", () => { openDevice = null; safe(syncDevices); });
    sections.devices.rows = el("div", "set-box");
    sections.devices.list = el("div");
    sections.devices.empty = el("div", "set-empty", "Loading…");
    // The list view: the machines, then how they reach this hub.
    sections.devices.connect = el("div");
    sections.devices.connect.append(el("div", "set-gtitle", "Connections"), buildNetwork());
    sections.devices.listTitle = el("div", "set-gtitle", "Machines");
    body.append(sections.devices.back, sections.devices.listTitle, sections.devices.empty, sections.devices.rows, sections.devices.list, sections.devices.connect);
    sections.devices.connect.style.marginTop = "24px";
  }

  let rowsKey = "";
  function syncDevices() {
    const { list, empty, rows, back, connect, listTitle } = sections.devices;
    const backends = state.status?.backends;
    if (!backends) return;
    const names = backends.map((b) => b.name);
    for (const [name, card] of cards) {
      if (names.includes(name)) continue;
      card.node.remove();
      cards.delete(name);
      drafts.delete(name);
    }
    for (const b of backends) {
      let card = cards.get(b.name);
      if (!card) { card = deviceCard(b.name); cards.set(b.name, card); }
      safe(() => card.sync(b, deviceFor(b.name)));
    }
    empty.hidden = backends.length > 0;
    empty.textContent = "No machines yet.";
    // Reorder only when needed: moving a node drops the focus inside it.
    const want = backends.map((b) => cards.get(b.name).node);
    const have = [...list.children];
    if (want.length !== have.length || want.some((node, i) => have[i] !== node)) list.replaceChildren(...want);

    // The list, or the one device being edited.
    if (openDevice && !cards.has(openDevice)) openDevice = null;
    for (const [name, card] of cards) card.node.hidden = name !== openDevice;
    back.hidden = !openDevice;
    connect.hidden = listTitle.hidden = Boolean(openDevice);
    rows.hidden = Boolean(openDevice) || !backends.length;
    const key = JSON.stringify(backends.map((b) => [b.name, b.label, b.state, studiosFor(b.name).length, deviceFor(b.name)?.app]));
    if (key === rowsKey) return;
    rowsKey = key;
    rows.replaceChildren(...backends.map((b) => {
      const r = el("div", "set-drow");
      r.tabIndex = 0;
      r.setAttribute("role", "button");
      const studios = studiosFor(b.name).length;
      const app = deviceFor(b.name)?.app;
      const cleanLabel = b.label && b.label !== b.name ? b.label.replace(/\s*\((?:local|ssh)\)\s*$/i, "") : "";
      r.append(el("span", `dot ${b.state}`), el("span", "n", b.name), el("span", "l", cleanLabel),
        el("span", "s", [STATE_LABEL[b.state] || b.state, b.state === "connected" ? `${studios} Studio${studios === 1 ? "" : "s"}` : null, app ? `v${app}` : null].filter(Boolean).join(" · ")));
      const chev = el("span", "chev");
      chev.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 18 6-6-6-6"/></svg>';
      r.appendChild(chev);
      const open = () => { openDevice = b.name; safe(syncDevices); const page = byId("settings-page"); if (page) page.scrollTop = 0; };
      r.onclick = open;
      r.onkeydown = (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); } };
      return r;
    }));
  }

  function deviceCard(name) {
    const enc = encodeURIComponent(name);
    const node = el("div", "set-device");
    const head = el("div", "g-head");
    const dot = el("span", "dot");
    const label = el("span", "l");
    const stateText = el("span", "state");
    const acts = el("div", "acts");
    const logs = button("Logs", "link dim", () => { const d = deviceFor(name); if (d) openDeviceLog(d); });
    acts.append(button("Show on Home", "link", () => { if (typeof closeSettings === "function") closeSettings(); selectBackend(name); }), logs);
    head.append(dot, el("span", "t", name), label, stateText, acts);
    const err = el("div", "g-err");
    err.hidden = true;
    const body = el("div", "set-device-body");
    node.append(head, err, body);

    const draft = () => drafts.get(name) || {};
    const inputs = {};
    const onInput = (field) => {
      const b = backendFor(name);
      if (!b) return;
      const next = { ...draft() };
      if (inputs[field].value === serverValue(b, field)) delete next[field];
      else next[field] = inputs[field].value;
      if (Object.keys(next).length) drafts.set(name, next); else drafts.delete(name);
      if (field === "args") fitRows(inputs.args);
      showDirty();
    };
    const fitRows = (area) => { area.rows = Math.min(10, Math.max(2, area.value.split("\n").length)); };
    const text = (field, labelText, opts = {}) => {
      const r = row(labelText, opts.area ? "top" : "", opts.sub || "");
      const input = el(opts.area ? "textarea" : "input", opts.mono ? "mono-input" : "");
      if (!opts.area) input.type = "text";
      input.autocomplete = "off";
      input.spellcheck = false;
      if (opts.placeholder) input.placeholder = opts.placeholder;
      input.addEventListener("input", () => onInput(field));
      inputs[field] = input;
      r.v.appendChild(input);
      body.appendChild(r.row);
      return r;
    };
    text("label", "Label", { placeholder: name, sub: "Shown next to its name, like “MacBook”" });
    text("name", "Name", { sub: `The prefix on its Studio IDs (${name}:…)` });
    text("command", "Command", { mono: true, sub: "The program that connects to Studio" });
    text("args", "Arguments", { area: true, placeholder: "One per line" });

    // Environment values stay hidden until the row is opened.
    let envOpen = false;
    const envRow = text("env", "Environment", { area: true, placeholder: "KEY=VALUE, one per line", sub: "Hidden until you click Edit" });
    inputs.env.classList.add("env-input");
    inputs.env.rows = 4;
    const envKeys = el("div", "val mono env-keys");
    envRow.v.prepend(envKeys);
    const envEdit = button("Edit", "link", () => setEnvOpen(!envOpen));
    const envBtns = el("div", "btns");
    envBtns.appendChild(envEdit);
    envRow.row.appendChild(envBtns);
    function setEnvOpen(open) {
      envOpen = open;
      envRow.row.classList.toggle("editing", open);
      envEdit.textContent = open ? "Hide" : "Edit";
      if (open) inputs.env.focus();
      showDirty();
    }

    const bar = el("div", "set-save");
    bar.hidden = true;
    bar.appendChild(el("span", "dirty-msg", "Unsaved changes. Saving restarts this machine's Studio connection."));
    const save = button("Save & restart", "link white", async () => {
      const b = backendFor(name);
      if (!b) return;
      try {
        const newName = inputs.name.value.trim();
        validateMachineName(newName);
        const command = inputs.command.value.trim();
        if (!command) throw new Error("Command is required.");
        const env = "env" in draft() ? parseEnvironment(inputs.env.value) : b.env || {};
        save.disabled = true;
        await api(`/api/backends/${enc}`, "PUT", {
          name: newName,
          label: inputs.label.value.trim(),
          command,
          args: inputs.args.value.split("\n").map((l) => l.trim()).filter(Boolean),
          env,
          enabled: b.enabled,
        });
        drafts.delete(name);
        setEnvOpen(false);
        if (newName !== name && state.selected === name) state.selected = newName;
        toast(newName === name ? `Saved: ${name} is restarting` : `Renamed ${name} to ${newName}`);
        await refreshStatus();
        if (newName !== name) await refreshTools();
      } catch (e) { toast(e.message, true); }
      showDirty();
    });
    const discard = button("Discard", "link dim", () => {
      drafts.delete(name);
      setEnvOpen(false);
      const b = backendFor(name);
      if (b) sync(b, deviceFor(name), true);
    });
    bar.append(discard, save);
    body.appendChild(bar);

    // Saved on its own: the limit needs no restart.
    const copiesRow = row("Max test copies", "", "Playtest copies open at once. Blank means no limit. Saves right away.");
    const copies = el("input");
    copies.type = "number";
    copies.min = "1";
    copies.step = "1";
    copies.placeholder = "No limit";
    let copiesDirty = false;
    copies.addEventListener("input", () => { copiesDirty = true; });
    copies.addEventListener("keydown", (event) => { if (event.key === "Enter") copies.blur(); });
    copies.addEventListener("change", async () => {
      const raw = copies.value.trim();
      try {
        const result = await api(`/api/backends/${enc}/test-copies`, "POST", { max: raw === "" ? null : Number(raw) });
        copiesDirty = false;
        toast(result.maxTestCopies ? `At most ${result.maxTestCopies} test copies on ${name}` : `No test copy limit on ${name}`);
        refreshStatus();
      } catch (e) { toast(e.message, true); }
    });
    copiesRow.v.appendChild(copies);
    body.appendChild(copiesRow.row);

    const machineRow = row("Machine on", "wide-k", "Agents can use the Studios on this machine");
    const machine = toggle(async (on) => {
      try {
        await api(`/api/backends/${enc}/enabled`, "POST", { enabled: on });
        toast(`${name} turned ${on ? "on" : "off"}`);
      } catch (e) { toast(e.message, true); machine.box.checked = !on; }
      await refreshStatus();
    });
    machineRow.row.appendChild(machine.label);
    body.appendChild(machineRow.row);

    const clientRow = row("RAG app", "", "The RAG app that runs in the background there");
    const clientVal = el("div", "val");
    clientRow.v.appendChild(clientVal);
    const client = toggle(async (on) => {
      try {
        await api(`/api/devices/${enc}/${on ? "enable" : "disable"}`, "POST", {});
        toast(`RAG app on ${name} turned ${on ? "on" : "off"}`);
      } catch (e) { toast(e.message, true); client.box.checked = !on; }
      await refreshStatus();
    });
    clientRow.row.appendChild(client.label);
    body.appendChild(clientRow.row);

    const systemRow = row("System");
    const systemVal = el("div", "val dim");
    systemRow.v.appendChild(systemVal);
    body.appendChild(systemRow.row);

    const routesList = el("div");
    const routesFoot = el("div", "set-box-foot");
    routesFoot.appendChild(button("Add route", "link", () => { const d = deviceFor(name); if (d) openRouteDialog(d); }));

    const foot = el("div", "set-foot");
    const group = (title, nodes) => {
      const box = el("div", "set-box");
      box.append(...nodes);
      return [el("div", "set-gtitle", title), box];
    };
    const statusGroup = group("App & system", [clientRow.row, systemRow.row]);
    const routesGroup = group("Routes", [routesList, routesFoot]);
    const rowOf = (field) => inputs[field].closest(".set-row");
    const advDetails = el("details", "set-adv");
    const advSummary = el("summary");
    advSummary.innerHTML = `<span class="chev">${icon("chevron", 13)}</span><span>Advanced connection</span>`;
    const advBox = el("div", "set-box");
    advBox.append(rowOf("name"), rowOf("command"), rowOf("args"), envRow.row);
    advDetails.append(advSummary, advBox);
    body.replaceChildren(
      ...group("General", [rowOf("label"), machineRow.row, copiesRow.row]),
      ...statusGroup,
      ...routesGroup,
      advDetails,
      ...group("Danger zone", [foot]),
      bar,
    );

    function renderRoutes(d) {
      const routes = d?.routes || [];
      if (!routes.length) { routesList.replaceChildren(el("div", "set-empty", "No routes")); return; }
      routesList.replaceChildren(...routes.map((r) => {
        const line = routeRow(r.label);
        line.d.textContent = r.detail || "";
        line.d.title = r.detail || "";
        line.node.classList.toggle("off", !r.available);
        line.right.appendChild(el("span", r.inUse ? "tag good" : "tag dim", r.inUse ? "In use" : r.available ? "Available" : "Off"));
        if (r.kind === "manual") {
          line.right.appendChild(button("Remove", "link danger", async () => {
            try { await api(`/api/devices/${enc}/routes?url=${encodeURIComponent(r.url)}`, "DELETE"); toast("Route removed"); } catch (e) { toast(e.message, true); }
            refreshStatus();
          }));
        }
        return line.node;
      }));
    }

    function renderFoot(d) {
      foot.replaceChildren();
      if (d && !d.local && d.paired) {
        foot.appendChild(button("Unpair", "link danger", async () => {
          if (!confirm(`Unpair ${name}? Its app is refused until it is installed again.`)) return;
          try { await api(`/api/devices/${enc}/unpair`, "POST", {}); toast(`${name} unpaired`); } catch (e) { toast(e.message, true); }
          refreshStatus();
        }));
      }
      foot.appendChild(button("Delete", "link danger", async () => {
        if (!confirm(`Delete ${name}? Its MCP stops and it leaves the gateway.`)) return;
        try {
          await api(`/api/backends/${enc}`, "DELETE");
          drafts.delete(name);
          toast(`${name} deleted`);
          await refreshStatus();
          refreshTools();
        } catch (e) { toast(e.message, true); }
      }));
    }

    function showDirty() {
      const dirty = drafts.has(name);
      bar.hidden = !dirty;
      save.disabled = !dirty;
      discard.hidden = !dirty;
      node.classList.toggle("dirty", dirty);
      if (dirty && ["name", "command", "args", "env"].some((f) => f in draft())) advDetails.open = true;
      // An edited environment stays open so the change stays in view.
      envEdit.disabled = envOpen && "env" in draft();
    }

    let routesKey = null;
    let footKey = null;
    function sync(b, d, force = false) {
      dot.className = `dot ${b.state}`;
      label.textContent = b.label && b.label !== b.name ? b.label : "";
      stateText.className = `state ${b.state}`;
      stateText.textContent = STATE_LABEL[b.state] || b.state;
      logs.hidden = !d;
      const error = b.state === "down" && b.lastError ? b.lastError : d?.lastError && d.state !== "connected" ? d.lastError : "";
      err.hidden = !error;
      err.textContent = error;

      const pending = draft();
      for (const field of FIELDS) {
        const input = inputs[field];
        if (!force && (field in pending || document.activeElement === input)) continue;
        const want = field in pending ? pending[field] : serverValue(b, field);
        if (input.value !== want) input.value = want;
      }
      fitRows(inputs.args);
      const keys = Object.keys(b.env || {});
      envKeys.textContent = keys.length ? keys.map((k) => `${k}=•••`).join("\n") : "None";
      if (!copiesDirty && document.activeElement !== copies) copies.value = b.maxTestCopies || "";
      setChecked(machine.box, b.enabled);

      for (const node of statusGroup) node.hidden = !d;
      for (const node of routesGroup) node.hidden = !d;
      if (d) {
        setChecked(client.box, d.enabled);
        clientVal.textContent = deviceLine(d);
        systemVal.textContent = deviceInfoLine(d);
      }
      const rk = JSON.stringify(d?.routes || null);
      if (rk !== routesKey) { routesKey = rk; renderRoutes(d); }
      const fk = JSON.stringify([Boolean(d), d?.local, d?.paired]);
      if (fk !== footKey) { footKey = fk; renderFoot(d); }
      showDirty();
    }

    return { node, sync };
  }

  /* ---------- how devices connect ---------- */
  // A route-style row: a name, optional subtitle, its address under it, and a control on the right.
  function routeRow(nameText, subText = "") {
    const node = el("div", "set-rrow");
    const txt = el("div", "txt");
    const n = el("div", "n", nameText);
    txt.appendChild(n);
    if (subText) txt.appendChild(el("div", "sub", subText));
    const d = el("div", "d");
    txt.appendChild(d);
    const right = el("div", "btns");
    node.append(txt, right);
    return { node, d, right };
  }
  function buildNetwork() {
    const box = el("div", "set-box");
    const lanRow = routeRow("LAN", "Machines on your local network connect directly");
    const lan = toggle(async (on) => {
      if (on && !confirm("Open the machine port on this PC's LAN address? Windows may ask to allow it through the firewall.")) { lan.box.checked = false; return; }
      try {
        await api("/api/devices/settings", "POST", { allowLan: on });
        toast(on ? "LAN connections allowed" : "LAN connections off");
      } catch (e) { toast(e.message, true); lan.box.checked = !on; }
      await refreshStatus();
    });
    lanRow.right.appendChild(lan.label);
    const tsRow = routeRow("Tailscale", "Machines connect over your tailnet from anywhere");
    network.lan = lan.box;
    network.lanRow = lanRow;
    network.tsRow = tsRow;
    network.tsTag = el("span", "tag dim");
    tsRow.right.appendChild(network.tsTag);
    box.append(lanRow.node, tsRow.node);
    return box;
  }

  function syncNetwork() {
    const info = state.status?.devices;
    if (!info || !network.lan) return;
    setChecked(network.lan, info.allowLan);
    const port = info.port ? `:${info.port}` : "";
    network.lanRow.d.textContent = info.listening?.lan ? `${info.listening.lan}${port}` : info.allowLan ? "Starting…" : "Off";
    network.lanRow.node.classList.toggle("off", !info.allowLan);
    const ts = info.tailscale || {};
    const on = ts.state === "published" && ts.host;
    network.tsRow.d.textContent = on ? `${ts.host}${port}` : ts.host || "Not set up on this PC";
    network.tsRow.node.classList.toggle("off", !on);
    network.tsTag.textContent = on ? "On" : ts.state === "pending" ? "Checking" : ts.state === "unavailable" ? "Not available" : "Off";
    network.tsTag.className = `tag ${on ? "good" : "dim"}`;
  }

  /* ---------- accounts and uploads (rendered by assets.js) ---------- */
  function renderAssets() {
    for (const [id, method] of [["accounts", "renderAccounts"], ["uploads", "renderSettings"]]) {
      const { card, head, body } = sections[id];
      const render = window.Assets?.[method];
      const item = root.querySelector(`.set-nav button[data-id="${id}"]`);
      card.hidden = typeof render !== "function";
      if (item) item.hidden = card.hidden;
      if (id === "accounts" && !card.hidden && !head.querySelector(".acts") && typeof window.Assets?.addAccount === "function") {
        const acts = el("div", "acts");
        acts.appendChild(button("Add account", "link", () => window.Assets.addAccount()));
        head.appendChild(acts);
      }
      if (card.hidden || body.contains(document.activeElement)) continue;
      body.className = "set-body raw";
      try { render(body); } catch (e) { console.error(`Settings: ${method} failed`, e); }
    }
  }

  /* ---------- tools: the switches index.html draws, moved in here ---------- */
  function buildTools() {
    const { head, body } = sections.tools;
    body.className = "set-body raw";
    head.appendChild(el("span", "hint", "Turn off a tool and agents can't call it on that machine."));
    toolsPanel = toolsPanel || byId("tools-panel");
    if (toolsPanel) { toolsPanel.hidden = false; body.appendChild(toolsPanel); }
  }

  /* ---------- rojo ---------- */
  function buildRojo() {
    const r = row("Studio plugin", "wide-k", "Syncs Rojo projects with Roblox Studio on this PC. Restart open Studios after installing.");
    r.row.appendChild(button("Install", "link", async () => {
      try {
        const result = await api("/api/rojo/plugin/install", "POST", {});
        toast("Plugin installed. Restart open Studios to load it.");
        console.log("Installed", result.installed);
      } catch (e) { toast(e.message, true); }
    }));
    sections.rojo.body.appendChild(r.row);
  }

  /* ---------- API ---------- */
  function syncAll() {
    safe(syncDevices);
    safe(syncNetwork);
  }

  function render() {
    try {
      if (!build()) return;
      renderAssets();
      syncAll();
      show(current, false);
    } catch (e) { console.error("Settings: render failed", e); }
  }

  function update() {
    try {
      if (state.view !== "settings" || !root || !byId("settings-content")?.contains(root)) return;
      syncAll();
    } catch (e) { console.error("Settings: update failed", e); }
  }

  function open(sectionId) {
    try {
      if (state.view !== "settings") showView("settings");
      if (!build()) return;
      syncAll();
      const id = String(sectionId || "devices");
      if (id.startsWith("device-")) {
        openDevice = cards.has(id.slice(7)) ? id.slice(7) : null;
        show("devices");
      } else {
        show(sections[id] ? id : "devices");
        if (id === "devices") { openDevice = null; safe(syncDevices); }
      }
      const target = openDevice ? cards.get(openDevice)?.node : sections[current]?.card;
      if (target) requestAnimationFrame(() => safe(() => flash(target)));
    } catch (e) { console.error("Settings: open failed", e); }
  }

  return { render, update, open };
})();
