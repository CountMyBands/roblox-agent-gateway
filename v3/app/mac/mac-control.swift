// rag-mac-control: the Roblox Agent Gateway app's hands on a Mac. It ships
// inside the app bundle (Contents/MacOS, built by build-mac-tools.sh) and only
// ever runs as the app's child, so macOS holds the app responsible for it:
// System Settings lists "Roblox Agent Gateway" for whatever it does, with the
// app's icon, and the app's grants cover it. Never run it over ssh; a process
// ssh starts is sshd's responsibility, and macOS asks about sshd instead.
//
//   rag-mac-control permissions [--request screen|accessibility]
//       JSON: {"screenRecording":bool,"accessibility":bool,"postEvents":bool}.
//       --request asks macOS for that permission, which also adds the app to
//       the list in System Settings so the user only flips its switch.
//   rag-mac-control windows --pid N
//       JSON: the pid's windows, best first (on screen, titled, largest), in
//       global points with the origin at the main display's top-left.
//   rag-mac-control keep-back
//       Runs until stdin closes: when a test copy's Studio takes the front by
//       itself, gives it back to the app before it (see runKeepBack).
//
// It never posts mouse or keyboard events: agents act in Studio through
// Studio's own tools, so the Mac's real mouse and keyboard stay the user's.
//
// Every other run prints one JSON line and exits; errors are {"ok":false,"code","error"}.

import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

setvbuf(stdout, nil, _IOLBF, 0)

func emit(_ value: [String: Any]) -> Never {
  let data = (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])) ?? Data("{}".utf8)
  print(String(data: data, encoding: .utf8) ?? "{}")
  exit(value["ok"] as? Bool == false ? 1 : 0)
}
func fail(_ code: String, _ message: String) -> Never { emit(["ok": false, "code": code, "error": message]) }

var args = Array(CommandLine.arguments.dropFirst())
let command = args.isEmpty ? "" : args.removeFirst()
func flag(_ name: String) -> String? {
  guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
  return args[i + 1]
}

func permissions() -> [String: Any] {
  ["ok": true, "screenRecording": CGPreflightScreenCaptureAccess(), "accessibility": AXIsProcessTrusted(), "postEvents": CGPreflightPostEventAccess()]
}

// ---------------------------------------------------------------- windows

struct Window { let id: Int; let title: String; let frame: CGRect; let onScreen: Bool }

