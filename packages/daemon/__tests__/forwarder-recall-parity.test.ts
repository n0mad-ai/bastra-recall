/**
 * #1727: the `recall` tool has two transports. REST runs `recallHandler`; the
 * stdio forwarder streams `/hook/recall` (`callRecallStreaming`). The same
 * arguments must have the same effect on both: the same accepted and refused
 * calls, the same default `k`, hits in the same order with REST's hit fields,
 * and the same answer fields. Owner decision 2026-11-30: every hit carries
 * the same fields on both (lean fields plus `matched_recall_when` and
 * `anchor_strength`), and a short or identifier-shaped tool query searches
 * hybrid on both; only the automatic hint lanes are routed to BM25. Conflict
 * flags and the default floor are deferred; hook lanes keep
 * their payload.
 *
 * A real daemon HTTP server over a temporary vault, BM25 only (no embedding
 * model) unless a test plugs in a fake dense arm, so scores are stable.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vault, SearchIndex } from "@bastra-recall/core";
import { startHttpServer } from "../src/http.js";
import { Telemetry } from "../src/telemetry.js";
import { recallHandler } from "../src/recall-handler.js";
import { measurePayload } from "../src/recall-budget.js";

function memo(id: string, body: string, reflex = false): string {
  return [
    "---",
    `id: ${id}`,
    `title: Note ${id}`,
    "type: lesson",
    `summary: ${body}`,
    "topic_path:",
    "  - test",
    "tags:",
    "  - test",
    "scope: fixture",
    ...(reflex ? ["recall_mode: reflex"] : []),
    "created: 2026-01-01",
    "updated: 2026-01-02",
    "---",
    "",
    body,
    "",
  ].join("\n");
}

type Hit = { id: string; score: number } & Record<string, unknown>;

/** The forwarder's dense-arm deadline (`BASTRA_MCP_VECTOR_DEADLINE_MS` default). */
const FORWARDER_DEADLINE_MS = 1500;
type Result = { hits: Hit[]; reflex_hits?: Hit[] } & Record<string, unknown>;

// The forwarder reads its daemon URL once at import, so all tests share one server.
let ctx: Awaited<ReturnType<typeof setup>>;
before(async () => {
  ctx = await setup();
});
after(async () => {
  await ctx.close();
});

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "bastra-fwd-parity-"));
  await writeFile(join(dir, "deploy-a.md"), memo("deploy-a", "deploy release branch smoke test tag deploy release"));
  await writeFile(join(dir, "deploy-b.md"), memo("deploy-b", "deploy release checklist"));
  await writeFile(join(dir, "deploy-c.md"), memo("deploy-c", "release rollback notes and many other words here"));
  // Wired but weakly matching: below the top-k cut, served as a pool reflex.
  await writeFile(join(dir, "reflex.md"), memo("reflex", "unrelated coffee words and one release", true));
  // #1760: more matches than any budget-free answer of `k` holds.
  for (let i = 1; i <= 22; i++)
    await writeFile(
      join(dir, `ledger-${i}.md`),
      memo(`ledger-${i}`, `ledger audit entry ${i} for quarterly ledger review`)
    );
  const vault = new Vault(dir);
  await vault.init();
  const search = new SearchIndex(vault);
  search.start();
  const telemetry = new Telemetry();
  const toolDeps = { vault, search, telemetry, vaultPath: dir };
  const handle = await startHttpServer({
    port: 0,
    vault,
    search,
    telemetry,
    version: "test",
    toolDeps,
    documentWriteEnabled: false,
    embedding: { on: false, providerId: null, source: "none" },
  });
  process.env.BASTRA_DAEMON_URL = `http://127.0.0.1:${handle.port}`;
  const { callRecallStreaming } = await import("../src/mcp-forwarder-calls.js");
  return {
    port: handle.port,
    search,
    close: async () => {
      search.stop();
      await vault.stop?.();
      await handle.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
    rest: async (args: Record<string, unknown>) => (await recallHandler(toolDeps, args)) as unknown as Result,
    forwarder: async (args: Record<string, unknown>) =>
      (await callRecallStreaming(args, () => undefined)) as unknown as Result,
  };
}

const ids = (r: Result) => r.hits.map((h) => h.id);
const reflexIds = (r: Result) => (r.reflex_hits ?? []).map((h) => h.id);

