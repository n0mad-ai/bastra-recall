/**
 * Claude Code adapter — the hook helpers (split out of claude-code.ts, #680,
 * the cut named in #636): the hook definitions, reading and writing our
 * entries in ~/.claude/settings.json, registration and path checks. The
 * adapter keeps the install/uninstall/doctor orchestration.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import {
  CLAUDE_CODE_SETTINGS,
  HOOK_STUB_BIN,
  PRE_TOOL_HOOK_BIN,
  SESSION_HOOK_BIN,
  PROMPT_HOOK_BIN,
  TODO_HOOK_BIN,
  BASH_PRE_HOOK_BIN,
  BASH_FAIL_HOOK_BIN,
  GATE_HOOK_BIN,
  STOP_HOOK_BIN,
} from "../paths.js";
import { atomicWriteJson, backupConfig, fileExists, readJsonConfig } from "../helpers.js";
import { checkForwarderRegistration } from "../stable-runtime.js";
import { adapterWordsIn } from "../adapter-words.js";
import { REGISTERED_LONG_TIMEOUT_S, REGISTERED_TIMEOUT_S } from "../../hook-budgets.js";
import { SAVE_NOTICE_MATCHER } from "../../save-notice-lane.js";
import {
  existingHookWrapper,
  fileOf,
  hookCommandTokens,
  lastShellOperatorCut,
  leftAloneNote,
  lookalikeHookCommands,
  runsOurHookRunner,
  slashes,
  windowsHookToken,
  type HookWrapper,
} from "./command-paths.js";

// ─── Hook helpers (claude-code-only surface) ─────────────────────

type HookEventName =
  | "SessionStart"
  | "SubagentStart"
  | "UserPromptSubmit"
  | "PreToolUse"
  | "PostToolUse"
  | "PostToolUseFailure"
  | "Stop"
  | "SessionEnd"
  | "PreCompact";

export interface HookDef {
  event: HookEventName;
  matcher?: string;
  bin: string;
  timeout: number;
  note: string;
  /** #344: subcommand of the compiled stub that serves this lane. When set
   *  AND the stub binary exists, registration prefers `<stub> <subcommand>`
   *  over `node <bin>` — the stub starts in ~25ms against node's ~75ms floor,
   *  which is the whole point of compiling it. Since #369 every lane has one:
   *  session, todo and stop got their daemon-side pipelines (#369) and joined
   *  the stub, Stop being the one that fires at the end of every answer. */
  stubSubcommand?: string;
}

// Held separately from the list below because the Stop hook is registered by
// default but can be left out (`--no-stop-hook`), and a run that leaves it out
// still needs its definition — to refresh an already-registered one
// (see planHookEntries).
const STOP_HOOK_DEF: HookDef = {
  event: "Stop",
  bin: STOP_HOOK_BIN,
  timeout: REGISTERED_LONG_TIMEOUT_S,
  note: "bastra-recall Stop hook (autonomous save-eval, #35)",
  stubSubcommand: "stop",
};

// #675: the Stop lane's end-of-session signal. Same client and daemon route as
// Stop; the lane only books the session as finished, so the after-session
// harvest does not wait 30 minutes of quiet. Registered and kept together
// with Stop, so `--no-stop-hook` leaves out both. Claude Code gives all SessionEnd
// hooks 1.5 s together unless one asks for more; 2 s covers the stop client's
// own 1 s budget.
const SESSION_END_HOOK_DEF: HookDef = {
  event: "SessionEnd",
  bin: STOP_HOOK_BIN,
  timeout: REGISTERED_TIMEOUT_S,
  note: "bastra-recall SessionEnd hook (after-session harvest, #675)",
  stubSubcommand: "stop",
};
// #1486: harvest before compaction. Same client and route as Stop; the lane
// books the session so the next harvest pass reads the turns the summary
// replaces, instead of waiting 30 quiet minutes. No matcher: manual `/compact`
// and auto-compaction alike (code.claude.com/docs/en/hooks, PreCompact). The
// lane answers `{}`, which steers nothing in the summary. Kept with Stop, so
// `--no-stop-hook` leaves it out too.
const PRE_COMPACT_HOOK_DEF: HookDef = {
  event: "PreCompact",
  bin: STOP_HOOK_BIN,
  timeout: REGISTERED_TIMEOUT_S,
  note: "bastra-recall PreCompact hook (harvest before compaction, #1486)",
  stubSubcommand: "stop",
};
const CHAT_SESSION_END_HOOK_DEF: HookDef = {
  event: "SessionEnd",
  bin: SESSION_HOOK_BIN,
  timeout: REGISTERED_TIMEOUT_S,
  note: "bastra-recall chat endpoint lifecycle (#1421)",
  stubSubcommand: "session",
};

