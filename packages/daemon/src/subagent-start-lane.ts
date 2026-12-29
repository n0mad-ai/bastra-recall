/**
 * #1637: the rule kernel for a Claude Code subagent at its start.
 *
 * The gate lane re-delivers the kernel after 25 tool calls per agent (#1305,
 * #1623); a short worker can finish before it gets there and never see a
 * rule. Claude Code's SubagentStart hook adds `additionalContext` to the
 * subagent's context before its first prompt
 * (code.claude.com/docs/en/hooks#subagentstart), so the worker gets the same
 * full kernel there.
 *
 * Deliberately nothing more: the answer carries only the kernel (no session
 * start extras, no task cards) and answers `{}` for a caller without an
 * `agent_id` or when the catalog is unavailable. No cadence change, no
 * approval stage: the worker's own cadence and the main agent's stay exactly
 * as they were.
 *
 * Owner decision 19.12.2026: once the HTTP route confirms the delivery
 * (`afterAnswer`, same contract as the session start), this kernel is the
 * worker's first full kernel (rule-kernel-seen.ts), so its first due gate
 * delivery is the short reminder. That receipt is the only state it writes;
 * in-process callers pass no `afterAnswer` and write none. Each start writes
 * a `subagent_start_hook_call` row, so the delivery is measurable.
 *
 * Served on POST /hook/session, so the existing `session` client and stub
 * subcommand carry it without a new binary.
 */
import { hookAgent } from "./hook-surface.js";
import { kernelDeliveryCost, writeKernelLaneTelemetry } from "./kernel-lane-telemetry.js";
import { renderRuleKernel } from "./rule-kernel.js";
import { kernelSeen, rememberStartKernel } from "./rule-kernel-seen.js";
import type { CatalogProvider } from "./rulebook-check.js";
import { withRulebookDeadline } from "./rulebook-catalog.js";
import { projectForLane } from "./scope-filter.js";
import { peekKernelContext } from "./session-state.js";
import { getPrimaryLanguage } from "./settings.js";

export interface SubagentStartPayload {
  hook_event_name?: string;
  session_id?: string;
  cwd?: string;
  agent_id?: unknown;
  agent_type?: unknown;
}

export async function runSubagentStartLane(
  payload: SubagentStartPayload,
  kernel?: CatalogProvider,
  /** The route's post-answer booking (http-lane-routes.ts); absent = book nothing. */
  afterAnswer?: (booking: (delivered: boolean) => Promise<void>) => Promise<void>
): Promise<string> {
  if (payload.hook_event_name !== "SubagentStart" || !kernel || hookAgent(payload) !== "subagent") return "{}";
  const startedAt = Date.now();
  try {
    const sessionId = typeof payload.session_id === "string" ? payload.session_id : "";
    const { active, generation } = await peekKernelContext(sessionId);
    const project = projectForLane(typeof payload.cwd === "string" && payload.cwd ? payload.cwd : process.cwd());
    const candidates = await withRulebookDeadline(() => kernel(active, project, "content"));
    const rendered = renderRuleKernel(candidates, {
      trigger: "subagent start",
      language: await getPrimaryLanguage().catch(() => undefined),
    });
    if (rendered.text === "") return "{}";
    const row = {
      kernel_ids: rendered.full,
      kernel_degraded_ids: rendered.degraded,
      kernel_omitted: rendered.omitted,
      kernel_paged_index: rendered.paged_index ?? 0,
      kernel_chars: rendered.text.length,
      kernel_fingerprint: kernelSeen(payload, rendered.text).fingerprint,
      latency_ms_total: Date.now() - startedAt,
    };
    const book = async (delivered: boolean): Promise<void> => {
      void writeKernelLaneTelemetry("subagent_start_hook_call", payload, startedAt, {
        outcome: "pass",
        ...row,
        ...kernelDeliveryCost(rendered.text, delivered),
      });
      if (afterAnswer && !rendered.fallback)
        await rememberStartKernel(payload, rendered.text, rendered.text, generation, (booking) => booking(delivered));
    };
    // In-process callers observe the returned document directly.
    await (afterAnswer ? afterAnswer(book) : book(true));
    return JSON.stringify({ hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext: rendered.text } });
  } catch {
    return "{}";
  }
}