test("#1727: min_score drops the same hits and reflexes on both transports", async () => {
  const { rest, forwarder } = ctx;
  const unfloored = await rest({ query: "deploy release", k: 2, min_score: 0 });
  assert.equal(unfloored.hits.length, 2, "fixture: two ranked hits");
  assert.deepEqual(reflexIds(unfloored), ["reflex"], "fixture: the wired memory rides as a pool reflex");
  // A floor between the two ranked hits: only the best one survives, and the
  // weak reflex below it goes too.
  const [best, second] = unfloored.hits.map((h) => h.score);
  const floor = (best! + second!) / 2;
  const args = { query: "deploy release", k: 2, min_score: floor };
  const viaRest = await rest(args);
  const viaForwarder = await forwarder(args);
  assert.deepEqual(ids(viaRest), [unfloored.hits[0]!.id]);
  assert.deepEqual(reflexIds(viaRest), []);
  assert.deepEqual(ids(viaForwarder), ids(viaRest), "ranked hits");
  assert.deepEqual(reflexIds(viaForwarder), reflexIds(viaRest), "pool reflexes");
  assert.deepEqual(
    ids(await forwarder({ query: "deploy release", k: 2, min_score: 0 })),
    ids(unfloored),
    "a zero floor keeps every hit on the forwarder too"
  );
});

test("#1727: verbosity selects the same projection on both transports", async () => {
  const { rest, forwarder } = ctx;
  const fullOnly = ["matched_terms", "mode", "topic_path"];
  // min_score 0: BM25 scores of this small vault sit below REST's default
  // floor of 30, and the default floor is not part of this parity.
  const args = { query: "deploy release", k: 2, min_score: 0 };
  for (const [label, result] of [
    ["rest", await rest({ ...args, verbosity: "full" })],
    ["forwarder", await forwarder({ ...args, verbosity: "full" })],
  ] as const) {
    assert.ok(result.hits.length > 0, `${label}: fixture must produce hits`);
    for (const hit of result.hits)
      for (const key of fullOnly) assert.ok(key in hit, `${label} full: ${hit.id} carries ${key}`);
    assert.equal(typeof result.stages, "object", `${label} full: stage timings`);
  }
  for (const [label, result] of [
    ["rest", await rest(args)],
    ["forwarder", await forwarder(args)],
  ] as const) {
    for (const hit of result.hits)
      for (const key of fullOnly) assert.equal(key in hit, false, `${label} lean: ${hit.id} without ${key}`);
    assert.equal("stages" in result, false, `${label} lean: no stage timings`);
  }
  // A batch keeps the projection per hit, as on REST.
  const batch = await forwarder({ queries: ["deploy release", "rollback notes"], verbosity: "full", min_score: 0 });
  for (const hit of batch.hits) assert.ok("matched_terms" in hit, `forwarder full batch: ${hit.id}`);
});

test("#1727: near-duplicate queries collapse before the forwarder fans out", async () => {
  const { rest, forwarder } = ctx;
  // The second phrasing remixes the first: same content tokens plus one.
  const args = {
    queries: ["deploy release branch", "release deploy branch smoke", "rollback notes"],
    k: 3,
    min_score: 0,
  };
  const viaRest = await rest(args);
  const viaForwarder = await forwarder(args);
  assert.equal(viaRest.queries_collapsed, 1, "fixture: REST collapses the remix");
  assert.equal(viaForwarder.queries_collapsed, viaRest.queries_collapsed);
  assert.equal(viaForwarder.note, viaRest.note);
  assert.equal(viaForwarder.query_count, viaRest.query_count, "the submitted count");
  assert.equal(
    (viaForwarder.recall_ids as string[]).length,
    (viaRest.recall_ids as string[]).length,
    "one sub-recall per kept query"
  );
  assert.equal(viaForwarder.query, viaRest.query, "the merged query names the kept phrasings");
  assert.deepEqual(ids(viaForwarder), ids(viaRest));
  // Distinct phrasings are not touched.
  const distinct = await forwarder({ queries: ["deploy release", "rollback notes"] });
  assert.equal("queries_collapsed" in distinct, false);
  assert.equal((distinct.recall_ids as string[]).length, 2);
});

