/**
 * A cheap first pass over all vectors: one signed byte per number, compared in
 * WebAssembly SIMD. The caller scores only the best of this pass exactly, on
 * the original vectors.
 *
 * The bytes lie in blocks of 16 MB of WebAssembly memory, each followed by room
 * for its scores. A block is added when the last one is full; its empty part is
 * never touched, so it takes no RAM. A changed memory rewrites its own row, a
 * removed one leaves its row to the next new one.
 */

import { isOnValue } from "./env-switch.js";

/** `BASTRA_EMBED_BYTE_SCAN=1` turns the pass on; default: every vector is scored. */
export function byteScanEnabled(): boolean {
  return isOnValue(process.env.BASTRA_EMBED_BYTE_SCAN);
}

/** Vectors kept for exact scoring: per wanted hit, and at least. */
const KEEP_PER_HIT = 2;
const KEEP_MIN = 200;

const BLOCK_BYTES = 16 * 1024 * 1024;
const PAGE_BYTES = 65536;
const MAX_PAGES = 65536;
const STEPS = 4096;

/** byte-scan.c, compiled; the command is in that file. */
const KERNEL =
  "AGFzbQEAAAABDQJgAAF/YAV/f39/fwACDwEDZW52Bm1lbW9yeQIAAQMDAgABBAUBcAEBAQcNAgRiYXNlAAACczgAAQriAQISAEGAgISAAEH//wNqQYCAfHELzAEEAX8BewF/AnsCQCABQQFIDQACQCAEQQFIDQBBACEFA0D9DAAAAAAAAAAAAAAAAAAAAAAhBkEAIQcDQCAAIAdq/QAAACII/YgBIAIgB2r9AAAAIgn9iAH9ugEgBv2uASAI/YcBIAn9hwH9ugH9rgEhBiAHQRBqIgcgBEgNAAsgAyAFQQJ0aiAG/RsAIAb9GwFqIAb9GwJqIAb9GwNqNgIAIAAgBGohACAFQQFqIgUgAUcNAAwCCwsgAUECdCIHRQ0AIANBACAH/AsACws=";

/** The part of WebAssembly used here; the compiler settings of this package do not declare it. */
interface WasmMemory {
  readonly buffer: ArrayBuffer;
  grow(pages: number): number;
}
type WasmModule = object;
declare const WebAssembly:
  | {
      validate(bytes: Uint8Array): boolean;
      Module: new (bytes: Uint8Array) => WasmModule;
      Memory: new (limits: { initial: number; maximum: number }) => WasmMemory;
      Instance: new (module: WasmModule, imports: { env: { memory: WasmMemory } }) => { exports: unknown };
    }
  | undefined;

interface Kernel {
  base(): number;
  s8(rows: number, count: number, query: number, out: number, dim: number): void;
}

type Entry = [string, Float32Array];

/** One vector of the table; a free row has none and keeps its place for the next new vector. */
interface Row {
  /** Its place in the table, counted over all blocks. */
  readonly at: number;
  entry: Entry | null;
  /** Turns the integer score into the cosine, up to the length of the query. */
  factor: number;
  /** The cosine with the last query as the bytes tell it, up to that length. It picks candidates and is no hit's score. */
  estimate: number;
}

export class ByteScan {
  /** Null once the pass cannot run here. */
  private module = compile();
  private table: ByteTable | null = null;

  /** The entries worth exact scoring for the top `k`; all of them when the pass cannot run or would not pay. */
  candidates(q: Float32Array, k: number, vectors: ReadonlyMap<string, Float32Array>): Iterable<Entry> {
    const keep = Math.max(KEEP_MIN, KEEP_PER_HIT * k);
    if (!this.module || q.length === 0 || q.length % 16 !== 0 || keep * 2 > vectors.size) return vectors;
    try {
      if (this.table?.dim !== q.length) this.table = new ByteTable(this.module, q.length);
      this.table.update(vectors);
      return this.table.best(q, keep);
    } catch (err) {
      // No memory for the next block: a new table would fail on every search, so the pass stays off.
      console.error("[bastra.embeddings] byte scan:", err);
      this.table = null;
      this.module = null;
      return vectors;
    }
  }
}

/** Null where WebAssembly or its SIMD is missing. */
function compile(): WasmModule | null {
  const bytes = Buffer.from(KERNEL, "base64");
  if (typeof WebAssembly === "undefined" || !WebAssembly.validate(bytes)) return null;
  return new WebAssembly.Module(bytes);
}

/** The factor that brings the largest number to 127; 0 for a vector without a usable one. */
function scaleOf(v: Float32Array): number {
  let max = 0;
  for (let i = 0; i < v.length; i++) {
    const x = Math.abs(v[i]);
    if (x > max) max = x;
  }
  return max > 0 && max < Infinity ? 127 / max : 0;
}

/**
 * Writes the numbers as bytes, rounded to the nearest. Returns the sum of their squares.
 * The offset keeps every number positive for the cut to an integer: a branch on the sign would cost three times as much.
 */
function quantize(v: Float32Array, scale: number, bytes: Int8Array): number {
  let squares = 0;
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    squares += x * x;
    bytes[i] = ((x * scale + 128.5) | 0) - 128;
  }
  return squares;
}