// Single source of truth for the reflex layer. `bastra install claude-code`
// registers 14 entries by default (11 base + Stop + SessionEnd and PreCompact harvest);
// `--no-stop-hook` leaves 11. The Stop hook is on by default since the #48
// redesign made it silent: suggestions go to
// ~/.bastra/pending-suggestions.json (read by the next SessionStart as
// additionalContext) instead of systemMessage, which Claude Code rendered 1:1
// into the chat. Live-validated, hence the default; opt out with --no-stop-hook.
export function hookDefinitions(opts: { includeStop?: boolean } = {}): HookDef[] {
  const defs: HookDef[] = [
    CHAT_SESSION_END_HOOK_DEF,
    // #1303: `fork` too — a forked session is a new session id that starts
    // from a copied transcript (code.claude.com/docs/en/hooks, SessionStart).
    {
      event: "SessionStart",
      matcher: "startup|resume|clear|compact|fork",
      bin: SESSION_HOOK_BIN,
      timeout: REGISTERED_LONG_TIMEOUT_S,
      note: "bastra-recall SessionStart hook",
      stubSubcommand: "session",
    },
    // #1637: the rule kernel for a subagent before its first prompt — a short
    // worker can finish before the per-agent 25-call cadence delivers it. No
    // matcher: every agent type (code.claude.com/docs/en/hooks, SubagentStart).
    // Same client and route as SessionStart; the daemon answers the kernel only.
    {
      event: "SubagentStart",
      bin: SESSION_HOOK_BIN,
      timeout: REGISTERED_LONG_TIMEOUT_S,
      note: "bastra-recall SubagentStart hook (rule kernel for subagents, #1637)",
      stubSubcommand: "session",
    },
    {
      event: "UserPromptSubmit",
      bin: PROMPT_HOOK_BIN,
      timeout: REGISTERED_TIMEOUT_S,
      note: "bastra-recall UserPromptSubmit hook (lookup-mode, #33)",
      stubSubcommand: "prompt",
    },
    {
      event: "PreToolUse",
      matcher: "Write|Edit|MultiEdit|NotebookEdit",
      bin: PRE_TOOL_HOOK_BIN,
      timeout: REGISTERED_TIMEOUT_S,
      note: "bastra-recall PreToolUse hook",
      stubSubcommand: "write",
    },
    // #506: `TodoWrite` alone was a dead matcher. Claude Code 2.1.268 replaced
    // the batched todo tool with per-task `TaskCreate` / `TaskUpdate` /
    // `TaskGet` / `TaskList`; `TodoWrite` is emitted only when a session sets
    // `CLAUDE_CODE_ENABLE_TASKS=0`. Verified on 2.1.269 against an isolated
    // settings file: a three-step plan produced three `TaskCreate` calls and
    // no `TodoWrite`. The old name stays in the alternation — it is still the
    // real event on older clients and under that env var.
    //
    // `TaskCreate` only, deliberately: it is the call that WRITES a plan step.
    // `TaskUpdate` carries a status transition and an `activeForm` label, so
    // binding it would fire the lane on every pending→in_progress→completed
    // move for text the plan already said.
    //
    // #698: `ExitPlanMode` too. Since 2.1.28x Claude Code gives the task tools
    // only to older models (Opus ≤ 4.7, Sonnet ≤ 4.6, Haiku 4.5) unless
    // `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`; on current models no `TaskCreate`
    // is ever called, and the lane saw 0 Claude Code calls in the #305
    // window. The plan a current session writes goes through plan mode:
    // `ExitPlanMode` carries it as `plan` (markdown) when it is presented.
    {
      event: "PreToolUse",
      matcher: "TodoWrite|TaskCreate|ExitPlanMode",
      bin: TODO_HOOK_BIN,
      timeout: REGISTERED_TIMEOUT_S,
      note: "bastra-recall plan hook (topology-recall, #36/#506/#698)",
      stubSubcommand: "todo",
    },
    {
      event: "PreToolUse",
      matcher: "Bash",
      bin: BASH_PRE_HOOK_BIN,
      timeout: REGISTERED_TIMEOUT_S,
      note: "bastra-recall Bash-pre hook (safety, #34)",
      stubSubcommand: "bash-pre",
    },
    // #1303: the catch-all gate. `"*"` matches every tool ("`*`, `""`, or
    // omitted — Match all", code.claude.com/docs/en/hooks). It runs in
    // parallel with the lanes above; a deny wins over their allow
    // (precedence deny > defer > ask > allow, same page).
    {
      event: "PreToolUse",
      matcher: "*",
      bin: GATE_HOOK_BIN,
      timeout: REGISTERED_TIMEOUT_S,
      note: "bastra-recall gate hook (one-time must-load and reflex deny, #1303)",
      stubSubcommand: "gate",
    },
    {
      event: "PostToolUse",
      matcher: "Bash",
      bin: BASH_FAIL_HOOK_BIN,
      timeout: REGISTERED_TIMEOUT_S,
      note: "bastra-recall Bash post hook (act-signal #144 + lesson recall on fail #37)",
      stubSubcommand: "bash-fail",
    },
    {
      event: "PostToolUseFailure",
      matcher: "Bash",
      bin: BASH_FAIL_HOOK_BIN,
      timeout: REGISTERED_TIMEOUT_S,
      note: "bastra-recall Bash failure hook (act-signal #144 + lesson recall on fail #37)",
      stubSubcommand: "bash-fail",
    },
    // The line that says what was saved or edited, right under the collapsed
    // MCP call. Same post-tool client as the two Bash entries: it forwards any
    // payload unread, and the daemon route tells a Recall write tool from Bash
    // — so the lane needs no subcommand a host's compiled stub may not have
    // yet. PostToolUse only: a refused save gets no line.
    {
      event: "PostToolUse",
      matcher: SAVE_NOTICE_MATCHER,
      bin: BASH_FAIL_HOOK_BIN,
      timeout: REGISTERED_TIMEOUT_S,
      note: "bastra-recall save notice (one line after save_memory / edit_memory)",
      stubSubcommand: "bash-fail",
    },
  ];
  if (opts.includeStop) defs.push(STOP_HOOK_DEF, SESSION_END_HOOK_DEF, PRE_COMPACT_HOOK_DEF);
  return defs;
}

