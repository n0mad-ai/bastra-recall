/** In-memory receipts for draft IDs rendered by this daemon, never client claims. */
import { draftsPath, draftSearchSnapshot } from "./draft-store.js";
import { draftNovelTokens, recordDraftHints } from "./draft-use.js";
import { cleanDraftField } from "./draft-text.js";
import { ACTED_ON_WINDOW_MS } from "./telemetry-join-state.js";
import { writeDraftEvent, type DraftHintVia } from "./draft-events.js";
import { telemetrySession } from "./telemetry-session.js";
const delivered = new Map<string, Map<string, { at: number; novel: string[] }>>();
const key = (session: string) => `${draftsPath()}:${cleanDraftField(session)}`;
export function markDraftDelivery(session: string, ids: string[], input: string): void {
  if (!session || !input.trim()) return;
  const now = Date.now();
  for (const [k, rows] of delivered) {
    for (const [id, r] of rows) if (now - r.at > ACTED_ON_WINDOW_MS) rows.delete(id);
    if (!rows.size) delivered.delete(k);
  }
  const k = key(session);
  while (delivered.size >= 500 && !delivered.has(k)) delivered.delete(delivered.keys().next().value!);
  const rows = delivered.get(k) ?? new Map(),
    snapshot = draftSearchSnapshot().rows;
  for (const id of ids.slice(0, 2)) {
    const row = snapshot.find((r) => r.id === id);
    if (row) rows.set(id, { at: now, novel: draftNovelTokens(row, input) });
  }
  while (rows.size > 32) rows.delete(rows.keys().next().value!);
  delivered.set(k, rows);
}
export async function recordDeliveredDraftHints(
  ids: string[],
  session: string | null,
  input: string | null,
  via: DraftHintVia = "hook"
): Promise<number> {
  if (!session || !input?.trim()) return 0;
  const rows = delivered.get(key(session)),
    novel = new Map<string, string[]>();
  for (const id of ids.slice(0, 2)) {
    const receipt = rows?.get(id);
    if (receipt && Date.now() - receipt.at <= ACTED_ON_WINDOW_MS) novel.set(id, receipt.novel);
  }
  return novel.size ? recordDraftHints([...novel.keys()], session, input, Date.now(), novel, via) : 0;
}

/** #1747: an explicit search delivered draft hints. One text-free `draft_hint` row
 * records ids, added size and coded session; without a session it says
 * `unattributed` and nothing is registered. `register`: the daemon rendered the
 * answer itself (REST, remote MCP) and registers the delivery like a hook lane
 * does, as `via: "search"`. The stdio forwarder's deliveries register through
 * the /hook/recall receipts above instead (`recordDeliveredDraftHints`). */
export function recordSearchDraftDelivery(delivery: {
  ids: string[];
  chars: number;
  sessionId: string | null | undefined;
  query: string;
  register: boolean;
  eval_run?: true;
  recallId?: string;
  batchId?: string;
}): void {
  const { ids, sessionId } = delivery;
  if (!ids.length) return;
  void writeDraftEvent({
    kind: "draft_hint",
    via: "search",
    eval_run: delivery.eval_run,
    draft_ids: ids,
    draft_count: ids.length,
    draft_chars: delivery.chars,
    ...(sessionId ? { session_id: telemetrySession(cleanDraftField(sessionId)) } : { unattributed: true as const }),
    ...(delivery.recallId ? { recall_id: delivery.recallId } : {}),
    ...(delivery.batchId ? { batch_id: delivery.batchId } : {}),
  });
  if (sessionId && delivery.register)
    void recordDraftHints(ids, sessionId, delivery.query, Date.now(), undefined, "search").catch(() => undefined);
}
