/**
 * The dense arm of a recall with a deadline embeds a bounded text.
 *
 * On a CPU provider the embedding time grows with the length, the provider
 * answers one request at a time and an expired request is not cancelled: a whole
 * long prompt misses its own deadline and keeps the recalls behind it waiting.
 *
 * Read at the provider, so the text is the one that would reach the model.
 *
 * Runner: node --import tsx --test packages/core/__tests__/dense-query-cap.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Vault } from "../src/vault.js";
import { SearchIndex } from "../src/search.js";
import { EmbeddingIndex, type EmbeddingProvider } from "../src/embeddings.js";

class RecordingProvider implements EmbeddingProvider {
  readonly id = "recording-mock";
  readonly dim = 3;
  public sent: string[] = [];

  async embed(texts: string[]): Promise<Float32Array[]> {
    this.sent.push(...texts);
    return texts.map(() => new Float32Array([1, 0, 0]));
  }
}

const MEMORY = `---
id: acme
title: acme server
type: lesson
summary: acme server
topic_path: [t]
tags: [t]
scope: t
recall_when: ["acme"]
created: 2026-01-01
updated: 2026-01-01
---

acme server
`;

/** Returns what the provider receives for one recall. */
async function embedder(t: { after: (fn: () => unknown) => void }) {
  const dir = await mkdtemp(path.join(tmpdir(), "bastra-dense-cap-"));
  await writeFile(path.join(dir, "acme.md"), MEMORY, "utf8");
  const vault = new Vault(dir);
  await vault.init();
  const search = new SearchIndex(vault);
  search.start();
  const provider = new RecordingProvider();
  const emb = new EmbeddingIndex(vault, provider, path.join(dir, ".bastra", "embeddings.json"));
  await emb.start();
  search.useEmbeddings(emb);
  // The backfill runs in the background; an index without a vector embeds no query.
  for (let i = 0; i < 500 && emb.size() === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(emb.size(), 1, "the memory has its vector");

  t.after(async () => {
    await emb.stop();
    search.stop();
    await vault.stop?.();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  return async (query: string, deadlineMs?: number): Promise<string> => {
    provider.sent = [];
    await search.recallHybrid(query, deadlineMs === undefined ? {} : { vector_deadline_ms: deadlineMs });
    assert.equal(provider.sent.length, 1, "the dense arm embeds the query exactly once");
    return provider.sent[0];
  };
}

/** What the dense arm may embed under a deadline. */
const LIMIT = 600;

const WORDS = ["acme", "server", "203.0.113.7", "daemon", "restart", "hook_recall", "x/y.ts", "deadline"];

/** A prompt of exactly `length` characters whose first and last word can be told apart after a cut. */
function prompt(length: number): string {
  const filler = Array.from({ length }, (_, i) => WORDS[(i * 5 + length) % WORDS.length]).join(" ");
  const middle = filler.slice(0, length - "first-word  last-word".length).replace(/ $/, "x");
  return `first-word ${middle} last-word`;
}

const LONG = [LIMIT + 1, 900, 1500, 4000, 7900, 20_000];
const SHORT = [40, 200, 399, 400, 401, LIMIT - 1, LIMIT];

test("dense query: under a deadline a long query is capped", async (t) => {
  const embed = await embedder(t);
  for (const length of LONG) {
    const sent = await embed(prompt(length), 5000);
    assert.ok(sent.length <= LIMIT, `${length}: embedded ${sent.length} characters`);
    assert.ok(sent.length > LIMIT / 2, `${length}: embedded ${sent.length} characters`);
  }
});

// What of a long query survives. A different way of shortening it changes this test and `capDenseQuery`.
test("dense query: a capped query keeps head and tail", async (t) => {
  const embed = await embedder(t);
  for (const length of LONG) {
    for (const [i, gap] of [" ", "\n", "  \t"].entries()) {
      // The deadline is part of the query-cache key: these three collapse to one text and would hit the cache.
      const sent = await embed(prompt(length).replaceAll(" ", gap), 5000 + i);
      assert.ok(sent.startsWith("first-word "), `${length}: head lost: ${sent.slice(0, 40)}`);
      assert.ok(sent.endsWith(" last-word"), `${length}: tail lost: ${sent.slice(-40)}`);
    }
  }
});

test("dense query: under a deadline a short query is embedded whole", async (t) => {
  const embed = await embedder(t);
  for (const length of SHORT) {
    const query = prompt(length);
    assert.equal(query.length, length);
    assert.equal(await embed(query, 5000), query);
  }
});

test("dense query: without a deadline a long query is embedded whole", async (t) => {
  const embed = await embedder(t);
  // Up to QUERY_MAX_CHARS; past that the general query hygiene cuts every arm.
  for (const length of LONG.filter((n) => n <= 7900)) {
    const query = prompt(length);
    assert.equal(await embed(query), query);
  }
});

test("dense query: text without spaces is cut between characters, not through one", async (t) => {
  const embed = await embedder(t);
  // U+20BB7 takes two UTF-16 units; one extra ASCII unit moves the tail cut into the middle of a pair.
  for (const pad of ["", "a", "aa"]) {
    const sent = await embed(`${"\u{20BB7}".repeat(700)}${pad}`, 5000);
    assert.ok(sent.length <= LIMIT);
    assert.doesNotMatch(sent, /\p{Surrogate}/u);
  }
});