/** The top-level answer without per-call values (ids, timings). */
const answerKeys = (r: Result) =>
  Object.keys(r)
    .filter((key) => !["recall_id", "recall_ids", "latency_ms"].includes(key))
    .sort();

test("#1727: the same call returns the same hits, order and answer fields on both transports", async () => {
  const { rest, forwarder } = ctx;
  // No `k`: both apply the tool's default of 5 (the forwarder lane had the
  // hook lanes' 3). "release" matches all four notes of the fixture.
  for (const args of [
    { query: "release", min_score: 0 },
    { query: "release", k: 2, min_score: 0 },
    { queries: ["deploy release", "rollback notes"], min_score: 0 },
    { query: "deploy release", k: 2, min_score: 0, verbosity: "full" },
  ]) {
    const viaRest = await rest(args);
    const viaForwarder = await forwarder(args);
    const label = JSON.stringify(args);
    assert.ok(viaRest.hits.length > 0, `${label}: fixture must produce hits`);
    assert.deepEqual(ids(viaForwarder), ids(viaRest), `${label}: hits and order`);
    assert.deepEqual(reflexIds(viaForwarder), reflexIds(viaRest), `${label}: pool reflexes`);
    assert.deepEqual(answerKeys(viaForwarder), answerKeys(viaRest), `${label}: answer fields`);
    for (const key of answerKeys(viaRest).filter((key) => key !== "hits" && key !== "stages"))
      assert.deepEqual(viaForwarder[key], viaRest[key], `${label}: ${key}`);
    assert.equal(typeof viaForwarder.latency_ms, "number", `${label}: latency_ms`);
    // The same fields per hit, with the same values, on both transports.
    assert.deepEqual(viaForwarder.hits, viaRest.hits, `${label}: hit fields`);
    for (const hit of viaRest.hits) {
      assert.equal(typeof hit.matched_recall_when, "boolean", `${label}: ${hit.id} trigger match`);
      if ("verbosity" in args) continue;
      for (const key of ["revision", "write_origin", "validator", "recall_mode"])
        assert.equal(key in hit, false, `${label}: ${hit.id} without ${key}`);
    }
  }
  assert.equal((await rest({ query: "release", min_score: 0 })).hits.length, 4, "fixture: the default k is not 3");
});

test("#1760: a single query's max_tokens cut is reported on both transports", async () => {
  const { rest, forwarder } = ctx;
  const unbudgeted = { query: "ledger audit", k: 20, min_score: 0 };
  assert.equal((await rest(unbudgeted)).hits.length, 20, "fixture: k bounds 22 matches");
  const args = { ...unbudgeted, max_tokens: 300 };
  const viaRest = await rest(args);
  const viaForwarder = await forwarder(args);
  assert.equal(viaRest.truncated_by_budget, true, "fixture: the budget cuts");
  assert.ok(viaRest.hits.length > 0 && viaRest.hits.length < 20, `REST kept ${viaRest.hits.length}`);
  assert.equal(viaForwarder.truncated_by_budget, true);
  assert.equal(
    viaForwarder.hits.length + (viaForwarder.dropped_by_budget as number),
    20,
    "emitted plus dropped is the ranked list"
  );
  // The same hit fields, so the same budget keeps the same hits.
  assert.deepEqual(ids(viaForwarder), ids(viaRest), "the same hits survive the cut");
  assert.deepEqual(answerKeys(viaForwarder), answerKeys(viaRest), "answer fields");
  // The emitted shape itself stays within the budget.
  assert.ok(measurePayload(viaForwarder).tokens <= 300, `${measurePayload(viaForwarder).tokens} tokens`);
  // Without a cut neither transport claims one.
  const roomy = await forwarder({ ...unbudgeted, max_tokens: 100000 });
  assert.equal(roomy.hits.length, 20);
  assert.equal("truncated_by_budget" in roomy, false);
  assert.equal("dropped_by_budget" in roomy, false);
});

