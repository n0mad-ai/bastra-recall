import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { Vault } from "../src/vault.js";
import { EmbedCache, hashEmbedContent } from "../src/embed-cache.js";
import { EmbeddingIndex, type EmbeddingProvider } from "../src/embeddings.js";
import { copyVectors, VectorStore } from "../src/vector-store.js";

const IDS = ["alpha", "beta", "gamma"];

process.env.BASTRA_VECTOR_DB = "1";

function memoryMd(id: string, title = id): string {
  return `---
id: ${id}
title: ${title}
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
}

/** The vector depends on the text alone, so the same text embedded again has the same bytes. */
class MockProvider implements EmbeddingProvider {
  texts = 0;
  constructor(
    readonly id = "mock-a",
    readonly dim = 4
  ) {}
  async embed(texts: string[]): Promise<Float32Array[]> {
    this.texts += texts.length;
    return texts.map((t) => Float32Array.from({ length: this.dim }, (_, i) => t.length + t.charCodeAt(i) / 7));
  }
}

async function waitFor(cond: () => boolean, what: string): Promise<void> {
  for (const end = Date.now() + 20_000; !cond(); await new Promise((r) => setTimeout(r, 20))) {
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
  }
}

interface Fixture {
  dir: string;
  bastra: string;
  db: string;
  vault: Vault;
  /** The vault of the last reload(); a restarted daemon reads the folder anew. */
  current(): Vault;
  reload(): Promise<void>;
  edit(id: string, title: string): Promise<void>;
  /** A started index with an empty queue. */
  open(provider: MockProvider): Promise<EmbeddingIndex>;
  rows(): Map<string, { hash: string; embedded_at: string; vector: Buffer }>;
}

async function withVault(run: (f: Fixture) => Promise<void>, folder = "."): Promise<void> {
  const base = await mkdtemp(path.join(tmpdir(), "bastra-vector-store-"));
  const dir = path.join(base, folder);
  try {
    await mkdir(dir, { recursive: true });
    for (const id of IDS) await writeFile(path.join(dir, `${id}.md`), memoryMd(id));
    const vault = new Vault(dir);
    await vault.init();
    let current = vault;
    const bastra = path.join(dir, ".bastra");
    const db = path.join(bastra, "vectors.db");
    await run({
      dir,
      bastra,
      db,
      vault,
      current: () => current,
      async reload() {
        current = new Vault(dir);
        await current.init();
      },
      async edit(id, title) {
        await writeFile(path.join(dir, `${id}.md`), memoryMd(id, title));
        await current.reindexFile(path.join(dir, `${id}.md`));
      },
      async open(provider) {
        const index = new EmbeddingIndex(current, provider, path.join(bastra, "embeddings.json"));
        await index.start();
        await waitFor(() => index.pendingSize() === 0 && index.inFlightCount() === 0, "backfill");
        return index;
      },
      rows() {
        const con = new DatabaseSync(db, { readOnly: true });
        try {
          const all = con.prepare("SELECT id, hash, embedded_at, vector FROM vectors").all();
          return new Map(
            all.map((r) => [
              String(r.id),
              {
                hash: String(r.hash),
                embedded_at: String(r.embedded_at),
                vector: Buffer.from(r.vector as Uint8Array),
              },
            ])
          );
        } finally {
          con.close();
        }
      },
    });
  } finally {
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

/** Vectors no provider would return, so a row embedded again is told from a moved one. */
const MOVED = new Map(IDS.map((id, n) => [id, Buffer.from(new Float32Array([n, 0.1, -0.2, 1e-30]).buffer)]));
const EMBEDDED_AT = "2026-05-01T00:00:00.000Z";

async function writeOldFiles(f: Fixture): Promise<void> {
  const entries = f.vault.list().map((m) => {
    return [m.fm.id, { hash: hashEmbedContent(m), vector_dim: 4, embedded_at: EMBEDDED_AT }];
  });
  const head = { provider: "mock-a", dim: 4 };
  await mkdir(f.bastra, { recursive: true });
  const put = (name: string, data: unknown) => writeFile(path.join(f.bastra, name), JSON.stringify(data));
  await put("embed-cache.json", { version: 1, ...head, entries: Object.fromEntries(entries) });
  const vectors = [...MOVED].map(([id, bytes]) => [id, bytes.toString("base64")]);
  await put("embeddings.json", { ...head, vectors: Object.fromEntries(vectors) });
}

// Most of the time here is waiting: for the quiet period, a busy file, the next try.
describe("vector-store", { concurrency: true }, () => {
  test("the first start moves embeddings.json byte for byte without embedding", async () => {
    await withVault(async (f) => {
      await writeOldFiles(f);
      const provider = new MockProvider();
      await (await f.open(provider)).stop();

      const rows = f.rows();
      assert.equal(rows.size, IDS.length);
      for (const m of f.vault.list()) {
        const row = rows.get(m.fm.id);
        assert.deepEqual(row?.vector, MOVED.get(m.fm.id));
        assert.equal(row?.hash, hashEmbedContent(m));
        assert.equal(row?.embedded_at, EMBEDDED_AT);
      }
      for (const old of ["embeddings.json", "embed-cache.json"]) {
        assert.ok(!existsSync(path.join(f.bastra, old)), `${old} is out of use`);
        assert.ok(existsSync(path.join(f.bastra, `${old}.pre-db`)), "and still on disk");
      }

      const again = await f.open(provider);
      assert.equal(again.size(), IDS.length);
      assert.equal(provider.texts, 0, "neither the move nor the restart embeds");
      await again.stop();
    });
  });

  test("a move that stopped before the commit starts over", async () => {
    await withVault(async (f) => {
      await writeOldFiles(f);
      const half = new DatabaseSync(f.db);
      half.exec("CREATE TABLE vectors (id TEXT PRIMARY KEY, hash TEXT, embedded_at TEXT, vector BLOB NOT NULL) STRICT");
      half.close();
      const provider = new MockProvider();
      await (await f.open(provider)).stop();
      assert.deepEqual(f.rows().get("beta")?.vector, MOVED.get("beta"));
      assert.equal(provider.texts, 0);
    });
  });

  test("a changed memory writes its row alone, no change writes nothing, a removed one goes", async () => {
    await withVault(async (f) => {
      const provider = new MockProvider();
      const index = await f.open(provider);
      await waitFor(() => existsSync(f.db) && f.rows().size === IDS.length, "first rows");
      const before = f.rows();
      const watcher = new DatabaseSync(f.db);
      watcher.exec(`CREATE TABLE touched (id TEXT);
      CREATE TRIGGER put AFTER UPDATE ON vectors BEGIN INSERT INTO touched VALUES (new.id); END;
      CREATE TRIGGER del AFTER DELETE ON vectors BEGIN INSERT INTO touched VALUES (old.id); END;`);
      const touched = () =>
        watcher
          .prepare("SELECT id FROM touched")
          .all()
          .map((r) => r.id);
      // data_version moves with every commit of another connection.
      const commits = () => Number(watcher.prepare("PRAGMA data_version").get()?.data_version);

      const quiet = commits();
      await f.edit("beta", "beta");
      await index.enqueue("beta");
      await new Promise((r) => setTimeout(r, 1300));
      assert.equal(commits(), quiet, "an unchanged memory causes no commit");

      await f.edit("beta", "another title");
      await waitFor(() => f.rows().get("beta")?.hash !== before.get("beta")?.hash, "changed row");
      const after = f.rows();
      assert.notDeepEqual(after.get("beta")?.vector, before.get("beta")?.vector);
      for (const id of ["alpha", "gamma"]) assert.deepEqual(after.get(id), before.get(id));

      await rm(path.join(f.dir, "gamma.md"));
      f.vault.forgetFile(path.join(f.dir, "gamma.md"));
      await waitFor(() => !f.rows().has("gamma"), "removed row");
      assert.equal(f.rows().size, 2);
      assert.deepEqual(touched(), ["beta", "gamma"]);
      watcher.close();
      await index.stop();
    });
  });

  test("a save writes a row only for other bytes or another hash", async () => {
    await withVault(async (f) => {
      const cache = new EmbedCache(f.dir, path.join(f.bastra, "embed-cache.json"), "mock-a", 4);
      const store = new VectorStore(f.dir, { file: f.db, local: false }, { id: "mock-a", dim: 4 });
      const vectors = new Map(IDS.map((id, n) => [id, new Float32Array([n, 1, 2, 3])]));
      for (const id of IDS) cache.set(id, "h1");
      assert.equal(await store.save(vectors, cache), 3);
      assert.equal(await store.save(new Map([...vectors].map(([id, v]) => [id, v.slice()])), cache), 0);
      vectors.set("alpha", new Float32Array([9, 9, 9, 9]));
      assert.equal(await store.save(vectors, cache), 1);
      cache.set("beta", "h2");
      assert.equal(await store.save(vectors, cache), 1);
      await store.close();
      // Damage under a running process costs nothing: the vectors in memory go to the new file.
      await writeFile(f.db, "not a database, not even close to one");
      cache.set("beta", "h3");
      assert.equal(await store.save(vectors, cache), 3);
      assert.equal(f.rows().get("beta")?.hash, "h3");
      await store.close();
    });
  });

  test("a write that fails halfway changes no row, and the next one goes through", async () => {
    await withVault(async (f) => {
      const cache = new EmbedCache(f.dir, path.join(f.bastra, "embed-cache.json"), "mock-a", 4);
      const store = new VectorStore(f.dir, { file: f.db, local: false }, { id: "mock-a", dim: 4 });
      await store.save(new Map(IDS.map((id) => [id, new Float32Array([1, 1, 1, 1])])), cache);
      const before = f.rows();
      const other = new DatabaseSync(f.db);
      other.exec("CREATE TRIGGER no BEFORE UPDATE ON vectors WHEN new.id = 'beta' BEGIN SELECT RAISE(FAIL, 'no'); END");
      const next = new Map(IDS.map((id) => [id, new Float32Array([2, 2, 2, 2])]));
      await assert.rejects(store.save(next, cache));
      assert.deepEqual(f.rows(), before);
      other.exec("DROP TRIGGER no");
      assert.equal(await store.save(next, cache), 3);
      other.close();
      await store.close();
    });
  });

  test("a damaged file is moved aside and the vectors are embedded again", async () => {
    await withVault(async (f) => {
      const provider = new MockProvider();
      await (await f.open(provider)).stop();
      const good = await readFile(f.db);
      // A torn page behind an intact header, then a file that is no database at all.
      const torn = Buffer.from(good).fill(0xa5, 4096, good.length);
      for (const broken of [torn, Buffer.from("not a database, not even close to one")]) {
        await writeFile(f.db, broken);
        provider.texts = 0;
        await (await f.open(provider)).stop();
        assert.equal(provider.texts, IDS.length);
        assert.equal(f.rows().size, IDS.length);
      }
      const kept = (await readdir(f.bastra)).filter((name) => /^vectors\.db\.damaged[.\d]*$/.test(name));
      assert.deepEqual(kept.sort(), ["vectors.db.damaged", "vectors.db.damaged.2"]);
      assert.deepEqual(await readFile(path.join(f.bastra, "vectors.db.damaged")), torn);
    });
  });

  test("another model or dimension has its own file, and the first finds its rows again", async () => {
    await withVault(async (f) => {
      const first = new MockProvider();
      await (await f.open(first)).stop();
      const before = await readFile(f.db);
      for (const other of [new MockProvider("mock-b", 4), new MockProvider("mock-b", 6)]) {
        await (await f.open(other)).stop();
        assert.equal(other.texts, IDS.length, "everything is embedded with the new model");
        const again = await f.open(other);
        assert.equal(other.texts, IDS.length, "and kept across a restart");
        assert.equal(again.findSimilarById("alpha")?.length, IDS.length - 1);
        await again.stop();
        const copy = path.join(f.dir, "copy.json");
        assert.equal(await copyVectors(f.dir, copy, other), true);
        assert.equal(JSON.parse(await readFile(copy, "utf-8")).dim, other.dim, "a script gets the rows of its model");
      }
      assert.deepEqual(await readFile(f.db), before);
      await (await f.open(first)).stop();
      assert.equal(first.texts, IDS.length);
    });
  });

  test("a process with another model does not keep the first from its rows", async () => {
    await withVault(async (f) => {
      const daemon = new MockProvider();
      const running = await f.open(daemon);
      await waitFor(() => existsSync(f.db) && f.rows().size === IDS.length, "first rows");
      const before = f.rows().get("beta")?.hash;
      const bridge = await f.open(new MockProvider("mock-b", 6));
      await running.stop();
      await f.edit("beta", "after the first ended");
      await waitFor(() => bridge.pendingSize() === 0 && bridge.inFlightCount() === 0, "batch of the bridge");
      daemon.texts = 0;
      const again = await f.open(daemon);
      assert.equal(daemon.texts, 1, "the changed memory alone");
      await waitFor(() => f.rows().get("beta")?.hash !== before, "row of the first");
      await again.stop();
      assert.equal(again.runtimeHealth().store?.last_error, null);
      await bridge.stop();
      assert.equal(bridge.runtimeHealth().store?.last_error, null);
      assert.equal(f.rows().get("beta")?.vector.length, 4 * 4);
    });
  });

  test("a database that an earlier version moved aside is used again", async () => {
    await withVault(async (f) => {
      const provider = new MockProvider();
      await (await f.open(provider)).stop();
      await rename(f.db, `${f.db}.mock-a-4`);
      const other = new DatabaseSync(`${f.db}.mock-a-4`);
      other.exec(`VACUUM INTO '${f.db}'`);
      other.close();
      const shared = new DatabaseSync(f.db);
      shared.exec("UPDATE model SET provider = 'mock-b'");
      shared.close();
      await (await f.open(provider)).stop();
      assert.equal(provider.texts, IDS.length);
    });
  });

  test("a broken lock file and a database with other tables heal", async () => {
    await withVault(async (f) => {
      const provider = new MockProvider();
      await (await f.open(provider)).stop();
      await writeFile(`${f.db}.lock`, "not a database, not even close to one".repeat(40));
      let index = await f.open(provider);
      assert.equal(index.runtimeHealth().store?.last_error, null);
      assert.equal(provider.texts, IDS.length, "a broken lock costs no vectors");
      const second = new VectorStore(f.dir, { file: f.db, local: false }, { id: "mock-a", dim: 4 });
      const cache = new EmbedCache(f.dir, path.join(f.bastra, "embed-cache.json"), "mock-a", 4);
      await assert.rejects(second.save(new Map([["x", new Float32Array(4)]]), cache), /another process writes/);
      await second.close();
      await index.stop();

      await rm(f.db);
      const foreign = new DatabaseSync(f.db);
      foreign.exec("CREATE TABLE vectors (key TEXT, value TEXT); INSERT INTO vectors VALUES ('k', 'v')");
      foreign.close();
      const before = await readFile(f.db);
      index = await f.open(provider);
      await index.stop();
      assert.equal(index.runtimeHealth().store?.last_error, null);
      assert.equal(f.rows().size, IDS.length);
      assert.deepEqual(await readFile(`${f.db}.damaged`), before, "the other file is kept as it was");
    });
  });

  test("a second process reads, writes nothing and takes over when the first ends", async () => {
    await withVault(async (f) => {
      const first = await f.open(new MockProvider());
      await waitFor(() => existsSync(f.db) && f.rows().size === IDS.length, "first rows");
      const before = f.rows();
      // The lock is held per connection, so a second index in this process meets it as another process would.
      for (const provider of [new MockProvider("mock-b", 6), new MockProvider()]) {
        const second = await f.open(provider);
        await f.vault.reindexFile(path.join(f.dir, "alpha.md"));
        await second.stop();
        assert.deepEqual(f.rows(), before, `rows after a second ${provider.id}`);
      }
      const next = await f.open(new MockProvider());
      await f.edit("beta", "written by the next one");
      await waitFor(() => f.rows().get("beta")?.hash !== before.get("beta")?.hash, "row of the first");
      await first.stop();
      await f.edit("alpha", "after the first ended");
      await waitFor(() => f.rows().get("alpha")?.hash !== before.get("alpha")?.hash, "take-over");
      await next.stop();
      assert.equal(f.rows().size, IDS.length);
    });
  });

  test("a failed write is kept for /health, tried again by itself, and once more by stop()", async () => {
    await withVault(async (f) => {
      const index = await f.open(new MockProvider());
      await waitFor(() => existsSync(f.db) && f.rows().size === IDS.length, "first rows");
      assert.deepEqual(index.runtimeHealth().store, { kind: "sqlite", rows: 3, last_error: null, last_error_at: null });
      const other = new DatabaseSync(f.db);
      const hashes = () => [...f.rows()].map(([id, row]) => id + row.hash).sort();
      for (const title of ["retried", "at stop"]) {
        const before = hashes();
        other.exec("BEGIN IMMEDIATE");
        await f.edit("beta", title);
        await waitFor(() => /locked/.test(index.runtimeHealth().store?.last_error ?? ""), "error in health");
        assert.deepEqual(hashes(), before);
        other.exec("ROLLBACK");
        if (title === "at stop") await index.stop();
        else await waitFor(() => index.runtimeHealth().store?.last_error === null, "retry");
        assert.notDeepEqual(hashes(), before);
      }
      other.close();
    });
  });

  test("renamed, moved and deleted memories leave one row per memory", async () => {
    await withVault(async (f) => {
      const provider = new MockProvider();
      await (await f.open(provider)).stop();
      // With no index running: one deleted, one renamed, one moved to a folder.
      await rm(path.join(f.dir, "alpha.md"));
      await writeFile(path.join(f.dir, "beta.md"), memoryMd("beta-renamed"));
      await mkdir(path.join(f.dir, "sub"));
      await rename(path.join(f.dir, "gamma.md"), path.join(f.dir, "sub", "gamma.md"));
      await f.reload();
      provider.texts = 0;
      const index = await f.open(provider);
      await waitFor(() => !f.rows().has("beta") && f.rows().has("beta-renamed"), "rows after the start");
      assert.deepEqual([...f.rows().keys()].sort(), ["beta-renamed", "gamma"]);
      assert.equal(provider.texts, 1, "a moved memory is not embedded again");
      // The same with a running index.
      await writeFile(path.join(f.dir, "beta.md"), memoryMd("beta-again"));
      await f.current().reindexFile(path.join(f.dir, "beta.md"));
      await rename(path.join(f.dir, "sub", "gamma.md"), path.join(f.dir, "gamma.md"));
      f.current().forgetFile(path.join(f.dir, "sub", "gamma.md"));
      await f.current().reindexFile(path.join(f.dir, "gamma.md"));
      await waitFor(() => [...f.rows().keys()].sort().join() === "beta-again,gamma", "rows after the changes");
      await index.stop();
    });
  });

  test("stop() while start() still reads the file keeps the rows", async () => {
    await withVault(async (f) => {
      await (await f.open(new MockProvider())).stop();
      const before = f.rows();
      const index = new EmbeddingIndex(f.vault, new MockProvider(), path.join(f.bastra, "embeddings.json"));
      const starting = index.start();
      await index.stop();
      assert.deepEqual(f.rows(), before);
      await starting;
      await index.stop();
      assert.deepEqual(f.rows(), before);
    });
  });

  test("vectors longer than provider.dim are kept across a restart, as with embeddings.json", async () => {
    await withVault(async (f) => {
      const provider = new MockProvider();
      const embed = async (texts: string[]) => (await provider.embed(texts)).map((v) => new Float32Array([...v, 1, 2]));
      const longer = Object.assign(new MockProvider(), { embed });
      await (await f.open(longer)).stop();
      await (await f.open(longer)).stop();
      assert.equal(f.rows().get("alpha")?.vector.length, 6 * 4);
      assert.equal(provider.texts, IDS.length);
    });
  });

  test("a batch that ends after stop() is written, and the file is closed again", async () => {
    await withVault(async (f) => {
      const slow = new MockProvider();
      const embed = slow.embed.bind(slow);
      let release = (): void => undefined;
      const held = new Promise<void>((r) => (release = r));
      slow.embed = async (texts) => {
        await held;
        return embed(texts);
      };
      const index = new EmbeddingIndex(f.vault, slow, path.join(f.bastra, "embeddings.json"));
      await index.start();
      await waitFor(() => index.inFlightCount() > 0, "batch under way");
      await index.stop();
      release();
      await waitFor(() => index.runtimeHealth().store?.rows === IDS.length, "late rows");
      const next = new VectorStore(f.dir, { file: f.db, local: false }, { id: "mock-a", dim: 4 });
      const cache = new EmbedCache(f.dir, path.join(f.bastra, "embed-cache.json"), "mock-a", 4);
      const vectors = await next.load(cache);
      vectors.delete("alpha");
      assert.equal(await next.save(vectors, cache), 1, "the lock is free");
      await next.close();
    });
  });

  test("many rows reach the file by a checkpoint while the store stays open", async () => {
    await withVault(async (f) => {
      const cache = new EmbedCache(f.dir, path.join(f.bastra, "embed-cache.json"), "mock-a", 1024);
      const store = new VectorStore(f.dir, { file: f.db, local: false }, { id: "mock-a", dim: 1024 });
      const vectors = new Map(Array.from({ length: 300 }, (_, n) => ["m" + n, new Float32Array(1024).fill(n)]));
      assert.equal(await store.save(vectors, cache), 300);
      await waitFor(() => statSync(f.db).size > 300 * 4096, "rows in the file itself");
      await store.close();
    });
  });

  test("a vault folder that is gone is not created", async () => {
    await withVault(async (f) => {
      const gone = path.join(f.dir, "gone");
      const cache = new EmbedCache(gone, path.join(gone, ".bastra", "embed-cache.json"), "mock-a", 4);
      const store = new VectorStore(
        gone,
        { file: path.join(gone, ".bastra", "vectors.db"), local: false },
        { id: "mock-a", dim: 4 }
      );
      await assert.rejects(store.save(new Map([["alpha", new Float32Array(4)]]), cache));
      assert.ok(!existsSync(gone));
      await store.close();
    });
  });
});

test("vector-store: a script without the variable finds the vectors of the database", async () => {
  await withVault(async (f) => {
    await (await f.open(new MockProvider())).stop();
    delete process.env.BASTRA_VECTOR_DB;
    const provider = new MockProvider();
    const index = await f.open(provider);
    assert.equal(index.runtimeHealth().store?.kind, "sqlite");
    await index.stop();
    assert.equal(provider.texts, 0);

    const copy = path.join(f.dir, "copy.json");
    assert.equal(await copyVectors(f.dir, copy), true);
    const data = JSON.parse(await readFile(copy, "utf-8"));
    assert.deepEqual([data.provider, data.dim, Object.keys(data.vectors).length], ["mock-a", 4, IDS.length]);
    assert.equal(data.vectors.alpha, f.rows().get("alpha")?.vector.toString("base64"));
    assert.equal(await copyVectors(path.join(f.dir, "nowhere"), copy), false);

    process.env.BASTRA_VECTOR_DB = "off";
    const json = await f.open(new MockProvider());
    assert.equal(json.runtimeHealth().store?.kind, "json");
    await json.stop();
  });
});

test("vector-store: without BASTRA_VECTOR_DB the vectors stay in embeddings.json", async () => {
  await withVault(async (f) => {
    delete process.env.BASTRA_VECTOR_DB;
    await (await f.open(new MockProvider())).stop();
    assert.ok(existsSync(path.join(f.bastra, "embeddings.json")));
    // stop() does not wait for the cache file.
    await waitFor(() => existsSync(path.join(f.bastra, "embed-cache.json")), "cache file");
    assert.ok(!existsSync(f.db));
  });
});

test("vector-store: a vault in a sync folder has its database on this machine", async (t) => {
  const state = await mkdtemp(path.join(tmpdir(), "bastra-vector-local-"));
  const before = { db: process.env.BASTRA_VECTOR_DB, app: process.env.BASTRA_DB_PATH };
  t.after(async () => {
    for (const [key, value] of [
      ["BASTRA_VECTOR_DB", before.db],
      ["BASTRA_DB_PATH", before.app],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  process.env.BASTRA_DB_PATH = path.join(state, "recall.db");
  const databases = async () =>
    (await readdir(path.join(state, "vectors")).catch(() => [])).filter((name) => name.endsWith(".db"));

  await withVault(
    async (f) => {
      await writeOldFiles(f);
      const inVault = (await readdir(f.bastra)).sort();
      const provider = new MockProvider();
      process.env.BASTRA_VECTOR_DB = "1";
      const index = await f.open(provider);
      assert.deepEqual(Buffer.from(index.snapshot().get("beta")?.buffer as ArrayBuffer), MOVED.get("beta"));
      assert.equal(index.runtimeHealth().store?.kind, "sqlite");
      await index.stop();
      assert.equal(provider.texts, 0, "the vectors of the vault are taken over");
      assert.deepEqual(
        (await readdir(f.bastra)).sort(),
        inVault,
        "another machine keeps its files, no SQLite in the vault"
      );
      assert.equal((await databases()).length, 1);

      delete process.env.BASTRA_VECTOR_DB;
      const other = await f.open(provider);
      assert.equal(
        other.runtimeHealth().store?.kind,
        "sqlite",
        "a process without the variable uses the same database"
      );
      await other.stop();
      const copy = path.join(f.dir, "copy.json");
      assert.equal(await copyVectors(f.dir, copy), true);
      assert.equal(JSON.parse(await readFile(copy, "utf-8")).vectors.beta, MOVED.get("beta")?.toString("base64"));

      // The folder is not mounted yet: an empty vault takes nothing from the database.
      const empty = new Vault(f.dir);
      const early = new EmbeddingIndex(empty, provider, path.join(f.bastra, "embeddings.json"));
      await early.start();
      await early.stop();
      const later = await f.open(provider);
      assert.equal(later.size(), IDS.length);
      await later.stop();
      assert.equal(provider.texts, 0);

      process.env.BASTRA_VECTOR_DB = "0";
      const json = await f.open(provider);
      assert.equal(json.runtimeHealth().store?.kind, "json");
      await json.stop();
    },
    path.join("Dropbox", "vault")
  );

  await withVault(async (f) => {
    process.env.BASTRA_VECTOR_DB = "local";
    await (await f.open(new MockProvider())).stop();
    assert.ok(!existsSync(f.db));
    assert.equal((await databases()).length, 2, "local asks for it anywhere, one file per vault");
  });
});
