import test from "node:test";
import assert from "node:assert/strict";
import { ByteScan } from "../src/byte-scan.js";
import { cosine, EmbeddingIndex } from "../src/embeddings.js";
import type { Vault } from "../src/vault.js";

/** mulberry32: the same vectors on every run. */
function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296 - 0.5;
  };
}

function vectorsOf(count: number, dim: number, rnd = random(count + dim)): Map<string, Float32Array> {
  // Lengths differ: the pass has to rank by cosine, not by the plain product.
  const one = (n: number) => Float32Array.from({ length: dim }, () => rnd() * (1 + (n % 7)));
  return new Map(Array.from({ length: count }, (_, n) => [`m${n}`, one(n)]));
}

function top(q: Float32Array, k: number, entries: Iterable<[string, Float32Array]>): string[] {
  const scored = [...entries].map(([id, v]) => ({ id, score: cosine(q, v) }));
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map((x) => x.id);
}

const idsOf = (entries: Iterable<[string, Float32Array]>) => new Set([...entries].map(([id]) => id));

for (const dim of [16, 48, 1024]) {
  test(`byte-scan: the ${dim}-number pass keeps the exact top 10 and drops most vectors`, () => {
    const vectors = vectorsOf(2000, dim);
    const scan = new ByteScan();
    for (const q of vectorsOf(10, dim, random(7)).values()) {
      const kept = [...scan.candidates(q, 10, vectors)];
      assert.ok(kept.length >= 200 && kept.length < 400, `${kept.length} kept`);
      assert.deepEqual(top(q, 10, kept), top(q, 10, vectors));
      assert.ok([...scan.candidates(q, 400, vectors)].length >= 800, "more wanted, more kept");
    }
  });
}

test("byte-scan: changed, new and removed vectors are seen; the other rows are not written again", () => {
  const vectors = vectorsOf(1000, 64);
  const scan = new ByteScan();
  const [q, r] = vectorsOf(2, 64, random(3)).values();
  scan.candidates(q, 10, vectors);

  // Written over in place, without a new array: only a rebuilt table would notice.
  vectors.get("m5")?.set(q);
  const worst = top(q, 1000, vectors).slice(-3);
  vectors.set(worst[0], q.slice());
  vectors.delete(worst[1]);
  vectors.set("new", r.slice());
  const kept = idsOf(scan.candidates(q, 10, vectors));
  assert.ok(kept.has(worst[0]) && !kept.has("m5"));
  assert.ok(idsOf(scan.candidates(r, 10, vectors)).has("new"));
  for (const probe of [q, r]) assert.ok(!idsOf(scan.candidates(probe, 400, vectors)).has(worst[1]));

  vectors.delete("new"); // the last one: the vectors before it are the same arrays in the same order
  assert.ok(!idsOf(scan.candidates(r, 10, vectors)).has("new"));

  for (const id of [...vectors.keys()].slice(0, 500)) vectors.delete(id);
  assert.ok([...scan.candidates(q, 10, vectors)].every(([id, v]) => vectors.get(id) === v));
});

test("byte-scan: a free row, which scores 0, does not take the place of a vector below 0", () => {
  const rnd = random(11);
  const vectors = vectorsOf(1000, 32, () => rnd() + 0.6);
  const scan = new ByteScan();
  const away = new Float32Array(32).fill(-1);
  scan.candidates(away, 10, vectors);
  for (const id of [...vectors.keys()].slice(0, 500)) vectors.delete(id);
  const kept = [...scan.candidates(away, 10, vectors)];
  assert.ok(kept.length >= 200 && kept.length < 250, `${kept.length} kept`);
  assert.deepEqual(top(away, 10, kept), top(away, 10, vectors));
});

