/**
 * Forwarder → daemon tool calls — split out of mcp-forwarder.ts (file-size
 * convention, #680): the plain `/api/v1/<tool>` POST, the streaming recall
 * against `/hook/recall` (SSE), and the one-shot session-context inject for
 * hookless clients.
 */
import { taskClientHeaders } from "./task-client-auth.js";
import { isTaskTool, taskClientAuthorization, taskFailure } from "./task-transport.js";
import { type RecallStage } from "@bastra-recall/core";
import { batchDuplicateNote, dedupeQueries, mergeBatchResults, projectRecallResult } from "./recall-batch.js";
import { parseRecallArgs } from "./recall-args.js";
import { withDraftBudget } from "./draft-search.js";
import { reportHinted } from "./hook-hinted.js";
import { clipQueryToBudget, fitRecallWithReflexToBudget } from "./recall-budget.js";
import { projectForFilter } from "./scope-filter.js";
import { envInt, envOff } from "./env.js";
import {
  DAEMON_URL,
  API_TOKEN,
  REQUEST_TIMEOUT_MS,
  FORWARDER_HOOK_BUDGET_MS,
  fetchWithTimeout,
  responseStarted,
} from "./forwarder-daemon-client.js";
import { liveStatusline } from "./mcp-forwarder-statusline.js";
import { TOOL_ARG_EXPECTATIONS } from "./tool-defs.js";

/** #1469: the MCP client this forwarder serves (`name/version` from the
 *  initialize handshake), sent so the daemon's audit names the writer. */
let forwarderClient: string | null = null;
export function setForwarderClient(label: string | null): void {
  forwarderClient = label;
}

function ccTurnHeaders(): Record<string, string> {
  const h: Record<string, string> = {};
  if (forwarderClient) h["x-bastra-client"] = encodeURIComponent(forwarderClient);
  // Send only the project key, not the client's absolute filesystem path.
  if (CLIENT_FILTER_PROJECT) h["x-bastra-project"] = encodeURIComponent(CLIENT_FILTER_PROJECT);
  // Only the Claude statusline identifies this host. Inherited Codex env is foreign.
  if (typeof liveStatusline.cc_session_id === "string" && liveStatusline.cc_session_id) {
    h["x-bastra-cc-session"] = liveStatusline.cc_session_id;
    if (liveStatusline.turn_id > 0) h["x-bastra-cc-turn"] = String(liveStatusline.turn_id);
  }
  return h;
}

// These tools keep their client permission hints. The first records a
// rulebook check or workflow stage, the second appends a validation receipt.
function readOnlyForRetry(tool: string): boolean {
  return (
    tool !== "rulebook_check" && tool !== "validate_artifact" && TOOL_ARG_EXPECTATIONS.get(tool)?.readOnly === true
  );
}

/**
 * #1677 (owner decision B): a call the daemon may have received is repeated
 * only for a tool that declares `readOnlyHint` (tool-defs.ts); a tool without
 * the hint, or one this build does not know, counts as writing. A write call
 * is repeated only when it provably never arrived: the connection was refused,
 * so no request was sent (the daemon is down or restarting). Anything else
 * (a timeout, a reset, a dropped connection) leaves open whether the daemon
 * ran it, and the call ends with an error that says so.
 */
function throwIfNotRepeatable(tool: string, err: unknown): void {
  // #1676: once the response had begun, the daemon received the call and
  // may have run a write tool. Report the failure as it is.
  if (responseStarted(err)) throw err;
  if (readOnlyForRetry(tool)) return;
  if ((err as { cause?: { code?: unknown } } | null)?.cause?.code === "ECONNREFUSED") return;
  throw Object.assign(new Error(unknownOutcomeText(tool, err)), { outcomeUnknown: true });
}

function unknownOutcomeText(tool: string, err: unknown): string {
  const action = responseStarted(err) ? "daemon answer was interrupted for" : "daemon did not answer";
  return (
    `${action} ${tool} at ${DAEMON_URL}: ${(err as Error).message}. ` +
    `It is unclear whether it was saved or carried out, so it was not repeated. ` +
    `Check whether it took effect before calling ${tool} again.`
  );
}

/**
 * The text a failed non-streaming tool call answers with. #1677: a task tool
 * answers with its task failure body, which says `unavailable, retryable`; a
 * task action that may have run gets the message that says to check first.
 */
function toolErrorText(tool: string, err: unknown): string {
  const outcomeUnknown = (err as { outcomeUnknown?: unknown } | null)?.outcomeUnknown === true;
  if (!isTaskTool(tool) || outcomeUnknown) return (err as Error).message;
  if (responseStarted(err) && !readOnlyForRetry(tool)) {
    return unknownOutcomeText(tool, err);
  }
  return JSON.stringify(taskFailure(err).body);
}

