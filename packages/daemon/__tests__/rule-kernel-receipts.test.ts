/**
 * Owner decision 19.12.2026 (#1461 follow-up): a rule kernel the HTTP route
 * confirmed (finish with a non-empty additionalContext) counts as delivered to
 * that agent, so the next due delivery of an unchanged kernel is the short
 * reminder. SubagentStart's kernel counts as the worker's first full kernel.
 * Unconfirmed deliveries, unattributed callers, a changed kernel and a
 * compact/clear (also a subagent's own compact) bring the full text again.
 *
 * Runner: npm test (scripts/test-env.mjs isolates HOME and the logs).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatchLaneRoutes } from "../src/http-lane-routes.js";
import { runSessionLane } from "../src/session-lane.js";
import { kernelWorker } from "../src/hook-surface.js";
import { runSubagentStartLane } from "../src/subagent-start-lane.js";
import { RULE_KERNEL_TOOL_CALLS, type KernelCandidates } from "../src/rule-kernel.js";
import { loadSessionState, mutateSessionState } from "../src/session-state.js";
import { telemetrySession } from "../src/telemetry-session.js";

let root = "";
const saved: Record<string, string | undefined> = {};
before(async () => {
  root = await mkdtemp(join(tmpdir(), "bastra-kernel-receipts-"));
  for (const [key, value] of Object.entries({
    BASTRA_HOOK_STATE_DIR: join(root, "state"),
    BASTRA_LOG_PATH: join(root, "logs"),
    BASTRA_TELEMETRY: undefined,
  })) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});
after(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(root, { recursive: true, force: true });
});

const RULE = "Follow the receipt fixture rule.";
const catalogWith = (body: string): KernelCandidates => ({
  entries: [
    {
      id: "receipt-rule",
      title: "Receipt fixture",
      group: "explicit",
      body,
      updated: null,
      stale_status: "unknown",
      rulebook: "always",
      revision: null,
    },
  ],
  omitted: 0,
});
let catalog = catalogWith(RULE);
let kernelDelay = 0;
const kernel = async () => {
  if (kernelDelay) await new Promise((r) => setTimeout(r, kernelDelay));
  return catalog;
};

async function serve(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const server: Server = createServer((req, res) => {
    if (req.url === "/hook/session-context") {
      req.resume();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: { recalls: [], kernel: catalog } }));
      return;
    }
    if (!dispatchLaneRoutes(req, res, "POST", req.url ?? "", undefined, undefined, () => [], kernel)) {
      res.writeHead(404).end();
    }
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((ok) => server.close(() => ok()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

const context = (body: string): string =>
  (JSON.parse(body) as { hookSpecificOutput?: { additionalContext?: string } }).hookSpecificOutput?.additionalContext ??
  "";

async function post(url: string, path: string, payload: object, signal?: AbortSignal): Promise<string> {
  const response = await fetch(url + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ payload }),
    signal,
  });
  return context(await response.text());
}

const read = (session_id: string, actor: Record<string, unknown> = {}) => ({
  hook_event_name: "PreToolUse",
  session_id,
  bastra_client: "claude-code",
  tool_name: "Read",
  tool_input: { file_path: "/fixture.ts" },
  cwd: "/fixture",
  ...actor,
});

/** The next call of this actor is its due one. */
async function makeDue(sessionId: string, actor: Record<string, unknown>): Promise<void> {
  const worker = kernelWorker(actor);
  await mutateSessionState(sessionId, (s) => {
    if (worker === null) s.toolCalls = RULE_KERNEL_TOOL_CALLS - 1;
    else (s.agentToolCalls ??= {})[worker] = RULE_KERNEL_TOOL_CALLS - 1;
  });
}

const receipts = async (sessionId: string): Promise<string[]> =>
  Object.keys((await loadSessionState(sessionId)).constants ?? {}).filter((k) => k.startsWith("rule-kernel-seen:"));

/** Receipts are booked after the answer left the daemon; wait for the count. */
async function receiptsReach(sessionId: string, count: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if ((await receipts(sessionId)).length >= count) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`expected ${count} kernel receipts, have ${(await receipts(sessionId)).length}`);
}

