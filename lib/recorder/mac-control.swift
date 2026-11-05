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
//   rag-mac-control input [--pid N] --actions '<JSON array>'
//       Posts mouse and keyboard events. With --pid, that app comes to the
//       front first and x/y are points from its main window's top-left.
//       Actions: {"type":"move","x","y"} {"type":"click","x","y","button"?,"count"?}
//       {"type":"down"|"up","x","y","button"?} {"type":"drag","x","y","toX","toY","steps"?}
//       {"type":"scroll","x"?,"y"?,"dx"?,"dy"} {"type":"key","key","modifiers"?}
//       {"type":"text","text"} {"type":"wait","ms"}
//
// Every run prints one JSON line and exits; errors are {"ok":false,"code","error"}.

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

// Bring the pid's app to the front: AppKit's activation first, then the
// Accessibility way, which works from a background process too.
func activate(_ pid: pid_t) {
  NSRunningApplication(processIdentifier: pid)?.activate(options: [.activateAllWindows])
  AXUIElementSetAttributeValue(AXUIElementCreateApplication(pid), kAXFrontmostAttribute as CFString, kCFBooleanTrue)
  usleep(250_000)
}

// ------------------------------------------------------------------ input

let KEYS: [String: CGKeyCode] = [
  "a": 0x00, "s": 0x01, "d": 0x02, "f": 0x03, "h": 0x04, "g": 0x05, "z": 0x06, "x": 0x07, "c": 0x08, "v": 0x09,
  "b": 0x0B, "q": 0x0C, "w": 0x0D, "e": 0x0E, "r": 0x0F, "y": 0x10, "t": 0x11, "1": 0x12, "2": 0x13, "3": 0x14,
  "4": 0x15, "6": 0x16, "5": 0x17, "=": 0x18, "9": 0x19, "7": 0x1A, "-": 0x1B, "8": 0x1C, "0": 0x1D, "]": 0x1E,
  "o": 0x1F, "u": 0x20, "[": 0x21, "i": 0x22, "p": 0x23, "return": 0x24, "enter": 0x24, "l": 0x25, "j": 0x26,
  "'": 0x27, "k": 0x28, ";": 0x29, "\\": 0x2A, ",": 0x2B, "/": 0x2C, "n": 0x2D, "m": 0x2E, ".": 0x2F,
  "tab": 0x30, "space": 0x31, "`": 0x32, "backspace": 0x33, "delete": 0x33, "escape": 0x35, "esc": 0x35,
  "f1": 0x7A, "f2": 0x78, "f3": 0x63, "f4": 0x76, "f5": 0x60, "f6": 0x61, "f7": 0x62, "f8": 0x64, "f9": 0x65,
  "f10": 0x6D, "f11": 0x67, "f12": 0x6F, "home": 0x73, "pageup": 0x74, "forwarddelete": 0x75, "end": 0x77,
  "pagedown": 0x79, "left": 0x7B, "right": 0x7C, "down": 0x7D, "up": 0x7E,
]
let MODIFIERS: [String: CGEventFlags] = [
  "cmd": .maskCommand, "command": .maskCommand, "shift": .maskShift, "option": .maskAlternate, "alt": .maskAlternate,
  "ctrl": .maskControl, "control": .maskControl, "fn": .maskSecondaryFn,
]

let source = CGEventSource(stateID: .hidSystemState)
func post(_ event: CGEvent?) {
  guard let event else { fail("input_failed", "macOS would not create the event") }
  event.post(tap: .cghidEventTap)
  usleep(8_000)
}

func button(_ name: Any?) -> (CGMouseButton, CGEventType, CGEventType, CGEventType) {
  switch (name as? String ?? "left").lowercased() {
  case "right": return (.right, .rightMouseDown, .rightMouseUp, .rightMouseDragged)
  case "middle": return (.center, .otherMouseDown, .otherMouseUp, .otherMouseDragged)
  default: return (.left, .leftMouseDown, .leftMouseUp, .leftMouseDragged)
  }
}

func number(_ action: [String: Any], _ key: String) -> Double? {
  guard let value = action[key] as? NSNumber else { return nil }
  let d = value.doubleValue
  return d.isFinite ? d : nil
}