class ByteTable {
  private readonly memory: WasmMemory;
  private readonly kernel: Kernel;
  private readonly rowsPerBlock: number;
  private readonly blockBytes: number;
  /** Where the query lies; the blocks begin behind it. */
  private readonly queryAt: number;
  private readonly blocksAt: number;
  private blocks = 0;

  private readonly rows: Row[] = [];
  private readonly rowOf = new Map<string, Row>();
  private readonly free: Row[] = [];
  /** The vectors in map order at the last update: the same arrays again means that nothing changed. */
  private seen: Float32Array[] = [];

  constructor(
    module: WasmModule,
    readonly dim: number
  ) {
    if (!WebAssembly) throw new Error("no WebAssembly");
    this.memory = new WebAssembly.Memory({ initial: 4, maximum: MAX_PAGES });
    const { exports } = new WebAssembly.Instance(module, { env: { memory: this.memory } });
    this.kernel = exports as Kernel;
    this.rowsPerBlock = Math.floor(BLOCK_BYTES / dim);
    this.blockBytes = this.rowsPerBlock * (dim + 4);
    this.blockBytes += -this.blockBytes & 15;
    this.queryAt = this.kernel.base();
    this.blocksAt = this.queryAt + dim;
  }

  /** Brings the table to the state of `vectors`; writes only what differs. */
  update(vectors: ReadonlyMap<string, Float32Array>): void {
    if (this.isCurrent(vectors)) return;
    this.seen = [];
    for (const [id, row] of this.rowOf) {
      if (vectors.has(id)) continue;
      this.rowOf.delete(id);
      row.entry = null;
      this.free.push(row);
    }
    for (const [id, vector] of vectors) {
      const row = this.rowOf.get(id) ?? this.free.pop() ?? this.newRow();
      if (row.entry?.[1] !== vector) this.write(row, id, vector);
    }
    this.seen = [...vectors.values()];
  }

  private isCurrent(vectors: ReadonlyMap<string, Float32Array>): boolean {
    if (vectors.size !== this.seen.length) return false;
    let n = 0;
    for (const vector of vectors.values()) if (this.seen[n++] !== vector) return false;
    return true;
  }

  private newRow(): Row {
    const row: Row = { at: this.rows.length, entry: null, factor: 0, estimate: 0 };
    this.reserve(row.at);
    this.rows.push(row);
    return row;
  }

  private write(row: Row, id: string, vector: Float32Array): void {
    // A vector of another length gets 0, here as in the exact pass.
    const scale = vector.length === this.dim ? scaleOf(vector) : 0;
    const bytes = new Int8Array(this.memory.buffer, this.addressOf(row.at), this.dim);
    const squares = scale === 0 ? 0 : quantize(vector, scale, bytes);
    if (squares === 0) bytes.fill(0);
    row.factor = squares > 0 ? 1 / (scale * Math.sqrt(squares)) : 0;
    row.entry = [id, vector];
    this.rowOf.set(id, row);
  }

  private addressOf(at: number): number {
    const block = Math.floor(at / this.rowsPerBlock);
    return this.blocksAt + block * this.blockBytes + (at - block * this.rowsPerBlock) * this.dim;
  }

  /** Growing detaches every view of the memory, so none is kept between calls. */
  private reserve(at: number): void {
    if (at < this.blocks * this.rowsPerBlock) return;
    const end = this.blocksAt + (this.blocks + 1) * this.blockBytes;
    this.memory.grow(Math.ceil((end - this.memory.buffer.byteLength) / PAGE_BYTES));
    this.blocks++;
  }

  /** The entries with the `keep` best estimates, and those that tie with the last of them. */
  best(q: Float32Array, keep: number): Entry[] {
    const scale = scaleOf(q);
    quantize(q, scale, new Int8Array(this.memory.buffer, this.queryAt, this.dim));
    this.compare();
    let low = Infinity;
    let high = -Infinity;
    for (const { estimate } of this.rowOf.values()) {
      if (estimate < low) low = estimate;
      if (estimate > high) high = estimate;
    }
    // Counting by step instead of sorting. The free rows are compared too, but not counted.
    const toStep = high > low ? (STEPS - 1) / (high - low) : 0;
    const perStep = new Uint32Array(STEPS);
    for (const { estimate } of this.rowOf.values()) perStep[Math.floor((estimate - low) * toStep)]++;
    let cut = STEPS;
    for (let sum = 0; sum < keep && cut > 0;) sum += perStep[--cut];
    const out: Entry[] = [];
    for (const { entry, estimate } of this.rowOf.values()) {
      if (entry && Math.floor((estimate - low) * toStep) >= cut) out.push(entry);
    }
    return out;
  }

  /** Compares every row with the query, block by block. */
  private compare(): void {
    for (let block = 0; block < this.blocks; block++) {
      const rows = this.rows.slice(block * this.rowsPerBlock, (block + 1) * this.rowsPerBlock);
      const rowsAt = this.blocksAt + block * this.blockBytes;
      const outAt = rowsAt + this.rowsPerBlock * this.dim;
      this.kernel.s8(rowsAt, rows.length, this.queryAt, outAt, this.dim);
      const out = new Int32Array(this.memory.buffer, outAt, rows.length);
      rows.forEach((row, n) => (row.estimate = out[n] * row.factor));
    }
  }
}
