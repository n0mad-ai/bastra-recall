/**
 * bastra-hook — the compiled thin-client stub (#344).
 *
 * One binary, every hook entry point as a subcommand: `bastra-hook prompt`
 * (UserPromptSubmit) and `bastra-hook write` (PreToolUse Write/Edit). New
 * lanes join as new subcommands and inherit the fast start for free — which
 * is what #369 did for `stop`, `session` and `todo`: those three were still
 * spawning a full node interpreter (~75-78ms measured, against ~25ms here)
 * because they had no daemon-side lane to POST to. Stop fires at the end of
 * EVERY answer, so it was paying that per turn.
 *
 * The statusline rides along the same way (#347 stage 2): `bastra-hook
 * statusline` lazily imports the built statusline bundle — not a lane, just
 * an entry point that inherits the compiled start.
 *
 * This is the deliberate difference to the rejected "compile everything"
 * path: the LOGIC lives in the daemon (#343) and stays hot-swappable with a
 * daemon restart; what gets compiled is the ~200 lines that must run in the
 * hook process — stdin → POST → stdout verbatim, the pure-stdlib skip gate,
 * the client-side telemetry for calls the daemon cannot see. A logic change
 * never needs a stub rebuild; only a change to THIS contract does.
 *
 * Why the start matters: the fast lanes are held to a 200ms p90 (#305 —
 * budgets are per lane now, see hook-budgets.ts). Measured on the reference
 * host, the node thin client pays 86–89ms of interpreter start before its
 * first syscall; the compiled stub pays ~15–25ms. That difference is the whole
 * point of #344.
 *
 * Built with `deno compile` (deno task in package.json — the toolchain that
 * is actually present on the dev host; bun would do equally). The stub uses
 * node:-specifier stdlib + a handful of dependency-free daemon modules only, so
 * both runtimes and plain node can run this file unchanged — which is also
 * the fallback: `node stub/bastra-hook.ts` behaves identically, just slower.
 */
import { envInt } from "../src/env.js";
import { writeClientTelemetry, type ClientLane } from "../src/hook-client-telemetry.js";
import { resolveDaemonEndpoint } from "../src/daemon-endpoint.js";
import {
  FAST_BUDGET_MS,
  PROMPT_ASSERTION_BUDGET_MS,
  RECALL_BUDGET_MS,
  REGISTERED_LONG_TIMEOUT_S,
  SESSION_START_BUDGET_MS,
  STOP_BUDGET_MS,
  withinRegistration,
} from "../src/hook-budgets.js";
import { shouldSkipPath } from "../src/hook-skip.js";
import { decorateHookPayload } from "../src/hook-surface.js";
import { normalizeWritePayload } from "../src/hook-write-input.js";
import { emitStdout, exitAfterStdout, stdoutFlushed } from "../src/hook-stdout.js";
// #1508: the same wire transport as the node clients. No task authorization
// header — the stub never sent one, and the credential reader stays out of
// the binary.
import { classifyTransportError, postHookBody, readStdin } from "../src/hook-transport.js";
import { STUB_BUILD_INFO } from "./build-info.js";

const HOOK_TIMEOUT_MS = envInt("BASTRA_HOOK_TIMEOUT_MS", RECALL_BUDGET_MS, "NEXUS_HOOK_TIMEOUT_MS");
const STUB_VERSION = "0.6.0-stub"; // 0.6.0 = Codex payload adaptation (#15)

type Lane = ClientLane;
const LANES = new Set<Lane>(["prompt", "write", "bash-pre", "bash-fail", "stop", "session", "todo", "gate"]);
const SUPPORTED_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "apply_patch"]);
/** EVERY lane logs its own failure (#543). The three lanes added in #369 were
 *  silent here, with a reason that was right when it was written: their event
 *  kinds describe a pipeline that did not run, and a generic `hook_call` row
 *  would have polluted a series measuring something else. The row they write
 *  now is not generic — each lane writes its OWN kind (hook-client-telemetry.ts),
 *  which is what makes the silence unnecessary. It had become harmful: since
 *  #305 all six automatic lanes carry a threshold, and a lane that writes
 *  nothing on a transport failure passes its gate for lack of data. */

/**
 * Per-lane wall-clock budget. Three lanes do not fit the 600ms recall budget:
 *
 *  · `stop` scans a transcript, and its node client has always used its own
 *    1000ms (BASTRA_STOP_HOOK_TIMEOUT_MS). Its answer is `{}` either way, so
 *    an early client timeout would only orphan work the daemon then finishes.
 *  · `session` mirrors what the fat session hook allowed itself: the lane
 *    budget plus 100ms, which is where its kill switch used to fire.
 *  · `prompt` (#305): its trigger class is decided daemon-side, after this
 *    POST, so the client cannot know whether it is serving the 600ms quiet
 *    path or the 1000ms assertion path. It must outlast the slowest one it can
 *    be handed — the daemon still cuts each class at its own budget, so the
 *    extra room is a backstop against a hung daemon, not added waiting. At
 *    600ms this client was cutting off assertion calls the daemon went on to
 *    finish: 73 of 74 client rows in the measured week had a daemon row for
 *    the very same call.
 */
