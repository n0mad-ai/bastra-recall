/**
 * The `recall` tool's arguments (#1727). One schema for both transports: REST
 * (`recallHandler`) and the stdio forwarder (`callRecallStreaming`) parse a
 * call with `parseRecallArgs`, so a call one of them refuses is refused by the
 * other with the same message. Kept free of the search stack so the forwarder
 * can import it.
 */
import { z } from "zod";

export const RecallArgs = z.object({
  query: z.string().min(1).optional(),
  /** #351 batch mode: 2-4 phrasings, one round trip. Exactly one of
   *  query/queries must be present (enforced in `parseRecallArgs`). */
  queries: z.array(z.string().min(1)).min(2).max(4).optional(),
  /** #351: set internally on batched sub-recalls so telemetry can count the
   *  batch width (query_count on the recall event). */
  batch_of: z.number().int().min(2).max(4).optional(),
  /** Internal, batch only: highest pairwise content-token overlap across the
   *  submitted queries — logged so "the model remixes instead of
   *  paraphrasing" (zzalli) stays measurable, not anecdotal. */
  batch_overlap: z.number().min(0).max(1).optional(),
  /** Internal, batch only: how many near-duplicate queries the guard
   *  collapsed before searching. */
  batch_collapsed: z.number().int().min(0).optional(),
  k: z.number().int().min(1).max(20).optional(),
  scope: z.string().optional(),
  type: z.string().optional(),
  /**
   * Multi-Hop-Recall (#30 / #51). Default `0`. Bei `1` liefert der Server
   * zusätzlich zu den direkten Treffern deren 1-Hop-Nachbarn (Memories,
   * die per `related_via` verbunden sind), mit reduziertem Score und
   * `hop: "1-hop"` im Result. Höhere Hop-Tiefen werden aktuell nicht
   * unterstützt — der Wert ist auf 0 oder 1 begrenzt.
   */
  expand_hops: z.number().int().min(0).max(1).optional(),
  /**
   * Payload-Verbosity (#50). Default `"lean"` — pro Hit nur
   * `id, title, type, scope, summary, score, updated` plus die Auslöser-Angaben
   * `matched_recall_when` und `anchor_strength` (#1727, auf REST und über den
   * stdio-Forwarder gleich); `matched_terms`, `mode`, `hop`, `topic_path` und
   * der `stages`-Block fallen weg. Das Modell stockt bei Bedarf via
   * `load_memory` auf (Multistep-Validation). `"full"` liefert alle Felder —
   * zum Debuggen.
   */
  verbosity: z.enum(["lean", "full"]).optional(),
  /**
   * Score-Floor (#50 / #9). Default `BASTRA_RECALL_FLOOR` (30, spiegelt den
   * Hook + die SKILL.md-Linie „score < 30 = noise"). Hits darunter werden
   * gar nicht erst zurückgegeben, damit Tail-Rauschen keinen Context frisst.
   * Caller können enger ziehen.
   */
  min_score: z.number().min(0).optional(),
  /**
   * Kontextbudget dieses Aufrufs in geschätzten Token (#487). Ohne Angabe
   * unbegrenzt — die Antwort ist dann byte-gleich zu der vor #487.
   *
   * Gesetzt werden die Treffer nach Ranking und Score-Floor in RANGFOLGE
   * ausgegeben, bis das geschätzte Payload das Budget überschritte; der Rest
   * fällt weg und die Antwort sagt es (`truncated_by_budget`,
   * `dropped_by_budget`). `k` bleibt die harte Obergrenze: Das Budget kann nur
   * zusätzlich streichen. Geschätzt wird mit dem Schätzer des Governors
   * (#266/#458), damit Aufruf- und Sitzungsbudget dieselbe Zahl meinen.
   */
  max_tokens: z.number().int().min(1).optional(),
});

/** Validates a `recall` call; throws the message both transports return. */
export function parseRecallArgs(raw: unknown): z.infer<typeof RecallArgs> {
  const parsed = RecallArgs.safeParse(raw);
  if (!parsed.success) throw new Error(parsed.error.message);
  if (parsed.data.queries && parsed.data.query)
    throw new Error(
      "pass query OR queries, not both: for several search questions send only `queries` and omit `query`"
    );
  if (!parsed.data.queries && !parsed.data.query) throw new Error("query or queries required");
  return parsed.data;
}