func runInput() -> Never {
  guard AXIsProcessTrusted() || CGPreflightPostEventAccess() else {
    fail("accessibility_permission", "macOS has not given Roblox Agent Gateway Accessibility permission, so it cannot send mouse or keyboard input")
  }
  guard let text = flag("--actions"), let data = text.data(using: .utf8),
        let actions = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] else {
    fail("usage", "--actions must be a JSON array of objects")
  }
  var origin = CGPoint.zero
  var window: [String: Any]? = nil
  if let raw = flag("--pid") {
    guard let pid = pid_t(raw), pid > 0 else { fail("usage", "--pid must be a process id") }
    guard let main = windowsOf(pid).first else { fail("no_window", "process \(pid) has no window (is it open, and not minimized?)") }
    activate(pid)
    origin = main.frame.origin
    window = describe(main)
  }
  func point(_ action: [String: Any], _ xKey: String = "x", _ yKey: String = "y") -> CGPoint? {
    guard let x = number(action, xKey), let y = number(action, yKey) else { return nil }
    return CGPoint(x: origin.x + x, y: origin.y + y)
  }
  func at(_ action: [String: Any]) -> CGPoint {
    guard let p = point(action) else { fail("usage", "\(action["type"] ?? "?") needs x and y") }
    return p
  }
  var done = 0
  for action in actions {
    switch action["type"] as? String ?? "" {
    case "move":
      post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: at(action), mouseButton: .left))
    case "click":
      let p = at(action)
      let (b, down, up, _) = button(action["button"])
      let count = max(1, min(3, Int(number(action, "count") ?? 1)))
      post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: b))
      for n in 1...count {
        for type in [down, up] {
          let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: b)
          event?.setIntegerValueField(.mouseEventClickState, value: Int64(n))
          post(event)
        }
      }
    case "down", "up":
      let (b, down, up, _) = button(action["button"])
      post(CGEvent(mouseEventSource: source, mouseType: action["type"] as? String == "down" ? down : up, mouseCursorPosition: at(action), mouseButton: b))
    case "drag":
      let from = at(action)
      guard let to = point(action, "toX", "toY") else { fail("usage", "drag needs x, y, toX and toY") }
      let (b, down, up, dragged) = button(action["button"])
      let steps = max(2, min(200, Int(number(action, "steps") ?? 20)))
      post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: from, mouseButton: b))
      post(CGEvent(mouseEventSource: source, mouseType: down, mouseCursorPosition: from, mouseButton: b))
      for i in 1...steps {
        let t = CGFloat(i) / CGFloat(steps)
        post(CGEvent(mouseEventSource: source, mouseType: dragged, mouseCursorPosition: CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t), mouseButton: b))
        usleep(8_000)
      }
      post(CGEvent(mouseEventSource: source, mouseType: up, mouseCursorPosition: to, mouseButton: b))
    case "scroll":
      if let p = point(action) { post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left)) }
      let dy = Int32(max(-10_000, min(10_000, number(action, "dy") ?? 0)))
      let dx = Int32(max(-10_000, min(10_000, number(action, "dx") ?? 0)))
      post(CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0))
    case "key":
      let name = (action["key"] as? String ?? "").lowercased()
      guard let code = KEYS[name] else { fail("usage", "unknown key '\(name)'; use a letter, digit, punctuation or one of return, tab, space, backspace, escape, f1-f12, home, end, pageup, pagedown, forwarddelete, left, right, up, down") }
      var flags: CGEventFlags = []
      for modifier in action["modifiers"] as? [String] ?? [] {
        guard let mask = MODIFIERS[modifier.lowercased()] else { fail("usage", "unknown modifier '\(modifier)'; use cmd, shift, option, ctrl or fn") }
        flags.insert(mask)
      }
      for down in [true, false] {
        let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
        event?.flags = flags
        post(event)
      }
    case "text":
      let units = Array((action["text"] as? String ?? "").utf16)
      var i = 0
      while i < units.count {
        let chunk = Array(units[i..<min(i + 16, units.count)])
        for down in [true, false] {
          let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
          chunk.withUnsafeBufferPointer { event?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: $0.baseAddress) }
          post(event)
        }
        i += 16
      }
    case "wait":
      usleep(useconds_t(max(0, min(10_000, number(action, "ms") ?? 0)) * 1000))
    default:
      fail("usage", "unknown action type '\(action["type"] ?? "")' (action \(done + 1))")
    }
    done += 1
  }
  var out: [String: Any] = ["ok": true, "done": done]
  if let window { out["window"] = window }
  emit(out)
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
case "input":
  runInput()
default:
  fail("usage", "rag-mac-control permissions [--request screen|accessibility] | windows --pid N | input [--pid N] --actions JSON")
}
