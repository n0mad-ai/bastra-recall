import { rrfVectorWeight } from "@bastra-recall/core";

/**
 * In welchem Zahlenraum ein ausgelieferter Recall-Score liegt — die eine
 * Antwort für alle Pfade (MCP, Hook, Batch).
 *
 * Codex-Gegenreview (P0): `score_kind` allein sagt nicht, aus welchen Armen
 * eine Zahl stammt. Der Batch-Merge stellte sonst einen Wert vor einen anderen,
 * weil seine Skala höher reicht, nicht weil er besser passte.
 *
 * Zwei Scores sind deshalb nur innerhalb DERSELBEN Armmenge und derselben
 * Formelversion vergleichbar. Wer über diese Grenze hinweg zusammenführt, muss
 * über die RÄNGE fusionieren (siehe `recall-batch.ts`).
 *
 * Eigenes Modul, damit `recall-handler.ts` und `http-hook-routes.ts` dieselbe
 * Antwort geben, ohne voneinander abzuhängen: Zwei Kopien wären genau die Art
 * Drift, die diesen Befund erzeugt hat.
 */

/**
 * Version der Score-FORMEL. Zu erhöhen, sobald DIESELBE Armmenge eine andere
 * Zahl ergibt — sonst vergleicht ein Konsument über die Versionsgrenze hinweg
 * zwei Werte, die nichts miteinander zu tun haben.
 *
 * `rrf-2` (v1.0.1, #641): der Dense-Arm wiegt per Default 1.5
 * (`BASTRA_RRF_VECTOR_WEIGHT`). Rang 1 in beiden Armen bleibt 163.934, aber
 * ein einarmiger Rang 1 liegt jetzt bei ≈ 65.6 (nur BM25) bzw. ≈ 98.4 (nur
 * Vektor) statt beide bei 81.967 (`rrf-1`). Die Version benennt die
 * ausgelieferte Default-Formel; `currentScoreVersion()` benennt Overrides
 * separat, damit verschieden gewichtete Antworten nicht zusammengemischt werden.
 */
export const SCORE_VERSION = "rrf-2";

/** The formula actually serving this process, including a non-default weight. */
export function currentScoreVersion(): string {
  const weight = rrfVectorWeight();
  if (weight === 1) return "rrf-1";
  if (weight === 1.5) return SCORE_VERSION;
  return `rrf-2-w${weight}`;
}

/** Die Armmenge, aus der der ausgelieferte Score gebildet wurde, sortiert. */
export function armsOf(state: { hybridActive: boolean }): string[] {
  return state.hybridActive ? ["bm25", "vector"] : ["bm25"];
}
