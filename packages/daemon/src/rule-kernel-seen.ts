/**
 * #1461: which agent already holds which rule kernel.
 *
 * The gate lane re-delivers the kernel after 25 tool calls without a prompt,
 * counted per agent (#1623, gate-lane-claims.ts). It remembers, per session
 * and agent, the fingerprint of the last full kernel and sends a short
 * reminder for identical text. The reminder always names the way back to the
 * full text (list_rules / load_memory).
 *
 * A full kernel is remembered only after its delivery was confirmed: directly
 * observed in-process, or over HTTP by the same contract the context notices
 * use (context-notice.ts) — the response finished with a non-empty
 * `additionalContext`. Until 12/2026 HTTP hooks never remembered, because a
 * finished response is not proof that the host received it (the hook client's
 * stdout can still be lost, INV-RULE-05). Owner decision 19.12.2026: the
 * confirmed HTTP delivery counts. The remaining gap (a response the hook
 * client received but could not hand on) is bounded by the reminder naming
 * list_rules(), and by the next compact or clear.
 *
 * Session start (#1622) and subagent start (#1637) deliver the full kernel
 * too; once confirmed, it counts as that agent's last full kernel.
 *
 * The fingerprints live in the session's `constants`, which a compact or clear
 * drops as a whole (session-state.ts:clearShown) — after a context reset every
 * agent gets the full text again. That covers subagents too: Claude Code
 * fires the post-compaction SessionStart (source `compact`) when a subagent
 * compacts, with its `agent_id` (code.claude.com/docs/en/hooks, common input
 * fields; changelog: "Fixed PreCompact, PostCompact and post-compaction
 * SessionStart hooks not receiving agent_id and agent_type when a subagent
 * compacts"). A changed rule, a changed active convention or a new agent
 * changes or misses the fingerprint and gets it too; unattributed callers
 * always do. Because the minimum Claude Code version of that subagent
 * signal is unknown, a subagent additionally gets the full text again after
 * WORKER_REMINDERS confirmed reminders in a row (owner decision 19.12.2026):
 * with the 25-call cadence about every 100 tool calls. The main agent does not.
 */
import { createHash } from "node:crypto";
import { hookAgent } from "./hook-surface.js";
import { confirmLaneDelivery } from "./lane-delivery.js";
import { kernelFingerprint } from "./rule-kernel.js";
import { loadSessionState, mutateSessionState } from "./session-state.js";

const SEEN_PREFIX = "rule-kernel-seen:";
/** v4: v3 receipts were written at session start before delivery was confirmed. */
const SEEN_VERSION = "v4:";
/** Agents a session remembers; the one delivered to longest ago is forgotten first. */
const KERNEL_SEEN_CAP = 50;
/** Confirmed reminders a subagent gets in a row; its next due delivery is full. */
const WORKER_REMINDERS = 3;

export interface KernelSeen {
  key?: string;
  fingerprint: string;
  /** A subagent: its run of reminders is capped. */
  worker?: boolean;
  /** This delivery was the reminder: it counts against the receipt. */
  reminder?: boolean;
}

/** #1623: a subagent's stable identity within a session (a hash of its
 *  agent_id), or null for the main agent and unattributed callers. */
export function kernelWorker(payload: object): string | null {
  if (hookAgent(payload) !== "subagent") return null;
  return createHash("sha256")
    .update(JSON.stringify((payload as { agent_id?: unknown }).agent_id))
    .digest("hex");
}

/** Receipt identity for an attributed actor; unattributed callers get none. */
export function kernelSeen(payload: object, text: string): KernelSeen {
  const fingerprint = kernelFingerprint(text);
  const actor = hookAgent(payload);
  if (actor === null) return { fingerprint };
  const worker = actor === "subagent";
  const agent = worker ? "worker:" + kernelWorker(payload)! : "main";
  return { key: SEEN_PREFIX + SEEN_VERSION + agent, fingerprint, worker };
}

/** A stored receipt: the fingerprint, then `+n` after n confirmed reminders. */
function parseHeld(value: string | undefined): { fingerprint: string; reminders: number } | null {
  if (value === undefined) return null;
  const [fingerprint = "", reminders = "0"] = value.split("+");
  return { fingerprint, reminders: Number(reminders) || 0 };
}

/** True when this agent's last confirmed full kernel in this session is
 *  byte-identical and, for a subagent, its run of reminders is not used up. */
export async function kernelUnchanged(sessionId: string, seen: KernelSeen): Promise<boolean> {
  if (!sessionId || !seen.key) return false;
  const held = parseHeld((await loadSessionState(sessionId)).constants?.[seen.key]);
  if (held?.fingerprint !== seen.fingerprint) return false;
  return !seen.worker || held.reminders < WORKER_REMINDERS;
}

/**
 * #1622/#1637: a start lane's full kernel. `confirm` runs the booking once
 * the delivery is settled — the HTTP route passes its post-answer hook;
 * in-process callers observe the document directly. A kernel the context cap
 * dropped, or a fallback text, is not recorded. A lifecycle change while the
 * response is in flight also invalidates its receipt.
 */
export async function rememberStartKernel(
  payload: { session_id?: string },
  text: string,
  injected: string,
  generation: number | undefined,
  confirm: (booking: (delivered: boolean) => Promise<void>) => Promise<void> = (booking) =>
    confirmLaneDelivery(booking, Date.now() + 5000, "context")
): Promise<void> {
  const sessionId = payload.session_id ?? "";
  if (!sessionId || generation === undefined || !text.startsWith("<rule-kernel") || !injected.includes(text.trim()))
    return;
  const seen = kernelSeen(payload, text);
  if (!seen.key) return;
  await confirm(async (delivered) => {
    if (!delivered) return;
    await mutateSessionState(sessionId, (state) => {
      if ((state.activeTask?.generation ?? 0) === generation) rememberKernel((state.constants ??= {}), seen);
    });
  });
}

/** Record a confirmed delivery (mutates in place, inside the session lock): a
 *  full kernel resets the receipt; a subagent's reminder counts against it. */
export function rememberKernel(constants: Record<string, string>, seen: KernelSeen): void {
  if (!seen.key) return;
  const held = parseHeld(constants[seen.key]);
  if (seen.reminder && (!seen.worker || held?.fingerprint !== seen.fingerprint)) return;
  const reminders = seen.reminder ? held!.reminders + 1 : 0;
  delete constants[seen.key];
  constants[seen.key] = reminders > 0 ? `${seen.fingerprint}+${reminders}` : seen.fingerprint;
  const keys = Object.keys(constants).filter((k) => k.startsWith(SEEN_PREFIX));
  for (const old of keys.slice(0, Math.max(0, keys.length - KERNEL_SEEN_CAP))) delete constants[old];
}
