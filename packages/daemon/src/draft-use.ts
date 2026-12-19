/** Causal local draft usage (#1084, E), separate from the note usage sidecar. */
import { envOff } from "./env.js";
import { writeDraftEvent, type DraftHintVia } from "./draft-events.js";
import { telemetrySession } from "./telemetry-session.js";
import { ACTED_ON_WINDOW_MS } from "./telemetry-join-state.js";
import { draftSearchSnapshot, draftsPath, transactDrafts, type Draft } from "./draft-store.js";
import { evalRunMark } from "./training-signal.js";
import { tokens } from "./save-similarity.js";
import { cleanDraftField } from "./draft-text.js";
import {
  DRAFT_USE_MIN_WORD_TOKENS,
  draftNovelTokens,
  literalShape,
  literals,
  retainDraftSurfaces,
  sourceTokens,
} from "./draft-use-proof.js";

export {
  DRAFT_USE_LITERAL_MIN_CHARS,
  DRAFT_USE_MIN_WORD_TOKENS,
  draftNovelTokens,
  draftUseProof,
  retainDraftSurfaces,
} from "./draft-use-proof.js";

// Search hints are measurement only. A durable surface would suppress a later
// hook, change eviction order and qualify a use for automatic promotion.
type Surface = Draft["surfaced"][number];
const searches = new Map<string, Surface>();
const searchKey = (session: string, id: string) => JSON.stringify([draftsPath(), session, id]);

function expireSearches(now: number): void {
  for (const [k, s] of searches) if (now - s.ts > ACTED_ON_WINDOW_MS) searches.delete(k);
}

function registerSearch(
  rows: readonly Draft[],
  session: string,
  now: number,
  novelFor: (row: Draft) => string[]
): string[] {
  if (envOff("BASTRA_TELEMETRY", "NEXUS_TELEMETRY") || evalRunMark().eval_run) return [];

  const ids: string[] = [];
  for (const row of rows) {
    const key = searchKey(session, row.id);
    if (searches.has(key)) continue;
    if (searches.size >= 1000) searches.delete(searches.keys().next().value!);
    searches.set(key, { session_id: session, ts: now, novel: novelFor(row) });
    ids.push(row.id);
  }
  return ids;
}

/** Shared by actual in-process lane delivery and /hook/hinted. A replay cannot
 * reset the original novelty set/window; origin sessions never qualify. */
export async function recordDraftHints(
  ids: string[],
  sessionId: string | null,
  triggeringInput: string | null,
  now = Date.now(),
  offeredNovel?: ReadonlyMap<string, string[]>,
  via: DraftHintVia = "hook"
): Promise<number> {
  if (!sessionId || triggeringInput === null || envOff("BASTRA_DRAFT_HINTS")) return 0;
  sessionId = cleanDraftField(sessionId);
  const inputTokens = new Set([...tokens(triggeringInput), ...literals(triggeringInput)]);
  try {
    expireSearches(now);
    const selected = new Set(ids.filter((id) => /^d-[a-f0-9]{12}$/.test(id)).slice(0, 2));
    if (!selected.size) return 0;
    const eligible = (row: Draft) =>
      row.state === "open" &&
      selected.has(row.id) &&
      !row.evidence.some((e) => e.session_id === sessionId) &&
      !row.surfaced.some((s) => s.session_id === sessionId);
    const novelFor = (row: Draft) =>
      offeredNovel?.get(row.id)?.filter((t) => !inputTokens.has(t)) ?? draftNovelTokens(row, triggeringInput);
    const registered =
      via === "search"
        ? registerSearch(draftSearchSnapshot(now).rows.filter(eligible), sessionId, now, novelFor)
        : ((await transactDrafts(
            async (rows) => {
              const accepted = rows.filter(eligible);
              for (const row of accepted) {
                row.surfaced.push({ session_id: sessionId, ts: now, novel: novelFor(row) });
                row.surfaced = retainDraftSurfaces(row);
              }
              // A search may have reached this session first. Keep hook behavior
              // intact, but attribute each draft/session only once in the log.
              return accepted.map((row) => row.id);
            },
            now,
            true
          )) ?? []);
    const reported = via === "search" ? registered : registered.filter((id) => !searches.has(searchKey(sessionId, id)));
    // #1747: ids, coded session and delivery kind, so a later use joins to this registration.
    if (reported.length > 0)
      void writeDraftEvent({
        kind: "draft_hint_registered",
        count: reported.length,
        draft_ids: reported,
        session_id: telemetrySession(sessionId),
        via,
      });
    return registered.length;
  } catch {
    return 0;
  } // local feedback never breaks a hook
}

export interface DraftUseInput {
  sessionId: string | null;
  toolName: string | null;
  excerpt: string;
  exitCode: number | null;
  now?: number;
}

/** Strict success evidence: unknown exit codes do not qualify. Assumption, not
 * confirmed by the owner; preserves the phase-E acceptance's explicit exit 0. */
export async function recordDraftUse(input: DraftUseInput): Promise<number> {
  const sessionId = input.sessionId === null ? null : cleanDraftField(input.sessionId);
  const toolName = input.toolName === null ? null : cleanDraftField(input.toolName, 80);
  const { excerpt, exitCode } = input;
  if (!sessionId || !toolName || !excerpt || exitCode !== 0) return 0;
  const now = input.now ?? Date.now();
  expireSearches(now);
  const literalInput = new Set(literals(excerpt));
  const wordInput = new Set(tokens(excerpt));
  const match = (row: Draft, surface: Surface | undefined): boolean => {
    if (!surface || surface.used || now <= surface.ts || now - surface.ts > ACTED_ON_WINDOW_MS) return false;
    const eligible = new Set(sourceTokens(row));
    const novel = surface.novel.filter((token) => eligible.has(token));
    const literalMatches = [...new Set(novel.filter((token) => literalShape(token) && literalInput.has(token)))];
    const wordMatches = [
      ...new Set(novel.filter((token) => !literalShape(token) && /\p{L}/u.test(token) && wordInput.has(token))),
    ];
    if (!literalMatches.length && wordMatches.length < DRAFT_USE_MIN_WORD_TOKENS) return false;
    surface.used = {
      ts: now,
      tool: toolName,
      exit_code: 0,
      matched: (literalMatches.length ? literalMatches : wordMatches).slice(0, 3),
    };
    return true;
  };
  try {
    const used =
      (await transactDrafts(
        async (rows) => {
          const used: { id: string; via: DraftHintVia }[] = [];
          for (const row of rows) {
            if (row.state !== "open" || row.evidence.some((e) => e.session_id === sessionId)) continue;
            const surface = row.surfaced.find((s) => s.session_id === sessionId);
            const search = searches.size ? searches.get(searchKey(sessionId, row.id)) : undefined;
            const hookUsed = match(row, surface);
            if (hookUsed) row.last_touched = now;
            if (match(row, search)) used.push({ id: row.id, via: "search" });
            else if (hookUsed && !search) used.push({ id: row.id, via: "hook" });
          }
          return used;
        },
        now,
        true
      )) ?? [];
    // #1747: one row per delivery kind, with the draft ids and the coded session.
    for (const via of ["search", "hook"] as const) {
      const ids = used.filter((u) => u.via === via).map((u) => u.id);
      if (ids.length)
        void writeDraftEvent({
          kind: "draft_hint_used",
          count: ids.length,
          draft_ids: ids,
          session_id: telemetrySession(sessionId),
          via,
        });
    }
    return used.length;
  } catch {
    return 0;
  }
}
