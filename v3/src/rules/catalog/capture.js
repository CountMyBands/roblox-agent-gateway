// @ts-check
// Seeing what Studio shows. No rules left here: recording video on a machine is
// the video_capture tool switch there (tools.disabled, per machine). Its own
// rule, recordings.allowed, was retired 2026-12-04 (the user: "remove settings that
// are already other settings"); store.js migrates a stored "off" onto the switch.
// That agents never use a machine's real mouse or keyboard, screenshots,
// saved images and the Mac focus guard and permissions window are fixed in
// src/constants/capture.js.

export default [];