async function ownRows(sessionId: string): Promise<Array<Record<string, unknown>>> {
  const logs = join(root, "logs");
  const rows: Array<Record<string, unknown>> = [];
  for (const file of (await readdir(logs).catch(() => [])).filter((f) => f.startsWith("events-")))
    for (const line of (await readFile(join(logs, file), "utf8")).split("\n").filter(Boolean))
      rows.push(JSON.parse(line) as Record<string, unknown>);
  return rows.filter((r) => r.session_id === telemetrySession(sessionId));
}

async function dueKernel(url: string, sessionId: string, actor: Record<string, unknown> = {}): Promise<string> {
  await makeDue(sessionId, actor);
  return post(url, "/hook/gate", read(sessionId, actor));
}

test("resuming with an unavailable catalog keeps the fallback and does not claim delivery of the full kernel", async (t) => {
  const url = await serve(t);
  const sessionId = "receipt-session-fallback";
  const start = async (source: "startup" | "resume") =>
    context(
      await runSessionLane(
        {
          hook_event_name: "SessionStart",
          session_id: sessionId,
          bastra_client: "claude-code",
          source,
          cwd: "/fixture",
        },
        url,
        undefined,
        async () => null
      )
    );
  catalog = { entries: [], omitted: 0, unavailable_sources: 1, fallback: true };
  try {
    assert.match(await start("startup"), /Catalog unavailable/);
    const resumed = await start("resume");
    assert.match(resumed, /Catalog unavailable/);
    assert.doesNotMatch(resumed, /unchanged=/);
    assert.deepEqual(await receipts(sessionId), []);
  } finally {
    catalog = catalogWith(RULE);
  }
  assert.match(await start("resume"), /Follow the receipt fixture rule/);
  assert.match(await start("resume"), /unchanged=/);
});

test("the main agent: a confirmed full kernel over HTTP is followed by the reminder", async (t) => {
  const url = await serve(t);
  const sid = "receipt-main";
  const first = await dueKernel(url, sid);
  assert.match(first, new RegExp(RULE.replace(/\./g, "\\.")));
  await receiptsReach(sid, 1);
  const second = await dueKernel(url, sid);
  assert.match(second, /<rule-kernel trigger="25 tool calls without a prompt" unchanged="[0-9a-f]{16}">/);
  assert.match(second, /list_rules\(\)/);
  assert.match(second, /load_memory\(id\)/);
  assert.ok(!second.includes(RULE));
});

test("a subagent: SubagentStart counts as its first full kernel, the first due gate delivery is the reminder", async (t) => {
  const url = await serve(t);
  const sid = "receipt-subagent-start";
  const worker = { agent_id: "receipt-worker", agent_type: "Explore" };
  const start = await post(url, "/hook/session", {
    hook_event_name: "SubagentStart",
    session_id: sid,
    bastra_client: "claude-code",
    cwd: "/fixture",
    ...worker,
  });
  assert.ok(start.includes(RULE), start);
  await receiptsReach(sid, 1);
  const due = await dueKernel(url, sid, worker);
  assert.match(due, /unchanged="[0-9a-f]{16}"/);
  assert.ok(!due.includes(RULE));
  // The main agent has no receipt from the worker's start: full text.
  assert.ok((await dueKernel(url, sid)).includes(RULE));
  // A second worker neither.
  assert.ok((await dueKernel(url, sid, { agent_id: "receipt-worker-2" })).includes(RULE));
});

