/**
 * The telemetry row of the lanes that deliver the rule kernel (gate-lane.ts,
 * subagent-start-lane.ts).
 */
import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { envFirst, envOff } from "./env.js";
import { hookAgent, hookClientEvidence } from "./hook-surface.js";
import { defaultLogDir } from "./telemetry.js";
import { dimensionsFrom } from "./telemetry-dimensions.js";
import { telemetrySession } from "./telemetry-session.js";

const HOOK_VERSION = "0.1.0";

export type KernelLaneOutcome = "pass" | "deny";

/** #1817: what a kernel delivery cost the context. An aborted answer keeps its
 *  row (`kernel_chars` shows what was attempted) and costs nothing. */
export function kernelDeliveryCost(text: string, delivered: boolean): { hint_tokens_est: number; delivered?: false } {
  return delivered ? { hint_tokens_est: Math.ceil(text.length / 4) } : { hint_tokens_est: 0, delivered: false };
}

/** The row of a lane that delivers the rule kernel: the gate's
 *  `gate_hook_call`, or `subagent_start_hook_call` for the kernel a subagent
 *  gets at its start (subagent-start-lane.ts, served on /hook/session). */
export async function writeKernelLaneTelemetry(
  kind: "gate_hook_call" | "subagent_start_hook_call",
  payload: { session_id?: string; tool_name?: string; agent_id?: unknown },
  startedAt: number,
  fields: Record<string, unknown> & { outcome: KernelLaneOutcome }
): Promise<void> {
  if (envOff("BASTRA_TELEMETRY", "NEXUS_TELEMETRY")) return;
  try {
    const logDir = envFirst("BASTRA_LOG_PATH", "NEXUS_LOG_PATH") ?? defaultLogDir();
    await mkdir(logDir, { recursive: true });
    const ts = new Date().toISOString();
    const sessionId = typeof payload.session_id === "string" && payload.session_id ? payload.session_id : null;
    const event = {
      kind,
      ts,
      session_id: telemetrySession(sessionId) ?? randomUUID(),
      hook_version: HOOK_VERSION,
      tool_name: typeof payload.tool_name === "string" ? payload.tool_name : null,
      latency_ms_total: Date.now() - startedAt,
      // The context ledger counts these rows: a deny carries its reason, a
      // kernel row its own size, a non-conformance nothing.
      hint_tokens_est: typeof fields.reason_chars === "number" ? Math.ceil(fields.reason_chars / 4) : 0,
      ...fields,
      dimensions: dimensionsFrom({
        client: hookClientEvidence(payload),
        hook_source: kind === "gate_hook_call" ? "gate" : "session",
        session_id: sessionId ?? undefined,
        agent: hookAgent(payload),
      }),
    };
    await appendFile(join(logDir, `events-${ts.slice(0, 10)}.jsonl`), JSON.stringify(event) + "\n", "utf8");
  } catch {
    // Telemetry must never break the lane.
  }
}
