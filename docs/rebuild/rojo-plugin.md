# The gateway's own Rojo plugin (design note)

Status: design, 2026-12-04. Decisions behind it: the user's (BRIEF-rojo): the hub isn't responsible for Rojo, the gateway manages its own Rojo plugin, and a project syncs to one Studio window at a time.

## Today (v2)

- `lib/rojo-projects.js` runs one `rojo serve` per project, bound to 127.0.0.1 on the hub, plus a manager API on :34871 that lists the projects.
- Each Studio runs **RojoMultiplex**, the user's fork of the Rojo plugin. It's installed by hand from the Projects page into `%LOCALAPPDATA%\Roblox\Plugins` on the hub.
- `rojo_connect` drives the plugin through a `CoreGui.RojoMultiplex` automation folder (attributes plus `execute_luau`) and auto-accepts the initial sync.
- **Limits:**
  - Only hub Studios can sync.
  - The gateway can't see which window is syncing what. It only knows what it asked for.
  - Nothing stops two windows syncing one project.
  - Install and update are manual, and a stale plugin fails with "install the current one".

## What the gateway plugin does

A small Rojo client, forked from RojoMultiplex (MPL-2.0, notice kept), that the gateway owns end to end:

1. **Reports.** At load, and on every change, it tells the gateway: plugin version, Studio window id, place, and the project and server it's syncing (or none). The report goes through the same automation folder that `execute_luau` can read, so no new transport is needed. The gateway's Studio list carries it, and Devices draws the one line from project to window.
2. **Obeys leases.** It connects only when the gateway has granted that window the project's lease (`rojoLease.js`). If the lease is taken over or released, the plugin disconnects within seconds and says why in its own widget ("Synced to MacBook › Hollow Game now").
3. **Connects anywhere.**
   - The server address comes from the gateway, not from the user typing it.
   - `localhost:<port>` is used when the gateway has tunnelled the project over SSH (preferred). It also avoids Studio's per-domain HTTP prompt.
   - `<host>.ts.net:<port>` is used over Tailscale, and a LAN address over LAN, when those links are allowed (`rojo.links.allowed`).
4. **Stays quiet.** It has no auto-connect of its own, and no project picker that can fight the gateway. A manual "Connect" in its widget sends a request to the gateway, which applies the same lease rules.

## Install and update

- **Installed by the gateway** on every machine where `rojo.plugin.managed` is on. It writes `AgentGatewayRojo.rbxm` into that OS's Studio Plugins folder: `%LOCALAPPDATA%\Roblox\Plugins` on Windows, `~/Documents/Roblox/Plugins` on a Mac. Remote machines get it over the existing SSH link or through the companion app.
- **Versioned with the gateway.** The plugin reports its version. When it's older than the gateway's bundled copy, the gateway rewrites the file and marks those Studios "restart to update" on Devices. Nothing restarts Studio by itself.
- **Coexists with stock Rojo.** The gateway leaves the user's own Rojo plugin alone. If stock Rojo is connected to a managed project, Devices shows it as "unmanaged sync", because the gateway can't hold a lease for it.

## How it differs from stock Rojo

| | Stock Rojo / RojoMultiplex | Gateway plugin |
|---|---|---|
| Who picks the server | the user, in the widget | the gateway (lease) |
| Two windows on one project | allowed | refused, or explicit takeover |
| Cross-machine | type an address, plus an HTTP prompt | SSH tunnel by default, no prompt |
| Visibility | none | every sync is shown on Devices and recorded in Activity |
| Install/update | manual | the gateway installs and updates it everywhere |

## Rules (in `v3/src/rules/catalog/rojo.js`)

- `rojo.plugin.managed`: per machine, off until the plugin ships.
- `rojo.mayHost` / `rojo.maySync`: per machine; the default is today's behaviour, hub only.
- `rojo.connect.exclusive`: safety rail, on.
- `rojo.connect.takeover`: refuse or onRequest.
- `rojo.connect.releaseAfterGoneMs`.
- `rojo.links.allowed`.

## Open (council, see the next batch)

How the map shows, and the gateway handles, one game open on two devices: who holds the sync, how it moves, and which takeovers an agent may make.
