// Every image a tool returns (screen_capture, capture_plugin_gui, ...) is
// written to disk on the hub and its path added to the result, so an agent
// that needs the file never decodes base64 through a shell. Those decode
// commands (PowerShell [IO.File]::WriteAllText / FromBase64String chunks) are
// what antivirus flags as malicious command lines.
//
// save_image then copies one of those saved images to a file the agent names
// (an attachments folder, a repo's docs), so it never needs a shell for that
// either.

import fs from "node:fs";
import path from "node:path";

const KEEP_MS = 7 * 24 * 60 * 60 * 1000; // saved images older than this are removed
const RECENT_LIMIT = 200; // saved images remembered for save_image's from_tool
const IMAGE_EXTS = new Map([[".png", "png"], [".jpg", "jpeg"], [".jpeg", "jpeg"]]);

export function createSavedImages({ dataRoot, now = () => Date.now() }) {
  const dir = path.join(dataRoot, "screenshots");
  const recent = []; // { tool, targetStudioId, file }, newest last
  let lastPrune = 0;
  const json = (value, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError });

  function prune() {
    if (now() - lastPrune < 60 * 60 * 1000) return;
    lastPrune = now();
    try {
      for (const name of fs.readdirSync(dir)) {
        const file = path.join(dir, name);
        try { if (now() - fs.statSync(file).mtimeMs > KEEP_MS) fs.rmSync(file, { force: true }); } catch {}
      }
    } catch {}
  }

  function remember(tool, args, file) {
    recent.push({ tool: String(tool), targetStudioId: args?.target_studio_id ? String(args.target_studio_id) : null, file });
    if (recent.length > RECENT_LIMIT) recent.splice(0, recent.length - RECENT_LIMIT);
  }

  // Adds a "saved to" line for each image in result.content that the tool
  // has not already saved itself (one whose structured result names a path).
  function save(tool, result, args = {}) {
    const content = result?.content;
    if (!Array.isArray(content)) return result;
    const ownPath = result.structuredContent?.path;
    if (ownPath) {
      if (typeof ownPath === "string" && content.some((item) => item?.type === "image")) remember(tool, args, ownPath);
      return result;
    }
    const images = content.filter((item) => item?.type === "image" && typeof item.data === "string" && item.data);
    if (!images.length) return result;
    const paths = [];
    try {
      fs.mkdirSync(dir, { recursive: true });
      const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
      const safeTool = String(tool).replace(/[^\w-]/g, "_");
      images.forEach((image, index) => {
        const ext = image.mimeType === "image/jpeg" ? "jpg" : "png";
        const suffix = images.length > 1 ? `-${index + 1}` : "";
        const file = path.join(dir, `${safeTool}-${stamp}${suffix}.${ext}`);
        fs.writeFileSync(file, Buffer.from(image.data, "base64"));
        paths.push(file);
      });
    } catch {
      return result;
    }
    for (const file of paths) remember(tool, args, file);
    prune();
    const note = paths.length === 1
      ? `Image saved at ${paths[0]}.`
      : `Images saved at ${paths.join(", ")}.`;
    const text = `${note} To keep, attach or show it, use save_image to copy it where you need it (or attach it by path); never decode or re-save the image through a shell.`;
    return { ...result, content: [...content, { type: "text", text }] };
  }

  function inside(file) {
    const rel = path.relative(dir, file);
    return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
  }

  // The format a file's first bytes say it is ("png", "jpeg"), or null.
  function formatOf(file) {
    try {
      const fd = fs.openSync(file, "r");
      const head = Buffer.alloc(4);
      try { fs.readSync(fd, head, 0, 4, 0); } finally { fs.closeSync(fd); }
      if (head.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return "png";
      if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpeg";
    } catch {}
    return null;
  }

  function saveImage(args = {}) {
    const hasSource = typeof args.source === "string" && Boolean(args.source.trim());
    const hasTool = typeof args.from_tool === "string" && Boolean(args.from_tool.trim());
    if (hasSource === hasTool) return json({ ok: false, error: "save_image needs exactly one of source (a path an image result gave) or from_tool (the tool whose newest image to copy)." }, true);

    let source;
    if (hasSource) {
      source = path.resolve(args.source.trim());
      if (!inside(source)) return json({ ok: false, error: `source must be an image the gateway saved, in ${dir}. Use the path from the tool result's "Image saved at" line.` }, true);
    } else {
      const tool = args.from_tool.trim();
      const studio = args.target_studio_id ? String(args.target_studio_id) : null;
      const match = [...recent].reverse().find((entry) => entry.tool === tool && (!studio || entry.targetStudioId === studio) && fs.existsSync(entry.file));
      if (!match) return json({ ok: false, error: `no saved image from ${tool}${studio ? ` on ${studio}` : ""} since the gateway started. Run the tool again, or pass source with the path its result gave.` }, true);
      source = match.file;
    }
    let stat;
    try { stat = fs.statSync(source); } catch { return json({ ok: false, error: `no saved image at ${source}; images older than 7 days are removed.` }, true); }
    if (!stat.isFile()) return json({ ok: false, error: `${source} is not a file.` }, true);

    const dest = typeof args.destination === "string" ? args.destination.trim() : "";
    if (!dest || !path.isAbsolute(dest)) return json({ ok: false, error: "destination must be an absolute path on the hub PC, ending in .png or .jpg." }, true);
    const destination = path.resolve(dest);
    const wanted = IMAGE_EXTS.get(path.extname(destination).toLowerCase());
    if (!wanted) return json({ ok: false, error: "destination must end in .png, .jpg or .jpeg." }, true);
    const format = formatOf(source);
    if (format && format !== wanted) return json({ ok: false, error: `the image is a ${format === "png" ? "PNG" : "JPEG"}; name the destination ${format === "png" ? ".png" : ".jpg"}.` }, true);
    if (destination === source) return json({ ok: true, path: destination, source, bytes: stat.size });
    if (fs.existsSync(destination) && args.overwrite !== true) return json({ ok: false, error: `${destination} already exists; pass overwrite: true to replace it.` }, true);
    try {
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(source, destination);
    } catch (error) {
      return json({ ok: false, error: `could not write ${destination}: ${error instanceof Error ? error.message : error}` }, true);
    }
    return json({ ok: true, path: destination, source, bytes: stat.size });
  }

  const TOOLS = [
    {
      name: "save_image",
      description: "Copy an image a tool returned (screen_capture, capture_plugin_gui, machine_screenshot, ...) to a file you name on the hub PC, e.g. an attachments folder or a repo's docs. Every image result already says where the gateway saved it; pass that path as source, or name the tool in from_tool (with target_studio_id to pick your own Studio's newest). Use this instead of any shell command to save or decode an image.",
      inputSchema: {
        type: "object",
        properties: {
          source: { type: "string", description: "The path from a tool result's \"Image saved at\" line (or machine_screenshot's path)." },
          from_tool: { type: "string", description: "Instead of source: copy the newest image this tool returned, e.g. 'screen_capture'." },
          target_studio_id: { type: "string", description: "With from_tool: only images taken of this Studio (machine-prefixed). Use it, since other agents take screenshots too." },
          destination: { type: "string", description: "Absolute path on the hub PC to write, ending in .png or .jpg to match the image. Folders are created." },
          overwrite: { type: "boolean", description: "Replace a file already at destination. Default false." },
        },
        required: ["destination"],
        additionalProperties: false,
      },
    },
  ];
  const toolNames = new Set(TOOLS.map((tool) => tool.name));

  async function handleTool(name, args) {
    if (name === "save_image") return saveImage(args || {});
    throw new Error(`Unknown image tool '${name}'.`);
  }

  return { dir, save, TOOLS, toolNames, handleTool };
}
