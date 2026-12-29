/** Round self-report, not a proof of semantic compliance. No prompt classification. */
import { expireReceipts } from "./receipt-store.js";
import { getPrimaryLanguage } from "./settings.js";
import { recordRulebookEvent } from "./rulebook-events.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { compactContextNotice, resetContextNotices } from "./context-notice.js";
import { z } from "zod";
import {
  checkHolds,
  readCheckState,
  rulebookFingerprint,
  rulebookReceiptScope,
  sameRulebookRound,
  roundActor as actor,
  roundIdentity as identity,
  sessionRulebookProject,
  writeCheckState as put,
  type CheckState,
  type RulebookPayload,
} from "./rulebook-round-state.js";
import {
  loadSessionState,
  mutateSessionState,
  type ReadonlySessionState,
  type SessionState,
  type ActiveConvention,
  ACTIVE_CONVENTIONS_CAP,
  recordActiveConventions,
  taskIdFor,
} from "./session-state.js";
import { callerSessionStore } from "./caller-session.js";
import { hookClientEvidence, hookGateAvailable } from "./hook-surface.js";
import {
  collectRulebookCatalog,
  cachedRulebookCatalog,
  withRulebookDeadline,
  RULEBOOK_TOOL_BUDGET_MS,
  type RulebookCatalogMode,
  type KernelCandidates,
} from "./rulebook-catalog.js";
import { projectForLane } from "./scope-filter.js";
import type { ToolDeps } from "./tool-deps.js";
import { drainRulebookFailures, spoolRulebookFailure } from "./rulebook-spool.js";
import { hasCorrespondenceEvidence, isCorrespondenceTool } from "./stop-evidence.js";
import type { TranscriptTurn } from "./stop-transcript.js";
import type { ConventionSource } from "./convention-source.js";
import { hasReportedTask, isCorrespondenceRule } from "./rulebook-correspondence.js";

// #1532: the correspondence round lives in rulebook-correspondence.ts, the
// stored round state and actor lookup in rulebook-round-state.ts.
export type { RulebookPayload } from "./rulebook-round-state.js";
export {
  isCorrespondenceRule,
  roundCorrespondence,
  claimRoundRepair,
  refreshRoundValidators,
} from "./rulebook-correspondence.js";
// Pending work, actual loads and #1591's catalog-bound check survive a round
// reset; non-applicability is round-only.
const deferredActors = (s: CheckState) =>
  s.actors
    .filter((a) => a.deferredStop || a.required.length || a.loaded.length || a.checkedCatalog !== undefined)
    .map((a) => ({
      ...a,
      correspondenceEvidence: false,
      dismissed: [],
      checked: false,
      roundCheckedCatalog: undefined,
      ids: [],
      denies: 0,
      stops: 0,
      roundApplied: [],
      roundDismissed: [],
      repairs: 0,
      repairProse: false,
    }));
export async function resetRulebookContext(sessionId: string): Promise<void> {
  if (sessionId)
    await mutateSessionState(sessionId, (s) => {
      resetContextNotices(s);
      const old = readCheckState(s);
      put(s, {
        project: old.project,
        context: randomUUID(),
        round: old.round,
        // #1591: a compact/clear drops what the check answered; it no longer holds.
        actors: deferredActors(old).map((a) => ({ ...a, loaded: [], dismissed: [], checkedCatalog: undefined })),
        unchecked: old.unchecked,
        copyViolations: old.copyViolations,
        blockedDismissals: old.blockedDismissals,
        exceptions: old.exceptions,
        catalog: old.catalog,
      });
    });
}
/**
 * #1591 (owner decision B): record the new round's catalog and say whether
 * `key`'s last confirmed check still holds. An unchanged catalog keeps it; a
 * new, changed or expired rule ends it at once. An unreadable catalog keeps
 * the last fingerprint (an outage is no rule change) and asks as before.
 */
function carryCheck(next: CheckState, catalog: KernelCandidates, unavailable: boolean | undefined, key: string) {
  if (unavailable) return false;
  next.catalog = rulebookFingerprint(catalog);
  const own = next.actors.find((a) => a.key === key);
  return !!own && checkHolds(own, next);
}
/** #1591: the round's request to check, left out while the last check still holds. */
function checkAsk(count: number, held: boolean, de: boolean, example: string): { full: string; short: string } {
  if (!count || held) return { full: "", short: "" };
  return de
    ? {
        full: `Regelbuch: ${count} Regeln im Index; vor der Antwort prüfen (load_memory oder ${example}, wenn keine zutrifft).`,
        short: `Regelbuch unverändert: vor dieser Antwort prüfen; keine passende Regel: ${example}.`,
      }
    : {
        full: `Rulebook: ${count} rules in the index; check before answering (load_memory or ${example} if none applies).`,
        short: `Rulebook unchanged: check before this answer; no applicable rule: ${example}.`,
      };
}
/** `unavailable`: the catalog could not be read; the round still resets, but
 *  the last known fingerprint stays (an outage is no rule change, #1591). */
