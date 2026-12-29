// Images and video clips in task reports (Daniel 19.12.2026): an agent uploads the bytes with its
// task credential to /api/v1/task_report_media, the UI session reads them at /ui/report-media/<id>
// (with Range for video), and a medium leaves the disk once no report names it any more.
import "./tasks-opt-in.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, request, type IncomingHttpHeaders } from "node:http";
import { once } from "node:events";
import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, open, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mintTaskCredential } from "../src/task-auth.js";
import { callTaskCrud } from "../src/task-service.js";
import { dispatchTaskHttp } from "../src/task-transport.js";
import { mutateSettings } from "../src/settings.js";
import { applySettingChanges } from "../src/settings-registry.js";
import { writeAppRecord } from "../src/app-record-store.js";
import {
  byteRange,
  dispatchReportMedia,
  reportMediaDir,
  REPORT_IMAGE_MAX_BYTES,
  REPORT_MEDIA_GRACE_MS,
  REPORT_MEDIA_PARALLEL,
  releaseReportMedia,
  reserveReportMedia,
  REPORT_MEDIA_TOTAL_BYTES,
} from "../src/task-report-media.js";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("png-body")]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("jpeg-body")]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([9, 0, 0, 0]), Buffer.from("WEBPwebp-body")]);
const GIF = Buffer.from("GIF89a-gif-body");
/** An MP4 start (ftyp box, brand isom) and 1000 more bytes to seek in. */
const MP4 = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from("ftypisom"),
  Buffer.alloc(12),
  Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251)),
]);

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}
function send(base: string, method: string, path: string, headers: Record<string, string>, body?: Buffer | Buffer[]) {
  return new Promise<Answer>((resolve, reject) => {
    // path as given, not normalised the way a URL would be: traversal must reach the server
    const { hostname, port } = new URL(base);
    const req = request({ hostname, port, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    for (const part of Array.isArray(body) ? body : body ? [body] : []) req.write(part);
    req.end();
  });
}
const json = (a: Answer) => JSON.parse(a.body.toString("utf8"));
/** The fields of the report answers these tests read. */
interface Saved {
  id: string;
  body?: string;
  hints?: string[];
  restorable_until?: number;
}

async function fixture(t: { after: (fn: () => Promise<void>) => void }, undo = "10m") {
  const root = await mkdtemp(join(tmpdir(), "task-report-media-"));
  let now = Date.now();
  const settingsPath = join(root, "cli-settings.json");
  await mutateSettings(settingsPath, (s) =>
    applySettingChanges({ ...s, ui: { enabled: true } }, { "tasks.reportUndo": undo })
  );
  const ctx = { path: join(root, "tasks.json"), authPath: join(root, "auth.json"), settingsPath, now: () => now };
  const agent = await mintTaskCredential(ctx.authPath, { actor_id: "claude", domains: ["personal"], role: "agent" });
  const auth = `Bearer ${agent.token}`;
  const server = createServer((req, res) => {
    if (dispatchTaskHttp(req, res, req.method!, req.url!, ctx)) return;
    if (dispatchReportMedia(req, res, req.method!, req.url!, ctx.path, settingsPath)) return;
    res.writeHead(418);
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const upload = (type: string, body: Buffer | Buffer[], headers: Record<string, string> = {}) =>
    send(base, "POST", "/api/v1/task_report_media", { authorization: auth, "content-type": type, ...headers }, body);
  const get = (path: string, headers: Record<string, string> = {}, method = "GET") => send(base, method, path, headers);
  const call = (op: string, input: unknown) => callTaskCrud(ctx, auth, op as never, input) as Promise<Saved>;
  const files = async () => (await readdir(reportMediaDir(ctx.path)).catch(() => [] as string[])).sort();
  return { root, ctx, base, auth, upload, get, call, files, setNow: (v: number) => (now = v), now: () => now };
}

test("upload needs the task credential, like task_report_save; nothing is stored without it", async (t) => {
  const f = await fixture(t);
  const none = await send(f.base, "POST", "/api/v1/task_report_media", { "content-type": "image/png" }, PNG);
  assert.equal(none.status, 401);
  const wrong = await send(
    f.base,
    "POST",
    "/api/v1/task_report_media",
    { authorization: `Bearer ${"x".repeat(43)}`, "content-type": "image/png" },
    PNG
  );
  assert.equal(wrong.status, 401);
  const foreignHost = await send(
    f.base,
    "POST",
    "/api/v1/task_report_media",
    { host: "evil.example", authorization: "Bearer x", "content-type": "image/png" },
    PNG
  );
  assert.equal(foreignHost.status, 403);
  assert.deepEqual(await f.files(), []);
});

test("an image uploads, answers its id, url and Markdown line, and is served with type and nosniff", async (t) => {
  const f = await fixture(t);
  const up = await f.upload("image/png", PNG);
  assert.equal(up.status, 200);
  const answer = json(up);
  assert.match(answer.id, /^rm-[0-9a-f]{16}\.png$/);
  assert.equal(answer.url, `/ui/report-media/${answer.id}`);
  assert.equal(answer.markdown, `![](/ui/report-media/${answer.id})`);
  assert.equal(answer.type, "image/png");
  assert.equal(answer.bytes, PNG.length);
  assert.deepEqual(await f.files(), [answer.id], "the file only, no partial upload left");

  const got = await f.get(answer.url);
  assert.equal(got.status, 200);
  assert.deepEqual(got.body, PNG);
  assert.equal(got.headers["content-type"], "image/png");
  assert.equal(got.headers["x-content-type-options"], "nosniff");
  assert.equal(got.headers["accept-ranges"], "bytes");
  assert.equal(got.headers["cache-control"], "no-store", "nothing stays in the browser cache after sign-out");

  for (const [type, bytes, ext] of [
    ["image/jpeg", JPEG, "jpg"],
    ["image/webp", WEBP, "webp"],
    ["image/gif", GIF, "gif"],
    ["video/mp4", MP4, "mp4"],
  ] as const) {
    const other = json(await f.upload(`${type}; charset=binary`, bytes));
    assert.match(other.id, new RegExp(`^rm-[0-9a-f]{16}\\.${ext}$`));
    assert.equal((await f.get(other.url)).headers["content-type"], type);
  }
});

test("the type is checked by magic bytes; SVG, HTML and mismatches are refused and leave nothing", async (t) => {
  const f = await fixture(t);
  for (const [type, body] of [
    ["image/svg+xml", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")],
    ["text/html", Buffer.from("<html><script>alert(1)</script>")],
    ["application/octet-stream", PNG],
    ["video/quicktime", MP4],
    ["image/png", JPEG],
    ["image/webp", Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt ")])],
    ["image/jpeg", Buffer.from("<html>not a jpeg</html>")],
    ["video/mp4", Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic"), Buffer.alloc(20)])],
    ["video/mp4", Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from("ftypqt  "), Buffer.alloc(20)])],
  ] as const) {
    const res = await f.upload(type, body);
    assert.equal(res.status, 415, `${type} ${body.subarray(0, 12).toString("latin1")}`);
    assert.equal(json(res).code, "unsupported_media_type");
  }
  const empty = await f.upload("image/png", Buffer.alloc(0));
  assert.equal(empty.status, 400);
  assert.deepEqual(await f.files(), []);
});

test("size limits: a declared length over the limit is refused unread, a longer stream is cut off", async (t) => {
  const f = await fixture(t);
  const declared = await f.upload("image/png", PNG, { "content-length": String(REPORT_IMAGE_MAX_BYTES + 1) });
  assert.equal(declared.status, 413);
  // chunked, without a length: read until the limit, then refused; no file stays
  const chunk = Buffer.alloc(1024 * 1024);
  const streamed = await f.upload(
    "image/png",
    [PNG, ...Array.from({ length: REPORT_IMAGE_MAX_BYTES / chunk.length + 1 }, () => chunk)],
    { "transfer-encoding": "chunked" }
  );
  assert.equal(streamed.status, 413);
  assert.equal(json(streamed).code, "too_large");
  assert.deepEqual(await f.files(), []);
});

test("all media together are capped: past 1 GB a new upload is refused as capacity", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.upload("image/png", PNG)).status, 200);
  // a sparse file stands in for a full store
  const fh = await open(join(reportMediaDir(f.ctx.path), "rm-00000000000000ff.mp4"), "w");
  await fh.truncate(REPORT_MEDIA_TOTAL_BYTES - PNG.length);
  await fh.close();
  const full = await f.upload("image/png", PNG);
  assert.equal(full.status, 503);
  assert.equal(json(full).code, "capacity");
  assert.equal((await f.files()).length, 2);
});

/** Puts a sparse file of `bytes` into the media folder, `ageMs` old. */
async function plant(dir: string, name: string, bytes: number, ageMs = 0) {
  await mkdir(dir, { recursive: true });
  const fh = await open(join(dir, name), "w");
  await fh.truncate(bytes);
  await fh.close();
  const at = new Date(Date.now() - ageMs);
  await utimes(join(dir, name), at, at);
}
const PART_LEFT = ".rm-00000000000000aa.mp4.part";
const OLD = REPORT_MEDIA_GRACE_MS + 60_000;

test("#1808: what an interrupted upload left counts towards the total until it is swept", async (t) => {
  const f = await fixture(t);
  const dir = reportMediaDir(f.ctx.path);
  await plant(dir, PART_LEFT, REPORT_MEDIA_TOTAL_BYTES);
  const full = await f.upload("image/png", PNG);
  assert.equal(full.status, 503);
  assert.equal(json(full).code, "capacity");
  assert.deepEqual(await f.files(), [PART_LEFT], "too fresh to be removed");
});

test("#1808: a full store is swept before an upload is refused; named and fresh media stay", async (t) => {
  const f = await fixture(t);
  const dir = reportMediaDir(f.ctx.path);
  const { id: named } = json(await f.upload("image/png", PNG));
  await utimes(join(dir, named), new Date(Date.now() - OLD), new Date(Date.now() - OLD));
  await f.call("task_report_save", { title: "A", body: `![x](/ui/report-media/${named})`, origin: { client: "c" } });
  const { id: fresh } = json(await f.upload("image/jpeg", JPEG));
  await plant(dir, PART_LEFT, 64, OLD);
  await plant(dir, "rm-00000000000000ff.mp4", REPORT_MEDIA_TOTAL_BYTES, OLD);
  const up = await f.upload("image/png", PNG);
  assert.equal(up.status, 200, up.body.toString());
  assert.deepEqual(await f.files(), [named, fresh, json(up).id].sort());
});

test("#1808: deleting a report sweeps an old .part file and leaves a fresh one", async (t) => {
  const f = await fixture(t, "off");
  const dir = reportMediaDir(f.ctx.path);
  const freshPart = ".rm-00000000000000bb.png.part";
  await plant(dir, PART_LEFT, 64, OLD);
  await plant(dir, freshPart, 64);
  const r = await f.call("task_report_save", { title: "A", body: "x", origin: { client: "claude-code" } });
  await f.call("task_report_delete", { id: r.id });
  assert.deepEqual(await f.files(), [freshPart]);
});

test("Range: 206 with Content-Range for a part, the tail, 416 past the end, HEAD without a body", async (t) => {
  const f = await fixture(t);
  const { url } = json(await f.upload("video/mp4", MP4));
  const part = await f.get(url, { range: "bytes=0-99" });
  assert.equal(part.status, 206);
  assert.equal(part.headers["content-range"], `bytes 0-99/${MP4.length}`);
  assert.equal(part.headers["content-length"], "100");
  assert.deepEqual(part.body, MP4.subarray(0, 100));
  const open = await f.get(url, { range: "bytes=1000-" });
  assert.equal(open.status, 206);
  assert.deepEqual(open.body, MP4.subarray(1000));
  const tail = await f.get(url, { range: "bytes=-10" });
  assert.equal(tail.headers["content-range"], `bytes ${MP4.length - 10}-${MP4.length - 1}/${MP4.length}`);
  assert.deepEqual(tail.body, MP4.subarray(-10));
  const past = await f.get(url, { range: `bytes=${MP4.length}-` });
  assert.equal(past.status, 416);
  assert.equal(past.headers["content-range"], `bytes */${MP4.length}`);
  const several = await f.get(url, { range: "bytes=0-1,5-6" });
  assert.equal(several.status, 200, "several ranges: the whole file");
  assert.equal(several.body.length, MP4.length);
  const head = await f.get(url, { range: "bytes=0-1" }, "HEAD");
  assert.equal(head.status, 206);
  assert.equal(head.body.length, 0);
  assert.equal(head.headers["content-length"], "2");

  assert.deepEqual(byteRange("bytes=5-3", 100), null, "an invalid range is ignored");
  assert.deepEqual(byteRange("bytes=-0", 100), "unsatisfiable");
  assert.deepEqual(byteRange("bytes=-500", 100), [0, 99]);
  assert.deepEqual(byteRange("bytes=90-500", 100), [90, 99]);
  assert.deepEqual(byteRange("items=0-1", 100), null);
});

test("only server ids resolve: traversal, other names and other methods answer 404", async (t) => {
  const f = await fixture(t);
  const { id } = json(await f.upload("image/png", PNG));
  await writeFile(join(f.root, "secret.txt"), "secret");
  for (const path of [
    "/ui/report-media/../secret.txt",
    "/ui/report-media/..%2Fsecret.txt",
    "/ui/report-media/%2e%2e/secret.txt",
    `/ui/report-media/${id.toUpperCase()}`,
    `/ui/report-media/${id}/`,
    `/ui/report-media/.${id}.part`,
    "/ui/report-media/rm-0123456789abcdef.svg",
    "/ui/report-media/rm-0123456789abcdef.png",
    "/ui/report-media/",
  ]) {
    const res = await f.get(path);
    assert.equal(res.status, 404, path);
    assert.ok(!res.body.toString().includes("secret"), path);
  }
  assert.equal((await send(f.base, "DELETE", `/ui/report-media/${id}`, {})).status, 404);
  assert.equal((await f.get(`/ui/report-media/${id}?x=1`)).status, 200, "a query does not change the id");
});

test("with the web UI off, the media route answers 404", async (t) => {
  const f = await fixture(t);
  const { url } = json(await f.upload("image/png", PNG));
  await mutateSettings(f.ctx.settingsPath, (s) => ({ ...s, ui: { enabled: false } }));
  assert.equal((await f.get(url)).status, 404);
});

const lineOf = (id: string, caption = "Bild") => `![${caption}](/ui/report-media/${id})`;

test("the media reference survives the report text cleaning (redaction, control characters) unchanged", async (t) => {
  const f = await fixture(t);
  const { id: image } = json(await f.upload("image/png", PNG));
  const { id: clip } = json(await f.upload("video/mp4", MP4));
  const body = `# Ergebnis\n\n${lineOf(image, "Startseite")}\n\n${lineOf(clip, "Ablauf")}\n\nText mit /ui/report-media/${image} im Satz.`;
  const saved = await f.call("task_report_save", { title: "Mit Bildern", body, origin: { client: "claude-code" } });
  const read = await f.call("task_report_read", { id: saved.id });
  assert.equal(read.body, body);
  assert.equal(saved.hints, undefined, "no question hints for media lines");
});

test("deleting a report removes its media once it is gone for good, unless another report names them", async (t) => {
  const f = await fixture(t);
  const { id: own } = json(await f.upload("image/png", PNG));
  const { id: shared } = json(await f.upload("video/mp4", MP4));
  const { id: pending } = json(await f.upload("image/jpeg", JPEG));
  const a = await f.call("task_report_save", {
    title: "A",
    body: `${lineOf(own)}\n\n${lineOf(shared)}`,
    origin: { client: "claude-code" },
  });
  await f.call("task_report_save", { title: "B", body: `Siehe ${lineOf(shared)}`, origin: { client: "claude-code" } });

  // in the undo window the report can come back, with its media
  const deleted = await f.call("task_report_delete", { id: a.id });
  assert.ok(deleted.restorable_until);
  assert.deepEqual(await f.files(), [own, shared, pending].sort());
  await f.call("task_report_restore", { id: a.id });
  await f.call("task_report_delete", { id: a.id });

  // the window ends: the next list drops the trash entry and its own medium; the shared one stays,
  // and the fresh upload no report names yet waits for its report
  f.setNow(f.now() + 11 * 60 * 1000);
  await f.call("task_report_list", {});
  assert.deepEqual(await f.files(), [shared, pending].sort());

  // an upload no report ever named leaves after its grace period, at the next sweep
  const stale = new Date(Date.now() - REPORT_MEDIA_GRACE_MS - 60_000);
  await utimes(join(reportMediaDir(f.ctx.path), pending), stale, stale);
  const c = await f.call("task_report_save", { title: "C", body: "ohne Bild", origin: { client: "claude-code" } });
  await f.call("task_report_delete", { id: c.id });
  assert.deepEqual(await f.files(), [shared]);
});

test("with undo off, a deleted report's media go at once; an unreadable trash keeps every file", async (t) => {
  const f = await fixture(t, "off");
  const { id } = json(await f.upload("image/png", PNG));
  const r = await f.call("task_report_save", { title: "A", body: lineOf(id), origin: { client: "claude-code" } });
  await f.call("task_report_delete", { id: r.id });
  assert.deepEqual(await f.files(), []);

  const { id: kept } = json(await f.upload("image/png", PNG));
  const stale = new Date(Date.now() - REPORT_MEDIA_GRACE_MS - 60_000);
  await utimes(join(reportMediaDir(f.ctx.path), kept), stale, stale);
  // a trash this version cannot read
  writeAppRecord("task-report-trash", join(f.root, "task-report-trash.json"), JSON.stringify({ version: 2 }));
  const s = await f.call("task_report_save", { title: "S", body: "x", origin: { client: "claude-code" } });
  await f.call("task_report_delete", { id: s.id });
  assert.deepEqual(await f.files(), [kept], "nothing is removed while the trash cannot be read");
  assert.ok((await readFile(join(reportMediaDir(f.ctx.path), kept))).equals(PNG));
});

test("through the daemon's HTTP server: upload under /api/v1, read under /ui with the media types and Range", async () => {
  const { Vault, SearchIndex } = await import("@bastra-recall/core");
  const { startHttpServer } = await import("../src/http.js");
  const { Telemetry } = await import("../src/telemetry.js");
  const { setUiEnabled } = await import("../src/settings.js");
  const { taskAuthPath } = await import("../src/task-auth.js");
  const root = await mkdtemp(join(tmpdir(), "task-report-media-http-"));
  const vaultPath = join(root, "vault");
  await mkdir(vaultPath);
  const previous = process.env.BASTRA_TASKS_PATH;
  process.env.BASTRA_TASKS_PATH = join(root, "tasks.json");
  await setUiEnabled(true);
  const agent = await mintTaskCredential(taskAuthPath(), { actor_id: "claude", domains: ["personal"], role: "agent" });
  const vault = new Vault(vaultPath);
  await vault.init();
  const search = new SearchIndex(vault);
  search.start();
  const telemetry = new Telemetry();
  const handle = await startHttpServer({
    port: 0,
    vault,
    search,
    telemetry,
    version: "fixture",
    toolDeps: { vault, search, telemetry, vaultPath },
    documentWriteEnabled: false,
    embedding: { on: false, providerId: null, source: "none" },
    origin: { startedBy: "direct", envOrigin: "own", configFingerprint: "0123456789ab" },
    // the peer is the Mac account that owns the daemon
    localAccount: { platform: "darwin", euid: () => process.getuid!(), lookup: async () => process.getuid!() },
  });
  const base = `http://127.0.0.1:${handle.port}`;
  try {
    const anonymous = await send(base, "POST", "/api/v1/task_report_media", { "content-type": "video/mp4" }, MP4);
    assert.equal(anonymous.status, 401, anonymous.body.toString());
    const up = await send(
      base,
      "POST",
      "/api/v1/task_report_media",
      { authorization: `Bearer ${agent.token}`, "content-type": "video/mp4" },
      MP4
    );
    assert.equal(up.status, 200);
    const { url } = json(up);
    const part = await send(base, "GET", url, { range: "bytes=4-11" });
    assert.equal(part.status, 206);
    assert.equal(part.headers["content-type"], "video/mp4");
    assert.equal(part.body.toString("latin1"), "ftypisom");
    assert.equal((await send(base, "GET", "/ui/report-media/rm-0123456789abcdef.mp4", {})).status, 404);
  } finally {
    await handle.close();
    search.stop?.();
    if (previous === undefined) delete process.env.BASTRA_TASKS_PATH;
    else process.env.BASTRA_TASKS_PATH = previous;
  }
});

/** An upload whose body is still coming: headers and a first piece are sent, `finish` sends the rest. */
function slowUpload(base: string, headers: Record<string, string>, first: Buffer) {
  const { hostname, port } = new URL(base);
  const req = request({ hostname, port, path: "/api/v1/task_report_media", method: "POST", headers });
  const answer = new Promise<Answer>((resolve, reject) => {
    req.on("response", (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
  });
  req.write(first);
  return { answer, finish: (rest: Buffer) => req.end(rest) };
}

test("uploads side by side cannot pass the total together: room is promised before the body is read", async (t) => {
  const f = await fixture(t);
  const auth = { authorization: f.auth };
  await mkdir(reportMediaDir(f.ctx.path), { recursive: true });
  // room for one image at its maximum, not for two
  const fh = await open(join(reportMediaDir(f.ctx.path), "rm-00000000000000ff.mp4"), "w");
  await fh.truncate(REPORT_MEDIA_TOTAL_BYTES - REPORT_IMAGE_MAX_BYTES - 1024);
  await fh.close();
  const chunked = { ...auth, "content-type": "image/png", "transfer-encoding": "chunked" };
  const first = slowUpload(f.base, chunked, PNG);
  await new Promise((r) => setTimeout(r, 100)); // the first one holds its promise while it streams
  const second = await f.upload("image/png", PNG, { "transfer-encoding": "chunked" });
  assert.equal(second.status, 503);
  assert.equal(json(second).code, "capacity");
  first.finish(Buffer.from("rest"));
  assert.equal((await first.answer).status, 200);
  // the promise is given back: a small upload with its length fits again
  assert.equal((await f.upload("image/png", PNG)).status, 200);
});

test("at most a few uploads run at once; the next one is told to retry", async (t) => {
  const f = await fixture(t);
  const auth = f.auth;
  const headers = { authorization: auth, "content-type": "image/png", "content-length": String(PNG.length + 4) };
  const running = Array.from({ length: REPORT_MEDIA_PARALLEL }, () => slowUpload(f.base, headers, PNG));
  await new Promise((r) => setTimeout(r, 150));
  const extra = await f.upload("image/png", PNG);
  assert.equal(extra.status, 503);
  assert.equal(json(extra).retryable, true);
  for (const r of running) r.finish(Buffer.from("tail"));
  for (const r of running) assert.equal((await r.answer).status, 200);
  assert.equal((await f.upload("image/png", PNG)).status, 200, "free again once they are done");
});

test("a client that breaks off a clip mid-range leaves no open file behind", async (t) => {
  const f = await fixture(t);
  const { id } = json(await f.upload("video/mp4", MP4));
  // a clip far larger than the socket buffers, so every answer is cut off mid-stream
  const fh = await open(join(reportMediaDir(f.ctx.path), id), "a");
  await fh.truncate(32 * 1024 * 1024);
  await fh.close();
  const before = readdirSync("/dev/fd").length;
  const { hostname, port } = new URL(f.base);
  for (let i = 0; i < 20; i++)
    await new Promise<void>((resolve) => {
      const req = request({ hostname, port, path: `/ui/report-media/${id}`, headers: { range: "bytes=0-" } }, (res) => {
        assert.equal(res.statusCode, 206);
        res.once("data", () => {
          req.destroy();
          resolve();
        });
      });
      req.end();
    });
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(
    readdirSync("/dev/fd").length <= before + 2,
    `open descriptors ${before} → ${readdirSync("/dev/fd").length}`
  );
});

test("a Content-Type that names something inherited (constructor, __proto__, toString) is refused; the total still holds", async (t) => {
  const f = await fixture(t);
  for (const type of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"]) {
    const res = await f.upload(type, PNG, { "transfer-encoding": "chunked" });
    assert.equal(res.status, 415, type);
  }
  assert.deepEqual(await f.files(), []);
  // full store: still refused afterwards, nothing slipped past the total
  await mkdir(reportMediaDir(f.ctx.path), { recursive: true });
  const fh = await open(join(reportMediaDir(f.ctx.path), "rm-00000000000000ff.mp4"), "w");
  await fh.truncate(REPORT_MEDIA_TOTAL_BYTES);
  await fh.close();
  assert.equal((await f.upload("image/png", PNG, { "transfer-encoding": "chunked" })).status, 503);
  assert.equal((await f.upload("constructor", PNG, { "transfer-encoding": "chunked" })).status, 415);
});

test("reserving fails closed on a size that is not a whole non-negative number", async () => {
  const dir = await mkdtemp(join(tmpdir(), "task-report-media-reserve-"));
  for (const bad of [NaN, Number("12 MB"), -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 2])
    assert.equal(await reserveReportMedia(dir, bad), "invalid upload size", String(bad));
});

test("an upload finishing while another reserves is counted twice at worst, never not at all", async () => {
  const dir = await mkdtemp(join(tmpdir(), "task-report-media-race-"));
  const half = REPORT_MEDIA_TOTAL_BYTES / 2;
  // upload A holds a promise for half the total
  assert.equal(await reserveReportMedia(dir, half), null);
  // B looks at the folder before A's file is renamed into it; meanwhile A finishes and gives its promise back
  const refused = await reserveReportMedia(dir, half + 1, async () => {
    releaseReportMedia(half);
    return 0;
  });
  assert.match(String(refused), /store full/, "A's bytes still count for B");
  // and with A really gone, B fits
  assert.equal(await reserveReportMedia(dir, half + 1, async () => 0), null);
  releaseReportMedia(half + 1);
});