test("#1764: a very long query keeps the delivered answer inside max_tokens on both transports", async () => {
  const { rest, forwarder } = ctx;
  // Trailing whitespace: the daemon measured the trimmed query, the forwarder
  // echoed the raw one (603 estimated tokens against a budget of 300).
  const padded = { query: "ledger audit" + " ".repeat(2000), k: 20, min_score: 0, max_tokens: 300 };
  const viaRest = await rest(padded);
  const viaForwarder = await forwarder(padded);
  for (const [label, result] of [
    ["rest", viaRest],
    ["forwarder", viaForwarder],
  ] as const) {
    assert.equal(result.query, "ledger audit", `${label}: the measured query is the delivered one`);
    assert.ok(measurePayload(result).tokens <= 300, `${label}: ${measurePayload(result).tokens} tokens`);
    assert.ok(result.hits.length > 0, `${label}: hits still fit`);
  }
  assert.deepEqual(ids(viaForwarder), ids(viaRest), "the same hits survive the cut");

  // Over 2,000 significant characters: even the empty answer exceeded the
  // budget, so the delivered query is shortened and marked.
  const long = { query: "ledger audit " + "quarterly ".repeat(200), k: 20, min_score: 0, max_tokens: 300 };
  const longRest = await rest(long);
  const longForwarder = await forwarder(long);
  for (const [label, result] of [
    ["rest", longRest],
    ["forwarder", longForwarder],
  ] as const) {
    assert.deepEqual(result.hits, [], `${label}: no hit fits`);
    assert.equal(result.truncated_by_budget, true, `${label}: the cut is reported`);
    assert.ok(measurePayload(result).tokens <= 300, `${label}: ${measurePayload(result).tokens} tokens`);
    assert.match(result.query as string, /^ledger audit quarterly .*…$/, `${label}: shortened with a marker`);
  }
  assert.deepEqual(answerKeys(longForwarder), answerKeys(longRest), "answer fields");
  // Both measure the same answer shape; only a per-call value (latency_ms)
  // may move the cut by a few characters, never by more than one word.
  const [a, b] = [longRest.query as string, longForwarder.query as string];
  assert.ok(
    Math.abs(a.length - b.length) < "quarterly ".length,
    `the same shortened query: ${a.length} vs ${b.length}`
  );
});

test("#1727: both transports refuse the same invalid calls with the same message", async () => {
  const { rest, forwarder } = ctx;
  const refusal = async (call: Promise<unknown>) =>
    call.then(
      () => "accepted",
      (err: Error) => err.message
    );
  for (const args of [
    {},
    { query: "" },
    { query: "deploy", queries: ["deploy release", "rollback notes"] },
    { queries: ["a phrase", "b phrase", "c phrase", "d phrase", "e phrase"] },
    { queries: ["only one"] },
    { query: "deploy", k: 21 },
    { query: "deploy", k: 0 },
    { query: "deploy", min_score: -1 },
    { query: "deploy", verbosity: "huge" },
    { query: "deploy", expand_hops: 2 },
    { query: "deploy", max_tokens: 0 },
  ]) {
    const viaRest = await refusal(rest(args));
    assert.notEqual(viaRest, "accepted", `${JSON.stringify(args)}: REST refuses`);
    assert.equal(await refusal(forwarder(args)), viaRest, `${JSON.stringify(args)}: same refusal`);
  }
  // The upper end of `k` is the tool's 20 on both, not the hook lanes' 10.
  const wide = { query: "release", k: 20, min_score: 0 };
  assert.deepEqual(ids(await forwarder(wide)), ids(await rest(wide)));
});

/** A dense arm that answers with fixed notes, after `delayMs`. */
function fakeDenseArm(delayMs = 0) {
  return {
    size: () => 30,
    runtimeHealth: () => ({ errorCount: 0 }),
    searchDetailed: async () => {
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      return {
        outcome: "hits",
        hits: [
          { id: "ledger-3", score: 0.9 },
          { id: "deploy-a", score: 0.8 },
        ],
        providerLoadMs: null,
        coldStartObserved: false,
      };
    },
  } as never;
}

async function withDenseArm<T>(delayMs: number, fn: () => Promise<T>): Promise<T> {
  ctx.search.useEmbeddings(fakeDenseArm(delayMs));
  try {
    return await fn();
  } finally {
    ctx.search.useEmbeddings(undefined);
  }
}