/**
 * POST one tool call. A failure carries `toolText`, the text the MCP client
 * answers with (#1677), so the request handler needs no second lookup.
 */
export async function callDaemon(tool: string, args: unknown): Promise<unknown> {
  try {
    return await postToDaemon(tool, args);
  } catch (err) {
    throw Object.assign(err instanceof Error ? err : new Error(String(err)), { toolText: toolErrorText(tool, err) });
  }
}

async function postToDaemon(tool: string, args: unknown): Promise<unknown> {
  const url = `${DAEMON_URL}/api/v1/${tool}`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...ccTurnHeaders(),
  };
  if (API_TOKEN) headers.Authorization = `Bearer ${API_TOKEN}`;
  const taskAuth = await taskClientAuthorization();
  if (taskAuth) headers["x-bastra-task-authorization"] = taskAuth;
  if (isTaskTool(tool)) {
    delete headers.Authorization;
    const auth = await taskClientAuthorization();
    if (auth) headers.Authorization = auth;
  }

  const doFetch = async (): Promise<Response> => {
    return await fetchWithTimeout(
      url,
      {
        method: "POST",
        headers,
        body: JSON.stringify(args ?? {}),
      },
      REQUEST_TIMEOUT_MS
    );
  };

  let resp: Response;
  try {
    resp = await doFetch();
  } catch (err) {
    throwIfNotRepeatable(tool, err);
    // Netzwerk-Fehler: einmaliger Retry — vielleicht ist der Daemon gerade
    // restartet. Beim zweiten Fehler durchreichen.
    await new Promise((r) => setTimeout(r, 300));
    try {
      resp = await doFetch();
    } catch (err2) {
      throwIfNotRepeatable(tool, err2);
      // "unreachable" is what makes holdForDaemon() restart the daemon and
      // repeat the call, so only a repeatable failure may carry it.
      throw new Error(`daemon unreachable at ${DAEMON_URL}: ${(err2 as Error).message}`);
    }
  }

  const text = await resp.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`invalid JSON response from daemon: ${text.slice(0, 200)}`);
  }
  if (!resp.ok) {
    const errMsg = (body as { error?: string })?.error ?? `HTTP ${resp.status}`;
    if (isTaskTool(tool))
      throw Object.assign(new Error(errMsg), { code: (body as { code?: string }).code, status: resp.status });
    throw new Error(errMsg);
  }
  return body;
}

/**
 * Session-context inject for hookless clients (Claude Desktop, Cursor): the
 * forwarder process lives exactly one client session, so the FIRST tool call
 * of this process ≈ session start — its result gets the same context block
 * the SessionStart hook injects in Claude Code (pinned memories, durable
 * user hints, conventions, open care/import/onboarding state). Claude Code
 * sessions are skipped: the prompt-hook stamps cc_session_id into the
 * statusline feed, which hookless clients never have. 404 = old daemon
 * without the endpoint → give up for this session; transient error → retry
 * on the next call. Opt out with BASTRA_MCP_SESSION_CONTEXT=0.
 */
let sessionContextPending = !envOff("BASTRA_MCP_SESSION_CONTEXT");

export async function maybeSessionContextItem(): Promise<{ type: "text"; text: string } | null> {
  if (!sessionContextPending) return null;
  if (typeof liveStatusline.cc_session_id === "string" && liveStatusline.cc_session_id) {
    sessionContextPending = false; // Claude Code — the SessionStart hook already injected
    return null;
  }
  try {
    const resp = await fetchWithTimeout(`${DAEMON_URL}/hook/session-context`, { headers: taskClientHeaders() }, 1200);
    if (resp.status === 404) {
      sessionContextPending = false;
      return null;
    }
    if (!resp.ok) return null;
    const body = (await resp.json()) as { context?: string };
    sessionContextPending = false;
    return typeof body.context === "string" && body.context
      ? {
          type: "text",
          text:
            body.context +
            "\nRulebook: clients without supported hooks receive advisory rules. Codex CLI 0.162.1 and 0.166.0 have bounded checks with installed hooks; apply_patch deny and MCP remain unverified on both versions; Fork is verified only on 0.162.1; other Codex versions are uncertified. Without host session attribution, use rulebook_check with the session_id from the prompt/hook. A missing statusline does not establish missing hook support.",
        }
      : null;
  } catch {
    return null;
  }
}

