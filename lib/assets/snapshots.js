import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const hash = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

export class Snapshots {
  constructor(dataDir) {
    this.root = path.join(dataDir, "snapshots");
  }

  capture(files, expectedHashes) {
    if (!files.length) return { files: [], fileHashes: [] };
    if (expectedHashes.length !== files.length) throw new Error("Missing media hashes; submit the request again.");
    const directory = path.join(this.root, crypto.randomUUID());
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const captured = [];
    try {
      for (const [index, file] of files.entries()) {
        const bytes = fs.readFileSync(file);
        if (hash(bytes) !== expectedHashes[index]) throw new Error("Media changed while preparing the request; submit it again.");
        const target = path.join(directory, `${index}-${path.basename(file)}`);
        fs.writeFileSync(target, bytes, { flag: "wx", mode: 0o600 });
        captured.push(target);
      }
      return { files: captured, fileHashes: [...expectedHashes] };
    } catch (error) {
      // Best effort: a scanner holding a half-written copy must not replace
      // the real error with an ENOTEMPTY.
      try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
      throw error;
    }
  }

  read(request) {
    return (request.files || []).map((file, index) => {
      const relative = path.relative(this.root, file);
      if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Media has no saved snapshot; submit the request again.");
      const bytes = fs.readFileSync(file);
      if (hash(bytes) !== request.fileHashes?.[index]) throw new Error("Saved media changed; submit the request again for review.");
      return bytes;
    });
  }
}