/**
 * #344: prefer the compiled stub when this lane has a subcommand and the
 * binary actually exists on this host. Plain npm installs have no stub (it is
 * downloaded per #350 or built locally via deno) — they keep the node thin
 * client, which serves the same daemon lane, just with node's start cost.
 *
 * `stubPresent` is injectable so the planner tests can pin BOTH registered
 * forms; production passes nothing and probes the disk.
 */
/** The registration-owned client marker the thin clients copy into the payload (hook-surface.ts). */
export const CLIENT_MARKER = "BASTRA_HOOK_CLIENT=claude-code ";

function buildHookEntry(
  def: HookDef,
  stubPresent: boolean = existsSync(HOOK_STUB_BIN),
  wrap: HookWrapper = { prefix: "", suffix: "" },
  platform: string = process.platform
): Record<string, unknown> {
  const token = platform === "win32" ? windowsHookToken : (s: string) => s;
  const runner =
    def.stubSubcommand && stubPresent ? `${token(HOOK_STUB_BIN)} ${def.stubSubcommand}` : `node ${token(def.bin)}`;
  // #647: a user's wrapper around the runner survives the rewrite. The
  // client marker is ours and written fresh (#657/#650: the bash-pre lane
  // rewrites a command only for a call that proves it is Claude Code), so it
  // is taken out of the kept prefix — the same shape as the Codex adapter.
  const prefix = wrap.prefix.replace(CLIENT_MARKER, "");
  // A variable assignment scopes to the one command it precedes, so behind a
  // shell operator (`cd /dir && node …`) the marker goes after the last one —
  // in front of the runner it is for — instead of onto `cd`.
  const cut = lastShellOperatorCut(prefix);
  const command =
    platform === "win32"
      ? `${prefix}${runner} --client=claude-code${wrap.suffix}`
      : `${prefix.slice(0, cut)}${CLIENT_MARKER}${prefix.slice(cut)}${runner}${wrap.suffix}`;
  const entry: Record<string, unknown> = {};
  if (def.matcher) entry.matcher = def.matcher;
  entry.hooks = [
    {
      type: "command",
      command,
      timeout: def.timeout,
      __bastraRecall: true,
      __note: def.note,
    },
  ];
  return entry;
}

