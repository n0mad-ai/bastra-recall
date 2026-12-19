import { bastraDataDir } from "../platform-paths.js";
/**
 * Reading the telemetry event log (#120): the rows themselves, the reaches
 * (recall query → acted-on memory) they contain, and who wrote a logged query
 * (#704). The curator, the demand gaps and the log commands build on it.
 */
import { readdir, readFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { isSystemInjectedTurn, ownerPromptText } from "../system-turn.js";
import { testRunLogDir } from "../env.js";

export interface TelemetryEvent {
  kind: string;
  ts: string;
  [k: string]: unknown;
}

/** A reconstructed reach: a recall query and the memory the agent acted on. */
export interface Reach {
  query: string;
  memoryId: string;
  /** #672: when the acted-on episode happened. */
  ts?: string;
  /** #129: the occasion this reach happened on — see occasionOf. Two reaches
   *  on one occasion are one confirmation, not two. */
  occasion?: string;
}

/**
 * #129: which occasion a logged row belongs to, for counting INDEPENDENT
 * confirmations. The caller's session (`dimensions.experiment_session`, a
 * hash of the client session id) when the row carries one, else the UTC day
 * of `ts`. The same question asked again in the same session — a re-sent
 * prompt, a repeated hook recall — is the same signal re-minted, and used to
 * count as fresh evidence. `undefined` when the row names neither.
 */
export function occasionOf(e: { ts?: unknown; dimensions?: unknown }): string | undefined {
  const dims =
    typeof e.dimensions === "object" && e.dimensions !== null ? (e.dimensions as Record<string, unknown>) : {};
  if (typeof dims.experiment_session === "string" && dims.experiment_session.length > 0) {
    return `session:${dims.experiment_session}`;
  }
  if (typeof e.ts === "string" && Number.isFinite(Date.parse(e.ts)))
    return `day:${new Date(e.ts).toISOString().slice(0, 10)}`;
  return undefined;
}

export function defaultLogDir(): string {
  return process.env.BASTRA_LOG_PATH ?? testRunLogDir() ?? join(bastraDataDir(), "logs");
}

/** Stream a line at a time without materializing a whole daily log. */
async function* eventFileLines(path: string): AsyncGenerator<string> {
  let remainder = "";
  for await (const chunk of createReadStream(path, { encoding: "utf8" })) {
    const lines = (remainder + chunk).split("\n");
    remainder = lines.pop() ?? "";
    yield* lines;
  }
  if (remainder) yield remainder;
}

/** Read events-*.jsonl, optionally limited to `days`. Strict readers distinguish
 * unavailable directories from empty logs. A missing directory is empty (fresh
 * installation); existing non-strict callers keep [] for other read errors. */
export async function readEventLog(
  logDir: string = defaultLogDir(),
  days: number | null = null,
  options: { strict?: boolean; select?: (event: TelemetryEvent) => TelemetryEvent | null } = {}
): Promise<TelemetryEvent[]> {
  let files: string[];
  try {
    files = (await readdir(logDir)).filter((f) => f.startsWith("events-") && f.endsWith(".jsonl"));
  } catch (error) {
    if (options.strict && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return [];
  }
  files.sort();
  const cutoff = days !== null ? Date.now() - days * 24 * 60 * 60 * 1000 : 0;
  const out: TelemetryEvent[] = [];
  const addLine = (line: string): void => {
    if (!line.trim()) return;
    try {
      const event = JSON.parse(line) as TelemetryEvent;
      if (cutoff && new Date(event.ts).getTime() < cutoff) return;
      if (!options.select) out.push(event);
      else {
        const selected = event && options.select(event);
        if (selected) out.push(selected);
      }
    } catch {
      /* skip malformed line */
    }
  };
  for (const file of files) {
    const path = join(logDir, file);
    if (options.select) {
      for await (const line of eventFileLines(path)) addLine(line);
    } else {
      for (const line of (await readFile(path, "utf8")).split("\n")) addLine(line);
    }
  }
  return out;
}

// ─── Query origin (#704) ────────────────────────────────────────────────────

/**
 * #704: who wrote a logged recall query.
 * - `owner`: a prompt the person typed (prompt lane).
 * - `agent`: an explicit `recall` the model called over MCP.
 * - `tool`: built by a tool lane from tool input (write, bash, todo, session, stop).
 * - `system`: a harness-injected turn (task notification, teammate or
 *   cross-session message, subagent hand-back).
 * - `unknown`: the event names neither an origin nor a lane, or it is a
 *   prompt-lane row from before the origin field.
 */
export type QueryOrigin = "owner" | "agent" | "tool" | "system" | "unknown";

/** Harness turns that reach the prompt lane as if typed (#703, #704). The
 *  prompt lane gates them since #703; older log rows still carry them. The
 *  prefix list is the shared one (system-turn.ts); only the bare agent-mail
 *  wrapper line is a legacy-row form kept here. */
function isSystemTurnText(text: string): boolean {
  return isSystemInjectedTurn(text) || text.trimStart().startsWith("Another Claude session sent a message");
}

const TOOL_HOOK_SOURCES = new Set(["pre-tool", "session", "stop", "bash-pre", "bash-fail", "todo", "session-context"]);

/**
 * #704: the origin of a logged recall query, read robustly from what the event
 * carries. The explicit `origin` field wins (written on every recall event
 * since v1.0.1, see `recallOrigin`). A row without it is from before the field:
 * it is never the owner. Its prompt-lane text may be a bot's persona prompt or
 * a harness loop prompt as well as something typed, and nothing on the row
 * tells them apart, so it stays `unknown`. The text check for a harness
 * wrapper and the lanes that are not the owner either way are still read from
 * such a row: `dimensions.hook_source` (since #263), else `tool_name`
 * (`mcp-forwarder` = MCP). An MCP `recall` event is the model's own call.
 */
export function queryOrigin(e: TelemetryEvent): QueryOrigin {
  const dims =
    typeof e.dimensions === "object" && e.dimensions !== null ? (e.dimensions as Record<string, unknown>) : {};
  const explicit = [e.origin, e.query_origin, dims.origin].find((v) => typeof v === "string") as string | undefined;
  if (explicit === "system") return "system";
  if (explicit === "tool") return "tool";
  if (typeof e.query === "string" && (isSystemTurnText(e.query) || ownerPromptText(e.query) === null)) return "system";
  if (explicit === "owner" || explicit === "user") return "owner";
  if (explicit === "agent") return "agent";
  const source = dims.hook_source;
  if (source === "prompt" || e.tool_name === "UserPromptSubmit") return "unknown";
  // #1266: a lane's own hook_source wins over the event kind — a fixed
  // session-start query logged as kind=recall before #704 is the tool's.
  if (typeof source === "string" && TOOL_HOOK_SOURCES.has(source)) return "tool";
  if (e.kind === "recall") return "agent";
  if (source === "mcp") return "agent";
  if (e.tool_name === "mcp-forwarder") return "agent";
  if (typeof e.tool_name === "string" && e.tool_name.length > 0) return "tool";
  return "unknown";
}

/**
 * Join recall/hook_recall (which carry the query) with recall_episode (which carries
 * the acted-on memory) by recall_id, yielding the (query → memory) reaches. Only
 * acted_on episodes count — the agent's terminal pick.
 */
export function reconstructReaches(events: TelemetryEvent[]): Reach[] {
  const recallById = new Map<string, TelemetryEvent & { query: string }>();
  for (const e of events) {
    if (
      (e.kind === "hook_recall" || e.kind === "recall") &&
      typeof e.recall_id === "string" &&
      typeof e.query === "string"
    ) {
      recallById.set(e.recall_id, e as TelemetryEvent & { query: string });
    }
  }
  const reaches: Reach[] = [];
  for (const e of events) {
    if (
      e.kind === "recall_episode" &&
      e.acted_on === true &&
      typeof e.recall_id === "string" &&
      typeof e.memory_id === "string"
    ) {
      const recall = recallById.get(e.recall_id);
      if (!recall) continue;
      // #129: the recall row names the session that asked; the episode's own
      // timestamp is the fallback.
      const occasion = occasionOf(recall) ?? occasionOf(e);
      reaches.push({
        query: recall.query,
        memoryId: e.memory_id,
        ...(typeof e.ts === "string" ? { ts: e.ts } : {}),
        ...(occasion ? { occasion } : {}),
      });
    }
  }
  return reaches;
}
