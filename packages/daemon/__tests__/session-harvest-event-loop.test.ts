/**
 * The after-session harvest shares the daemon's only thread with hooks and
 * recall. Its vault check searches the whole vault up to twice per typed turn,
 * so the pass has to hand the event loop back between those searches.
 *
 * All data is generated here: pseudo-words, an in-memory vault, one transcript.
 *
 * Run: node --import tsx --import ./scripts/test-env.mjs --test packages/daemon/__tests__/session-harvest-event-loop.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setImmediate } from "node:timers/promises";
import { SearchIndex, Vault } from "@bastra-recall/core";
import { storedQuoteMatcher, storedQuoteScorer } from "../src/harvest-vault-match.js";
import { noteSessionForHarvest, runSessionHarvest } from "../src/session-harvest.js";
import { loadTranscript } from "../src/stop-lane.js";

const NOTES = 1500;
const TYPED_TURNS = 24;
/** Every fourth typed turn repeats a note's summary, so the check must drop it. */
const STORED_EVERY = 4;

function generator(seed: number): () => number {
  let s = seed;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

/** Word n of the vocabulary: three to nine letters. Low numbers are frequent. */
function word(n: number): string {
  const r = generator(n * 7919 + 17);
  r();
  return Array.from({ length: 3 + Math.floor(r() * 7) }, () => String.fromCharCode(97 + Math.floor(r() * 26))).join("");
}

const random = generator(1);
const text = (words: number): string =>
  Array.from({ length: words }, () => word(Math.floor(20_000 ** random()))).join(" ");

const memories = Array.from({ length: NOTES }, (_, i) => ({
  fm: {
    id: `note-${i}`,
    title: text(8),
    type: "project-fact",
    scope: "synthetic",
    summary: text(40),
    topic_path: ["synthetic"],
    tags: [],
    recall_when: [text(6)],
  },
  body: text(200),
}));
/** Never initialized, so nothing is read from disk. */
const vault = Object.assign(new Vault("/synthetic"), {
  list: () => memories,
  get: (id: string) => memories.find((m) => m.fm.id === id),
});

function transcript(): string {
  const rows: { role: string; content: unknown }[] = [];
  for (let i = 0; i < TYPED_TURNS; i++) {
    rows.push({ role: "user", content: i % STORED_EVERY === 0 ? memories[i].fm.summary : text(40) });
    for (let k = 0; k < 10; k++) {
      rows.push({ role: "assistant", content: [{ type: "tool_use", id: `t${i}-${k}`, name: "Bash", input: {} }] });
      rows.push({ role: "user", content: [{ type: "tool_result", tool_use_id: `t${i}-${k}`, content: text(2000) }] });
    }
    rows.push({ role: "assistant", content: [{ type: "text", text: `${text(20)}?` }] });
  }
  return rows.map((r) => JSON.stringify({ type: r.role, message: r })).join("\n");
}

test("a harvest pass over a large session leaves the event loop to other requests", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "harvest-loop-"));
  const env: Record<string, string> = {
    BASTRA_TELEMETRY: "off",
    BASTRA_DRAFTS_PATH: join(dir, "drafts.json"),
    BASTRA_HARVEST_QUEUE_PATH: join(dir, "queue.json"),
  };
  const before = new Map(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  t.after(async () => {
    for (const [k, v] of before) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(dir, { recursive: true, force: true });
  });

  const path = join(dir, "session.jsonl");
  await writeFile(path, transcript());
  await noteSessionForHarvest({ session_id: "synthetic", transcript_path: path, ended: true, now: 1000 });
  const search = new SearchIndex(vault);
  search.start();
  t.after(() => search.stop());

  const delay = monitorEventLoopDelay({ resolution: 5 });
  // The histogram records a delay only once the loop turns again.
  const sampled = async (n: number): Promise<void> => {
    const until = delay.count + n;
    while (delay.count < until) await setImmediate();
  };
  delay.enable();
  await sampled(1);
  delay.reset();
  const started = performance.now();
  const result = await runSessionHarvest({
    loadTurns: (p) => loadTranscript({ transcript_path: p }),
    storedIn: () => storedQuoteMatcher(vault, search),
    now: 2000,
  });
  const passMs = performance.now() - started;
  await sampled(2);
  delay.disable();

  const longestMs = delay.max / 1e6;
  const mb = (await stat(path)).size / 1e6;
  t.diagnostic(
    `transcript ${mb.toFixed(1)} MB, pass ${passMs.toFixed(0)} ms, longest event-loop delay ${longestMs.toFixed(0)} ms`
  );
  // The first turn answers no question, so it is a draft row but not a candidate.
  assert.deepEqual(result, { harvested: 1, candidates: 3, stored: TYPED_TURNS / STORED_EVERY - 1 });
  // A share of the pass, not a number of milliseconds: both grow on a busy host.
  assert.ok(
    longestMs < passMs / 2,
    `one stretch of ${longestMs.toFixed(0)} ms held the event loop in a pass of ${passMs.toFixed(0)} ms`
  );
});

test("the draft shadow's word table is built in turns as well", async () => {
  let turned = false;
  const other = setImmediate().then(() => {
    turned = true;
  });
  const score = await storedQuoteScorer(vault);
  assert.equal(turned, true, "another task ran while the table was built");
  assert.ok(score(memories[0].fm.summary, "note-0") > 0.99);
  await other;
});