const VALID_STAGE_NAMES: ReadonlySet<RecallStage["name"]> = new Set([
  "query.parse",
  "cache.hit",
  "bm25.search",
  "vector.search",
  "rrf.fuse",
  "hops.expand",
  "staleness.rank",
  "done",
  "error",
]);

/**
 * Streaming recall path. Posts to `/hook/recall` with `Accept:
 * text/event-stream`, parses SSE frames, fires `onStage` for each stage
 * event, returns the final result shaped like `/api/v1/recall` so the
 * client JSON is consistent regardless of which path was taken.
 *
 * Note: this reuses `/hook/recall` — that endpoint is open (no token)
 * and already SSE-capable. The side-effect is that hook_recall telemetry
 * gets logged for MCP recalls too; since #263 the `hook_source: "mcp"`
 * dimension says so as its own column (the `tool_name: "mcp-forwarder"`
 * marker stays for the events written before it existed).
 */
interface HookRecallDonePayload {
  hits: unknown[];
  draft_hits?: import("./draft-search.js").DraftHit[];
  vault_size: number;
  latency_ms: number;
  recall_id: string;
  /** Die Ehrlichkeitsfelder des Daemons. Sie standen schon immer im
   *  `done`-Event, fehlten aber hier — und was der Typ nicht kennt, hat die
   *  Projektion unten nicht weitergereicht. Siehe `projectRecallResult`. */
  weak_result?: boolean;
  no_home?: boolean;
  score_kind?: "rrf" | "bm25";
  score_arms?: string[];
  score_version?: string;
  unfused?: boolean;
  degraded?: string;
  vault_missing?: string;
  vault_availability?: { not_loaded: number; cloud_only: number; warning: string | null };
  /** #421: Pool-Reflexe, von `projectRecallResult` durchgereicht. */
  reflex_hits?: Array<{ id: string; score: number } & Record<string, unknown>>;
  /** #1760: set by the hook pipeline when `max_tokens` dropped hits (#487). */
  truncated_by_budget?: boolean;
  dropped_by_budget?: number;
}

/**
 * #421: Das Projekt dieses MCP-Clients, für den Scope-Filter der gemeinsamen
 * Pipeline. Der Forwarder läuft im cwd des Clients (Claude Code startet ihn im
 * Projektverzeichnis); dasselbe Konfidenz-Gate wie in den Lanes — ein
 * geratenes Projekt (Claude Desktop startet in `/` oder `~`) ist `null`, und
 * dann filtert niemand. Einmal beim Start: das cwd eines stdio-Servers ändert
 * sich nicht.
 */
const CLIENT_FILTER_PROJECT = projectForFilter(process.cwd());

/** Dense-arm deadline for model-triggered recalls (see body.vector_deadline_ms). */
const MCP_VECTOR_DEADLINE_MS = envInt("BASTRA_MCP_VECTOR_DEADLINE_MS", 1500);

/**
 * #351 batch mode: several phrasings, ONE tool round trip. Sub-recalls run
 * in parallel against /hook/recall — each gets its own recall_id/telemetry
 * (the reach-join keys per query); only the first streams stages (the
 * statusline shows one recall either way). Results interleave by BEST
 * original score, so the tool description's score bands stay valid.
 */
async function callRecallBatch(
  a: Record<string, unknown>,
  submitted: string[],
  onStage: (s: RecallStage) => void | Promise<void>
): Promise<unknown> {
  // #1727: near-duplicates collapse before searching, as on REST.
  const { kept, collapsed } = dedupeQueries(submitted);
  const subs = (await Promise.all(
    kept.map((q, i) =>
      callRecallStreaming(
        // #487: Das Budget gilt für die GEMERGTE Antwort, nicht je
        // Phrasierung — drei Sub-Recalls, jeder für sich im Budget, ergeben
        // zusammen das Dreifache. Es wird unten auf das Ergebnis angewandt.
        { ...a, queries: undefined, max_tokens: undefined, query: q, batch_of: submitted.length },
        i === 0 ? onStage : () => undefined
      )
    )
  )) as Array<Parameters<typeof mergeBatchResults>[1][number] & { latency_ms?: number }>;
  const merged = mergeBatchResults(kept, subs, typeof a.k === "number" ? a.k : 5);
  // #1727: the slowest phrasing, as REST reports a batch's latency.
  const latencyMs = subs.reduce((m, s) => Math.max(m, s.latency_ms ?? 0), 0);
  // #421: Die Pool-Reflexe zählen wie auf der Einzelquery ins Budget.
  const { draft_hits: draftHits, ...notesOnly } = merged;
  const budget = typeof a.max_tokens === "number" ? a.max_tokens : 0;
  const duplicates =
    collapsed.length > 0
      ? { queries_collapsed: collapsed.length, note: batchDuplicateNote(collapsed.length, submitted.length) }
      : {};
  const payload = fitRecallWithReflexToBudget(
    merged.hits,
    merged.reflex_hits ?? [],
    budget,
    (emitted, emittedReflex, dropped) => ({
      ...notesOnly,
      hits: emitted,
      reflex_hits: emittedReflex.length > 0 ? emittedReflex : undefined,
      query_count: submitted.length,
      latency_ms: latencyMs,
      ...duplicates,
      ...(dropped > 0 ? { truncated_by_budget: true, dropped_by_budget: dropped } : {}),
    })
  ).payload;
  return withDraftBudget(payload, draftHits ?? [], budget);
}