export async function beginRulebookRound(
  p: RulebookPayload,
  catalog: KernelCandidates,
  opts: { unavailable?: boolean } = {}
): Promise<string> {
  if (!p.session_id || hookClientEvidence(p) === "replay") return "";
  let unchecked = await drainRulebookFailures(p.session_id);
  let exceptions: string[] = [],
    blockedDismissals: string[] = [];
  let copyViolations = 0;
  let stillChecked = false;
  const persisted = await mutateSessionState(p.session_id, (s) => {
    const old = readCheckState(s);
    unchecked += old.unchecked;
    exceptions = old.exceptions;
    blockedDismissals = old.blockedDismissals;
    copyViolations = old.copyViolations;
    const next: CheckState = {
      project: catalog.project !== undefined ? catalog.project : old.project,
      context: old.context,
      round: old.round + 1,
      actors: deferredActors(old),
      unchecked: 0,
      copyViolations: 0,
      blockedDismissals: [],
      exceptions: [],
      catalog: old.catalog,
    };
    stillChecked = carryCheck(next, catalog, opts.unavailable, identity(p));
    put(s, next);
  });
  if (!persisted && unchecked) await spoolRulebookFailure(p.session_id, unchecked);
  const de = (await getPrimaryLanguage().catch(() => undefined)) === "de";
  const count = catalog.entries.length;
  const example = `rulebook_check(${JSON.stringify({ applicable: [], session_id: p.session_id, ...(p.agent_id ? { agent_id: p.agent_id } : {}) })})`;
  const correspondence = catalog.entries.filter(isCorrespondenceRule).map((e) => e.id);
  const taskNote = correspondence.length
    ? de
      ? `Korrespondenz: Nur wenn diese Runde tatsächlich eine Nachricht bearbeitet (gemeldete Aufgabenstufe, Kopierstruktur unter geltendem Validator oder externer Nachrichten-Toolaufruf), jede ID ausdrücklich erklären: ${correspondence.slice(0, 40).join(", ")}${correspondence.length > 40 ? ` (+${correspondence.length - 40}; vollständige IDs mit list_rules)` : ""}. Alternativ alle ungeschützten Korrespondenzregeln mit not_applicable:[{category:"correspondence",reason}] erklären. In dieser Runde geladene oder als anwendbar erklärte Regeln bleiben verbindlich. Ein rulebook_check genügt: anwendbare IDs in applicable, jede übrige ID in not_applicable:[{id,reason}] mit mindestens 10 Zeichen Begründung. applicable:[] allein genügt nicht. Laden zählt als anwendbar; erklärte Validatoren prüfen die Antwort auch ohne Task. Die Aufgabenstufe ist eine Selbstauskunft des Agenten, kein Nachweis einer Nutzerfreigabe oder Versandberechtigung.`
      : `Correspondence: only when this round actually handles a message (reported task stage, copy structure under an applied validator, or external messaging tool call), explicitly decide every ID: ${correspondence.slice(0, 40).join(", ")}${correspondence.length > 40 ? ` (+${correspondence.length - 40}; get all IDs with list_rules)` : ""}. Alternatively cover all unprotected correspondence rules with not_applicable:[{category:"correspondence",reason}]. Rules loaded/applied this round remain binding. One rulebook_check suffices: applicable IDs plus every remaining ID in not_applicable:[{id,reason}], at least 10 substantive characters. applicable:[] alone is insufficient. Loading counts as applicable; declared validators check the answer even without task. The workflow stage is an agent self-report, not evidence of user approval or sending permission.`
    : "";
  const ask = checkAsk(count, stillChecked, de, example);
  const fullProcedure = [ask.full, taskNote].filter(Boolean).join("\n");
  const reminder = ask.short;
  const correspondenceReminder = correspondence.length
    ? de
      ? " Korrespondenzpflicht nur bei tatsächlicher Nachrichtenarbeit; ungeschützte Regeln dürfen begründet abgemeldet werden, geladene/angewandte bleiben bindend; Stage erlaubt keinen Versand."
      : " Correspondence duty only for actual message work; unprotected rules may be dismissed with reasons, loaded/applied rules remain binding; stage grants no sending permission."
    : "";
  const procedure =
    fullProcedure.length > 8800
      ? fullProcedure
      : await compactContextNotice(
          p.session_id,
          `procedure:${hookClientEvidence(p)}:${identity(p)}`,
          JSON.stringify([
            fullProcedure,
            catalog.entries.map((e) => [e.id, e.revision, e.binding_hash, e.validator, e.rule_categories]),
            catalog.omitted,
          ]),
          fullProcedure,
          reminder + correspondenceReminder
        );
  return [
    procedure,
    blockedDismissals.length
      ? de
        ? `Regelbuch-Abmeldung ignoriert; diese Aufgabenregeln oder in dieser Runde geladenen/angewandten Regeln bleiben verbindlich: ${blockedDismissals.join(", ")}.`
        : `Rulebook dismissal ignored; these task rules or rules loaded/applied this round remain binding: ${blockedDismissals.join(", ")}.`
      : "",
    copyViolations
      ? de
        ? `Korrespondenz: ${copyViolations} Verstöße gegen Kopiertext-Prüfgrenzen protokolliert.`
        : `Correspondence: ${copyViolations} copy-validator violations recorded.`
      : "",
    exceptions.length
      ? de
        ? `Regelbuch-Ausnahmen (nicht anwendbar): ${exceptions.join(", ")}.`
        : `Rulebook exceptions (not applicable): ${exceptions.join(", ")}.`
      : "",
    unchecked
      ? de
        ? `Regelbuch: ${unchecked} Prüfgrenzen blieben ungeprüft (Begrenzung oder Ausfall).`
        : `Rulebook: ${unchecked} unchecked boundary observations (retry cap or outage).`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}
// #1364: an over-long exception ID is reported by recordRulebookCheck instead of failing the whole parse.
const RULE_ID_MAX = 200;
const ExceptionReason = z
  .string()
  .trim()
  .min(10)
  .max(500)
  .regex(/[\p{L}\p{N}]/u, "Explain non-applicability with substantive text.");
export const RulebookCheckArgs = z
  .object({
    applicable: z.array(z.string().min(1)).max(10000),
    not_applicable: z
      .array(
        z.union([
          z.object({ id: z.string().min(1).max(2048), reason: ExceptionReason }).strict(),
          z.object({ category: z.literal("correspondence"), reason: ExceptionReason }).strict(),
        ])
      )
      .max(10000)
      .optional(),
    task: z.enum(["translate-only", "draft-for-review", "approved-copy", "none"]).optional(),
    agent_id: z.string().min(1).max(200).optional(),
    session_id: z.string().min(1).max(200).optional(),
  })
  .strict();
/** Explicit agent self-report; stage is not evidence of consent or authorization. */
function applyReportedTask(
  s: SessionState,
  kind: NonNullable<z.infer<typeof RulebookCheckArgs>["task"]>,
  ids: readonly string[],
  catalog: KernelCandidates
): void {
  const shape = () => JSON.stringify((s.activeConventions ?? []).map((c) => [c.id, c.revision, c.validator, c.scope]));
  const now = Date.now(),
    before = shape();
  const changed = !s.activeTask || s.activeTask.kind !== kind;
  if (changed) {
    s.activeConventions = (s.activeConventions ?? []).filter((c) => c.scope !== "task");
    if (!s.activeConventions.length) delete s.activeConventions;
    s.activeTask = { id: taskIdFor(kind, now), kind, since: now, generation: s.activeTask?.generation ?? 0 };
    expireReceipts(s);
  }
  delete s.userValidatorChannel;
  if (s.activeTask) {
    delete s.activeTask.validatorChannel;
    delete s.activeTask.approvalSource;
  }
  delete s.correspondenceContext;
  if (kind !== "none")
    recordActiveConventions(
      s,
      catalog.entries
        .filter((e) => ids.includes(e.id))
        .map((e) => ({ id: e.id, revision: e.revision, scope: "task" as const, validator: e.validator })),
      now
    );
  if (shape() !== before) delete s.receipts;
}
function recordCheckReceipt(
  a: ReturnType<typeof actor>,
  reviewedCatalog: string,
  applicable: readonly string[],
  canCarry: boolean
): void {
  a.checked = true;
  a.roundCheckedCatalog = reviewedCatalog;
  if (canCarry) a.checkedCatalog = reviewedCatalog;
  a.ids = [...new Set(applicable)];
}
const receiptActorKey = (agentId?: string | null): string => (agentId ? `agent:${agentId}` : "main");
const unknownRuleReason = (unknown: string[], overlong: string[]): string =>
  (unknown.length ? `Unknown rule IDs: ${unknown.slice(0, 20).join(", ")}; read list_rules and retry them. ` : "") +
  (overlong.length
    ? `Ignored not_applicable IDs longer than ${RULE_ID_MAX} characters: ${overlong.slice(0, 5).join(", ")}. `
    : "");

function canRecordCheck(
  observed: CheckState | null,
  current: CheckState | null,
  actorKey: string,
  reviewedCatalog: string
): boolean {
  if (!sameRulebookRound(observed, current)) return false;
  if (current?.catalog !== observed?.catalog) return current?.catalog === reviewedCatalog;
  const checked = (state: CheckState | null) => state?.actors.find((a) => a.key === actorKey)?.checkedCatalog;
  return checked(current) === checked(observed) || checked(current) === reviewedCatalog;
}

type RuleRef = { id: string; revision: string | null };
/** The catalog the check answered holds this rule in exactly this revision. */
const reviewed = (catalog: KernelCandidates, ref: RuleRef): boolean =>
  catalog.entries.some((e) => e.id === ref.id && e.revision === ref.revision);

/**
 * #1753: did the actor's round move past what this check saw? Another recorded
 * check or a new action obligation always conflicts. A parallel full load does
 * only when it read a revision the reviewed catalog does not hold.
 */
function actorOverlaps(
  observed: CheckState | null,
  current: CheckState | null,
  key: string,
  catalog: KernelCandidates
): boolean {
  const refs = (state: CheckState | null) => {
    const a = state?.actors.find((entry) => entry.key === key);
    return {
      declarations: a?.declarations ?? 0,
      required: a?.required ?? [],
      loaded: [...(a?.loaded ?? []), ...(a?.roundApplied ?? [])],
    };
  };
  const before = refs(observed),
    now = refs(current);
  const added = (list: RuleRef[], prior: RuleRef[]) =>
    list.filter((r) => !prior.some((p) => p.id === r.id && p.revision === r.revision));
  return (
    now.declarations !== before.declarations ||
    added(now.required, before.required).length > 0 ||
    added(now.loaded, before.loaded).some((r) => !reviewed(catalog, r))
  );
}

/** `loads`: rules whose activation a parallel load explains (#1753). */
function taskDeclaration(state: ReadonlySessionState, loads: ReadonlySet<string> = new Set()) {
  return [
    state.activeTask,
    state.activeConventions?.filter((c) => !loads.has(c.id)).map(({ setAt: _setAt, ...convention }) => convention) ??
      [],
    state.userValidatorChannel,
    state.correspondenceContext,
    state.receipts ?? [],
    state.repairAttempts,
  ];
}

function checkOverlaps(
  observed: ReadonlySessionState,
  state: SessionState,
  key: string,
  reportsTask: boolean,
  catalog: KernelCandidates
): boolean {
  if (actorOverlaps(rulebookReceiptScope(observed), rulebookReceiptScope(state), key, catalog)) return true;
  if (!reportsTask) return false;
  const loads = new Set((state.loadedConventions ?? []).filter((c) => reviewed(catalog, c)).map((c) => c.id));
  return !isDeepStrictEqual(taskDeclaration(observed, loads), taskDeclaration(state, loads));
}

/** #1805: a current rule scoped to another project counts as declared; the
 *  receipt still answers the round's catalog, the one the gate compares. */
function withForeignRules(catalog: KernelCandidates, foreign?: KernelCandidates["entries"]): KernelCandidates {
  return foreign?.length ? { ...catalog, entries: [...catalog.entries, ...foreign] } : catalog;
}
function otherProjectPart(foreign: KernelCandidates["entries"] | undefined, applicable: readonly string[]) {
  const ids = (foreign ?? []).filter((e) => applicable.includes(e.id)).map((e) => e.id);
  return ids.length ? { other_project_ids: ids } : {};
}
/** #1805: current rules of other projects among the declared IDs missing from
 *  the round's catalog. `undefined` when that lookup was unavailable. */
async function foreignRules(
  vault: ToolDeps["vault"],
  opts: { project: string | null; active: readonly ActiveConvention[] },
  mode: RulebookCatalogMode,
  missing: readonly string[],
  deadline: number
): Promise<KernelCandidates["entries"] | undefined> {
  if (!missing.length) return [];
  const everywhere = await cachedRulebookCatalog(vault, {
    ...opts,
    allProjects: true,
    mode,
    budgetMs: Math.max(1, deadline - Date.now()),
  }).catch(() => undefined);
  return everywhere?.entries.filter((e) => missing.includes(e.id) && !e.expired_on);
}
export async function recordRulebookCheck(
  sessionId: string | null | undefined,
  input: z.infer<typeof RulebookCheckArgs>,
  roundCatalog: KernelCandidates,
  observed?: ReadonlySessionState,
  foreign?: KernelCandidates["entries"]
) {
  const catalog = withForeignRules(roundCatalog, foreign);
  if (input.not_applicable?.some((e) => !ExceptionReason.safeParse(e.reason).success))
    return { ok: false, reason: "Non-applicability requires at least 10 characters of substantive explanation." };
  if (!sessionId)
    return {
      ok: false,
      reason:
        "Session unknown; no receipt recorded. Supply the session_id from your hook, or continue within the bounded gate.",
    };
  let task = input.task;
  let taskError: string | undefined;
  if (task !== undefined && input.agent_id) taskError = "Worker task reports cannot change the main session task.";
  if (taskError) task = undefined;
  const ids = new Set(catalog.entries.filter((e) => !e.expired_on).map((e) => e.id));
  // One unknown ID no longer discards the call: the known declarations are recorded, the unknown ones named.
  const unknown = [...new Set(input.applicable.filter((id) => !ids.has(id)))];
  if (unknown.length) input = { ...input, applicable: input.applicable.filter((id) => ids.has(id)) };
  const overlong = (input.not_applicable ?? []).flatMap((e) =>
    "id" in e && e.id.length > RULE_ID_MAX ? [e.id.slice(0, RULE_ID_MAX) + "…"] : []
  );
  if (overlong.length)
    input = {
      ...input,
      not_applicable: input.not_applicable!.filter((e) => !("id" in e) || e.id.length <= RULE_ID_MAX),
    };
  const unknownPart = {
    ...(unknown.length ? { unknown_ids: unknown } : {}),
    ...(overlong.length ? { invalid_ids: overlong } : {}),
  };
  const unknownReason = unknownRuleReason(unknown, overlong);
  const reviewedCatalog = rulebookFingerprint(roundCatalog);
  let context = "",
    round = 0,
    taskGeneration = 0,
    invalidDismissal = false,
    actionException = false;
  let acceptedTask: { kind: string; generation: number } | undefined;
  const skippedProtectedIds: string[] = [];
  const key = receiptActorKey(input.agent_id);
  let superseded = false;
  const applyCheckTask = (s: SessionState): void => {
    if (
      task !== undefined &&
      task !== "none" &&
      new Set([...(s.activeConventions ?? []).map((e) => e.id), ...input.applicable]).size > ACTIVE_CONVENTIONS_CAP
    ) {
      taskError = `Task rules exceed the existing ${ACTIVE_CONVENTIONS_CAP}-convention session capacity.`;
      task = undefined;
    }
    if (task !== undefined) {
      applyReportedTask(s, task, input.applicable, catalog);
      taskGeneration = s.activeTask?.generation ?? 0;
      acceptedTask = { kind: task, generation: taskGeneration };
    }
  };
  const applyCheck = (s: SessionState, current: CheckState | null, recorded: 0 | 1) => {
    applyCheckTask(s);
    const state = current ?? readCheckState(s),
      a = actor(state, key);
    const correspondence = catalog.entries.filter(isCorrespondenceRule);
    const protectedIds = new Set(a.roundApplied.map((r) => r.id));
    const requiredIds = new Set(a.required.map((r) => r.id));
    if (input.not_applicable?.some((e) => "category" in e))
      skippedProtectedIds.push(
        ...correspondence.filter((r) => protectedIds.has(r.id) || requiredIds.has(r.id)).map((r) => r.id)
      );
    const skips = (input.not_applicable ?? []).flatMap((e) =>
      "id" in e
        ? [e]
        : correspondence
            .filter((r) => !protectedIds.has(r.id) && !requiredIds.has(r.id) && !input.applicable.includes(r.id))
            .map((r) => ({ id: r.id, reason: e.reason }))
    );
    const accepted = skips.filter((e) => {
      if (protectedIds.has(e.id) || input.applicable.includes(e.id)) {
        invalidDismissal = true;
        state.unchecked++;
        state.blockedDismissals = [...new Set([...state.blockedDismissals, e.id])];
        return false;
      }
      if (!a.required.some((r) => r.id === e.id) && !correspondence.some((r) => r.id === e.id)) {
        invalidDismissal = true;
        return false;
      }
      return true;
    });
    for (const skip of accepted) {
      state.exceptions = [...new Set([...state.exceptions, skip.id])];
      const required = a.required.find((r) => r.id === skip.id);
      if (required) {
        a.dismissed = [...a.dismissed.filter((r) => r.id !== skip.id), required].slice(-200);
        actionException = true;
        state.unchecked++;
        state.exceptions = [...new Set([...state.exceptions, skip.id])].slice(-200);
      }
      const entry = correspondence.find((r) => r.id === skip.id);
      if (entry)
        a.roundDismissed = [
          ...a.roundDismissed.filter((r) => r.id !== skip.id),
          { id: entry.id, revision: entry.revision },
        ];
      a.required = a.required.filter((r) => r.id !== skip.id);
    }
    for (const entry of correspondence.filter((e) => input.applicable.includes(e.id))) {
      const prior = a.roundApplied.find((r) => r.id === entry.id)?.validator;
      const v = entry.validator;
      const validator =
        prior && (!v || prior.channel !== v.channel || prior.unit !== v.unit || prior.limit < v.limit) ? prior : v;
      a.roundApplied = [
        ...a.roundApplied.filter((r) => r.id !== entry.id),
        { id: entry.id, revision: entry.revision, validator },
      ];
      a.roundDismissed = a.roundDismissed.filter((r) => r.id !== entry.id);
    }
    // Bind the receipt to the snapshot this call read. A hook can have already
    // observed a different catalog by the time this session mutation runs.
    recordCheckReceipt(
      a,
      reviewedCatalog,
      input.applicable,
      ![invalidDismissal, taskError, unknown.length, overlong.length, state.catalog === undefined].some(Boolean)
    );
    a.declarations += recorded;
    context = state.context;
    round = state.round;
    put(s, state);
  };
  const persisted = await mutateSessionState(sessionId, (s) => {
    const current = rulebookReceiptScope(s);
    const previous = rulebookReceiptScope(observed);
    if (observed && !canRecordCheck(previous, current, key, reviewedCatalog)) {
      superseded = true;
      return;
    }
    if (observed && checkOverlaps(observed, s, key, task !== undefined, catalog)) {
      // Test an overlapping declaration on a copy. An identical retry can
      // acknowledge the existing receipt without rewriting newer task state.
      const candidate = structuredClone(s);
      applyCheck(candidate, rulebookReceiptScope(candidate), 0);
      superseded =
        !isDeepStrictEqual(current, rulebookReceiptScope(candidate)) ||
        !isDeepStrictEqual(taskDeclaration(s), taskDeclaration(candidate));
      return;
    }
    applyCheck(s, current, 1);
  });
  if (superseded)
    return { ok: false, reason: "Rulebook state changed while this check was running. Check the current round again." };
  if (persisted && invalidDismissal) {
    await recordRulebookEvent(sessionId, {
      outcome: "not-applicable",
      exceptions: input.not_applicable,
      violation: true,
    });
    return {
      ok: false,
      ...unknownPart,
      ...(acceptedTask ? { task: acceptedTask } : {}),
      skipped_protected_ids: skippedProtectedIds,
      reason:
        unknownReason +
        "Only an outstanding action ID or current correspondence ID can be dismissed. A rule loaded/declared applicable this round cannot be weakened. Valid remaining declarations were recorded.",
    };
  }
  if (persisted && input.not_applicable?.length)
    await recordRulebookEvent(sessionId, {
      outcome: "not-applicable",
      exceptions: input.not_applicable,
      violation: actionException,
    });
  await recordRulebookEvent(sessionId, {
    outcome: persisted ? "checked" : "fail-open",
    context,
    round,
    ids: input.applicable,
  });
  if (persisted && taskError)
    return {
      ok: false,
      ...unknownPart,
      reason: `${unknownReason}${taskError} Task unchanged; valid rule declarations were recorded.`,
      context,
      round,
    };
  if (persisted && (unknown.length || overlong.length))
    return {
      ok: false,
      ...unknownPart,
      reason: `${unknownReason}Valid remaining declarations were recorded.`,
      context,
      round,
      applicable: input.applicable,
    };
  return persisted
    ? {
        ok: true,
        context,
        round,
        applicable: input.applicable,
        ...otherProjectPart(foreign, input.applicable),
        ...(skippedProtectedIds.length ? { skipped_protected_ids: skippedProtectedIds } : {}),
        ...(input.task !== undefined
          ? {
              task: { kind: input.task, generation: taskGeneration },
              conventions: catalog.entries
                .filter((e) => input.applicable.includes(e.id))
                .map((e) => ({ id: e.id, revision: e.revision, validator: e.validator })),
            }
          : {}),
        contract: "Self-report for this session/context/round. Not action-bound; no guarantee of semantic application.",
      }
    : { ok: false, reason: "State unavailable; gate remains bounded and fail-open." };
}
export async function rulebookCheckHandler(
  deps: ToolDeps,
  args: unknown,
  ctx: { sessionId?: string | null; project?: string | null; agentId?: string | null } = {}
) {
  const parsed = RulebookCheckArgs.parse(args);
  const input = { ...parsed, ...(ctx.agentId !== undefined ? { agent_id: ctx.agentId ?? undefined } : {}) };
  const sid = ctx.sessionId ?? callerSessionStore.getStore() ?? input.session_id;
  const snapshot = sid ? await loadSessionState(sid) : undefined;
  const deadline = Date.now() + RULEBOOK_TOOL_BUDGET_MS;
  const indexed = sessionRulebookProject(snapshot);
  const opts = {
    project: indexed !== undefined ? indexed : (ctx.project ?? null),
    active: snapshot?.activeConventions ?? [],
  };
  const mode: RulebookCatalogMode = input.task !== undefined ? "content" : "ids";
  let catalog = await cachedRulebookCatalog(deps.vault, { ...opts, mode, budgetMs: RULEBOOK_TOOL_BUDGET_MS });
  const missing = () => input.applicable.filter((id) => !catalog.entries.some((e) => e.id === id));
  if (missing().length) {
    // Retry the index once before rejecting an unknown ID. An unavailable
    // refresh must still return the original IDs answer, not throw a tool error.
    catalog = await withRulebookDeadline(() => collectRulebookCatalog(deps.vault, { ...opts, mode }), deadline).catch(
      () => catalog
    );
  }
  const foreign = await foreignRules(deps.vault, opts, mode, missing(), deadline);
  const result = await recordRulebookCheck(sid, input, catalog, snapshot, foreign);
  return nameUnknownCauses(result, opts.project, foreign !== undefined);
}
/** Anything left is not a current rulebook entry anywhere (or unverifiable). */
function nameUnknownCauses<R extends object>(result: R, project: string | null, verified: boolean) {
  const unknown = "unknown_ids" in result ? ((result.unknown_ids as string[] | undefined) ?? []) : [];
  if (!unknown.length) return result;
  const cause = verified ? "not-in-rulebook" : "unverified";
  return { ...result, catalog_project: project, unknown_ids: unknown.map((id) => ({ id, cause })) };
}
function carriesPublicValidator(source?: ConventionSource): source is ConventionSource {
  return Boolean(
    source &&
    !source.hiddenFromPublic &&
    (source.validator || source.rulebookMetadata?.rule_categories?.includes("correspondence"))
  );
}

/** Whether a load that ran asynchronously still counts for the session. */
export interface LoadReceipt {
  /** Same context and round, and the rule still has the revision that was read. */
  accepts(state: SessionState): boolean;
  /** #1754: another rule may have changed meanwhile. The load then still
   *  counts, but it answers no check of a catalog it never saw. */
  sameCatalog(state: SessionState): boolean;
}

/** Only actual current full loads can answer binding/required IDs or retain validator metadata. */
export async function recordRulebookLoad(
  sessionId: string,
  id: string,
  agentId?: string | null,
  source?: ConventionSource,
  receipt?: LoadReceipt
): Promise<void> {
  if (!sessionId || source?.expired) return;
  await mutateSessionState(sessionId, (s) => {
    if (receipt && !receipt.accepts(s)) return;
    const state = readCheckState(s),
      a = actor(state, agentId ? `agent:${agentId}` : "main");
    const obligated = a.required.some((r) => r.id === id);
    if (
      source &&
      !source.rulebookMetadata?.rulebook &&
      !source.validator &&
      !source.rulebookMetadata?.rule_categories?.includes("correspondence") &&
      !obligated
    )
      return;
    if (!receipt || receipt.sameCatalog(s)) {
      a.checked = true;
      a.roundCheckedCatalog = state.catalog;
      a.checkedCatalog = state.catalog;
    }
    if (!a.ids.includes(id)) a.ids.push(id);
    if (carriesPublicValidator(source)) {
      a.roundApplied = [
        ...a.roundApplied.filter((r) => r.id !== id),
        { id, revision: source.revision, validator: source.validator },
      ];
      a.roundDismissed = a.roundDismissed.filter((r) => r.id !== id);
    }
    a.loaded = [...a.loaded.filter((r) => r.id !== id), { id, revision: source?.revision ?? null }].slice(-200);
    a.required = a.required.filter((r) => r.id !== id);
    if (!agentId && source) {
      s.loadedConventions = [
        ...(s.loadedConventions ?? []).filter((r) => r.id !== id),
        {
          id,
          revision: source.revision,
          loadedAt: Date.now(),
          ...(source.validator ? { validator: source.validator } : {}),
        },
      ].slice(-200);
    }
    put(s, state);
  });
}
/** Structural action obligations are independent of the model's round self-report. */
export async function requireActionRules(
  p: RulebookPayload,
  refs: readonly { id: string; revision: string | null }[],
  deadline?: number
): Promise<void> {
  if (!p.session_id) return;
  const persisted = await mutateSessionState(
    p.session_id,
    (s) => {
      const state = readCheckState(s),
        a = actor(state, identity(p));
      for (const ref of refs) {
        const loaded =
          a.loaded.some((r) => r.id === ref.id && (ref.revision === null || r.revision === ref.revision)) ||
          (identity(p) === "main" &&
            s.loadedConventions?.some(
              (r) => r.id === ref.id && (ref.revision === null || r.revision === ref.revision)
            ));
        const dismissed = a.dismissed.some((r) => r.id === ref.id && r.revision === ref.revision);
        if (loaded || dismissed) {
          a.required = a.required.filter((r) => r.id !== ref.id);
          continue;
        }
        a.required = [...a.required.filter((r) => r.id !== ref.id), ref];
      }
      put(s, state);
    },
    { deadline }
  );
  if (!persisted) void spoolRulebookFailure(p.session_id).catch(() => {});
}
/** Context-only delivery history is never a full load and cannot outlive its round. */
export function actionRulebookScope(state: { readonly rulebookCheck?: string }): string {
  const current = readCheckState(state);
  return JSON.stringify([current.context, current.round]);
}
export type CatalogProvider = (
  active: readonly import("./session-state.js").ActiveConvention[],
  project: string | null,
  mode?: RulebookCatalogMode
) => Promise<KernelCandidates>;
const catalogRetry = new Map<string, number>();
/**
 * `round`: the prompt starts a round from the working directory. Every later
 * boundary of that round (gate, Stop) reads the round's project, the same one
 * rulebook_check answers from. A `cd` mid-round would otherwise compare the
 * check against another project's catalog and deny after a valid check (#1805).
 */
export async function catalogFor(p: RulebookPayload, kernel: CatalogProvider, from: "round" | "cwd" = "round") {
  const key = JSON.stringify([p.session_id ?? "", p.cwd ?? ""]);
  if ((catalogRetry.get(key) ?? 0) > Date.now()) throw new Error("rulebook_catalog_backoff");
  try {
    return await withRulebookDeadline(async () => {
      const state = p.session_id ? await loadSessionState(p.session_id) : undefined;
      const indexed = from === "round" ? sessionRulebookProject(state) : undefined;
      const project = indexed !== undefined ? indexed : projectForLane(p.cwd || process.cwd());
      return kernel(state?.activeConventions ?? [], project, "ids");
    });
  } catch (error) {
    if (catalogRetry.size >= 512) catalogRetry.delete(catalogRetry.keys().next().value!);
    catalogRetry.set(key, Date.now() + 5000);
    throw error;
  }
}
/** #1591: a rule changed mid-round ends the check at the next boundary. An
 *  action's own obligation list is no catalog and leaves the fingerprint alone. */
function observeCatalog(state: CheckState, catalog: KernelCandidates, requiredOnly: boolean | undefined): void {
  if (!requiredOnly) state.catalog = rulebookFingerprint(catalog);
}
/** Undefined means C did not apply; {} permits the legacy lanes to run.
 * Legacy denials retain their own once-per-claim/session contract. */
export type RulebookDenialReceipt = (delivered: boolean) => Promise<void>;
export async function rulebookBoundary(
  p: RulebookPayload,
  catalog: KernelCandidates,
  boundary: "action" | "stop",
  options: {
    requiredOnly?: boolean;
    deadline?: number;
    stopTurns?: readonly TranscriptTurn[];
    onRequired?: (ids: readonly string[], scope: string) => void;
    onDenial?: (settle: RulebookDenialReceipt) => void | Promise<void>;
  } = {}
): Promise<string | undefined> {
  if (!hookGateAvailable(p)) return undefined;
  if (!catalog.entries.some((e) => boundary === "action" || e.rulebook === "on-demand" || isCorrespondenceRule(e)))
    return undefined;
  if (boundary === "stop" && !["claude-code", "codex"].includes(hookClientEvidence(p))) return undefined;
  if (!p.session_id) {
    await spoolRulebookFailure(null);
    return "{}";
  }
  let deny = false,
    unchecked = false,
    context = "",
    round = 0,
    requiredIds: string[] = [];
  const persisted = await mutateSessionState(
    p.session_id,
    (s) => {
      const state = readCheckState(s),
        a = actor(state, identity(p));
      context = state.context;
      round = state.round;
      observeCatalog(state, catalog, options.requiredOnly);
      // The catch-all native PreToolUse payload proves a real requested operation,
      // including subtools whose execution is opaque in a custom-exec transcript.
      if (
        boundary === "action" &&
        typeof p.tool_name === "string" &&
        isCorrespondenceTool(
          p.tool_name,
          p.tool_input && typeof p.tool_input === "object" && !Array.isArray(p.tool_input)
            ? (p.tool_input as Record<string, unknown>)
            : undefined
        )
      )
        a.correspondenceEvidence = true;
      const correspondence =
        boundary === "stop" &&
        (a.correspondenceEvidence ||
          hasCorrespondenceEvidence(
            options.stopTurns ?? [],
            !p.agent_id && hasReportedTask(s),
            a.roundApplied.some((r) => !!r.validator)
          ));
      // #1372: an action obligation answers only for the action that named it (requiredOnly
      // carries exactly that action's rules); another tool's boundary never sees it.
      requiredIds =
        boundary === "action"
          ? options.requiredOnly
            ? a.required.filter((r) => catalog.entries.some((e) => e.id === r.id)).map((r) => r.id)
            : []
          : (correspondence ? catalog.entries : [])
              .filter(isCorrespondenceRule)
              .filter((e) => !a.roundApplied.some((r) => r.id === e.id) && !a.roundDismissed.some((r) => r.id === e.id))
              .map((e) => e.id);
      if ((!options.requiredOnly && !checkHolds(a, state)) || requiredIds.length) {
        const field = boundary === "action" ? "denies" : "stops",
          cap = boundary === "action" ? 2 : 1;
        if (a[field] < cap && !(boundary === "stop" && p.stop_hook_active === true)) {
          a[field]++;
          deny = true;
          if (boundary === "stop") a.deferredStop = true;
        } else {
          state.unchecked++;
          unchecked = true;
          // The bounded gate let the action pass; its obligation ends with it.
          if (boundary === "action" && options.requiredOnly)
            a.required = a.required.filter((r) => !requiredIds.includes(r.id));
        }
      }
      put(s, state);
    },
    { deadline: options.deadline }
  );
  // Delivery may continue after the denial budget ends. Report the same
  // actor/revision-specific obligations before the passed action clears them.
  if (persisted && boundary === "action" && options.requiredOnly)
    options.onRequired?.(requiredIds, JSON.stringify([context, round]));
  if (persisted && deny && boundary === "action" && options.onDenial) {
    let settled = false;
    await options.onDenial(async (delivered) => {
      if (settled) return;
      settled = true;
      if (delivered) return;
      // Rollback is bookkeeping, never part of the response's latency budget.
      void mutateSessionState(p.session_id!, (s) => {
        const current = readCheckState(s);
        if (current.context !== context || current.round !== round) return;
        const a = current.actors.find((a) => a.key === identity(p));
        if (a) a.denies = Math.max(0, a.denies - 1);
        put(s, current);
      })
        .then((ok) => {
          if (!ok) void recordRulebookEvent(p.session_id!, { boundary, outcome: "rollback-failed" });
        })
        .catch(() => {
          void recordRulebookEvent(p.session_id!, { boundary, outcome: "rollback-failed" });
        });
    });
  }
  if (!persisted) {
    await spoolRulebookFailure(p.session_id);
    await recordRulebookEvent(p.session_id, { boundary, outcome: "fail-open" });
    return "{}";
  }
  if (deny || unchecked)
    await recordRulebookEvent(p.session_id, {
      boundary,
      outcome: deny ? "deny" : "unchecked",
      agent_known: identity(p) !== "unattributed",
    });
  if (!deny) return "{}";
  const de = (await getPrimaryLanguage().catch(() => undefined)) === "de";
  const attribution =
    identity(p) === "unattributed"
      ? de
        ? " Zuordnung fehlt; eigener Rundenbeleg nötig, maximal zwei Ablehnungen."
        : " Agent attribution missing; a main-thread receipt cannot be inherited. At most two denials."
      : "";
  const example = `rulebook_check(${JSON.stringify({ applicable: [], session_id: p.session_id, ...(p.agent_id ? { agent_id: p.agent_id } : {}) })})`;
  const loadExample = JSON.stringify({
    id: requiredIds[0] ?? "rule-id",
    session_id: p.session_id,
    ...(p.agent_id ? { agent_id: p.agent_id } : {}),
  });
  const reason =
    boundary === "stop" && requiredIds.length
      ? `Correspondence declarations missing for this round: ${requiredIds.slice(0, 40).join(", ")}${requiredIds.length > 40 ? ` (+${requiredIds.length - 40}; list_rules contains all IDs)` : ""}. In one rulebook_check, use not_applicable:[{category:"correspondence",reason}] for all unprotected correspondence IDs, or explicitly list every applicable ID and every remaining ID in not_applicable:[{id,reason}] (at least 10 substantive characters). Loading a rule declares it applicable. applicable:[] alone cannot discharge these IDs. Do not infer approval or permission to send.`
      : requiredIds.length
        ? `MUST-LOAD — concrete action rules: ${requiredIds.slice(0, 20).join(", ")}${requiredIds.length > 20 ? ` (+${requiredIds.length - 20}; read the complete category catalog with list_rules)` : ""}. Load each with load_memory(${loadExample}) (replace id for each requirement). applicable:[] cannot discharge these IDs. An explicit rulebook_check({not_applicable:[{id,reason}],applicable:[]}) for each exact ID records a visible exception.`
        : (de
            ? `Prüfe den Regelbuch-Index gegen diese Runde. Lade passende Regeln und überarbeite die Antwort, oder rufe ${example} auf, wenn keine zutrifft.`
            : `Check the rulebook index against this round. Load applicable rules and revise the answer, or call ${example} if none applies.`) +
          attribution;
  // Claude Stop feedback continues the same turn without an error notification.
  // Keep Codex's runtime-certified block contract unchanged.
  return boundary === "stop"
    ? JSON.stringify(
        hookClientEvidence(p) === "codex"
          ? { decision: "block", reason }
          : {
              hookSpecificOutput: { hookEventName: "Stop", additionalContext: reason },
            }
      )
    : JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason,
        },
      });
}

/** Consume deferred ordinary Stop work only when it can actually run. */
export async function takeDeferredRulebookStop(p: RulebookPayload): Promise<boolean> {
  if (!p.session_id) return false;
  const snapshot = await loadSessionState(p.session_id);
  if (!snapshot.rulebookCheck || !readCheckState(snapshot).actors.some((a) => a.key === identity(p) && a.deferredStop))
    return false;
  let pending = false;
  const persisted = await mutateSessionState(p.session_id, (s) => {
    if (!s.rulebookCheck) return;
    const state = readCheckState(s),
      a = actor(state, identity(p));
    pending = a.deferredStop;
    a.deferredStop = false;
    put(s, state);
  });
  return persisted && pending;
}
