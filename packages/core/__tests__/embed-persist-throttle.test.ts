/**
 * The JSON vector file holds every vector, so a second write waits for the
 * minimum gap (#1835); stop() writes what is still waiting.
 *
 * Run: node --import tsx --import ./scripts/test-env.mjs --test packages/core/__tests__/embed-persist-throttle.test.ts
 */
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EmbeddingIndex, type EmbeddingProvider } from "../src/embeddings.js";
import { Vault } from "../src/vault.js";

const provider: EmbeddingProvider = {
  id: "mock",
  dim: 4,
  embed: async (texts) => texts.map((t) => Float32Array.of(t.length, 1, 2, 3)),
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const note = (id: string): string => `---
id: ${id}
title: ${id}
type: lesson
summary: s
topic_path: [t]
tags: [t]
scope: t
recall_when: ["w"]
created: 2026-05-01
updated: 2026-05-01
---

body of ${id}
`;

async function setup(t: TestContext, gapMs: string) {
  const before = { gap: process.env.BASTRA_EMBED_PERSIST_MIN_MS, db: process.env.BASTRA_VECTOR_DB };
  process.env.BASTRA_EMBED_PERSIST_MIN_MS = gapMs;
  process.env.BASTRA_VECTOR_DB = "0";
  const dir = await mkdtemp(join(tmpdir(), "embed-throttle-"));
  await writeFile(join(dir, "one.md"), note("one"));
  const vault = new Vault(dir);
  await vault.init();
  const index = new EmbeddingIndex(vault, provider, join(dir, ".bastra", "embeddings.json"));
  t.after(async () => {
    await index.stop();
    for (const [key, value] of [
      ["BASTRA_EMBED_PERSIST_MIN_MS", before.gap],
      ["BASTRA_VECTOR_DB", before.db],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });
  const ids = async (file: string, field: string): Promise<string[]> => {
    const raw = await readFile(join(dir, ".bastra", file), "utf8").catch(() => null);
    return raw === null ? [] : Object.keys(JSON.parse(raw)[field]).sort();
  };
  const stored = () => ids("embeddings.json", "vectors");
  const until = async (count: number): Promise<void> => {
    for (const end = Date.now() + 15_000; (await stored()).length < count; await sleep(20)) {
      if (Date.now() > end) throw new Error(`timeout: ${count} stored vectors`);
    }
  };
  await index.start();
  await until(1);
  const add = async (id: string): Promise<void> => {
    await writeFile(join(dir, `${id}.md`), note(id));
    await vault.reindexFile(join(dir, `${id}.md`));
  };
  return { index, add, stored, until, cached: () => ids("embed-cache.json", "entries") };
}

test("a second write waits for the gap, and stop() writes vectors and hashes", async (t) => {
  const { index, add, stored, cached } = await setup(t, "600000");
  await add("two");
  await sleep(1500);
  assert.equal(index.size(), 2, "embedded");
  assert.deepEqual(await stored(), ["one"], "but not written yet");
  await index.stop();
  assert.deepEqual(await stored(), ["one", "two"]);
  assert.deepEqual(await cached(), ["one", "two"]);
});

test("a gap of 0 writes again after the quiet second", async (t) => {
  const { add, until } = await setup(t, "0");
  await add("two");
  await until(2);
});

test("a vector embedded during a write goes out with its hash, and stop() waits for that write", async (t) => {
  const { index, add, stored, cached } = await setup(t, "0");
  let release = (): void => undefined;
  const held = new Promise<void>((r) => (release = r));
  let reached = (): void => undefined;
  const writing = new Promise<void>((r) => (reached = r));
  const rename = fs.rename;
  const mock = t.mock.method(fs, "rename", async (from: string, to: string) => {
    if (to.endsWith("embeddings.json")) {
      reached();
      await held;
    }
    return rename(from, to);
  });
  await add("two");
  await writing;
  await add("three");
  while (index.size() < 3) await sleep(10);
  // The queued write of "three" is not part of what a crash would leave behind.
  const stopped = index.stop();
  let done = false;
  void stopped.then(() => (done = true));
  await sleep(100);
  assert.equal(done, false, "stop() waits for the running write");
  const between: string[][] = [];
  mock.mock.mockImplementation(async (from: string, to: string) => {
    if (to.endsWith("embeddings.json")) between.push(await cached());
    return rename(from, to);
  });
  release();
  await stopped;
  assert.deepEqual(between, [["one", "two"]], "the first write held no hash of the later vector");
  assert.deepEqual(await stored(), ["one", "three", "two"]);
  assert.deepEqual(await cached(), ["one", "three", "two"]);
});
