/** Images and video clips in task reports (Daniel 19.12.2026). An agent uploads the file's bytes
 * itself, so they never pass through a model or an MCP tool, and puts the answer's `markdown` on a
 * line of its own in the report body; the owner's reader shows it (webui tasks-report-media.js).
 *
 *   POST /api/v1/task_report_media   raw body, Content-Type png | jpeg | webp | gif | mp4,
 *                                    same credential as /api/v1/task_report_save (task-transport.ts)
 *                                    → { id, url, markdown, type, bytes }
 *   GET  /ui/report-media/<id>       the file for the UI session (Range for video, 206)
 *
 * Files stay on this machine next to the report store: <data dir>/report-media/<id>, never in the
 * vault. The id is the file name and comes only from the server ("rm-", 16 random hex digits, the
 * type's extension); nothing else resolves. Fixed limits: an image 8 MB, a clip 64 MB, all media
 * together 1 GB (room is promised before a body is read), four uploads at a time. Served no-store.
 * A medium no report and no undoable delete names any more leaves the disk at the next delete or
 * expired undo (task-reports.ts), or when an upload finds the store full; a fresh upload waits a day
 * for the report that names it. */
import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, rename, stat, unlink } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { sendJson } from "./http-util.js";
import { sniffMediaType } from "./media-type-sniff.js";
import { withPathLock } from "./path-lock.js";
import { getUiEnabled } from "./settings.js";
import { tasksEnabled } from "./tasks-enabled.js";
import { MEDIA_NAME } from "../webui/app/js/sections/tasks-reports-model.js";

export const REPORT_MEDIA_UPLOAD = "/api/v1/task_report_media";
const REPORT_MEDIA_URL = "/ui/report-media/";
const MB = 1024 * 1024;
export const REPORT_IMAGE_MAX_BYTES = 8 * MB;
const REPORT_VIDEO_MAX_BYTES = 64 * MB;
export const REPORT_MEDIA_TOTAL_BYTES = 1024 * MB;
/** How long an upload no report names yet is kept: the agent files the report after uploading. */
export const REPORT_MEDIA_GRACE_MS = 24 * 60 * 60 * 1000;

const KINDS: Record<string, { ext: string; max: number }> = {
  "image/png": { ext: "png", max: REPORT_IMAGE_MAX_BYTES },
  "image/jpeg": { ext: "jpg", max: REPORT_IMAGE_MAX_BYTES },
  "image/webp": { ext: "webp", max: REPORT_IMAGE_MAX_BYTES },
  "image/gif": { ext: "gif", max: REPORT_IMAGE_MAX_BYTES },
  "video/mp4": { ext: "mp4", max: REPORT_VIDEO_MAX_BYTES },
};
const TYPE_OF_EXT = Object.fromEntries(Object.entries(KINDS).map(([type, k]) => [k.ext, type]));
/** An upload still being received; a crashed one is swept like an unnamed medium. */
const PART = /^\.rm-[0-9a-f]{16}\.[a-z0-9]+\.part$/;

/** The media folder beside the task and report stores (ReportContext.path is the task store). */
export const reportMediaDir = (taskPath: string) => join(dirname(taskPath), "report-media");

const fail = (res: ServerResponse, status: number, code: string, error: string) =>
  sendJson(res, status, { error, code, retryable: status === 503, status });

/** The partial files of the uploads being received; their bytes are promised (see `reserved`). */
const partsInFlight = new Set<string>();

/** Bytes held by finished media and by what interrupted uploads left behind (#1808). */
async function usedBytes(dir: string): Promise<number> {
  let total = 0;
  for (const name of await readdir(dir)) {
    if (!MEDIA_NAME.test(name) && (!PART.test(name) || partsInFlight.has(name))) continue;
    total += await stat(join(dir, name)).then(
      (s) => s.size,
      () => 0
    );
  }
  return total;
}

/** Writes the body to `file` as it arrives; null once it passes `max` (nothing more is read). */
async function receive(req: IncomingMessage, file: string, max: number): Promise<number | null> {
  const fh = await open(file, "wx", 0o600);
  let size = 0;
  try {
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > max) return null;
      await fh.write(chunk);
    }
  } finally {
    await fh.close();
  }
  return size;
}

