import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";

export const isUuid = (value) =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export const VIDEO_MIME = Object.freeze({
  mp4: "video/mp4", mov: "video/quicktime", mkv: "video/x-matroska",
  webm: "video/webm", avi: "video/x-msvideo", m4v: "video/mp4",
});
export const MAX_CLIP_BYTES = 100 * 1024 * 1024;
export const IMAGE_MIME = Object.freeze({
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
  "image/heic": "heic", "image/heif": "heif",
});
export function videoExtension(ext, mime) {
  if (typeof ext !== "string" || typeof mime !== "string") return null;
  const normalized = ext.toLowerCase().replace(/^\./, "");
  return Object.hasOwn(VIDEO_MIME, normalized) && VIDEO_MIME[normalized] === mime
    ? normalized : null;
}
export function ownedClipPath(userId, storagePath) {
  if (!isUuid(userId) || typeof storagePath !== "string") return false;
  const parts = storagePath.split("/");
  if (parts.length !== 2 || parts[0] !== userId) return false;
  const [id, ext, ...extra] = parts[1].split(".");
  return extra.length === 0 && isUuid(id) && Object.hasOwn(VIDEO_MIME, ext);
}
export function uploadFilename(mime) {
  const ext = (Object.hasOwn(IMAGE_MIME, mime) ? IMAGE_MIME[mime] : null) || Object.keys(VIDEO_MIME).find(key => VIDEO_MIME[key] === mime);
  return ext ? `${randomUUID()}.${ext}` : null;
}

// Bounded, per-process fixed-window limiter. Use a shared store for multiple instances.
export function createRateLimiter({ limit, windowMs, maxKeys = 10000, key = req => req.ip, now = Date.now }) {
  const buckets = new Map();
  return (req, res, next) => {
    const time = now();
    if (buckets.size >= maxKeys) {
      for (const [id, bucket] of buckets) {
        if (bucket.reset <= time) buckets.delete(id);
      }
    }
    const id = key(req);
    let bucket = buckets.get(id);
    if (!bucket || bucket.reset <= time) {
      if (!bucket && buckets.size >= maxKeys) {
        res.set("Retry-After", String(Math.ceil(windowMs / 1000)));
        return res.status(429).json({ message: "Too many requests. Try again later." });
      }
      bucket = { count: 0, reset: time + windowMs };
      buckets.set(id, bucket);
    }
    if (++bucket.count > limit) {
      res.set("Retry-After", String(Math.max(1, Math.ceil((bucket.reset - time) / 1000))));
      return res.status(429).json({ message: "Too many requests. Try again later." });
    }
    return next();
  };
}

// A small signature check rejects obvious mismatches before processing files.
// This is not antivirus or a complete media decoder.
export function matchesMediaHeader(data, mime) {
  const tag = (start, end) => data.subarray(start, end).toString("ascii");
  if (mime === "image/jpeg") return data.length >= 3 && data[0] === 255 && data[1] === 216 && data[2] === 255;
  if (mime === "image/png") return data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mime === "image/webp") return tag(0, 4) === "RIFF" && tag(8, 12) === "WEBP";
  if (mime === "video/x-msvideo") return tag(0, 4) === "RIFF" && tag(8, 12) === "AVI ";
  if (mime === "video/webm" || mime === "video/x-matroska") return data.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163]));
  if (mime === "image/heic" || mime === "image/heif") return tag(4, 8) === "ftyp" && /^(heic|heix|hevc|hevx|mif1|msf1)$/.test(tag(8, 12));
  if (mime === "video/mp4" || mime === "video/quicktime") return ["ftyp", "moov", "mdat", "wide", "free"].includes(tag(4, 8));
  return false;
}
export async function validateMediaFile(path, mime) {
  const handle = await open(path, "r");
  try {
    const header = Buffer.alloc(32);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    return matchesMediaHeader(header.subarray(0, bytesRead), mime);
  } finally {
    await handle.close();
  }
}