func windowsOf(_ pid: pid_t) -> [Window] {
  let list = (CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
  let found = list.compactMap { info -> Window? in
    guard (info[kCGWindowOwnerPID as String] as? Int).map({ pid_t($0) }) == pid,
          (info[kCGWindowLayer as String] as? Int) == 0,
          let bounds = info[kCGWindowBounds as String] as? NSDictionary,
          let frame = CGRect(dictionaryRepresentation: bounds),
          frame.width >= 200, frame.height >= 150,
          let id = info[kCGWindowNumber as String] as? Int else { return nil }
    return Window(id: id, title: info[kCGWindowName as String] as? String ?? "", frame: frame, onScreen: info[kCGWindowIsOnscreen as String] as? Bool ?? false)
  }
  func rank(_ w: Window) -> (Int, Int, CGFloat) { (w.onScreen ? 1 : 0, w.title.isEmpty ? 0 : 1, w.frame.width * w.frame.height) }
  return found.sorted { rank($0) > rank($1) }
}

func describe(_ w: Window) -> [String: Any] {
  ["id": w.id, "title": w.title, "x": w.frame.origin.x, "y": w.frame.origin.y, "width": w.frame.width, "height": w.frame.height, "onScreen": w.onScreen]
}

// -------------------------------------------------------------- keep-back

// Test copies (Studio on a place in ~/.rag/places) are agents' work, but
// Studio brings itself to the front when one opens and whenever play starts
// or stops. keep-back watches what comes to the front, and when a test copy
// does without the user picking it, gives the front back to the app the user
// was in. The user picks a Studio by clicking one of its windows or the Dock,
// or with Cmd-Tab. Prints one JSON line per return; exits when stdin closes
// (the app quit).

func arguments(_ pid: pid_t) -> [String] {
  var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
  var size = 0
  guard sysctl(&mib, 3, nil, &size, nil, 0) == 0, size > 4 else { return [] }
  var buffer = [UInt8](repeating: 0, count: size)
  guard sysctl(&mib, 3, &buffer, &size, nil, 0) == 0, size > 4 else { return [] }
  let argc = Int(buffer.withUnsafeBytes { $0.load(as: Int32.self) })
  // argc, the executable's path, NUL padding, then argv.
  var parts: [String] = []
  var start = 4
  var i = 4
  while i < size && parts.count <= argc {
    if buffer[i] == 0 {
      if i > start { parts.append(String(decoding: buffer[start..<i], as: UTF8.self)) }
      start = i + 1
    }
    i += 1
  }
  return Array(parts.dropFirst().prefix(argc))
}

var testCopies: [pid_t: Bool] = [:]
func isTestCopy(_ app: NSRunningApplication) -> Bool {
  let pid = app.processIdentifier
  if let known = testCopies[pid] { return known }
  let args = arguments(pid)
  let found = (app.executableURL?.lastPathComponent == "RobloxStudio" || args.first?.hasSuffix("/RobloxStudio") == true)
    && args.contains { $0.contains("/.rag/places/") }
  testCopies[pid] = found
  return found
}

// The pid owning the topmost normal window (or the Dock) under a point.
func ownerAt(_ point: CGPoint) -> (pid: pid_t, name: String)? {
  let list = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
  for info in list {
    guard let bounds = info[kCGWindowBounds as String] as? NSDictionary,
          let frame = CGRect(dictionaryRepresentation: bounds), frame.contains(point),
          let pid = info[kCGWindowOwnerPID as String] as? Int else { continue }
    let name = info[kCGWindowOwnerName as String] as? String ?? ""
    let layer = info[kCGWindowLayer as String] as? Int ?? 0
    if layer == 0 || name == "Dock" { return (pid_t(pid), name) }
  }
  return nil
}

func userPicked(_ pid: pid_t) -> Bool {
  let state = CGEventSourceStateID.combinedSessionState
  // Cmd-Tab and Cmd-`: Cmd is still down, or was let go a moment ago.
  if CGEventSource.flagsState(state).contains(.maskCommand) { return true }
  if CGEventSource.secondsSinceLastEventType(state, eventType: .flagsChanged) < 0.4
      && CGEventSource.secondsSinceLastEventType(state, eventType: .keyDown) < 1.5 { return true }
  let click = min(CGEventSource.secondsSinceLastEventType(state, eventType: .leftMouseDown),
                  CGEventSource.secondsSinceLastEventType(state, eventType: .rightMouseDown))
  guard click < 1.5, let at = CGEvent(source: nil)?.location, let owner = ownerAt(at) else { return false }
  return owner.pid == pid || owner.name == "Dock"
}

func bringForward(_ app: NSRunningApplication) {
  AXUIElementSetAttributeValue(AXUIElementCreateApplication(app.processIdentifier), kAXFrontmostAttribute as CFString, kCFBooleanTrue)
  app.activate(options: [])
}

func runKeepBack() -> Never {
  let workspace = NSWorkspace.shared
  var previous: NSRunningApplication? = nil
  let me = ProcessInfo.processInfo.processIdentifier
  func guarded(_ app: NSRunningApplication) -> Bool { app.processIdentifier != me && isTestCopy(app) }
  func report(_ value: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) { print(String(data: data, encoding: .utf8) ?? "{}") }
  }
  if let front = workspace.frontmostApplication, !isTestCopy(front) { previous = front }

  workspace.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { note in
    guard let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
    guard guarded(app), !userPicked(app.processIdentifier) else {
      if !isTestCopy(app) { previous = app }
      return
    }
    guard let back = previous, !back.isTerminated else { return }
    bringForward(back)
    report(["event": "returned", "from": Int(app.processIdentifier), "to": back.localizedName ?? back.bundleIdentifier ?? "?"])
    // Studio sometimes takes the front again as its window finishes opening.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
      if workspace.frontmostApplication?.processIdentifier == app.processIdentifier, guarded(app), !back.isTerminated { bringForward(back) }
    }
  }
  workspace.notificationCenter.addObserver(forName: NSWorkspace.didTerminateApplicationNotification, object: nil, queue: .main) { note in
    guard let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
    testCopies[app.processIdentifier] = nil
  }

  // The app holds stdin open for as long as it runs.
  Thread.detachNewThread {
    while readLine() != nil {}
    exit(0)
  }
  report(["event": "watching", "accessibility": AXIsProcessTrusted()])
  RunLoop.main.run()
  exit(0)
}

// ------------------------------------------------------------------- main

switch command {
case "permissions":
  switch flag("--request") {
  case "screen": _ = CGRequestScreenCaptureAccess()
  case "accessibility":
    _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
    _ = CGRequestPostEventAccess()
  default: break
  }
  emit(permissions())
case "windows":
  guard let raw = flag("--pid"), let pid = pid_t(raw), pid > 0 else { fail("usage", "windows needs --pid") }
  emit(["ok": true, "windows": windowsOf(pid).map(describe)])
case "keep-back":
  runKeepBack()
default:
  fail("usage", "rag-mac-control permissions [--request screen|accessibility] | windows --pid N | keep-back")
}