async function firstBytes(file: string): Promise<Buffer> {
  const fh = await open(file, "r");
  try {
    const { buffer, bytesRead } = await fh.read(Buffer.alloc(16), 0, 16, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/** Why a received file is refused, or null when it may stay. */
async function refusal(part: string, size: number, declared: string) {
  if (size === 0) return [400, "validation", "empty body"] as const;
  if (sniffMediaType(await firstBytes(part)) !== declared)
    return [415, "unsupported_media_type", `the bytes are not ${declared}`] as const;
  return null;
}

/** Uploads received at once; more wait for a retry (503, retryable). */
export const REPORT_MEDIA_PARALLEL = 4;
/** Bytes promised to the uploads still being received, and how many run: the check against the
 *  total and the promise happen in one step under the folder's lock, so uploads side by side
 *  cannot pass the total together (the daemon is the only process that receives uploads). */
let reserved = 0;
let receiving = 0;
const STORE_FULL = "report media store full; deleting reports frees their media";

/** Promises `bytes` of the total before the body is read; why not, or null when promised. Fails
 *  closed on anything but a whole non-negative number of bytes. `measure` is the finished media's
 *  size (a test hands in its own to stage a race). */
export function reserveReportMedia(
  dir: string,
  bytes: number,
  measure: (dir: string) => Promise<number> = usedBytes
): Promise<string | null> {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return Promise.resolve("invalid upload size");
  return withPathLock(dir, async () => {
    if (receiving >= REPORT_MEDIA_PARALLEL) return "too many uploads at once; try again shortly";
    // The promises are read before the folder: an upload that finishes meanwhile is renamed before
    // it gives its promise back, so it counts twice at worst, never not at all.
    const promised = reserved;
    if ((await measure(dir)) + promised + bytes > REPORT_MEDIA_TOTAL_BYTES) return STORE_FULL;
    reserved += bytes;
    receiving++;
    return null;
  });
}

/** Gives back what reserveReportMedia promised; once per granted promise. */
export function releaseReportMedia(bytes: number): void {
  reserved -= bytes;
  receiving--;
}

/** POST /api/v1/task_report_media — call only after the task credential was checked. `sweep` removes
 *  media nothing names any more (task-reports.ts sweepMedia). */
export async function uploadReportMedia(
  req: IncomingMessage,
  res: ServerResponse,
  taskPath: string,
  sweep: () => Promise<void>
): Promise<void> {
  const declared = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  // own keys only: "constructor" or "__proto__" must not find something on Object.prototype
  const kind = Object.hasOwn(KINDS, declared) ? KINDS[declared] : undefined;
  if (!kind) return fail(res, 415, "unsupported_media_type", `Content-Type one of ${Object.keys(KINDS).join(", ")}`);
  const tooLarge = () => {
    res.setHeader("Connection", "close");
    fail(res, 413, "too_large", `at most ${kind.max / MB} MB for ${declared}`);
  };
  const length = Number(req.headers["content-length"] ?? NaN);
  if (length > kind.max) return tooLarge();
  const dir = reportMediaDir(taskPath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  // a declared length is all the body can be (Node holds the client to it); a chunked body may be the maximum
  const promised = Number.isInteger(length) && length >= 0 ? length : kind.max;
  let full = await reserveReportMedia(dir, promised);
  if (full === STORE_FULL) {
    await sweep();
    full = await reserveReportMedia(dir, promised);
  }
  if (full) {
    res.setHeader("Connection", "close");
    return fail(res, 503, "capacity", full);
  }
  const id = `rm-${randomBytes(8).toString("hex")}.${kind.ext}`;
  const partName = `.${id}.part`;
  const part = join(dir, partName);
  partsInFlight.add(partName);
  try {
    const size = await receive(req, part, kind.max);
    if (size === null) return tooLarge();
    const refused = await refusal(part, size, declared);
    if (refused) return fail(res, refused[0], refused[1], refused[2]);
    await rename(part, join(dir, id));
    const url = REPORT_MEDIA_URL + id;
    sendJson(res, 200, { id, url, markdown: `![](${url})`, type: declared, bytes: size });
  } finally {
    await unlink(part).catch(() => undefined);
    partsInFlight.delete(partName);
    releaseReportMedia(promised);
  }
}

/** One `bytes=` range of a file of `size` bytes (RFC 9110 §14): [start, end] inclusive,
 *  "unsatisfiable", or null to answer with the whole file (no range, an invalid one, or several). */
export function byteRange(header: string | undefined, size: number): [number, number] | "unsatisfiable" | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] !== "" && Number(m[1]) >= size) return "unsatisfiable";
  // "-n" is the last n bytes; "-0" asks for none
  const [start, end] =
    m[1] === "" ? [size - Number(m[2]), size - 1] : [Number(m[1]), m[2] === "" ? size - 1 : Number(m[2])];
  if (start > end) return m[1] === "" ? "unsatisfiable" : null;
  return [Math.max(0, start), Math.min(end, size - 1)];
}

/** GET|HEAD /ui/report-media/<id> — call only after the UI session gate. */
async function serveReportMedia(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  taskPath: string
): Promise<void> {
  const id = pathname.slice(REPORT_MEDIA_URL.length);
  if ((method !== "GET" && method !== "HEAD") || !MEDIA_NAME.test(id)) return fail(res, 404, "not_found", "not found");
  const file = join(reportMediaDir(taskPath), id);
  const size = await stat(file).then(
    (s) => (s.isFile() ? s.size : null),
    () => null
  );
  if (size === null) return fail(res, 404, "not_found", "not found");
  const range = byteRange(req.headers.range, size);
  // no-store as everywhere behind the sign-in: nothing stays readable in the browser cache after a
  // sign-out. Seeking in a clip asks for ranges anew and does not need a cache.
  const headers = {
    "Content-Type": TYPE_OF_EXT[id.slice(id.lastIndexOf(".") + 1)]!,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (range === "unsatisfiable") {
    res.writeHead(416, { ...headers, "Content-Range": `bytes */${size}` });
    res.end();
    return;
  }
  const [start, end] = range ?? [0, size - 1];
  res.writeHead(range ? 206 : 200, {
    ...headers,
    "Content-Length": end - start + 1,
    ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
  });
  if (method === "HEAD") {
    res.end();
    return;
  }
  // pipeline closes the file when the client goes away mid-clip (seeking cancels ranges all the time)
  await pipeline(createReadStream(file, { start, end }), res).catch(() => undefined);
}

/** Returns true when the request belongs to /ui/report-media/ (with the web UI and tasks on). */
export function dispatchReportMedia(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  url: string,
  taskPath: string,
  settingsPath?: string
): boolean {
  const pathname = url.split("?", 1)[0]!;
  if (!pathname.startsWith(REPORT_MEDIA_URL)) return false;
  (async () => {
    if (!tasksEnabled() || !(await getUiEnabled(settingsPath))) return fail(res, 404, "not_found", "not found");
    await serveReportMedia(req, res, method, pathname, taskPath);
  })().catch(() => {
    if (!res.headersSent) fail(res, 500, "unavailable", "report media error");
    else res.destroy();
  });
  return true;
}

/** Removes every medium `inUse` does not hold: at once when `released` names it (its last report is
 *  gone for good), otherwise once it is older than the grace period. Leftover partial uploads go the
 *  same way; the grace period is far longer than a request may take to arrive (Node's requestTimeout),
 *  so none that is still being received is hit. Never fails: what stays is tried again next time. */
export async function sweepReportMedia(
  taskPath: string,
  inUse: ReadonlySet<string>,
  released: ReadonlySet<string>,
  now: number
): Promise<void> {
  const dir = reportMediaDir(taskPath);
  const names = await readdir(dir).catch(() => [] as string[]);
  for (const name of names) {
    const medium = MEDIA_NAME.test(name);
    if ((!medium && !PART.test(name)) || inUse.has(name)) continue;
    const file = join(dir, name);
    const old = await stat(file).then(
      (s) => now - s.mtimeMs > REPORT_MEDIA_GRACE_MS,
      () => false
    );
    if (old || (medium && released.has(name))) await unlink(file).catch(() => undefined);
  }
}
