// rag-window-recorder: records one app window on macOS with ScreenCaptureKit
// and writes it as an H.264 MP4. It ships inside the Roblox Agent Gateway app
// (Contents/MacOS, built by build-mac-tools.sh) and the app starts it as its
// own child (electron/mac-access.cjs), so macOS holds the app responsible:
// the app's Screen Recording grant covers it, and System Settings only ever
// lists "Roblox Agent Gateway". Never start it over ssh.
//
//   rag-window-recorder --probe [--pid N] [--request]
//       JSON: whether Screen Recording is allowed, and the pid's windows.
//       --request also asks macOS for the permission (adds it to the list in
//       System Settings).
//   rag-window-recorder --pid N --out file.mp4 --status file.json
//                       [--stop file] [--max seconds] [--fps 30]
//       Records the pid's largest window until the stop file appears, SIGTERM
//       or SIGINT, the pid exits, or --max seconds. The window is captured
//       even when other windows cover it. The status file is rewritten as the
//       state changes: {"state":"starting"|"recording"|"done"|"error", ...}.
//
// Whatever ScreenCaptureKit does, a recorder exits: one that lingers breaks
// every later recording on the Mac (see runFromOwnCopy).

import AppKit
import AVFoundation
import CoreGraphics
import CoreMedia
import Darwin
import Foundation
import ScreenCaptureKit

setvbuf(stdout, nil, _IOLBF, 0)

// Each recording runs from its own copy of this binary,
// ~/.rag/bin/recorders/rag-window-recorder-<recording id>. replayd, the
// daemon behind ScreenCaptureKit, tells its clients apart by executable path,
// so two recorders started from one path keep knocking each other's
// connection off: both streams die with SCStreamErrorDomain -3805 ("the
// application connection being interrupted"). That broke recordings whenever
// two sessions recorded at once, and for good once one such recorder hung.
// execv keeps the pid and the responsible app, so the app's Screen Recording
// grant still covers us. The copies live outside the app bundle (writing into
// it would break its signature) and are deleted on exit.
var ownCopy: String? = nil

func runFromOwnCopy() {
  let args = CommandLine.arguments
  guard !args.contains("--probe"), let i = args.firstIndex(of: "--status"), i + 1 < args.count else { return }
  let exe = URL(fileURLWithPath: Bundle.main.executablePath ?? args[0]).resolvingSymlinksInPath()
  let copies = URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent(".rag/bin/recorders").resolvingSymlinksInPath()
  if exe.deletingLastPathComponent().path == copies.path { ownCopy = exe.path; return }
  let stem = URL(fileURLWithPath: args[i + 1]).deletingPathExtension().lastPathComponent
  guard !stem.isEmpty, stem.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil else { return }
  let fm = FileManager.default
  try? fm.createDirectory(at: copies, withIntermediateDirectories: true)
  // Copies of recorders that died without cleaning up.
  let dayAgo = Date().addingTimeInterval(-86_400)
  for name in (try? fm.contentsOfDirectory(atPath: copies.path)) ?? [] {
    let file = copies.appendingPathComponent(name).path
    if let modified = (try? fm.attributesOfItem(atPath: file))?[.modificationDate] as? Date, modified < dayAgo { try? fm.removeItem(atPath: file) }
  }
  let copy = copies.appendingPathComponent("rag-window-recorder-\(stem)").path
  try? fm.removeItem(atPath: copy)
  do {
    try fm.copyItem(atPath: exe.path, toPath: copy)
    try fm.setAttributes([.modificationDate: Date(), .posixPermissions: 0o755], ofItemAtPath: copy)
  } catch { return } // record from the shared path rather than not at all
  var argv: [UnsafeMutablePointer<CChar>?] = ([copy] + args.dropFirst()).map { strdup($0) }
  argv.append(nil)
  execv(copy, argv)
  try? fm.removeItem(atPath: copy) // execv failed: carry on from here
}
runFromOwnCopy()