test("byte-scan: rows beyond the first block of 16 MB are found", () => {
  const dim = 16384; // 1024 rows per block
  const shared = [...vectorsOf(32, dim).values()];
  const vectors = new Map(Array.from({ length: 2100 }, (_, n) => [`m${n}`, shared[n % 32]] as const));
  const scan = new ByteScan();
  const [a, b, c] = vectorsOf(3, dim, random(5)).values();
  scan.candidates(a, 10, vectors);
  vectors.set("m3", a).set("m1500", b).set("m2099", c);
  for (const [q, id] of [
    [a, "m3"],
    [b, "m1500"],
    [c, "m2099"],
  ] as const) {
    const kept = idsOf(scan.candidates(q, 10, vectors));
    assert.ok(kept.has(id) && kept.size < vectors.size, "found by the pass, not by scoring every vector");
  }
});

test("byte-scan: zero, infinite and foreign-length vectors score nothing and break nothing", () => {
  const vectors = vectorsOf(1000, 32);
  vectors.set("m1", new Float32Array(32));
  vectors.set("m2", new Float32Array(32).fill(Infinity));
  vectors.set("m3", new Float32Array(48).fill(1));
  const scan = new ByteScan();
  const q = vectors.get("m10") as Float32Array;
  const kept = scan.candidates(q, 10, vectors);
  assert.equal(top(q, 1, kept)[0], "m10");
  assert.ok([...kept].length < vectors.size && !idsOf(kept).has("m3"));
  assert.ok([...scan.candidates(new Float32Array(32), 10, vectors)].length >= 200);
  const other = Float32Array.from({ length: 48 }, () => 1);
  assert.ok(idsOf(scan.candidates(other, 10, vectors)).has("m3"), "another length begins another table");
});

test("byte-scan: every vector is returned when the pass cannot run or would not pay", (t) => {
  const odd = vectorsOf(1000, 20);
  const few = vectorsOf(399, 32);
  const many = vectorsOf(1000, 32);
  const scan = new ByteScan();
  assert.equal(scan.candidates(new Float32Array(20).fill(1), 10, odd), odd);
  assert.equal(scan.candidates(new Float32Array(32).fill(1), 10, few), few);
  assert.equal(scan.candidates(new Float32Array(32).fill(1), 600, many), many);
  const wasm: { validate(bytes: Uint8Array): boolean } = Reflect.get(globalThis, "WebAssembly");
  t.mock.method(wasm, "validate", () => false);
  assert.equal(new ByteScan().candidates(new Float32Array(32).fill(1), 10, many), many, "no SIMD");
});

test("byte-scan: without memory for the table every vector is returned, and it is tried once", (t) => {
  const vectors = vectorsOf(1000, 32);
  const scan = new ByteScan();
  const wasm: { Memory: new () => unknown } = Reflect.get(globalThis, "WebAssembly");
  const memory = t.mock.method(wasm, "Memory", () => {
    throw new RangeError("could not allocate memory");
  });
  const log = t.mock.method(console, "error", () => undefined);
  for (let n = 0; n < 3; n++) assert.equal(scan.candidates(new Float32Array(32).fill(1), 10, vectors), vectors);
  assert.equal(memory.mock.callCount(), 1);
  assert.equal(log.mock.callCount(), 1);
});

test("byte-scan: BASTRA_EMBED_BYTE_SCAN puts the pass in front of search()", async (t) => {
  const pass = t.mock.method(ByteScan.prototype, "candidates");
  const provider = { id: "mock", dim: 16, embed: async () => [new Float32Array(16).fill(1)] };
  const before = process.env.BASTRA_EMBED_BYTE_SCAN;
  t.after(() => {
    if (before === undefined) delete process.env.BASTRA_EMBED_BYTE_SCAN;
    else process.env.BASTRA_EMBED_BYTE_SCAN = before;
  });
  for (const [value, calls] of [
    ["", 0],
    ["on", 1],
  ] as const) {
    process.env.BASTRA_EMBED_BYTE_SCAN = value;
    const index = new EmbeddingIndex({ root: "/nowhere" } as Vault, provider, "/nowhere/embeddings.json");
    (index.snapshot() as Map<string, Float32Array>).set("a", new Float32Array(16).fill(1));
    assert.equal((await index.search("q", 1))[0]?.id, "a");
    assert.equal(pass.mock.callCount(), calls);
  }
});
