/**
 * Zwei Score-Räume, drei Merge-Pfade (Codex-Gegenreview).
 *
 * Läuft der Vektor-Arm, ist `score` eine skalierte Rang-Summe mit Obergrenze
 * 163.934 — die Bänder 50/100 bedeuten dort etwas. Fällt der Arm aus, kommen
 * ROHE BM25-Werte auf offener Skala (auf einem echten Vault sechsstellig).
 * `score_kind` / `unfused` tragen diesen Unterschied über die Leitung.
 *
 * Jeder Merge, der beide Räume numerisch vergleicht, wirft diese Information
 * weg und lässt den unbegrenzten Raum gewinnen — 405585 schlägt 160 immer,
 * ohne dass 405585 etwas Besseres wäre. Genau das prüfen die Tests hier, in
 * derselben Reihenfolge wie die Befunde:
 *
 *   1. mergeBatchResults        — Batch-Queries mit ungleich degradierten Armen
 *   3. /hook/recall content-arm — Prompt- und Content-Recall degradieren einzeln
 *   4. mergeHookRecallHits      — Belege aus dem Verlierer im Score-Gewinner
 *
 * Runner: `node --import tsx --import ./scripts/test-env.mjs --test packages/daemon/__tests__/score-space-merges.test.ts`
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import {
  Vault,
  SearchIndex,
  EmbeddingIndex,
  type EmbeddingProvider,
  type RecallHit,
  fuseRRF,
} from "@bastra-recall/core";
import { RRF_K, RRF_SCALE } from "@bastra-recall/core/rrf";
import { mergeBatchResults } from "../src/recall-batch.js";
import { mergeHookRecallHits } from "../src/http.js";
import { recallHandler, type ToolDeps } from "../src/tool-handlers.js";
import { startHttpServer } from "../src/http.js";
import { Telemetry } from "../src/telemetry.js";
import { extractCandidatePools, type TelemetryEvent } from "../src/learned-recall/harvest.js";
import { SCORE_VERSION, currentScoreVersion } from "../src/score-space.js";

// #362: these tests measure the dense arm on short hook queries ("ANCHORWORD");
// the query router, live by default since v1.0.1, would skip that arm.
process.env.BASTRA_QUERY_ROUTER = "shadow";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Obergrenze der fusionierten Skala: Rang 1 in beiden Armen. */
const RRF_CEILING = (2 * RRF_SCALE) / (RRF_K + 1);

/** Acht seltene Terme — ihr BM25-Rohwert liegt in einem 200er-Vault bei ~5643. */
const RARE_TERMS = ["zzalpha", "zzbeta", "zzgamma", "zzdelta", "zzepsilon", "zzzeta", "zzeta", "zztheta"];

function memoryMd(id: string, trigger: string, body: string): string {
  const ts = new Date().toISOString();
  return [
    "---",
    `id: ${id}`,
    `title: ${id} ${trigger}`,
    "type: lesson",
    `summary: ${trigger} summary`,
    "topic_path:",
    "  - test",
    "tags:",
    "  - test",
    "scope: test",
    "recall_when:",
    `  - ${trigger}`,
    `created: ${ts}`,
    `updated: ${ts}`,
    "---",
    "",
    body,
    "",
  ].join("\n");
}

// ─── Befund 1: Batch ───────────────────────────────────────────────────────