func quit(_ code: Int32) -> Never {
  if let ownCopy { unlink(ownCopy) }
  exit(code)
}
// A capture stream needs this process's WindowServer connection, which only
// AppKit sets up (without it: "Assertion failed: (did_initialize)"). No Dock
// icon, no menu bar.
_ = NSApplication.shared
NSApp.setActivationPolicy(.prohibited)

struct Options {
  var probe = false
  var request = false
  var pid: pid_t = 0
  var out = ""
  var status = ""
  var stop = ""
  var maxSeconds = 600.0
  var fps = 30
}

func parseOptions() -> Options {
  var o = Options()
  var args = Array(CommandLine.arguments.dropFirst())
  func next() -> String { args.isEmpty ? "" : args.removeFirst() }
  while !args.isEmpty {
    switch args.removeFirst() {
    case "--probe": o.probe = true
    case "--request": o.request = true
    case "--pid": o.pid = pid_t(next()) ?? 0
    case "--out": o.out = next()
    case "--status": o.status = next()
    case "--stop": o.stop = next()
    case "--max": o.maxSeconds = Double(next()) ?? o.maxSeconds
    case "--fps": o.fps = max(1, min(60, Int(next()) ?? 30))
    default: break
    }
  }
  return o
}

let options = parseOptions()
let nowMs = { Int64(Date().timeIntervalSince1970 * 1000) }

func jsonLine(_ value: [String: Any]) -> String {
  let data = (try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])) ?? Data("{}".utf8)
  return String(data: data, encoding: .utf8) ?? "{}"
}

var lastStatus: [String: Any] = [:]
func writeStatus(_ value: [String: Any]) {
  lastStatus = value
  let line = jsonLine(value)
  print(line)
  guard !options.status.isEmpty else { return }
  let tmp = options.status + ".tmp"
  try? line.write(toFile: tmp, atomically: false, encoding: .utf8)
  _ = rename(tmp, options.status)
}

func fail(_ code: String, _ message: String) -> Never {
  writeStatus(["state": "error", "code": code, "error": message, "at": nowMs()])
  quit(1)
}

func describe(_ error: Error) -> (String, String) {
  let text = "\(error.localizedDescription)"
  let ns = error as NSError
  // SCStreamError.userDeclined (-3801) and friends: no Screen Recording grant.
  if ns.domain == SCStreamErrorDomain && ns.code == -3801 || text.localizedCaseInsensitiveContains("declined") || text.localizedCaseInsensitiveContains("TCC") {
    return ("screen_recording_permission", text)
  }
  return ("capture_failed", "\(text) (\(ns.domain) \(ns.code))")
}

// The pid's windows, best first: on screen, titled (Studio's main window is
// "<place> - Roblox Studio"; its helper windows are untitled), then largest.
func windowsOf(_ pid: pid_t, in content: SCShareableContent) -> [SCWindow] {
  func rank(_ w: SCWindow) -> (Int, Int, CGFloat) {
    (w.isOnScreen ? 1 : 0, (w.title ?? "").isEmpty ? 0 : 1, w.frame.width * w.frame.height)
  }
  return content.windows
    .filter { $0.owningApplication?.processID == pid && $0.windowLayer == 0 && $0.frame.width >= 200 && $0.frame.height >= 150 }
    .sorted { rank($0) > rank($1) }
}

func shareableContent() async throws -> SCShareableContent {
  try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
}

// ------------------------------------------------------------------ probe

