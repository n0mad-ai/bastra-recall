/** #1747: draft hints a search delivers are logged, registered and their use attributed. */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vault, SearchIndex } from "@bastra-recall/core";
import { captureDraft, draftFingerprint, draftId, listDrafts, type Draft } from "../src/draft-store.js";
import { draftVaultId } from "../src/draft-promote.js";
import { appendLaneDrafts } from "../src/draft-search.js";
import { recordDraftHints, recordDraftUse } from "../src/draft-use.js";
import { recallHandler } from "../src/recall-handler.js";
import { startHttpServer } from "../src/http.js";
import { Telemetry } from "../src/telemetry.js";
import { reportHinted } from "../src/hook-hinted.js";
import { createServer } from "node:http";
import { DAEMON_URL } from "../src/forwarder-daemon-client.js";
import { reportRecallDrafts } from "../src/mcp-forwarder-calls.js";
import { liveStatusline } from "../src/mcp-forwarder-statusline.js";

const quote = "The spectrometer calibration uses packet7.conf and tungsten reference lamps";
const clock = Date.now();
type Row = Record<string, unknown>;

async function isolated(fn: (ctx: { vault: Vault; row: Draft; logs: string }) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "bastra-1747-")),
    root = join(dir, "vault"),
    logs = join(dir, "logs");
  await mkdir(root);
  const env = {
    BASTRA_DRAFTS_PATH: join(dir, "drafts.json"),
    BASTRA_VAULT_PATH: root,
    BASTRA_LOG_PATH: logs,
    BASTRA_HOOK_STATE_DIR: join(dir, "sessions"),
    BASTRA_DRAFT_HINTS: "1",
    BASTRA_TELEMETRY: "1",
  };
  const previous = new Map(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  const vault = new Vault(root);
  await vault.init();
  const fp = draftFingerprint(quote);
  const row: Draft = {
    id: draftId("origin", 0, fp),
    fp,
    quote,
    kind: "typed",
    vault_id: await draftVaultId(root),
    evidence: [{ session_id: "origin", turn: 0, ts: clock }],
    created: clock,
    last_touched: clock,
    state: "open",
    surfaced: [],
    situation: { before: [], after: ["cat packet7.conf"], reads: [], lits: ["cat", "packet7.conf"] },
  };
  await captureDraft(row, clock);
  try {
    await fn({ vault, row, logs });
  } finally {
    await vault.stop();
    for (const [k, v] of previous)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
}

async function events(logs: string): Promise<Row[]> {
  const files = await readdir(logs).catch(() => [] as string[]);
  const rows: Row[] = [];
  for (const f of files.filter((f) => f.startsWith("events-")))
    for (const line of (await readFile(join(logs, f), "utf8")).split("\n")) if (line) rows.push(JSON.parse(line));
  return rows;
}

/** The draft events are written fire-and-forget; wait until `ready` holds. */
async function until(logs: string, ready: (rows: Row[]) => boolean): Promise<Row[]> {
  for (let i = 0; i < 100; i++) {
    const rows = await events(logs);
    if (ready(rows)) return rows;
    await new Promise((r) => setTimeout(r, 20));
  }
  return events(logs);
}

const kind = (rows: Row[], k: string) => rows.filter((r) => r.kind === k);
const act = (session: string) =>
  recordDraftUse({
    sessionId: session,
    toolName: "Bash",
    excerpt: "cat packet7.conf",
    exitCode: 0,
    now: Date.now() + 1,
  });

function deps(vault: Vault) {
  const search = new SearchIndex(vault);
  return { vault, search, telemetry: new Telemetry(), vaultPath: vault.root };
}

test("#1747 a REST search logs its drafts, registers them and attributes a later use to the search", () =>
  isolated(async ({ vault, row, logs }) => {
    const result = await recallHandler(deps(vault), { query: "spectrometer calibration" }, { session_id: "reader" });
    assert.deepEqual(
      (result as { draft_hits?: { id: string }[] }).draft_hits?.map((h) => h.id),
      [row.id],
      "the answer is unchanged"
    );
    let rows = await until(
      logs,
      (r) => kind(r, "draft_hint").length > 0 && kind(r, "draft_hint_registered").length > 0
    );
    const [hint] = kind(rows, "draft_hint");
    assert.equal(hint.via, "search");
    assert.deepEqual(hint.draft_ids, [row.id]);
    assert.equal(hint.draft_count, 1);
    assert.ok(typeof hint.draft_chars === "number" && hint.draft_chars > quote.length);
    assert.match(String(hint.session_id), /^s1_[a-f0-9]{32}$/, "coded session, never the raw id");
    assert.equal(hint.recall_id, kind(rows, "recall")[0]?.recall_id, "joins the search row");
    assert.equal(hint.unattributed, undefined);
    const [registered] = kind(rows, "draft_hint_registered");
    assert.deepEqual(registered.draft_ids, [row.id]);
    assert.equal(registered.via, "search");
    assert.equal(registered.session_id, hint.session_id);
    assert.deepEqual((await listDrafts())[0].surfaced, []);
    assert.equal(await act("other"), 0);
    await recallHandler(deps(vault), { query: "spectrometer calibration" }, { session_id: "reader" });

    assert.equal(await act("reader"), 1);
    rows = await until(logs, (r) => kind(r, "draft_hint_used").length > 0);
    const [used] = kind(rows, "draft_hint_used");
    assert.deepEqual(used.draft_ids, [row.id]);
    assert.equal(used.via, "search");
    assert.equal(used.session_id, hint.session_id);
    assert.equal(used.count, 1);
    assert.equal(await act("reader"), 0);
    assert.equal(kind(rows, "draft_hint_registered").length, 1);
    const [saved] = await listDrafts();
    assert.deepEqual(saved.surfaced, []);
    assert.equal(saved.last_touched, row.last_touched);
    assert.notEqual(await appendLaneDrafts("{}", "PreToolUse", "spectrometer calibration", "reader"), "{}");
    for (const r of rows.filter((r) => String(r.kind).startsWith("draft_")))
      assert.ok(!JSON.stringify(r).includes("tungsten"), "no draft text in the log");
  }));

test("#1747 a later hook keeps its own evidence without counting the same use twice", () =>
  isolated(async ({ vault, row, logs }) => {
    await recallHandler(deps(vault), { query: "spectrometer calibration" }, { session_id: "both" });
    assert.equal(await recordDraftHints([row.id], "both", "spectrometer calibration"), 1);
    assert.equal(await act("both"), 1);
    assert.ok((await listDrafts())[0].surfaced[0].used);
    const rows = await until(
      logs,
      (r) => kind(r, "draft_hint_used").length > 0 && kind(r, "draft_hint_registered").length > 0
    );
    for (const k of ["draft_hint_registered", "draft_hint_used"])
      assert.deepEqual(
        kind(rows, k).map((r) => r.via),
        ["search"]
      );
  }));

test("#1747 eval hints are marked and never register", () =>
  isolated(async ({ vault, logs }) => {
    await recallHandler(deps(vault), { query: "spectrometer calibration" }, { client: "eval", session_id: "eval" });
    const rows = await until(logs, (r) => kind(r, "draft_hint").length > 0);
    assert.equal(kind(rows, "draft_hint")[0].eval_run, true);
    assert.equal(await act("eval"), 0);
  }));

test("#1747 a search without session is logged as unattributed and registers nothing", () =>
  isolated(async ({ vault, row, logs }) => {
    await recallHandler(deps(vault), { query: "spectrometer calibration" });
    const rows = await until(logs, (r) => kind(r, "draft_hint").length > 0);
    const [hint] = kind(rows, "draft_hint");
    assert.deepEqual(hint.draft_ids, [row.id]);
    assert.equal(hint.unattributed, true);
    assert.equal(hint.session_id, undefined);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(kind(await events(logs), "draft_hint_registered").length, 0);
    assert.deepEqual((await listDrafts())[0].surfaced, []);
  }));

test("#1747 a batch search logs one delivery with its batch id; its phrasings log none", () =>
  isolated(async ({ vault, row, logs }) => {
    await recallHandler(
      deps(vault),
      { queries: ["spectrometer calibration", "tungsten reference lamps calibration"] },
      { session_id: "reader" }
    );
    const rows = await until(logs, (r) => kind(r, "draft_hint").length > 0 && kind(r, "recall").length >= 2);
    await new Promise((r) => setTimeout(r, 50));
    const hints = kind(await events(logs), "draft_hint");
    assert.equal(hints.length, 1);
    assert.deepEqual(hints[0].draft_ids, [row.id]);
    assert.equal(typeof hints[0].batch_id, "string");
    assert.equal(
      kind(rows, "recall").every((r) => r.batch_id === hints[0].batch_id),
      true
    );
  }));

test("#1829 draft_chars is measured in the representation the transport sends", () =>
  isolated(async ({ vault, logs }) => {
    const toolDeps = deps(vault);
    const search = toolDeps.search;
    search.start();
    const server = await startHttpServer({
      port: 0,
      vault,
      search,
      telemetry: toolDeps.telemetry,
      version: "fixture",
      toolDeps,
      documentWriteEnabled: false,
      embedding: { on: false, providerId: null, source: "none" },
    });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/api/v1/recall`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "spectrometer calibration" }),
      });
      const wire = await res.text();
      const [hint] = kind(await until(logs, (r) => kind(r, "draft_hint").length > 0), "draft_hint");
      const without = JSON.stringify({ ...JSON.parse(wire), draft_hits: undefined });
      assert.equal(hint.draft_chars, wire.length - without.length, "compact JSON on REST");

      const inProcess = await recallHandler(toolDeps, { query: "spectrometer calibration" });
      const second = kind(await until(logs, (r) => kind(r, "draft_hint").length > 1), "draft_hint")[1];
      assert.equal(
        second.draft_chars,
        JSON.stringify(inProcess, null, 2).length -
          JSON.stringify({ ...inProcess, draft_hits: undefined }, null, 2).length,
        "indented text on the MCP doors"
      );
    } finally {
      await server.close();
      search.stop();
    }
  }));

test("#1747 the stdio forwarder's report counts as a search delivery; a hook report stays a hook delivery", () =>
  isolated(async ({ vault, row, logs }) => {
    const search = new SearchIndex(vault);
    search.start();
    const telemetry = new Telemetry();
    const server = await startHttpServer({
      port: 0,
      vault,
      search,
      telemetry,
      version: "fixture",
      toolDeps: { vault, search, telemetry, vaultPath: vault.root },
      documentWriteEnabled: false,
      embedding: { on: false, providerId: null, source: "none" },
    });
    const url = `http://127.0.0.1:${server.port}`;
    const recall = (session: string) =>
      fetch(url + "/hook/recall", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "spectrometer calibration", session_id: session, hook_source: "mcp" }),
      }).then((r) => r.json());
    try {
      await recall("forwarded");
      await reportHinted(url, [], "forwarded", 500, {
        ids: [row.id],
        input: "spectrometer calibration",
        search: { chars: 321, recallId: "3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b" },
      });
      await recall("lane");
      await reportHinted(url, [], "lane", 500, { ids: [row.id], input: "spectrometer calibration" });
      let rows = await until(logs, (r) => kind(r, "draft_hint_registered").length >= 2);
      const hints = kind(rows, "draft_hint");
      assert.equal(hints.length, 1, "only the forwarded search writes a delivery row");
      assert.equal(hints[0].via, "search");
      assert.equal(hints[0].draft_chars, 321);
      assert.equal(hints[0].recall_id, "3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b");

      // #1828: a free-text recall_id stays out of the event.
      await reportHinted(url, [], "forwarded", 500, {
        ids: [row.id],
        input: "spectrometer calibration",
        search: { chars: 1, recallId: "synthetic free text" },
      });
      const after = kind(await until(logs, (r) => kind(r, "draft_hint").length >= 2), "draft_hint");
      assert.equal(after.length, 2);
      assert.equal(after[1].recall_id, undefined);
      assert.deepEqual(
        kind(rows, "draft_hint_registered")
          .map((r) => r.via)
          .sort(),
        ["hook", "search"]
      );

      assert.equal(await act("forwarded"), 1);
      assert.equal(await act("lane"), 1);
      rows = await until(logs, (r) => kind(r, "draft_hint_used").length >= 2);
      const used = kind(rows, "draft_hint_used");
      assert.deepEqual(used.map((r) => r.via).sort(), ["hook", "search"]);
      assert.equal(used.find((r) => r.via === "search")?.session_id, hints[0].session_id);
    } finally {
      await server.close();
      search.stop();
    }
  }));