/** #1747: tell the daemon which drafts this `recall` answer carried. It counts
 * them as a search delivery and registers those its /hook/recall receipts
 * confirm for this session. Best-effort and not awaited: the answer never waits. */
export function reportRecallDrafts(args: unknown, result: unknown): void {
  const delivered = result as { draft_hits?: { id: string }[]; recall_id?: unknown };
  const ids = Array.isArray(delivered?.draft_hits) ? delivered.draft_hits.map((hit) => hit.id) : [];
  if (!ids.length) return;
  const a = parseRecallArgs(args ?? {});
  const chars =
    JSON.stringify(result, null, 2).length - JSON.stringify({ ...delivered, draft_hits: undefined }, null, 2).length;
  void reportHinted(
    DAEMON_URL,
    [],
    typeof liveStatusline.cc_session_id === "string" && liveStatusline.cc_session_id
      ? liveStatusline.cc_session_id
      : null,
    2000, // not awaited: a slow daemon costs the answer nothing, a lost report a count
    {
      ids,
      input: a.queries ? a.queries.join(" ") : (a.query ?? ""),
      search: { chars, ...(typeof delivered.recall_id === "string" ? { recallId: delivered.recall_id } : {}) },
    }
  );
}

/** The tool arguments `/hook/recall` reads unchanged. #487: `max_tokens`, the
 *  model's context budget, reaches the pipeline; #351: `batch_of` lets the
 *  hook_recall event count the batch width; #1727: `min_score` and
 *  `verbosity` act as on REST. */
function forwardedRecallArgs(a: Record<string, unknown>): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const key of ["k", "max_tokens", "batch_of", "min_score"]) if (typeof a[key] === "number") fields[key] = a[key];
  for (const key of ["scope", "type", "verbosity"]) if (typeof a[key] === "string") fields[key] = a[key];
  return fields;
}