// Hook bin filenames we own — recognised even on entries missing the
// __bastraRecall marker (e.g. older hand-added ones).
export const OUR_HOOK_FILES = [
  "hook.js",
  "session-hook.js",
  "prompt-hook.js",
  "todo-hook.js",
  "bash-pre-hook.js",
  "bash-fail-hook.js",
  "stop-hook.js",
  "gate-hook.js",
];
export const REQUIRED_HOOK_FILES = OUR_HOOK_FILES.filter((f) => f !== "stop-hook.js");

/**
 * The stub subcommand that serves the lane whose node client is `<file>`, or
 * null when the lane has none. Derived from the defs above rather than a second
 * table: a lane's file and its subcommand drifting apart is exactly how the
 * detection below would go quietly blind again.
 */
export function stubSubcommandForFile(
  file: string,
  defs: HookDef[] = hookDefinitions({ includeStop: true })
): string | null {
  for (const def of defs) {
    if (fileOf(def.bin) === file && def.stubSubcommand) return def.stubSubcommand;
  }
  return null;
}

/**
 * The stub binary a registered command executes for lane `sub`, or null when
 * the command is not that lane on the stub.
 *
 * Needed because a lane has TWO registered forms since #344/#350 —
 * `node /…/dist/prompt-hook.js` and `/…/stub/bastra-hook prompt` — and every
 * consumer that only knew the first went blind on stub installs: doctor
 * reported 3/7 registered and called a healthy surface broken (found while
 * moving the last three lanes onto the stub, #369).
 */
export function stubLaneCommandPath(cmd: string, sub: string, home: string = homedir()): string | null {
  // The stub token followed by the lane's subcommand, quoted (a path with
  // spaces can only appear so) or bare — after our client marker and after
  // whatever the user wrapped around the runner (#647).
  const tokens = hookCommandTokens(cmd);
  for (let i = 0; i + 1 < tokens.length; i++) {
    const base = fileOf(tokens[i].value);
    if (
      (base === "bastra-hook" || base === "bastra-hook.exe") &&
      tokens[i + 1].group === tokens[i].group &&
      tokens[i + 1].value === sub
    ) {
      const path = tokens[i].value;
      return path.startsWith("~/") ? join(home, path.slice(2)) : path;
    }
  }
  return null;
}

function isOurHandler(h: unknown): boolean {
  if (typeof h !== "object" || h === null) return false;
  const hh = h as Record<string, unknown>;
  if (hh.__bastraRecall === true || hh.__nexusRecall === true) return true;
  // #683 (mirrors install-hook.sh): by the runner the command invokes — a
  // dist path, the stub, or the bare-bin form from the docs snippet — not by
  // substrings of its text.
  return typeof hh.command === "string" && runsOurHookRunner(hh.command, OUR_HOOK_FILES, CLIENT_MARKER.trim());
}