test("#1727: a short or identifier-shaped tool query searches hybrid on both transports", async () => {
  const { rest, forwarder, port } = ctx;
  await withDenseArm(0, async () => {
    // Two words, and one identifier: the query router would send both to BM25.
    for (const query of ["ledger audit", "deploy-a"]) {
      const args = { query, min_score: 0 };
      const viaRest = await rest(args);
      const viaForwarder = await forwarder(args);
      for (const [label, result] of [
        ["rest", viaRest],
        ["forwarder", viaForwarder],
      ] as const) {
        assert.equal(result.score_kind, "rrf", `${label} ${query}: hybrid`);
        assert.equal("unfused" in result, false, `${label} ${query}: fused`);
      }
      assert.deepEqual(ids(viaForwarder), ids(viaRest), `${query}: hits and order`);
      assert.deepEqual(viaForwarder.hits, viaRest.hits, `${query}: hit fields`);
    }
    // The automatic hint lanes keep the router: BM25 only, and not degraded.
    const lane = JSON.parse(await hookRecall(port, { query: "ledger audit", k: 2, hook_source: "prompt" })) as Result;
    assert.equal(lane.score_kind, "bm25", "prompt lane: routed to BM25");
    assert.equal(lane.unfused, true);
    assert.equal("degraded" in lane, false, "a routed query is not a failure");
  });
});

test("#1727: past the forwarder's dense-arm deadline the tool falls back to BM25 and says so", async () => {
  const { forwarder } = ctx;
  await withDenseArm(FORWARDER_DEADLINE_MS + 500, async () => {
    // A query no earlier test cached.
    const result = await forwarder({ query: "quarterly review", min_score: 0 });
    assert.ok(result.hits.length > 0, "BM25 still answers");
    assert.equal(result.score_kind, "bm25");
    assert.equal(result.unfused, true);
    assert.equal(result.degraded, "vector-arm-timeout");
  });
});

// #1736: `min_score` and `verbosity` belong to the recall tool. Only the MCP
// forwarder (`hook_source: "mcp"`) may set them; for any other caller they are
// ignored, so an automatic hook hint keeps its projection and its budget.
const AUTOMATIC_LANES = [
  undefined,
  "prompt",
  "session",
  "session-context",
  "pre-tool",
  "todo",
  "bash-pre",
  "bash-fail",
  "gate",
  "save-notice",
];

/** The payload with wall-clock values and per-call ids taken out. */
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (key.endsWith("_ms") || key === "recall_id" || key === "recall_ids") continue;
    out[key] = stable(inner);
  }
  return out;
}

async function hookRecall(port: number | null, body: Record<string, unknown>): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}/hook/recall`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return JSON.stringify(stable(await res.json()));
}

test("#1736: min_score and verbosity leave every automatic lane's payload and budget byte-identical", async () => {
  const { port } = ctx;
  for (const lane of AUTOMATIC_LANES) {
    const base = { query: "deploy release", k: 2, ...(lane ? { hook_source: lane } : {}) };
    const plain = await hookRecall(port, base);
    assert.ok(JSON.parse(plain).hits.length > 0, `${lane}: fixture must produce hits`);
    for (const extra of [{ min_score: 1e9 }, { verbosity: "full" }, { min_score: 1e9, verbosity: "full" }]) {
      const withExtra = await hookRecall(port, { ...base, ...extra });
      assert.equal(withExtra, plain, `${lane ?? "no hook_source"} + ${JSON.stringify(extra)}: payload`);
      assert.equal(Buffer.byteLength(withExtra), Buffer.byteLength(plain), `${lane}: budget`);
    }
  }
  // The tool lane keeps both (#1727).
  const mcp = JSON.parse(await hookRecall(port, { query: "deploy release", k: 2, hook_source: "mcp", min_score: 1e9 }));
  assert.deepEqual(mcp.hits, [], "mcp: the floor applies");
});

test("#1727: hook lanes send neither field and keep their payload", async () => {
  const { port } = ctx;
  const lane = (await (
    await fetch(`http://127.0.0.1:${port}/hook/recall`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "deploy release", k: 2, hook_source: "prompt" }),
    })
  ).json()) as Result;
  assert.ok(lane.hits.length > 0);
  assert.equal("stages" in lane, false);
  for (const hit of lane.hits) assert.equal("matched_terms" in hit, false, hit.id);
});

test("the architecture guide describes the MCP marker as caller-supplied", async () => {
  const guide = await readFile(new URL("../../../docs/architecture.md", import.meta.url), "utf8");
  assert.match(guide, /caller-supplied lane marker/);
  assert.match(guide, /Kennzeichen, das der Aufrufer mitsendet/);
});
