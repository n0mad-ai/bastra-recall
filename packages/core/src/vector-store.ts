/**
 * The vectors in SQLite, one row per memory: a changed memory writes its own
 * row, an index without changes writes nothing. The row carries the content
 * hash too, so there is no embed-cache.json beside the file.
 *
 * WAL with synchronous=NORMAL: a commit does not wait for the disk. A power cut
 * can cost the last rows, not the file; start() embeds what is missing or stale.
 * A damaged file, or one with other tables, is moved aside and a new one begun.
 *
 * SQLite works on the main thread, so nothing here waits inside it: a busy file
 * is tried again between turns of the event loop, many rows are written in parts
 * of one transaction, and the checkpoint has its own thread. What is left here
 * is one fsync in the first write after a checkpoint, and those of creating and
 * closing the file.
 *
 * One process writes, the first to lock `<file>.lock`; the others read, and
 * take over when it ends. A process with another model than the file has its
 * own file beside it, with its own lock, so the two never wait for each other.
 *
 * WAL needs all processes on one computer, and a cloud client copies the parts
 * of the file at different moments. For a vault in a sync folder the file is
 * therefore kept in the data directory of this machine, beside recall.db.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, rename, truncate, writeFile } from "node:fs/promises";
import * as path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Worker } from "node:worker_threads";
import type { EmbedCache } from "./embed-cache.js";
import { isOffValue, isOnValue } from "./env-switch.js";
import { bastraDataDir, isInSyncFolder, localStatePath, physicalPath } from "./platform-paths.js";
import { ensureVaultDir } from "./vault-root-guard.js";

type Vectors = Map<string, Float32Array>;

/** What the file holds for an id. */
type Written = { vector: Float32Array; hash: string | null };

interface Model {
  id: string;
  dim: number;
}

interface Changes {
  put: { id: string; vector: Float32Array; hash: string | null; embeddedAt: string | null }[];
  gone: string[];
}

/** As SQLite keeps them in sqlite_schema, so a file with other tables is told from ours. */
const TABLES: Record<string, string> = {
  model:
    "CREATE TABLE model (one INTEGER PRIMARY KEY CHECK(one=1), provider TEXT NOT NULL, dim INTEGER NOT NULL) STRICT",
  vectors: "CREATE TABLE vectors (id TEXT PRIMARY KEY, hash TEXT, embedded_at TEXT, vector BLOB NOT NULL) STRICT",
};

/** 4096: the smallest file and, with 8192, the fewest bytes per changed row at 1024 dimensions. */
const SCHEMA = `PRAGMA page_size=4096;
  PRAGMA journal_mode=WAL;
  PRAGMA synchronous=NORMAL;
  PRAGMA wal_autocheckpoint=0;
  PRAGMA journal_size_limit=4194304;
  ${Object.values(TABLES)
    .map((sql) => sql.replace("TABLE", "TABLE IF NOT EXISTS"))
    .join(";")}`;

const UPSERT = `INSERT INTO vectors (id, hash, embedded_at, vector) VALUES (?, ?, ?, ?) ON CONFLICT(id)
  DO UPDATE SET hash=excluded.hash, embedded_at=excluded.embedded_at, vector=excluded.vector`;

/** SQLITE_CORRUPT and SQLITE_NOTADB; SQLITE_BUSY and SQLITE_LOCKED. */
const DAMAGED = [11, 26];
const BUSY = [5, 6];
const BUSY_TRIES = 40;
const BUSY_PAUSE_MS = 50;

/** Rows written before the event loop gets a turn. */
const PART = 100;

/** Rows in the WAL before a checkpoint moves them into the file, about 4 MB. */
const CHECKPOINT_ROWS = 300;
const CHECKPOINT = `const { workerData } = require("node:worker_threads");
  const db = new (require("node:sqlite").DatabaseSync)(workerData, { timeout: 0 });
  db.exec("PRAGMA synchronous=NORMAL; PRAGMA wal_checkpoint(PASSIVE)");
  db.close();`;

class OtherTables extends Error {}

function codeOf(err: unknown): number {
  return ((err as { errcode?: number }).errcode ?? 0) & 0xff;
}

function isDamaged(err: unknown): boolean {
  return err instanceof OtherTables || DAMAGED.includes(codeOf(err));
}

/** Throws when a table of ours exists with another definition. */
function checkTables(db: DatabaseSync): void {
  const found = db.prepare(
    "SELECT lower(name) AS name, sql FROM sqlite_schema WHERE lower(name) IN ('model', 'vectors')"
  );
  for (const { name, sql } of found.all()) {
    if (sql !== TABLES[String(name)]) throw new OtherTables(`the table ${name} is not one of this store`);
  }
}

function modelKey(model: Model): string {
  return `${model.id}-${model.dim}`;
}