test("#1747 the forwarder reports a recall answer's drafts with session, size and recall id", async () => {
  const bodies: Row[] = [];
  const daemon = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      bodies.push({ path: req.url, ...JSON.parse(raw) });
      res.end("{}");
    });
  });
  await new Promise<void>((r) => daemon.listen(Number(new URL(DAEMON_URL).port), "127.0.0.1", r));
  const previous = liveStatusline.cc_session_id;
  liveStatusline.cc_session_id = "cc-session";
  try {
    await reportHinted(DAEMON_URL.replace("http:", "https:"), [], "cc-session", 500, {
      ids: ["d-0123456789ab"],
      input: "private query",
      search: { chars: 100 },
    });
    assert.equal(bodies.length, 0, "a TLS endpoint must never receive the query over cleartext HTTP");
    const result = { hits: [], recall_id: "r-9", draft_hits: [{ id: "d-0123456789ab", quote: "q" }] };
    reportRecallDrafts({ queries: ["first phrasing", "second phrasing"] }, result);
    reportRecallDrafts({ query: "no drafts" }, { hits: [], recall_id: "r-10" });
    for (let i = 0; i < 100 && !bodies.length; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(bodies.length, 1, "an answer without drafts reports nothing");
    const [body] = bodies;
    assert.equal(body.path, "/hook/hinted");
    assert.deepEqual(body.ids, []);
    assert.equal(body.session_id, "cc-session");
    assert.deepEqual(body.draft_ids, ["d-0123456789ab"]);
    assert.equal(body.draft_input, "first phrasing second phrasing");
    assert.equal(body.draft_via, "search");
    assert.equal(body.recall_id, "r-9");
    assert.equal(
      body.draft_chars,
      JSON.stringify(result, null, 2).length - JSON.stringify({ ...result, draft_hits: undefined }, null, 2).length
    );
  } finally {
    liveStatusline.cc_session_id = previous;
    await new Promise((r) => daemon.close(r));
  }
});