test("SubagentStart writes a measurable row; the gate's reminder writes kernel_reminder_chars", async (t) => {
  const url = await serve(t);
  const sid = "receipt-telemetry";
  const worker = { agent_id: "telemetry-worker" };
  await post(url, "/hook/session", {
    hook_event_name: "SubagentStart",
    session_id: sid,
    bastra_client: "claude-code",
    ...worker,
  });
  await receiptsReach(sid, 1);
  const reminder = await dueKernel(url, sid, worker);
  const logs = join(root, "logs");
  let rows: Array<Record<string, unknown>> = [];
  for (let i = 0; i < 100; i++) {
    rows = [];
    for (const file of (await readdir(logs).catch(() => [])).filter((f) => f.startsWith("events-")))
      for (const line of (await readFile(join(logs, file), "utf8")).split("\n").filter(Boolean))
        rows.push(JSON.parse(line) as Record<string, unknown>);
    if (rows.some((r) => r.kind === "gate_hook_call" && r.kernel_reminder_chars !== undefined)) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  const startRow = rows.find((r) => r.kind === "subagent_start_hook_call");
  assert.ok(startRow, "a subagent_start_hook_call row");
  assert.equal(typeof startRow.kernel_chars, "number");
  assert.equal(startRow.hint_tokens_est, Math.ceil((startRow.kernel_chars as number) / 4));
  assert.deepEqual(startRow.kernel_ids, ["receipt-rule"]);
  assert.equal((startRow.dimensions as { agent?: string }).agent, "subagent");
  const reminderRow = rows.find((r) => r.kind === "gate_hook_call" && r.kernel_reminder_chars !== undefined);
  assert.ok(reminderRow, "a gate row with kernel_reminder_chars");
  assert.equal(reminderRow.kernel_reminder_chars, reminder.length);
  assert.equal(reminderRow.hint_tokens_est, Math.ceil(reminder.length / 4));
});

test("an unconfirmed delivery (the client went away before the answer) books nothing: full text again", async (t) => {
  const url = await serve(t);
  const sid = "receipt-aborted";
  await makeDue(sid, {});
  // Below the catalog budget (150 ms): the kernel is rendered, only the answer is lost.
  kernelDelay = 80;
  try {
    const abort = new AbortController();
    const pending = post(url, "/hook/gate", read(sid), abort.signal).catch(() => "aborted");
    await new Promise((r) => setTimeout(r, 20));
    abort.abort();
    assert.equal(await pending, "aborted");
    // Let the lane finish into the closed response.
    await new Promise((r) => setTimeout(r, 300));
  } finally {
    kernelDelay = 0;
  }
  // #1817: the row says what was attempted; the ledger books no tokens for it.
  const rows = await ownRows(sid);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.delivered, false);
  assert.ok((rows[0]!.kernel_chars as number) > 0);
  assert.equal(rows[0]!.hint_tokens_est, 0);
  await mutateSessionState(sid, () => {});
  assert.deepEqual(await receipts(sid), [], "no receipt for an answer that never finished");
  assert.equal((await loadSessionState(sid)).toolCalls, RULE_KERNEL_TOOL_CALLS, "the calls went back on the count");
  const next = await post(url, "/hook/gate", read(sid));
  assert.ok(next.includes(RULE), "the next due delivery is full");
});

test("unattributed callers always get the full text", async (t) => {
  const url = await serve(t);
  const sid = "receipt-unattributed";
  const actor = { bastra_client: undefined };
  assert.ok((await dueKernel(url, sid, actor)).includes(RULE));
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(await receipts(sid), []);
  assert.ok((await dueKernel(url, sid, actor)).includes(RULE));
});

test("a changed kernel brings the full text again", async (t) => {
  const url = await serve(t);
  const sid = "receipt-changed";
  await dueKernel(url, sid);
  await receiptsReach(sid, 1);
  catalog = catalogWith("Follow the revised receipt fixture rule.");
  try {
    assert.match(await dueKernel(url, sid), /revised receipt fixture rule/);
  } finally {
    catalog = catalogWith(RULE);
  }
});

test("compact or clear drop every receipt; a subagent's own compact SessionStart does too", async (t) => {
  const url = await serve(t);
  for (const [sid, actor, source] of [
    ["receipt-compact-main", {}, "compact"],
    ["receipt-clear-main", {}, "clear"],
    ["receipt-compact-worker", { agent_id: "compacting-worker" }, "compact"],
  ] as const) {
    await dueKernel(url, sid, actor);
    await receiptsReach(sid, 1);
    assert.match(await dueKernel(url, sid, actor), /unchanged=/);
    // The post-compaction SessionStart (with agent_id when a subagent compacts).
    // The daemon address is unreachable: the lane degrades, the reset still runs.
    await runSessionLane(
      {
        hook_event_name: "SessionStart",
        source,
        session_id: sid,
        cwd: "/fixture",
        bastra_client: "claude-code",
        ...actor,
      } as never,
      "http://127.0.0.1:9",
      undefined,
      async () => null
    );
    assert.deepEqual(await receipts(sid), [], `${source} drops the receipts`);
    assert.ok((await dueKernel(url, sid, actor)).includes(RULE), `${source}: full text again`);
  }
});