/** The file of a model that came second. The rows of a replaced model were moved to this name before, and are used again. */
function fileOfModel(file: string, key: string): string {
  return `${file}.${suffixOf(key)}`;
}

function suffixOf(key: string): string {
  return key.replace(/[^\w.-]+/g, "_");
}

/** The model whose rows the file holds; null before the first row. */
function modelOf(db: DatabaseSync): Model | null {
  const row = db.prepare("SELECT provider, dim FROM model").get();
  return row ? { id: String(row.provider), dim: Number(row.dim) } : null;
}

export interface VectorDbLocation {
  file: string;
  /** In the data directory of this machine, not in the vault. */
  local: boolean;
}

/** The database of this vault on this machine, beside recall.db. */
function localVectorDb(vaultRoot: string): string {
  const dataDir = process.env.BASTRA_DB_PATH ? path.dirname(process.env.BASTRA_DB_PATH) : bastraDataDir();
  const key = createHash("sha256").update(physicalPath(vaultRoot)).digest("hex").slice(0, 16);
  return path.join(dataDir, "vectors", `${key}.db`);
}

/**
 * `BASTRA_VECTOR_DB` on = `vectors.db` beside embeddings.json, or in the data directory when the vault is in a
 * sync folder; `local` = always there; off = embeddings.json. Off by default.
 * Unset, a vault that was moved to a database keeps using it, so a script started without the variable
 * does not embed the vault again.
 * Only the embeddings.json of the vault itself has a local database: a script with a file of its own must never
 * write into the rows in use.
 */
export function vectorDbLocation(vaultRoot: string, persistPath: string): VectorDbLocation | null {
  const value = process.env.BASTRA_VECTOR_DB;
  if (isOffValue(value)) return null;
  const beside = { file: path.join(path.dirname(persistPath), "vectors.db"), local: false };
  const on = isOnValue(value);
  if (path.resolve(persistPath) === path.join(path.resolve(vaultRoot), ".bastra", "embeddings.json")) {
    const local = { file: localVectorDb(vaultRoot), local: true };
    const wanted = value?.trim().toLowerCase() === "local" || (on && isInSyncFolder(vaultRoot));
    if (wanted || (!on && existsSync(local.file))) return local;
  }
  return on || (existsSync(beside.file) && !existsSync(persistPath)) ? beside : null;
}

function bytesOf(v: Float32Array): Buffer {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
}

function vectorFromBytes(bytes: Uint8Array): Float32Array {
  return new Float32Array(new Uint8Array(bytes).buffer);
}

/** Runs `parts` in one transaction with a turn of the event loop between them. */
async function transaction(db: DatabaseSync, parts: Iterator<void>): Promise<void> {
  db.exec("BEGIN IMMEDIATE");
  try {
    while (!parts.next().done) await new Promise((r) => setImmediate(r));
    db.exec("COMMIT");
  } catch (err) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw err;
  }
}

async function openDb(file: string): Promise<DatabaseSync> {
  // Loaded here: a process without this store does not pay for SQLite.
  const sqlite = await import("node:sqlite");
  return new sqlite.DatabaseSync(file, { timeout: 0 });
}