function isOurHookEntry(matcher: unknown): boolean {
  if (typeof matcher !== "object" || matcher === null) return false;
  const m = matcher as Record<string, unknown>;
  return (Array.isArray(m.hooks) ? m.hooks : []).some(isOurHandler);
}

/** What is left of our entry once our handlers are taken out: a handler the
 *  user put next to ours in the same entry is theirs and stays. */
function foreignRemainder(entry: unknown): unknown[] {
  const record = entry as Record<string, unknown>;
  const rest = (Array.isArray(record.hooks) ? record.hooks : []).filter((h) => !isOurHandler(h));
  return rest.length ? [{ ...record, hooks: rest }] : [];
}

// The recognition before #683 — only to name what is now left alone.
const lookedOurs = (cmd: string): boolean =>
  (cmd.includes("bastra-recall") || cmd.includes("nexus-recall")) && cmd.includes("hook");

const HOOK_EVENTS: HookEventName[] = [
  "SessionStart",
  "SubagentStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "Stop",
  "SessionEnd",
  "PreCompact",
];

/**
 * The path a hook command actually executes, pulled back out of the command
 * string (`node /…/dist/stop-hook.js`, quoted or not).
 *
 * Doctor needs the path, not just the filename: an entry can be registered and
 * still run a replaced runtime (#321). `~` is expanded because the check it
 * feeds compares against `~/.bastra/runtime/<version>/` as a real path.
 */
export function hookCommandPath(cmd: string, file: string, home: string = homedir()): string | null {
  const suffix = `/${file}`;
  const expand = (p: string) => (p.startsWith("~/") ? join(home, p.slice(2)) : p);
  for (const token of hookCommandTokens(cmd)) {
    const path = token.value;
    if (/^(?:[/~]|[A-Za-z]:[\\/])/.test(path) && slashes(path).endsWith(suffix)) return expand(path);
  }
  return null;
}

/**
 * Every registered hook whose command does not execute the running version
 * (#321), one line per problem, empty when all of them are sound.
 *
 * A registered hook can still run replaced code: `N/N registered` answers
 * whether an entry exists, which is not the same question as whether it
 * executes what was just installed. Reporting only the first one is how a pin
 * to an evicted runtime survived an update while doctor called the surface
 * healthy — the check for exactly this shape existed since #304 and was applied
 * to the forwarder path alone. Here it is applied where the drift happened.
 *
 * `io` is injectable for tests; production passes nothing.
 */
export async function checkHookPaths(
  found: Iterable<readonly [string, string]>,
  io: {
    exists?: (p: string) => Promise<boolean>;
    running?: string;
    home?: string;
    language?: string;
  } = {}
): Promise<string[]> {
  const text = adapterWordsIn(io.language);
  const exists = io.exists ?? fileExists;
  const home = io.home ?? homedir();
  const problems: string[] = [];
  for (const [file, cmd] of found) {
    const sub = stubSubcommandForFile(file);
    const path = hookCommandPath(cmd, file, home) ?? (sub ? stubLaneCommandPath(cmd, sub, home) : null);
    if (path === null) {
      problems.push(text(`${file}: no path in '${cmd}'`, `${file}: kein Pfad in '${cmd}'`));
      continue;
    }
    const check = checkForwarderRegistration(
      path,
      await exists(path),
      "claude-code",
      io.running,
      home,
      undefined,
      io.language
    );
    if (check.broken) problems.push(`${file} → ${check.detail}`);
  }
  return problems;
}

// Which of our hook bins are actually registered, across every event, mapped to
// the command that runs them — doctor reports N/8 coverage from the keys and
// checks the paths from the values (#321).
export function registeredHookBins(hooks: Record<string, unknown>): Map<string, string> {
  return new Map(registeredHookCommands(hooks));
}

/** Every owned hook command, without deduplicating two event registrations
 * that intentionally share one binary (PostToolUse + PostToolUseFailure). */