export async function callRecallStreaming(
  args: unknown,
  onStage: (s: RecallStage) => void | Promise<void>
): Promise<unknown> {
  // #1727: the schema REST parses with, so both transports accept and refuse
  // the same calls (k range, query XOR queries, verbosity values, ...).
  const a: Record<string, unknown> = parseRecallArgs(args ?? {});
  if (a.queries) return callRecallBatch(a, a.queries as string[], onStage);
  const body: Record<string, unknown> = {
    query: a.query,
    tool_name: "mcp-forwarder",
    // #263: Dieser Aufruf ist KEIN Hook — er kommt über denselben Endpunkt,
    // weil der offen und SSE-fähig ist. `hook_source: "mcp"` sagt das als
    // eigene Spalte, statt es wie bisher am `tool_name`-Marker abzulesen.
    hook_source: "mcp",
    // #74: echte CC-Session an die hook_recall-Telemetrie durchreichen.
    session_id: typeof liveStatusline.cc_session_id === "string" ? liveStatusline.cc_session_id : null,
  };
  // #421: Scope-Filter und Reflex-Hits wie auf dem Hook-Weg. Die Lanes
  // filtern ihre Antwort selbst; der Forwarder hat keine Lane dahinter, also
  // bittet er die Pipeline darum und nennt sein Projekt.
  body.apply_scope_filter = true;
  if (CLIENT_FILTER_PROJECT) body.project = CLIENT_FILTER_PROJECT;
  Object.assign(body, forwardedRecallArgs(a));
  // MCP-Pfad: genau k Hits, keine 1-Hop-Nachbarn (#50). Der /hook/recall-
  // Default ist 1 (gut für die PreToolUse-Hook-CLI), aber für den vom Modell
  // ausgelösten recall verdoppeln die Nachbarn nur den Context. Das Modell
  // kann expand_hops:1 explizit anfordern, wenn es Related-Memories will.
  body.expand_hops = typeof a.expand_hops === "number" ? a.expand_hops : 0;
  // 20.08.: a model is waiting on this call, not a 600ms hook budget — give
  // the dense arm room. At the hook default (150ms) a 3-query batch (#351)
  // serialised on one Ollama and 15 of 19 MCP recalls came back BM25-only.
  body.vector_deadline_ms = MCP_VECTOR_DEADLINE_MS;
  // #493: Die eigene Wanduhr, statt stillschweigend die einer fremden Lane zu
  // erben. Ohne dieses Feld fiel die Route auf `BASTRA_HOOK_BUDGET_MS` zurück
  // — die 200 ms der Prompt-Lane — und die Schattenzeilen der MCP-Lane lasen
  // live `deadline_ms 1500, lane_budget_ms 200, cap_reason floor`: ein
  // gesunder 400-ms-Arm, gemessen an einer Grenze, die für ihn nie galt.
  //
  // Die Zahl selbst steht bei ihrem Ursprung (`FORWARDER_HOOK_BUDGET_MS`).
  body.hook_budget_ms = FORWARDER_HOOK_BUDGET_MS;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    ...ccTurnHeaders(),
  };
  if (API_TOKEN) headers.Authorization = `Bearer ${API_TOKEN}`;
  const taskAuth = await taskClientAuthorization();
  if (taskAuth) headers["x-bastra-task-authorization"] = taskAuth;

  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  let resp: Response;
  try {
    resp = await fetch(`${DAEMON_URL}/hook/recall`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (err) {
    clearTimeout(tid);
    throw new Error(`daemon unreachable at ${DAEMON_URL}: ${(err as Error).message}`);
  }

  if (!resp.ok || !resp.body) {
    clearTimeout(tid);
    throw new Error(`daemon /hook/recall failed: HTTP ${resp.status}`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let payload: HookRecallDonePayload | null = null;
  let errorMsg: string | null = null;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n\n")) !== -1) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const evt = parseSseFrame(frame);
        if (!evt) continue;
        if (evt.type === "stage") {
          const d = evt.data as { name?: string; durationMs?: number; meta?: Record<string, unknown> };
          if (!d.name || !VALID_STAGE_NAMES.has(d.name as RecallStage["name"])) continue;
          const stage: RecallStage = {
            name: d.name as RecallStage["name"],
            startedAtMs: Date.now(),
            durationMs: d.durationMs,
            meta: d.meta,
          };
          await onStage(stage);
        } else if (evt.type === "done") {
          payload = evt.data as HookRecallDonePayload;
        } else if (evt.type === "error") {
          errorMsg = (evt.data as { error?: string })?.error ?? "unknown error";
        }
      }
    }
  } finally {
    clearTimeout(tid);
  }

  if (errorMsg) throw new Error(errorMsg);
  if (!payload) throw new Error("daemon /hook/recall ended without done event");

  // A `stages` block only for `verbosity: "full"` (#50, #1727), as on REST:
  // stage events already drove the live progress channel via onStage.
  // Alles Übrige — Score-Raum, Armmenge, Formelversion, weak_result/no_home —
  // reicht `projectRecallResult` durch: der Batch-Merge liest genau daraus
  // seine Vergleichbarkeitssignatur, und ohne sie war jeder Batch „gemischt".
  // #1764: echo the trimmed query the daemon searched and measured, and keep
  // the JSON delivered HERE inside the budget — the projection is not the
  // daemon payload, so the daemon's own fit says nothing about it.
  return clipQueryToBudget(
    projectRecallResult((a.query as string).trim(), payload),
    a.max_tokens as number | undefined
  );
}

function parseSseFrame(frame: string): { type: string; data: unknown } | null {
  let event = "";
  let data = "";
  for (const line of frame.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data += line.slice(5).trim();
  }
  if (!event || !data) return null;
  try {
    return { type: event, data: JSON.parse(data) };
  } catch {
    return null;
  }
}

/** Streaming/hookless fallback: explicit authenticated cached due projection. */
export async function maybeTaskDueItem(): Promise<{ type: "text"; text: string } | null> {
  const authorization = await taskClientAuthorization();
  if (!authorization) return null;
  try {
    const response = await fetchWithTimeout(
      `${DAEMON_URL}/api/v1/task_due`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: authorization },
        body: JSON.stringify({
          channel: "mcp",
          session: typeof liveStatusline.cc_session_id === "string" ? liveStatusline.cc_session_id : "unknown",
        }),
      },
      500
    );
    if (!response.ok) return null;
    const body = (await response.json()) as { cards?: unknown[]; overflow?: number };
    return body.cards?.length
      ? { type: "text", text: `<bastra-due coverage="next-contact-only">${JSON.stringify(body)}</bastra-due>` }
      : null;
  } catch {
    return null;
  }
}