export class VectorStore {
  /** `at.file`, or the file of our model once `at.file` turned out to hold another. */
  private file: string;
  private db: DatabaseSync | null = null;
  /** Held from the first load or save to close(); the system frees it when the process dies. */
  private lock: DatabaseSync | null = null;
  private written = new Map<string, Written>();
  /** What the running save found to write; void once `written` is. */
  private pending: Changes | null = null;
  private sinceCheckpoint = 0;
  private checkpoint: Worker | null = null;
  /** The model of the file when it is not ours. */
  private foreign: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly vaultRoot: string,
    private readonly at: VectorDbLocation,
    private readonly model: Model
  ) {
    this.file = at.file;
  }

  /** The stored vectors of this model; their hashes go into `cache`. */
  load(cache: EmbedCache): Promise<Vectors> {
    return this.inTurn(async () => {
      if (!existsSync(this.file)) return new Map();
      const vectors = await this.openOwn(cache);
      if (!this.lock) console.error(`[bastra.embeddings] another process writes ${this.file}, this one reads it`);
      return vectors;
    });
  }

  /** Writes the rows that differ from the file, in one transaction. Returns their number. */
  save(vectors: Vectors, cache: EmbedCache): Promise<number> {
    return this.inTurn(async () => {
      this.pending = this.changes(vectors, cache);
      if (this.pending.put.length + this.pending.gone.length === 0) return 0;
      await this.ensureDir();
      await this.claim();
      return this.withDb((db) => this.write(db, vectors, cache));
    });
  }

  /** Waits for a running save. A later save opens the file again. */
  close(): Promise<void> {
    return this.inTurn(async () => {
      const running = this.checkpoint;
      running?.ref();
      if (running) await new Promise((done) => running.once("exit", done));
      this.db?.close();
      this.db = null;
      this.lock?.close();
      this.lock = null;
    });
  }

  /** Rows the file holds for this index. */
  rows(): number {
    return this.written.size;
  }

  private async ensureDir(): Promise<void> {
    if (!this.at.local) {
      await ensureVaultDir(this.vaultRoot, path.dirname(this.file));
      return;
    }
    const file = localStatePath(this.file, "The vector database");
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async takeLock(): Promise<boolean> {
    const file = `${this.file}.lock`;
    for (let healed = false; !this.lock; healed = true) {
      const lock = await openDb(file);
      try {
        lock.exec("BEGIN EXCLUSIVE");
        this.lock = lock;
      } catch (err) {
        lock.close();
        if (BUSY.includes(codeOf(err))) return false;
        if (healed || !isDamaged(err)) throw err;
        // Emptied, not moved: it holds no data, and with a new file two processes could each lock one of their own.
        await truncate(file);
        console.error(`[bastra.embeddings] ${file} was damaged (${(err as Error).message}), emptied`);
      }
    }
    return true;
  }

  /** Locks and reads the file; when it holds another model, the file of ours beside it. */
  private async openOwn(cache: EmbedCache | null): Promise<Vectors> {
    this.foreign = null;
    await this.takeLock();
    const vectors: Vectors = existsSync(this.file) ? await this.withDb((db) => this.read(db, cache)) : new Map();
    if (this.foreign === null || this.file !== this.at.file) return vectors;
    this.forget();
    this.lock?.close();
    this.lock = null;
    this.file = fileOfModel(this.at.file, modelKey(this.model));
    console.error(`[bastra.embeddings] ${this.at.file} holds ${this.foreign}, this process uses ${this.file}`);
    return this.openOwn(cache);
  }

  /** The lock is taken, but by a process with another model: the file beside it may be free. */
  private async sharedIsForeign(): Promise<boolean> {
    if (this.file !== this.at.file || !existsSync(this.file)) return false;
    const model = await this.withDb(modelOf);
    return model !== null && modelKey(model) !== modelKey(this.model);
  }

  /** Makes this process the writer of a file whose rows it knows. */
  private async claim(): Promise<void> {
    if (!this.lock || !existsSync(this.file)) {
      const free = (await this.takeLock()) || (await this.sharedIsForeign());
      if (free) {
        this.forget();
        await this.openOwn(null);
      }
      if (!this.lock) throw new Error(`another process writes ${this.file}`);
    }
    if (this.foreign === null) return;
    // Two model names that give one file name.
    this.forget();
    const kept = await moveAside(this.file, suffixOf(this.foreign), ["-wal", "-shm"]);
    this.foreign = null;
    console.error(`[bastra.embeddings] the vectors of the other model are kept in ${kept}`);
  }

  private async withDb<T>(work: (db: DatabaseSync) => T | Promise<T>): Promise<T> {
    let healed = false;
    for (let tries = 1; ; tries++) {
      try {
        return await work(await this.open());
      } catch (err) {
        if (BUSY.includes(codeOf(err)) && tries < BUSY_TRIES) {
          await new Promise((r) => setTimeout(r, BUSY_PAUSE_MS));
          continue;
        }
        if (healed || !this.lock || !isDamaged(err)) throw err;
        healed = true;
        this.forget();
        const kept = await moveAside(this.file, "damaged", ["-wal", "-shm"]);
        console.error(`[bastra.embeddings] ${this.file} is damaged (${(err as Error).message}), moved to ${kept}`);
      }
    }
  }

  private async open(): Promise<DatabaseSync> {
    if (this.db) return this.db;
    // What a killed process left in the WAL goes into the file with the next save.
    this.sinceCheckpoint = existsSync(`${this.file}-wal`) ? CHECKPOINT_ROWS : 0;
    const db = await openDb(this.file);
    try {
      checkTables(db);
      db.exec(SCHEMA);
    } catch (err) {
      db.close();
      throw err;
    }
    return (this.db = db);
  }

  /** Drops the connection and the knowledge of what the file holds. */
  private forget(): void {
    try {
      this.db?.close();
    } catch {
      // the file behind it is damaged or gone
    }
    this.db = null;
    this.written.clear();
    this.pending = null;
  }

  private read(db: DatabaseSync, cache: EmbedCache | null): Vectors {
    const vectors: Vectors = new Map();
    const owner = modelOf(db);
    if (owner && modelKey(owner) !== modelKey(this.model)) {
      this.foreign = modelKey(owner);
      return vectors;
    }
    for (const row of db.prepare("SELECT id, hash, embedded_at, vector FROM vectors").iterate()) {
      const id = String(row.id);
      const bytes = row.vector as Uint8Array;
      const vector = vectorFromBytes(bytes);
      const hash = row.hash as string | null;
      vectors.set(id, vector);
      this.written.set(id, { vector, hash });
      if (hash !== null) {
        cache?.restore(id, { hash, vector_dim: this.model.dim, embedded_at: String(row.embedded_at) });
      }
    }
    return vectors;
  }

  private changes(vectors: Vectors, cache: EmbedCache): Changes {
    const put: Changes["put"] = [];
    for (const [id, vector] of vectors) {
      const entry = cache.get(id);
      const hash = entry?.hash ?? null;
      if (!this.holds(id, vector, hash)) put.push({ id, vector, hash, embeddedAt: entry?.embedded_at ?? null });
    }
    return { put, gone: [...this.written.keys()].filter((id) => !vectors.has(id)) };
  }

  private async write(db: DatabaseSync, vectors: Vectors, cache: EmbedCache): Promise<number> {
    const { put, gone } = this.pending ?? this.changes(vectors, cache);
    await transaction(db, this.writeParts(db, put, gone));
    for (const { id, vector, hash } of put) this.written.set(id, { vector, hash });
    for (const id of gone) this.written.delete(id);
    this.sinceCheckpoint += put.length + gone.length;
    if (this.sinceCheckpoint >= CHECKPOINT_ROWS) await this.startCheckpoint();
    return put.length + gone.length;
  }

  private *writeParts(db: DatabaseSync, put: Changes["put"], gone: string[]): Iterator<void> {
    db.prepare("INSERT OR IGNORE INTO model VALUES (1, ?, ?)").run(this.model.id, this.model.dim);
    const upsert = db.prepare(UPSERT);
    let n = 0;
    for (const { id, vector, hash, embeddedAt } of put) {
      upsert.run(id, hash, embeddedAt, bytesOf(vector));
      if (++n % PART === 0) yield;
    }
    const remove = db.prepare("DELETE FROM vectors WHERE id = ?");
    for (const id of gone) {
      remove.run(id);
      if (++n % PART === 0) yield;
    }
  }

  /** Not awaited by a save; a failed one is made up for by the next, or by close(). */
  private async startCheckpoint(): Promise<void> {
    if (this.checkpoint) return;
    const { Worker } = await import("node:worker_threads");
    this.sinceCheckpoint = 0;
    this.checkpoint = new Worker(CHECKPOINT, { eval: true, workerData: this.file });
    this.checkpoint.unref();
    this.checkpoint.on("error", (err) => console.error("[bastra.embeddings] vector database checkpoint:", err));
    this.checkpoint.on("exit", () => (this.checkpoint = null));
  }

  /** The file has this vector and hash. A memory embedded again brings a new array, often with the same bytes. */
  private holds(id: string, vector: Float32Array, hash: string | null): boolean {
    const row = this.written.get(id);
    if (!row || row.hash !== hash) return false;
    if (row.vector !== vector && !bytesOf(row.vector).equals(bytesOf(vector))) return false;
    row.vector = vector;
    return true;
  }
}