export function registeredHookCommands(hooks: Record<string, unknown>): Array<[string, string]> {
  const found: Array<[string, string]> = [];
  for (const ev of HOOK_EVENTS) {
    const arr = Array.isArray(hooks[ev]) ? (hooks[ev] as unknown[]) : [];
    for (const entry of arr) {
      if (!isOurHookEntry(entry)) continue;
      const hs = (entry as Record<string, unknown>).hooks;
      if (!Array.isArray(hs)) continue;
      for (const h of hs) {
        const cmd =
          typeof (h as Record<string, unknown>)?.command === "string"
            ? ((h as Record<string, unknown>).command as string)
            : "";
        for (const f of OUR_HOOK_FILES) {
          if (slashes(cmd).includes(`/${f}`)) {
            found.push([f, cmd]);
            continue;
          }
          // …or the same lane on the compiled stub (#344/#350).
          const sub = stubSubcommandForFile(f);
          if (sub && stubLaneCommandPath(cmd, sub)) found.push([f, cmd]);
        }
      }
    }
  }
  return found;
}

/**
 * Required logical registrations that are absent from their exact event and
 * matcher. Counting hook binaries alone cannot see that the same bash-fail
 * binary must be registered on both PostToolUse and PostToolUseFailure: an old
 * seven-entry install otherwise still looks like 7/7 healthy to doctor.
 */
export function missingRequiredHookRegistrations(
  hooks: Record<string, unknown>,
  defs: HookDef[] = hookDefinitions()
): string[] {
  const missing: string[] = [];
  for (const def of defs) {
    const entries = Array.isArray(hooks[def.event]) ? (hooks[def.event] as unknown[]) : [];
    const file = fileOf(def.bin);
    const found = entries.some((entry) => {
      if (!entry || typeof entry !== "object") return false;
      const record = entry as Record<string, unknown>;
      if ((record.matcher ?? undefined) !== (def.matcher ?? undefined)) return false;
      const handlers = Array.isArray(record.hooks) ? record.hooks : [];
      return handlers.some((handler) => {
        if (!handler || typeof handler !== "object") return false;
        const h = handler as Record<string, unknown>;
        const command = h.command;
        if (h.type !== "command" || typeof command !== "string") return false;
        const marked = h.__bastraRecall === true || h.__nexusRecall === true;
        return runsOurHookRunner(
          marked ? CLIENT_MARKER + command : command,
          [file],
          CLIENT_MARKER.trim(),
          def.stubSubcommand
        );
      });
    });
    if (!found) missing.push(`${def.event}${def.matcher ? `:${def.matcher}` : ""}`);
  }
  return missing;
}

type HookStepStatus =
  "installed" | "already-installed" | "would-install" | "removed" | "not-present" | "would-remove" | "error";

export interface HookPlan {
  before: Record<HookEventName, unknown[]>;
  after: Record<HookEventName, unknown[]>;
  stopPreserved: boolean;
  /** #683: commands the old substring recognition claimed; kept as they are. */
  leftAlone: string[];
}

/**
 * Pure per-event planner — exported for tests (the real settings.json lives
 * under HOME). Returns the entry arrays as they are (`before`) and as they
 * should be (`after`); every foreign entry passes through untouched.
 */