/** The settled receipt of one actor, after the confirmed booking of its last delivery. */
async function receiptSettles(sessionId: string, check: (value: string | undefined) => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const constants = (await loadSessionState(sessionId)).constants ?? {};
    const key = Object.keys(constants).find((k) => k.startsWith("rule-kernel-seen:"));
    if (check(key === undefined ? undefined : constants[key])) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail("the kernel receipt did not settle");
}

test("a subagent gets the full text again on every fourth due delivery; fingerprint change and compact reset it", async (t) => {
  const url = await serve(t);
  const sid = "receipt-worker-safety";
  const worker = { agent_id: "safety-worker" };
  await post(url, "/hook/session", {
    hook_event_name: "SubagentStart",
    session_id: sid,
    bastra_client: "claude-code",
    ...worker,
  });
  await receiptsReach(sid, 1);
  // SubagentStart is full delivery no. 0; then short, short, short, full, short …
  const seenKinds: string[] = [];
  for (let i = 0; i < 8; i++) {
    const text = await dueKernel(url, sid, worker);
    seenKinds.push(text.includes(RULE) ? "full" : /unchanged=/.test(text) ? "short" : "none");
    const reminders = (seenKinds.length - seenKinds.lastIndexOf("full") - 1) % 4;
    // Wait until this delivery's confirmed booking is in the receipt.
    await receiptSettles(
      sid,
      (v) => v !== undefined && (reminders === 0 ? !v.includes("+") : v.endsWith(`+${reminders}`))
    );
  }
  assert.deepEqual(seenKinds, ["short", "short", "short", "full", "short", "short", "short", "full"]);

  // A changed kernel resets the run: full, then short again.
  assert.match(await dueKernel(url, sid, worker), /unchanged=/);
  await receiptSettles(sid, (v) => v?.endsWith("+1") ?? false);
  catalog = catalogWith("Follow the revised safety fixture rule.");
  try {
    assert.match(await dueKernel(url, sid, worker), /revised safety fixture rule/);
    await receiptSettles(sid, (v) => v !== undefined && !v.includes("+"));
    assert.match(await dueKernel(url, sid, worker), /unchanged=/);
    await receiptSettles(sid, (v) => v?.endsWith("+1") ?? false);
  } finally {
    catalog = catalogWith(RULE);
  }

  // The subagent's compact drops the receipt: full, then the run starts over.
  await runSessionLane(
    {
      hook_event_name: "SessionStart",
      source: "compact",
      session_id: sid,
      cwd: "/fixture",
      bastra_client: "claude-code",
      ...worker,
    } as never,
    "http://127.0.0.1:9",
    undefined,
    async () => null
  );
  assert.ok((await dueKernel(url, sid, worker)).includes(RULE));
  await receiptSettles(sid, (v) => v !== undefined && !v.includes("+"));
  assert.match(await dueKernel(url, sid, worker), /unchanged=/);
});

test("the main agent keeps the reminder: no fourth-delivery safety", async (t) => {
  const url = await serve(t);
  const sid = "receipt-main-no-safety";
  await dueKernel(url, sid);
  await receiptsReach(sid, 1);
  for (let i = 0; i < 5; i++) {
    assert.match(await dueKernel(url, sid), /unchanged=/, `due delivery ${i + 1}`);
    await new Promise((r) => setTimeout(r, 20));
  }
});

test("a delayed start receipt cannot return after the worker's context is compacted", async (t) => {
  const url = await serve(t);
  const sid = "receipt-start-racing-compact";
  const actor = { agent_id: "compacting-worker" };
  const bookings: Array<(delivered: boolean) => Promise<void>> = [];
  const start = await runSubagentStartLane(
    { hook_event_name: "SubagentStart", session_id: sid, ...actor },
    async () => catalogWith(RULE),
    async (book) => void bookings.push(book)
  );
  assert.ok(context(start).includes(RULE));
  assert.equal(bookings.length, 1);

  // The HTTP route defers the receipt after finish. Compact wins that race
  // and produces no replacement kernel when its context source is down.
  await runSessionLane(
    { hook_event_name: "SessionStart", source: "compact", session_id: sid, ...actor },
    "http://127.0.0.1:9",
    undefined,
    async () => null
  );
  await bookings[0]!(true);

  const due = await dueKernel(url, sid, actor);
  assert.ok(due.includes(RULE), due);
});