/**
 * Copies the vectors a daemon keeps for this vault to `target`, in the form of embeddings.json, for scripts
 * that work on a copy: those of `model` when it has a file of its own. False when the vault has none.
 */
export async function copyVectors(vaultRoot: string, target: string, model?: Model): Promise<boolean> {
  const source = path.join(vaultRoot, ".bastra", "embeddings.json");
  const file = vectorDbLocation(vaultRoot, source)?.file;
  if (!existsSync(file ?? source)) return false;
  if (!file) {
    await copyFile(source, target);
    return true;
  }
  const { DatabaseSync } = await import("node:sqlite");
  let db = new DatabaseSync(file, { readOnly: true });
  try {
    const own = model && fileOfModel(file, modelKey(model));
    const shared = modelOf(db);
    if (own && shared && modelKey(shared) !== modelKey(model) && existsSync(own)) {
      db.close();
      db = new DatabaseSync(own, { readOnly: true });
    }
    const rows = db.prepare("SELECT id, vector FROM vectors").all();
    const vectors = Object.fromEntries(rows.map((r) => [r.id, Buffer.from(r.vector as Uint8Array).toString("base64")]));
    await writeFile(target, JSON.stringify({ ...db.prepare("SELECT provider, dim FROM model").get(), vectors }));
  } finally {
    db.close();
  }
  return true;
}

/** Renames `file` to `<file>.<suffix>`, numbered when that name is taken. Returns the new name. */
export async function moveAside(file: string, suffix: string, companions: string[] = []): Promise<string> {
  let target = `${file}.${suffix}`;
  for (let n = 2; existsSync(target); n++) target = `${file}.${suffix}.${n}`;
  for (const end of ["", ...companions]) if (existsSync(file + end)) await rename(file + end, target + end);
  return target;
}