function configuredBudgetMs(lane: string): number {
  if (lane === "stop") return envInt("BASTRA_STOP_HOOK_TIMEOUT_MS", STOP_BUDGET_MS);
  if (lane === "session")
    return envInt("BASTRA_HOOK_TIMEOUT_MS", SESSION_START_BUDGET_MS, "NEXUS_HOOK_TIMEOUT_MS") + 100;
  if (lane === "prompt") return envInt("BASTRA_HOOK_TIMEOUT_MS", PROMPT_ASSERTION_BUDGET_MS, "NEXUS_HOOK_TIMEOUT_MS");
  // #1303: the gate runs on EVERY tool call and answers from session state.
  if (lane === "gate") return envInt("BASTRA_HOOK_TIMEOUT_MS", FAST_BUDGET_MS, "NEXUS_HOOK_TIMEOUT_MS");
  return HOOK_TIMEOUT_MS;
}

/** The configured budget, held under the lane's registered timeout (#1836). */
function laneBudgetMs(lane: string): number {
  return withinRegistration(configuredBudgetMs(lane), lane === "session" ? REGISTERED_LONG_TIMEOUT_S : undefined);
}

interface HookPayload {
  bastra_client?: string;
  session_id?: string;
  cwd?: string;
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  prompt?: string;
  user_message?: string;
}

let stdoutEmitted = false;
/** #1303: what the kill switch needs to leave the gate's failure row. */
let callStartedAt = Date.now();
// #1674: the budget's remainder runs on a monotonic clock; callStartedAt stays
// the telemetry stamp.
const callStartedMono = performance.now();
let callSessionId: string | null = null;
let failureWrite: Promise<void> | undefined;
function emitOnce(payload: string): void {
  if (stdoutEmitted) return;
  stdoutEmitted = true;
  emitStdout(payload);
}

async function main(): Promise<void> {
  const startedAt = callStartedAt;
  const lane = (process.argv[2] ?? "") as Lane;
  if (!LANES.has(lane)) {
    // Unknown subcommand: fail open like every other path — a misregistered
    // hook must not break the turn, and the mistake shows up in telemetry.
    emitOnce("{}");
    return;
  }

  const raw = await readStdin();
  let payload: HookPayload;
  try {
    payload = JSON.parse(raw) as HookPayload;
  } catch {
    return emitOnce("{}");
  }
  payload = decorateHookPayload(payload);
  const chatClient = payload.bastra_client ?? process.env.BASTRA_HOOK_CLIENT;
  if (lane === "session" || (lane === "prompt" && chatClient && chatClient !== "claude-code")) {
    // Registration owns filesystem locks. Loading it on gate/write/Bash or
    // ordinary Stop would spend those lanes' startup budget unnecessarily.
    const { registerChatHook } = await import("../src/task-chat-registry.js");
    await registerChatHook(payload).catch(() => {});
  }
  if (lane === "session" && payload.hook_event_name === "SessionEnd") return emitOnce("{}");
  callSessionId = payload.session_id ?? null;

  // #531 — one resolver for the endpoint, shared with the CLI, the daemon and
  // the forwarder. This block used to ignore BASTRA_DAEMON_URL, which is the
  // variable the installer writes into a client registration.
  const url = resolveDaemonEndpoint().baseUrl;

  // Lane-specific client-side gates — everything that must not cost a round trip.
  let path: string;
  let body: unknown;
  if (lane === "write") {
    if (payload.hook_event_name !== "PreToolUse") return emitOnce("{}");
    const normalized = normalizeWritePayload(payload);
    if (!normalized) return emitOnce("{}");
    payload = normalized;
    const toolName = payload.tool_name ?? "";
    if (!SUPPORTED_TOOLS.has(toolName)) return emitOnce("{}");
    const toolInput = (payload.tool_input ?? {}) as Record<string, unknown>;
    const filePath = typeof toolInput.file_path === "string" ? toolInput.file_path : null;
    if (!filePath) return emitOnce("{}");
    // toolInput feeds the #297 memory-shape exception (lazy, .md branch only).
    if (shouldSkipPath(filePath, toolInput)) {
      emitOnce("{}");
      await writeClientTelemetry(
        "write",
        { tool_name: toolName, file_path: filePath, daemon_url: "", status: "skipped" },
        startedAt,
        payload.session_id ?? null,
        STUB_VERSION
      );
      return;
    }
    path = "/hook/write";
    body = { payload };
  } else if (lane === "prompt") {
    path = "/hook/prompt";
    body = { payload, client_ppid: process.ppid };
  } else {
    // bash-pre / bash-fail / stop / session / todo: no client-side content
    // gates. The pattern tables, invokesOwnBinary, the Stop heuristics'
    // event/stop_hook_active gates and the TodoWrite confidence threshold are
    // hot-swappable lane logic (#344) — and for the three #369 lanes the
    // registration already guarantees the event, so a gate here would only
    // duplicate a check the lane makes in microseconds.
    path = `/hook/${lane}`;
    body = { payload };
  }

  const remainingMs = Math.max(50, laneBudgetMs(lane) - (performance.now() - callStartedMono));
  try {
    const out = await postHookBody(url, path, body, remainingMs);
    emitOnce(out);
  } catch (err) {
    await answerFailure(lane, url, err as NodeJS.ErrnoException, payload, startedAt);
  }
}

