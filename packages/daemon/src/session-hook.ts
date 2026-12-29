#!/usr/bin/env node
import { REGISTERED_LONG_TIMEOUT_S, SESSION_START_BUDGET_MS, withinRegistration } from "./hook-budgets.js";
/**
 * bastra-recall session-start hook — THIN CLIENT (#369, the #343 pattern).
 *
 * The SessionStart pipeline this file used to run (three scope-filtered
 * recalls, floors, taxonomy, care/import/onboarding/update/patch/pending
 * blocks, formatting, telemetry) lives daemon-side in `session-lane.ts` now,
 * behind POST /hook/session. What remains is the part that must run in the
 * hook process because it IS the hook process: stdin -> POST -> stdout
 * verbatim.
 *
 * Two costs disappeared with the move: ~78ms of node interpreter start per
 * session (#305/#369 — the compiled stub starts in ~25ms), and the up-to-seven
 * sequential loopback round trips the lane makes, which now run inside the
 * server that answers them.
 *
 * Budget: the finite session-restoration envelope (1500 ms by default) plus
 * 100 ms transport margin. BASTRA_HOOK_TIMEOUT_MS still overrides both clients,
 * up to 500 ms under the registered timeout (#1836).
 * Startup's fresh kernel and legacy fallback do not use the 150 ms action budget.
 *
 * Discipline: fail open to `{}` on every path, exit 0, stdlib only.
 */
import { envInt } from "./env.js";
import { readStdin, daemonBaseUrl, postLane, classifyTransportError } from "./thin-client.js";
import { decorateHookPayload } from "./hook-surface.js";
import { registerChatHook } from "./task-chat-registry.js";
import { emitStdout, exitAfterStdout } from "./hook-stdout.js";

const LANE_BUDGET_MS = envInt("BASTRA_HOOK_TIMEOUT_MS", SESSION_START_BUDGET_MS, "NEXUS_HOOK_TIMEOUT_MS");
const HOOK_TIMEOUT_MS = withinRegistration(LANE_BUDGET_MS + 100, REGISTERED_LONG_TIMEOUT_S);

let stdoutEmitted = false;
function emitOnce(payload: string): void {
  if (stdoutEmitted) return;
  stdoutEmitted = true;
  emitStdout(payload);
}

async function main(): Promise<void> {
  const startedAt = Date.now();
  // #1674: the budget's remainder runs on a monotonic clock; startedAt stays the telemetry stamp.
  const startedMono = performance.now();
  const raw = await readStdin();
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return emitOnce("{}");
  }
  payload = decorateHookPayload(payload);
  await registerChatHook(payload).catch(() => {});
  if ((payload as { hook_event_name?: string })?.hook_event_name === "SessionEnd") return emitOnce("{}");
  const url = daemonBaseUrl();
  const remainingMs = Math.max(60, HOOK_TIMEOUT_MS - (performance.now() - startedMono));
  try {
    emitOnce(await postLane(url, "/hook/session", { payload }, remainingMs));
  } catch (err) {
    const status = classifyTransportError(err as NodeJS.ErrnoException);
    // #1473: an unreachable daemon is said once per session, not answered
    // silently empty. Imported lazily for the same reason as the telemetry.
    if (status === "daemon-unreachable")
      emitOnce(
        await import("./hook-unreachable-notice.js")
          .then((m) => m.unreachableAnswer("session", (payload as { session_id?: string })?.session_id))
          .catch(() => "{}")
      );
    emitOnce("{}");
    // #543: the row this lane's gate needs. Until now a transport failure
    // here left NO row at all, so the lane's denominator shrank by exactly
    // the calls that were lost and its failure rate stayed 0% — a gate green
    // for lack of data. The row carries this lane's OWN event kind
    // (hook-client-telemetry.ts), so it folds into this lane's series and no
    // other. Imported lazily: it is only ever needed on a failure, and a
    // static import would be process-start cost on every call (#305).
    const { writeClientTelemetry, sessionIdOf, THIN_CLIENT_VERSION } = await import("./hook-client-telemetry.js");
    await writeClientTelemetry(
      "session",
      {
        daemon_url: url,
        status,
        error: status === "error" ? ((err as Error).message ?? String(err)) : null,
      },
      startedAt,
      sessionIdOf(payload),
      THIN_CLIENT_VERSION
    );
  }
}

const argv1 = process.argv[1] ?? "";
const isCliEntry =
  argv1.endsWith("session-hook.js") ||
  argv1.endsWith("session-hook.ts") ||
  argv1.endsWith("bastra-recall-session-hook");

if (isCliEntry) {
  const killSwitch = setTimeout(() => {
    emitOnce("{}");
    void exitAfterStdout();
  }, HOOK_TIMEOUT_MS + 50);
  killSwitch.unref();

  main()
    .then(() => exitAfterStdout())
    .catch(() => {
      emitOnce("{}");
      void exitAfterStdout();
    });
}