if options.probe {
  var allowed = CGPreflightScreenCaptureAccess()
  if !allowed && options.request { allowed = CGRequestScreenCaptureAccess() }
  var out: [String: Any] = ["allowed": allowed, "binary": CommandLine.arguments[0]]
  let semaphore = DispatchSemaphore(value: 0)
  Task {
    do {
      let content = try await shareableContent()
      out["listed"] = true
      if options.pid > 0 {
        out["windows"] = windowsOf(options.pid, in: content).map { w -> [String: Any] in
          ["id": Int(w.windowID), "title": w.title ?? "", "x": w.frame.origin.x, "y": w.frame.origin.y, "width": w.frame.width, "height": w.frame.height, "onScreen": w.isOnScreen]
        }
      }
    } catch {
      let (code, message) = describe(error)
      out["listed"] = false
      out["code"] = code
      out["error"] = message
    }
    semaphore.signal()
  }
  semaphore.wait()
  print(jsonLine(out))
  exit(0)
}

// ------------------------------------------------------------------ record

guard options.pid > 0, !options.out.isEmpty else { fail("usage", "--pid and --out are required") }

final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate {
  let queue = DispatchQueue(label: "rag.window-recorder")
  var stream: SCStream?
  var writer: AVAssetWriter?
  var input: AVAssetWriterInput?
  var width = 0
  var height = 0
  var frames = 0
  var dropped = 0
  var firstPts: CMTime?
  var lastPts: CMTime?
  var firstFrameAt: Int64 = 0
  var stopping = false
  var window: SCWindow?

  func start() async {
    let content: SCShareableContent
    do { content = try await shareableContent() } catch {
      let (code, message) = describe(error)
      fail(code, message)
    }
    guard let window = windowsOf(options.pid, in: content).first else {
      fail("no_window", "process \(options.pid) has no window to record (is Studio open, and not minimized?)")
    }
    self.window = window
    let filter = SCContentFilter(desktopIndependentWindow: window)
    let scale = CGFloat(filter.pointPixelScale)
    // Even sizes for H.264, and within what the hardware encoder takes.
    var w = Int((filter.contentRect.width * scale).rounded())
    var h = Int((filter.contentRect.height * scale).rounded())
    let fit = min(1.0, 4096.0 / Double(max(w, 1)), 2304.0 / Double(max(h, 1)))
    w = Int(Double(w) * fit) & ~1
    h = Int(Double(h) * fit) & ~1
    width = w
    height = h

    let config = SCStreamConfiguration()
    config.width = w
    config.height = h
    config.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(options.fps))
    config.pixelFormat = kCVPixelFormatType_32BGRA
    config.showsCursor = false
    config.queueDepth = 8
    config.ignoreShadowsSingleWindow = true
    config.scalesToFit = true

    do {
      let writer = try AVAssetWriter(outputURL: URL(fileURLWithPath: options.out), fileType: .mp4)
      let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264,
        AVVideoWidthKey: w,
        AVVideoHeightKey: h,
        AVVideoCompressionPropertiesKey: [
          AVVideoAverageBitRateKey: min(24_000_000, max(6_000_000, w * h * 4)),
          AVVideoExpectedSourceFrameRateKey: options.fps,
          AVVideoMaxKeyFrameIntervalKey: options.fps * 2,
          AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
        ],
      ])
      input.expectsMediaDataInRealTime = true
      writer.add(input)
      self.writer = writer
      self.input = input
    } catch {
      fail("writer_failed", "could not create \(options.out): \(error.localizedDescription)")
    }

    let stream = SCStream(filter: filter, configuration: config, delegate: self)
    do {
      try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
      try await stream.startCapture()
    } catch {
      let (code, message) = describe(error)
      fail(code, message)
    }
    self.stream = stream
    writeStatus(["state": "starting", "pid": Int(options.pid), "windowId": Int(window.windowID), "title": window.title ?? "", "width": w, "height": h, "at": nowMs()])

    // No complete frame within a few seconds: nothing will come.
    DispatchQueue.main.asyncAfter(deadline: .now() + 6) { [weak self] in
      guard let self else { return }
      self.queue.async {
        if self.frames == 0 && !self.stopping { fail("no_frames", "the window gave no frames in 6 s (minimized, or on a display that is asleep?)") }
      }
    }
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen, !stopping, sampleBuffer.isValid, let writer, let input else { return }
    guard let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
          let raw = attachments.first?[.status] as? Int, SCFrameStatus(rawValue: raw) == .complete else { return }
    let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
    if firstPts == nil {
      guard writer.startWriting() else { fail("writer_failed", writer.error?.localizedDescription ?? "startWriting failed") }
      writer.startSession(atSourceTime: pts)
      firstPts = pts
      firstFrameAt = nowMs()
      writeStatus(["state": "recording", "pid": Int(options.pid), "windowId": Int(window?.windowID ?? 0), "title": window?.title ?? "", "width": width, "height": height, "firstFrameAt": firstFrameAt, "at": nowMs()])
    }
    if input.isReadyForMoreMediaData {
      if input.append(sampleBuffer) { frames += 1; lastPts = pts } else { dropped += 1 }
    } else {
      dropped += 1
    }
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    let (code, message) = describe(error)
    queue.async { self.finish(error: (code, message)) }
  }

  func requestStop() {
    queue.async { self.finish(error: nil) }
  }

  func finish(error: (String, String)?) {
    if stopping { return }
    stopping = true
    // Past this the MP4 is lost anyway; exiting is what matters.
    DispatchQueue.main.asyncAfter(deadline: .now() + 20) {
      fail(error?.0 ?? "stuck", "the recorder could not finish its file within 20 s of stopping\(error.map { " (\($0.1))" } ?? "")")
    }
    let done: () -> Void = { [self] in
      guard let writer, let input, firstPts != nil else {
        if let error { fail(error.0, error.1) }
        fail("no_frames", "the window gave no frames")
      }
      if let lastPts { writer.endSession(atSourceTime: CMTimeAdd(lastPts, CMTime(value: 1, timescale: CMTimeScale(options.fps)))) }
      input.markAsFinished()
      writer.finishWriting {
        if writer.status != .completed {
          fail("writer_failed", writer.error?.localizedDescription ?? "the MP4 could not be finished")
        }
        let duration = (self.lastPts.map { CMTimeGetSeconds(CMTimeSubtract($0, self.firstPts!)) } ?? 0)
        var status: [String: Any] = ["state": "done", "ok": true, "path": options.out, "frames": self.frames, "dropped": self.dropped, "width": self.width, "height": self.height, "durationSeconds": duration, "firstFrameAt": self.firstFrameAt, "at": nowMs()]
        if let error { status["warning"] = "capture ended early: \(error.1)" }
        writeStatus(status)
        quit(0)
      }
    }
    // After an interrupted connection stopCapture may never call back (a
    // recorder waited on it for hours), so the file is finished either way.
    var finishing = false
    let once = { [self] in queue.async { if !finishing { finishing = true; done() } } }
    if let stream {
      stream.stopCapture { _ in once() }
      queue.asyncAfter(deadline: .now() + 3) { once() }
    } else {
      once()
    }
  }
}

let recorder = Recorder()
writeStatus(["state": "starting", "pid": Int(options.pid), "at": nowMs()])
Task { await recorder.start() }

for sig in [SIGTERM, SIGINT] {
  signal(sig, SIG_IGN)
  let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
  source.setEventHandler { recorder.requestStop() }
  source.resume()
  _ = Unmanaged.passRetained(source)
}
if !options.stop.isEmpty {
  Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in
    if FileManager.default.fileExists(atPath: options.stop) { recorder.requestStop() }
  }
}
// Studio closed: keep what was recorded.
Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in
  if kill(options.pid, 0) != 0 && errno == ESRCH { recorder.requestStop() }
}
DispatchQueue.main.asyncAfter(deadline: .now() + options.maxSeconds) { recorder.requestStop() }
// The last word: never outlive --max by much, whatever hangs.
DispatchQueue.main.asyncAfter(deadline: .now() + options.maxSeconds + 30) { fail("stuck", "the recorder was still running 30 s past --max") }
RunLoop.main.run()
