/** The media type a file's first bytes prove (magic bytes), or null. Uploads are judged by this,
 *  never by the declared Content-Type alone (ui-backdrop.ts, task-report-media.ts). */
export function sniffMediaType(buf: Buffer): string | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP")
    return "image/webp";
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.toString("latin1", 0, 6))) return "image/gif";
  if (buf.length >= 12 && buf.toString("latin1", 4, 8) === "ftyp" && MP4_BRANDS.has(buf.toString("latin1", 8, 12)))
    return "video/mp4";
  return null;
}

/** Major brands of an MP4 file (ISO base media). QuickTime ("qt  "), 3GP and HEIF images carry the
 *  same box but other brands, and a browser's video element would not play them as MP4. */
const MP4_BRANDS = new Set(["isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "M4V ", "mmp4", "dash"]);
