/** Text-free draft lifecycle telemetry. Observability never blocks a write/hook. */
import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { envOff } from "./env.js";
import { logDirFor } from "./telemetry.js";
import { evalRunMark } from "./training-signal.js"; // #1128-capture
/** #1747: how a draft hint reached the agent — an explicit `recall` search or a hook lane. */
export type DraftHintVia = "search" | "hook";
export type DraftEvent =
  | {
      kind:
        | "draft_hint_registered"
        | "draft_hint_used"
        | "draft_expired"
        | "draft_notice"
        | "draft_undone"
        | "draft_review_shown"
        | "draft_review_confirmed"
        | "draft_review_rejected";
      count: number;
      draft_ids?: string[];
      /** #1747: coded session (`telemetrySession`), never the raw id. */
      session_id?: string;
      via?: DraftHintVia;
    }
  | {
      /** #1747: one row per search that delivered draft hints; the hook lanes write theirs in draft-search.ts. */
      kind: "draft_hint";
      via: "search";
      draft_ids: string[];
      draft_count: number;
      /** Characters the drafts added to the delivered payload. */
      draft_chars: number;
      eval_run?: true;
      session_id?: string;
      /** No session: the delivery is not registered and no use can be attributed. */
      unattributed?: true;
      recall_id?: string;
      batch_id?: string;
    };
export async function writeDraftEvent(event: DraftEvent): Promise<void> {
  if (envOff("BASTRA_TELEMETRY", "NEXUS_TELEMETRY")) return;
  try {
    const dir = logDirFor();
    await mkdir(dir, { recursive: true });
    const ts = new Date().toISOString();
    await appendFile(
      join(dir, `events-${ts.slice(0, 10)}.jsonl`),
      JSON.stringify({ ...event, ts, ...evalRunMark() }) + "\n",
      "utf8"
    );
  } catch {}
}
