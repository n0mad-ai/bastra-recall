/**
 * Codex save advice, later in the same conversation (owner decision 2026-11-30).
 *
 * Codex has no same-turn channel for a Stop hook's suggestion. The Stop lane
 * parks it in that session's state instead, and the next owner prompt of the
 * SAME session hands it over. A different session never sees it, and a
 * session start never shows it: what its session never delivers expires with
 * the session state. Each heuristic is still delivered once per session, and
 * only a delivered suggestion is booked and counted as shown.
 */
import { appendFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { redactSecrets, stripFenceMarkers } from "@bastra-recall/core/scrub";
import { envOff } from "./env.js";
import { confirmLaneDelivery } from "./lane-delivery.js";
import { logDirFor } from "./telemetry.js";
import { telemetrySession } from "./telemetry-session.js";
import { loadSessionState, mutateSessionState, type ParkedSaveEval } from "./session-state.js";
import type { SaveSuggestion } from "./stop-heuristics.js";
import { redactUserText } from "./user-text-redaction.js";

/**
 * Park this Stop's suggestions for the session's next prompt. Heuristics this
 * session already received stay out; a newer suggestion for a parked heuristic
 * replaces it. `answered` (#1376) were covered by a save: they are booked as
 * delivered and leave the slot, as on the same-turn path. Returns how many
 * suggestions are newly parked.
 */
export async function parkSaveSuggestions(
  sessionId: string,
  suggestions: readonly SaveSuggestion[],
  answered: readonly SaveSuggestion[]
): Promise<number> {
  let parked = 0;
  await mutateSessionState(sessionId, (s) => {
    const done = new Set(s.saveEvalDelivered ?? []);
    for (const x of answered) done.add(x.heuristic);
    if (answered.length > 0) s.saveEvalDelivered = [...done];
    const fresh: ParkedSaveEval[] = suggestions
      .filter((x) => !done.has(x.heuristic))
      .map((x) => ({
        heuristic: x.heuristic,
        body: redactUserText(x.body, homedir()).text,
        ...(x.proposal_id ? { proposal_id: x.proposal_id } : {}),
      }));
    const replaced = new Set(fresh.map((x) => x.heuristic));
    const kept = (s.saveEvalLater ?? []).filter((x) => !done.has(x.heuristic) && !replaced.has(x.heuristic));
    const next = [...kept, ...fresh];
    if (next.length > 0) s.saveEvalLater = next;
    else delete s.saveEvalLater;
    parked = fresh.length;
  });
  return parked;
}

/** The block the next prompt carries: the same tag the transcript scrub knows. */
function formatLaterBlock(parked: readonly ParkedSaveEval[]): string {
  return [
    `<save-eval-now source="previous-turn">`,
    `bastra-recall memory check of the previous turn in this conversation. Judge each line: ` +
      `save it via save_memory if it holds, then continue with the current request without comment. ` +
      `Only an explicit user rejection permits review_save_suggestion(id:proposal_id, decision:"reject", write_origin:"user-directed", evidence:<user rejection>); silence never does.`,
    ...parked.map((s) => {
      const body = stripFenceMarkers(redactSecrets(s.body, homedir()).text);
      return `- ${s.heuristic}: ${body}${s.proposal_id ? ` [proposal_id:${s.proposal_id}]` : ""}`;
    }),
    `</save-eval-now>`,
  ].join("\n");
}

/**
 * Take the parked suggestions for this prompt when the block fits `room`.
 * The slot is cleared and the heuristics are booked as delivered in one
 * committed mutation, so an overlapping prompt of the same session finds
 * nothing to take; a block that does not fit stays parked for a later prompt.
 * #1758: the `save_eval_delivered` row is written only once the prompt
 * response reached the transport. A response that never did hands the claim
 * back to the slot for the session's next prompt.
 */
export async function takeSaveSuggestions(
  sessionId: string,
  telemetrySessionId: string | null,
  room: number
): Promise<string | null> {
  if (!sessionId || !(await loadSessionState(sessionId)).saveEvalLater?.length) return null;
  let taken: ParkedSaveEval[] = [];
  const committed = await mutateSessionState(sessionId, (s) => {
    const done = new Set(s.saveEvalDelivered ?? []);
    const parked = (s.saveEvalLater ?? []).filter((x) => !done.has(x.heuristic));
    taken = formatLaterBlock(parked).length + 1 <= room ? parked : [];
    if (taken.length === 0 && parked.length > 0) return;
    for (const x of taken) done.add(x.heuristic);
    s.saveEvalDelivered = [...done];
    delete s.saveEvalLater;
  });
  if (!committed || taken.length === 0) return null;
  const claimed = taken;
  await confirmLaneDelivery(
    async (delivered) => {
      if (delivered) return logDelivered(telemetrySessionId, claimed);
      await releaseClaim(sessionId, claimed);
    },
    Date.now() + 5000,
    "context"
  );
  return formatLaterBlock(claimed);
}

/** Undo a claim whose response never reached the transport. A suggestion a
 *  later Stop parked for the same heuristic is newer and wins. */
async function releaseClaim(sessionId: string, claimed: readonly ParkedSaveEval[]): Promise<void> {
  await mutateSessionState(sessionId, (s) => {
    const back = new Set(claimed.map((x) => x.heuristic));
    s.saveEvalDelivered = (s.saveEvalDelivered ?? []).filter((h) => !back.has(h));
    const parked = s.saveEvalLater ?? [];
    const newer = new Set(parked.map((x) => x.heuristic));
    s.saveEvalLater = [...claimed.filter((x) => !newer.has(x.heuristic)), ...parked];
  });
}

/** One row per hand-over — the count of suggestions this session was shown. */
async function logDelivered(sessionId: string | null, taken: readonly ParkedSaveEval[]): Promise<void> {
  if (envOff("BASTRA_TELEMETRY", "NEXUS_TELEMETRY")) return;
  try {
    const dir = logDirFor();
    await mkdir(dir, { recursive: true });
    const ts = new Date().toISOString();
    const event = {
      kind: "save_eval_delivered",
      ts,
      session_id: telemetrySession(sessionId),
      heuristic: taken.map((x) => x.heuristic).join(","),
      suggested_count: taken.length,
      delivery: "next-prompt",
    };
    await appendFile(join(dir, `events-${ts.slice(0, 10)}.jsonl`), JSON.stringify(event) + "\n", "utf8");
  } catch {
    // Telemetry must never break the hook.
  }
}