test("Befund 1 — mergeBatchResults: ungleich degradierte Arme sortieren nicht mehr über Räume hinweg", () => {
  // Der nachgestellte Fall: Query 1 lief hybrid (Rang-Summe, ≤163.934),
  // Query 2 fiel auf rohes BM25 zurück (offene Skala). Ein Score-Vergleich
  // stellt 405585 unbesehen an die Spitze.
  const merged = mergeBatchResults(
    ["hybrid phrasing", "degraded phrasing"],
    [
      {
        hits: [
          { id: "a", score: 160 },
          { id: "c", score: 120 },
        ],
        recall_id: "r1",
        score_kind: "rrf",
      },
      {
        hits: [
          { id: "b", score: 405585 },
          { id: "a", score: 9 },
        ],
        recall_id: "r2",
        score_kind: "bm25",
        unfused: true,
      },
    ],
    5
  );

  assert.equal(merged.hits[0]!.id, "a", "der in BEIDEN Phrasierungen hoch gerankte Hit führt, nicht der große Rohwert");
  assert.equal(merged.hits[1]!.id, "b");
  assert.equal(merged.hits[0]!.score, 160, "der ausgewiesene Score bleibt ein echter Einzelquery-Score");
  assert.equal(merged.merged_by, "query-rank-fusion", "die Reihenfolge kommt aus Rängen — und sagt das auch");

  // Fail-closed: gemischt heißt „kein Band". Ohne das kann eine Lane den
  // sechsstelligen Rohwert weiterhin als REQUIRED ausliefern.
  assert.equal(merged.score_kind, "bm25");
  assert.equal(merged.unfused, true);
});

test("Befund 1 — mergeBatchResults: gleicher Raum behält den Best-Score-Merge", () => {
  const merged = mergeBatchResults(
    ["q1", "q2"],
    [
      { hits: [{ id: "x", score: 50 }], recall_id: "r1", score_kind: "rrf" },
      {
        hits: [
          { id: "x", score: 120 },
          { id: "y", score: 40 },
        ],
        recall_id: "r2",
        score_kind: "rrf",
      },
    ],
    5
  );
  assert.equal(merged.hits[0]!.id, "x");
  assert.equal(merged.hits[0]!.score, 120, "vergleichbare Räume dürfen vergleichen");
  assert.equal(merged.merged_by, "score");
  assert.equal(merged.score_kind, "rrf");
  assert.equal(merged.unfused, undefined);
});

// ─── Befund 4: Evidence-Bundle ─────────────────────────────────────────────

test("Befund 4 — mergeHookRecallHits: Belege bleiben beim Score-Gewinner, kein Anker aus dem Verlierer", () => {
  const base: RecallHit = {
    id: "same",
    title: "same",
    type: "reference",
    scope: "fremdes-projekt",
    summary: "same",
    topic_path: [],
    score: 150,
    matched_terms: ["prompt"],
    matched_recall_when: false,
  };
  const contentHit: RecallHit = {
    ...base,
    score: 80,
    matched_terms: ["content"],
    matched_recall_when: true,
    anchor_strength: "weak",
  };

  const merged = mergeHookRecallHits([base], [contentHit], 1);
  assert.equal(merged.length, 1);
  assert.equal(merged[0]!.score, 150);
  assert.deepEqual(merged[0]!.matched_terms, ["prompt"], "der Matchbeweis gehört zu der Query, die ihn erzeugt hat");
  assert.equal(
    merged[0]!.matched_recall_when,
    false,
    "sonst entsteht ein Treffer mit Score 150 UND Triggerbeleg, den keiner der beiden Recalls je hatte"
  );
  assert.equal(merged[0]!.anchor_strength, undefined);
});

// ─── Befund 3: Prompt- und Content-Recall degradieren einzeln ──────────────

class SelectiveSlowProvider implements EmbeddingProvider {
  readonly id = "selective-mock";
  readonly dim = 3;
  /** Exakter Text, für den der Provider hängt — Dokumenttexte treffen ihn nie. */
  public slowFor: string | null = null;
  public delayMs = 400;
  async embed(texts: string[]): Promise<Float32Array[]> {
    if (this.slowFor !== null && texts.some((t) => t === this.slowFor)) await sleep(this.delayMs);
    return texts.map(() => new Float32Array([1, 0, 0]));
  }
}

function hookRecall(port: number, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/hook/recall",
        method: "POST",
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
      },
      (res) => {
        let out = "";
        res.on("data", (c) => (out += c));
        res.on("end", () => resolve(JSON.parse(out || "{}")));
      }
    );
    req.on("error", reject);
    req.end(body);
  });
}