/** A call that did not get its answer from the daemon: write the fail-open
 *  answer now, and start the failure row the exit waits for. */
async function answerFailure(
  lane: Lane,
  url: string,
  e: NodeJS.ErrnoException,
  payload: HookPayload,
  startedAt: number
): Promise<void> {
  const status = classifyTransportError(e);
  // #1473: an unreachable daemon is said once per session (prompt and
  // session lanes), not answered silently empty. Lazy: only a failure
  // pays for the import.
  if (status === "daemon-unreachable")
    emitOnce(
      await import("../src/hook-unreachable-notice.js")
        .then((m) => m.unreachableAnswer(lane, payload.session_id))
        .catch(() => "{}")
    );
  emitOnce("{}");
  failureWrite ??= (async () => {
    if (lane === "gate" || lane === "stop") {
      const { spoolRulebookFailure } = await import("../src/rulebook-spool.js");
      await spoolRulebookFailure(payload.session_id ?? null);
    }
    await writeClientTelemetry(
      lane,
      {
        daemon_url: url,
        status,
        error: status === "error" ? (e.message ?? String(e)) : null,
        ...(lane === "gate" ? { non_conformance: status === "timeout" ? "gate_timeout" : "gate_unavailable" } : {}),
        ...(lane === "write"
          ? {
              tool_name: payload.tool_name ?? "",
              file_path: (payload.tool_input as { file_path?: string } | undefined)?.file_path ?? null,
            }
          : {}),
      },
      startedAt,
      payload.session_id ?? null,
      STUB_VERSION,
      payload
    );
  })();
}

if (process.argv[2] === "version") {
  // #546: the only way to ask a COMPILED binary which sources it came from.
  // Not a lane — no kill switch, no "{}" fail-open; it is answered and the
  // process is done. The parity guard reads `source_digest` to decide whether
  // an installed binary is still the one its sources describe; a human reads
  // `revision`/`built_at`, which is how a two-week-old binary would have been
  // spotted at a glance instead of by its effect on the telemetry.
  process.stdout.write(JSON.stringify({ stub_version: STUB_VERSION, ...STUB_BUILD_INFO }) + "\n");
} else if (process.argv[2] === "statusline") {
  // #347 stage 2: the statusline joins the stub for the compiled start. Not a
  // lane — no kill switch, no "{}" fail-open: its stdout is a rendered line
  // for the status bar, not hook JSON, so a failure must print nothing. The
  // bundle (self-contained, built by tsdown) is imported lazily; hook lanes
  // never pay for its load. The import specifier is a static string so
  // `deno compile` embeds the module in the binary.
  import("../../statusline/dist/index.mjs").catch(() => process.exit(0));
} else {
  const lane = process.argv[2];
  const killSwitch = setTimeout(
    () => {
      emitOnce("{}");
      if (lane !== "gate" && lane !== "stop") return void exitAfterStdout();
      failureWrite ??= (async () => {
        const { spoolRulebookFailure } = await import("../src/rulebook-spool.js");
        await spoolRulebookFailure(callSessionId);
        // #1303: the gate passed the call without deciding.
        if (lane === "gate")
          await writeClientTelemetry(
            "gate",
            { daemon_url: "", status: "timeout", error: "kill-switch", non_conformance: "gate_timeout" },
            callStartedAt,
            callSessionId,
            STUB_VERSION
          );
      })();
      void exitAfterFailureWrite();
    },
    laneBudgetMs(lane ?? "") + 50
  );
  killSwitch.unref?.();

  async function exitAfterFailureWrite(): Promise<never> {
    clearTimeout(killSwitch);
    try {
      await failureWrite;
    } finally {
      await stdoutFlushed();
      process.exit(0);
    }
  }

  void main()
    .catch(() => emitOnce("{}"))
    .then(exitAfterFailureWrite);
}