export function planHookEntries(
  action: "install" | "uninstall",
  hooks: Record<string, unknown>,
  opts: {
    includeStop: boolean;
    mapBin?: (bin: string) => string;
    /** Test seam — see buildHookEntry. Omitted in production. */
    stubPresent?: boolean;
    platform?: string;
  }
): HookPlan {
  // Register the stable-runtime copy of each bin when active (#180) — hooks
  // pointing into the npx cache break on eviction just like the forwarder.
  // On non-npx installs mapBin is the identity (byte-identical no-op).
  const withBin = (def: HookDef): HookDef => (opts.mapBin ? { ...def, bin: opts.mapBin(def.bin) } : def);
  const defs = hookDefinitions({ includeStop: opts.includeStop }).map(withBin);
  const stopDef = withBin(STOP_HOOK_DEF);
  const sessionEndDef = withBin(SESSION_END_HOOK_DEF);
  const preCompactDef = withBin(PRE_COMPACT_HOOK_DEF);
  const stubPresent = opts.stubPresent ?? existsSync(HOOK_STUB_BIN);
  // #647: what wraps our runner for this lane today, kept on the rebuilt entry.
  const wrapOf = (def: HookDef): HookWrapper =>
    existingHookWrapper(
      Array.isArray(hooks[def.event]) ? (hooks[def.event] as unknown[]) : [],
      def.matcher,
      fileOf(def.bin),
      def.stubSubcommand,
      isOurHookEntry
    );

  // Per event: keep all foreign entries, append our (possibly re-built) entries.
  const before: Record<HookEventName, unknown[]> = {} as Record<HookEventName, unknown[]>;
  const after: Record<HookEventName, unknown[]> = {} as Record<HookEventName, unknown[]>;
  let stopPreserved = false;
  for (const ev of HOOK_EVENTS) {
    const cur = Array.isArray(hooks[ev]) ? (hooks[ev] as unknown[]) : [];
    before[ev] = cur;
    // On install without --with-stop-hook, preserve a previously opted-in Stop
    // hook instead of stripping it: re-running install / `bastra update` must
    // not silently remove a hook the user enabled earlier (#48). What survives
    // is the opt-in DECISION, not the path it was written with: keeping the
    // entry verbatim left it pointing at the previous
    // ~/.bastra/runtime/<version>, which the same update then prunes — the #304
    // failure mode, on the one hook that never got re-registered. So our entry
    // is re-built from the current def, in place; foreign ones stay verbatim.
    if (action === "install" && !opts.includeStop && ev === "Stop") {
      stopPreserved = cur.some((m) => isOurHookEntry(m));
      after[ev] = cur.flatMap((m) =>
        isOurHookEntry(m)
          ? [buildHookEntry(stopDef, stubPresent, wrapOf(stopDef), opts.platform), ...foreignRemainder(m)]
          : [m]
      );
    } else {
      after[ev] = cur.flatMap((m) => (isOurHookEntry(m) ? foreignRemainder(m) : [m]));
    }
  }
  if (action === "install") {
    for (const def of defs) after[def.event].push(buildHookEntry(def, stubPresent, wrapOf(def), opts.platform));
    // #675: a preserved Stop opt-in brings its SessionEnd companion along.
    if (stopPreserved && !defs.some((d) => d.event === "SessionEnd" && d.bin === STOP_HOOK_BIN))
      after.SessionEnd.push(buildHookEntry(sessionEndDef, stubPresent, wrapOf(sessionEndDef), opts.platform));
    // #1486: and its PreCompact companion.
    if (stopPreserved && !defs.some((d) => d.event === "PreCompact"))
      after.PreCompact.push(buildHookEntry(preCompactDef, stubPresent, wrapOf(preCompactDef), opts.platform));
  }
  return {
    before,
    after,
    stopPreserved,
    leftAlone: lookalikeHookCommands(hooks, HOOK_EVENTS, isOurHookEntry, lookedOurs),
  };
}

/** The lane list behind the "N hooks registered" line. Names every registered
 *  entry, the chat SessionEnd included; Stop and the harvest SessionEnd are
 *  on by default and only missing under `--no-stop-hook`. */
export function installedLanes(includeStop: boolean, stopPreserved: boolean, language?: string): string {
  const text = adapterWordsIn(language);
  const base =
    "SessionStart, SubagentStart, SessionEnd (chat), UserPromptSubmit, PreToolUse×4, PostToolUse×2, PostToolUseFailure";
  if (includeStop) return `${base}, Stop, SessionEnd (harvest), PreCompact (harvest)`;
  if (stopPreserved)
    return text(
      `${base}; Stop + SessionEnd + PreCompact (harvest) kept at current path`,
      `${base}. Stop + SessionEnd + PreCompact (Harvest) behalten den bisherigen Pfad`
    );
  return text(
    `${base}; Stop + SessionEnd + PreCompact (harvest) off: --no-stop-hook`,
    `${base}. Stop + SessionEnd + PreCompact (Harvest) ausgeschaltet: --no-stop-hook`
  );
}