test("Befund 3 — /hook/recall: ein degradierter Content-Arm mischt seine rohen Scores nicht unter", async (t) => {
  // Der Vault ist absichtlich groß genug, damit rohes BM25 sichtbar aus dem
  // fusionierten Band herausläuft: 200 Füller-Memories + ein Treffer auf acht
  // seltenen Termen ergeben gemessen ~5643 — die RRF-Skala endet bei 163.934.
  const dir = await mkdtemp(join(tmpdir(), "bastra-content-space-"));
  const folder = join(dir, "memories");
  await mkdir(folder, { recursive: true });
  for (let i = 0; i < 200; i++) {
    await writeFile(
      join(folder, `f${i}.md`),
      memoryMd(`filler-${i}`, `filler topic ${i}`, `Body filler ${i}.`),
      "utf8"
    );
  }
  await writeFile(join(folder, "p.md"), memoryMd("prompt-hit", "ANCHORWORD", "Body ANCHORWORD."), "utf8");
  await writeFile(
    join(folder, "c.md"),
    memoryMd("content-hit", RARE_TERMS.join(" "), `${RARE_TERMS.join(" ")} ${RARE_TERMS.join(" ")}`),
    "utf8"
  );

  const vault = new Vault(dir);
  await vault.init();
  const search = new SearchIndex(vault);
  search.start();
  const provider = new SelectiveSlowProvider();
  const emb = new EmbeddingIndex(vault, provider, join(dir, ".bastra", "embeddings.json"));
  await emb.start();
  search.useEmbeddings(emb);
  const telemetry = new Telemetry();
  const handle = await startHttpServer({
    port: 0,
    vault,
    search,
    telemetry,
    version: "test",
    toolDeps: { vault, search, telemetry, vaultPath: dir },
    documentWriteEnabled: false,
    embedding: { on: true, providerId: "selective-mock", source: "env" },
  });

  const prevContent = process.env.BASTRA_HOOK_CONTENT_RECALL;
  const prevDeadline = process.env.BASTRA_VECTOR_DEADLINE_MS;
  t.after(async () => {
    if (prevContent === undefined) delete process.env.BASTRA_HOOK_CONTENT_RECALL;
    else process.env.BASTRA_HOOK_CONTENT_RECALL = prevContent;
    if (prevDeadline === undefined) delete process.env.BASTRA_VECTOR_DEADLINE_MS;
    else process.env.BASTRA_VECTOR_DEADLINE_MS = prevDeadline;
    await handle.close();
    await emb.stop();
    search.stop();
    await vault.stop?.();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  process.env.BASTRA_HOOK_CONTENT_RECALL = "1";
  process.env.BASTRA_VECTOR_DEADLINE_MS = "40";
  // NUR die Content-Query hängt: der Prompt-Recall fusioniert, der
  // Content-Recall läuft in die Deadline und liefert rohes BM25.
  const contentQuery = RARE_TERMS.join(" ");
  provider.slowFor = contentQuery;

  const body = await hookRecall(handle.port!, {
    query: "ANCHORWORD",
    tool_input_excerpt: contentQuery,
    tool_name: "Write",
    k: 3,
    session_id: "content-space-test",
  });

  const hits = body.hits as { id: string; score: number }[];
  assert.ok(hits.length > 0, "der fusionierte Prompt-Recall bleibt vollständig");
  assert.equal(body.score_kind, "rrf", "der Modus beschreibt die servierten Zahlen");
  assert.equal(body.unfused, undefined);
  for (const h of hits) {
    assert.ok(
      h.score <= RRF_CEILING,
      `${h.id} trägt ${h.score} — ein roher BM25-Wert in einer als "rrf" gemeldeten Liste`
    );
  }
});

// ─── Befund B: gemischter Batch trägt den Raum pro Hit ────────────────────

test("Befund B — mergeBatchResults: im gemischten Batch nennt JEDER Hit seinen Raum", () => {
  const merged = mergeBatchResults(
    ["hybrid phrasing", "degraded phrasing"],
    [
      {
        hits: [
          { id: "a", score: 160 },
          { id: "c", score: 120 },
        ],
        recall_id: "r1",
        score_kind: "rrf",
      },
      {
        hits: [
          { id: "b", score: 405585 },
          { id: "a", score: 9 },
        ],
        recall_id: "r2",
        score_kind: "bm25",
        unfused: true,
      },
    ],
    5
  );
  const byId = new Map(merged.hits.map((h) => [h.id, h]));
  assert.equal(byId.get("a")!.score_kind, "rrf", "160 kam aus der fusionierten Phrasierung");
  assert.equal(byId.get("b")!.score_kind, "bm25", "405585 ist ein roher Wert und sagt das selbst");
  assert.equal(byId.get("c")!.score_kind, "rrf");
});

// ─── Befund C: Telemetrie speichert keine Zahl ohne ihren Raum ─────────────

test("Befund C — recall-Event trägt den Raum von top_score UND candidate_pool", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bastra-telemetry-space-"));
  try {
    await writeFile(join(dir, "own.md"), memoryMd("own-note", "flux compensator drift tuning", "Body own."), "utf8");
    const vault = new Vault(dir);
    await vault.init();
    const search = new SearchIndex(vault);
    search.start();
    const telemetry = new Telemetry();
    const logged: Record<string, unknown>[] = [];
    telemetry.logRecall.bind(telemetry); // Preserve the original binding evaluation.
    telemetry.logRecall = async (e: Parameters<Telemetry["logRecall"]>[0]) => {
      logged.push(e as unknown as Record<string, unknown>);
    };
    const deps: ToolDeps = { vault, search, telemetry, vaultPath: dir };

    await recallHandler(deps, { query: "flux compensator drift tuning", k: 5 });
    await sleep(20);
    assert.equal(logged.length, 1);
    assert.equal(logged[0]!.score_kind, "bm25", "ohne Vektor-Arm ist top_score ein roher Wert");
    assert.equal(logged[0]!.candidate_pool_score_kind, "bm25", "und der Pool liegt im selben rohen Raum");
    // Codex-Gegenreview (P1): `score_kind` allein ist zu grob — der Pool muss
    // seine volle Signatur tragen (Kind + Armmenge + Version).
    assert.deepEqual(logged[0]!.candidate_pool_score_arms, ["bm25"], "der Pool nennt seine Armmenge");
    assert.equal(
      logged[0]!.candidate_pool_score_version,
      undefined,
      "auf roher BM25-Skala gibt es keine Formelversion — dieselbe Regel wie beim Haupt-Score"
    );

    search.stop();
    await vault.stop?.();
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

// ─── Befund P1: der Candidate-Pool trägt seine Armmenge ───────────────────

/** Baut ein recall-Event mit frei wählbarer Signatur für top_score und Pool. */
function poolEvent(over: Record<string, unknown>): TelemetryEvent {
  return {
    kind: "recall",
    ts: new Date().toISOString(),
    query: "warum schließt sich mein Panel beim Dialog",
    candidate_pool: [
      { id: "a", score: 80 },
      { id: "b", score: 12 },
    ],
    ...over,
  };
}

test("Befund P1 — extractCandidatePools: drei Arme im top_score sind kein Pool-Score", () => {
  // Die gemessene Gegenprobe: top_score 150 aus drei Armen (höhere Skala),
  // Pool-Spitzenwert 80 aus bm25+vector (bis 163.934). Beide melden
  // `"rrf"` — vorher galten sie deshalb als derselbe Raum und der Harvester las
  // 150. Der `< maxScore`-Schnitt (100) sah damit einen starken Treffer, den es
  // im Pool-Raum nie gab, und der schwache Recall ging nie ins Reranking.
  const [entry] = extractCandidatePools([
    poolEvent({
      top_score: 150,
      score_kind: "rrf",
      score_arms: ["bm25", "extra", "vector"],
      score_version: "rrf-1",
      candidate_pool_score_kind: "rrf",
      candidate_pool_score_arms: ["bm25", "vector"],
      candidate_pool_score_version: "rrf-1",
    }),
  ]);
  assert.equal(entry!.topScore, 80, "verschiedene Armmengen → top_score ist im Pool-Raum nicht lesbar");
  assert.deepEqual(entry!.scoreArms, ["bm25", "vector"], "der gemeldete Raum ist der des Pools");
  assert.ok(entry!.topScore < 100, "und der Fall gilt weiterhin als far — genau darum ging es");
});

test("Befund P1 — identische Signatur: top_score bleibt lesbar", () => {
  const [entry] = extractCandidatePools([
    poolEvent({
      top_score: 150,
      score_kind: "rrf",
      score_arms: ["bm25", "vector"],
      score_version: "rrf-1",
      candidate_pool_score_kind: "rrf",
      candidate_pool_score_arms: ["bm25", "vector"],
      candidate_pool_score_version: "rrf-1",
    }),
  ]);
  assert.equal(entry!.topScore, 150, "gleiche Armmenge + gleiche Version → derselbe Raum");
  assert.equal(entry!.scoreVersion, "rrf-1");
});

test("Befund P1 — fehlende Felder heißen unbekannt, nicht gleich (fail-closed)", () => {
  // Altbestand: `score_kind` auf beiden Seiten, aber keine Armmenge. Vorher
  // reichte das für „selber Raum". Ein fehlender Wert ist keine Zusage.
  const [old] = extractCandidatePools([
    poolEvent({ top_score: 150, score_kind: "rrf", candidate_pool_score_kind: "rrf" }),
  ]);
  assert.equal(old!.topScore, 80, "ohne Armmenge ist die Vergleichbarkeit unbekannt → Pool-Spitzenwert");

  // Nur eine Seite nennt die Armmenge: ebenfalls unbekannt.
  const [half] = extractCandidatePools([
    poolEvent({
      top_score: 150,
      score_kind: "rrf",
      score_arms: ["bm25", "vector"],
      score_version: "rrf-1",
      candidate_pool_score_kind: "rrf",
    }),
  ]);
  assert.equal(half!.topScore, 80);

  // Gleiche Arme, aber verschiedene Formelversion: die Zahl hat dazwischen ihre
  // Bedeutung geändert.
  const [ver] = extractCandidatePools([
    poolEvent({
      top_score: 150,
      score_kind: "rrf",
      score_arms: ["bm25", "vector"],
      score_version: "rrf-2",
      candidate_pool_score_kind: "rrf",
      candidate_pool_score_arms: ["bm25", "vector"],
      candidate_pool_score_version: "rrf-1",
    }),
  ]);
  assert.equal(ver!.topScore, 80);
});

test("#641: the dense-arm weight 1.5 changed the one-armed numbers, so the formula version is rrf-2", () => {
  assert.equal(SCORE_VERSION, "rrf-2");
  const bm25Only = fuseRRF(["solo"], []).get("solo")!.score * RRF_SCALE;
  const denseOnly = fuseRRF([], ["solo"]).get("solo")!.score * RRF_SCALE;
  assert.equal(Math.round(bm25Only * 10) / 10, 65.6, "the anchor the recall tool description names");
  assert.equal(Math.round(denseOnly * 10) / 10, 98.4, "the anchor the recall tool description names");
});

test("#641: an overridden dense weight identifies its actual score formula", () => {
  const previous = process.env.BASTRA_RRF_VECTOR_WEIGHT;
  try {
    delete process.env.BASTRA_RRF_VECTOR_WEIGHT;
    assert.equal(currentScoreVersion(), "rrf-2");
    process.env.BASTRA_RRF_VECTOR_WEIGHT = "1";
    assert.equal(currentScoreVersion(), "rrf-1");
    process.env.BASTRA_RRF_VECTOR_WEIGHT = "2";
    assert.equal(currentScoreVersion(), "rrf-2-w2");
    process.env.BASTRA_RRF_VECTOR_WEIGHT = "invalid";
    assert.equal(currentScoreVersion(), "rrf-2");
  } finally {
    if (previous === undefined) delete process.env.BASTRA_RRF_VECTOR_WEIGHT;
    else process.env.BASTRA_RRF_VECTOR_WEIGHT = previous;
  }
});