export async function patchClaudeCodeHooks(
  action: "install" | "uninstall",
  opts: {
    dryRun: boolean;
    includeStop?: boolean;
    mapBin?: (bin: string) => string;
    language?: string;
    /** #537 — the client the install step selected; undefined probes the disk. */
    stubPresent?: boolean;
  }
): Promise<{ status: HookStepStatus; detail: string; backupPath?: string; note?: string }> {
  const text = adapterWordsIn(opts.language);
  const sourceDefs = hookDefinitions({ includeStop: opts.includeStop });
  const includeStop = opts.includeStop === true;

  if (action === "install") {
    // Existence is checked against the SOURCE bins — under an active stable
    // runtime the copy may not exist yet (dry-run), but it mirrors these.
    for (const def of sourceDefs) {
      if (!(await fileExists(def.bin))) {
        return {
          status: "error",
          detail: text(
            `hook binary missing: ${def.bin} — run 'npm run build'`,
            `Hook-Programm fehlt: ${def.bin} — führe 'npm run build' aus`
          ),
        };
      }
    }
  }

  const read = await readJsonConfig(CLAUDE_CODE_SETTINGS, opts.language);
  if ("error" in read) return { status: "error", detail: read.error };

  const data = read.data;
  const hooks =
    data.hooks && typeof data.hooks === "object" && !Array.isArray(data.hooks)
      ? (data.hooks as Record<string, unknown>)
      : {};

  const { before, after, stopPreserved, leftAlone } = planHookEntries(action, hooks, {
    includeStop,
    mapBin: opts.mapBin,
    stubPresent: opts.stubPresent,
  });
  const note = leftAloneNote(leftAlone, opts.language);
  const installNote = includeStop
    ? ""
    : stopPreserved
      ? text(" (existing Stop hook kept at current path)", " (bisheriger Stop-Hook bleibt am aktuellen Pfad)")
      : text(" (Stop hook off: --no-stop-hook)", " (Stop-Hook ausgeschaltet: --no-stop-hook)");

  const currentMatches = HOOK_EVENTS.every((ev) => JSON.stringify(before[ev]) === JSON.stringify(after[ev]));

  if (currentMatches) {
    return action === "install"
      ? {
          status: "already-installed",
          detail: text(
            `${sourceDefs.length} hooks already registered with matching paths${installNote}`,
            `${sourceDefs.length} Hooks bereits mit passenden Pfaden registriert${installNote}`
          ),
          note,
        }
      : {
          status: "not-present",
          detail: text("no bastra-recall hooks present", "keine bastra-recall-Hooks vorhanden"),
          note,
        };
  }

  if (opts.dryRun) {
    return action === "install"
      ? {
          status: "would-install",
          detail: text(
            `would (re)register ${sourceDefs.length} hooks across ${HOOK_EVENTS.length} events${installNote}`,
            `würde ${sourceDefs.length} Hooks für ${HOOK_EVENTS.length} Ereignisse registrieren oder erneuern${installNote}`
          ),
          note,
        }
      : {
          status: "would-remove",
          detail: text("would strip bastra-recall hook entries", "würde bastra-recall-Hook-Einträge entfernen"),
          note,
        };
  }

  // Commit changes
  for (const ev of HOOK_EVENTS) {
    if (after[ev].length > 0) hooks[ev] = after[ev];
    else delete hooks[ev];
  }
  data.hooks = hooks;

  const backupPath = await backupConfig(CLAUDE_CODE_SETTINGS);
  await atomicWriteJson(CLAUDE_CODE_SETTINGS, data);
  return action === "install"
    ? {
        status: "installed",
        detail: text(
          `${sourceDefs.length} hooks registered (${installedLanes(includeStop, stopPreserved)})`,
          `${sourceDefs.length} Hooks registriert (${installedLanes(includeStop, stopPreserved, opts.language)})`
        ),
        backupPath: backupPath ?? undefined,
        note,
      }
    : {
        status: "removed",
        detail: text("bastra-recall hook entries removed", "bastra-recall-Hook-Einträge entfernt"),
        backupPath: backupPath ?? undefined,
        note,
      };
}
