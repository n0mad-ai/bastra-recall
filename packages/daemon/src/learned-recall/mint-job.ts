import { bastraDataDir } from "../platform-paths.js";
/**
 * #353: Teacher 1 — the free in-band mint — on its own trigger.
 *
 * `bastra bridges mint` reads acted-on reaches from the telemetry log and
 * mints bridges; no model, no reranker, always runnable. It was CLI-only and
 * never invoked anywhere, so the pool froze while reaches piled up (zzalli
 * counted 111 unread reaches against a pool of 2). This module is the shared
 * core for both triggers: the CLI subcommand and the daemon's own schedule.
 *
 * Every run — minted or not — records itself twice (#353 observability):
 * a `bridges_mint` telemetry event, and <bridgesRoot>/last-mint.json with
 * host + trigger, so a frozen pool is visible without counting files.
 */
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import type { Vault } from "@bastra-recall/core";
import { distinctiveTerms, isExpiredUnconfirmed, MIN_BRIDGE_EVIDENCE } from "./bridges.js";
import {
  readEventLog,
  reconstructReaches,
  bridgeTeachingEvents,
  teachesBridges,
  type TelemetryEvent,
  harvestBridges,
  writeBridges,
  pruneUnconfirmedBridges,
  archiveMachineBridges,
} from "./harvest.js";
import { demoteIdleBridges } from "./demotion.js";
import { envFirst, envOff, testRunLogDir } from "../env.js";

/** `cli-harvest` (#705): Teacher 2, `bastra bridges harvest`. It records only
 *  the telemetry event — last-mint.json stays the in-band mint's marker, so
 *  `bastra bridges status` keeps saying when the free mint last ran. */
export type MintTrigger = "cli" | "daemon-boot" | "daemon-interval" | "cli-harvest";

export interface MintOutcome {
  minted: number;
  reaches: number;
  written: number;
  /** #672: unconfirmed bridges dropped this pass because their TTL ran out.
   *  Optional on read — last-mint.json files from before #672 lack it. */
  pruned: number;
  /** Bridges moved to archive/ this pass: #704 machine-vocabulary triggers
   *  and #129 demoted bridges that stayed without outcome.
   *  Optional on read — records from before #704 lack it. */
  archived?: number;
  /** #129: bridges demoted / restored this pass. Optional on read. */
  demoted?: number;
  restored?: number;
}

export interface LastMintRecord extends MintOutcome {
  ts: string;
  host: string;
  trigger: MintTrigger;
}

export const LAST_MINT_FILE = "last-mint.json";

export const MINT_INTERVAL_MS = 24 * 60 * 60_000;
const MINT_START_GRACE_MS = 5 * 60_000;

/** Waiting from the last run keeps daily learning available across idle
 * daemon shutdowns. An overdue job still stays outside the startup window. */
export function nextMintDelay(last: LastMintRecord | null, now = Date.now()): number {
  const lastAt = Date.parse(last?.ts ?? "");
  if (!Number.isFinite(lastAt)) return MINT_START_GRACE_MS;
  return Math.max(MINT_START_GRACE_MS, Math.min(MINT_INTERVAL_MS, lastAt + MINT_INTERVAL_MS - now));
}

/** A memory's distinctive vocabulary — the near terms mintBridge tests against. */
export function memoryTermsGetter(vault: Vault): (id: string) => string[] {
  return (id: string): string[] => {
    const m = vault.get(id);
    if (!m) return [];
    return distinctiveTerms([m.fm.title, m.fm.summary, ...m.fm.recall_when, ...m.fm.tags, m.body].join(" "));
  };
}

/** #1683: keep only the fields the daily mint joins or uses for demotion. */
function selectMintEvent(event: TelemetryEvent): TelemetryEvent | null {
  const { kind, ts } = event;
  if (kind === "recall" || kind === "hook_recall") {
    if (typeof event.query !== "string" || (!event.bridge_expansion && !teachesBridges(event))) return null;
    const dims = event.dimensions as Record<string, unknown> | null | undefined;
    return {
      kind,
      ts,
      query: event.query,
      recall_id: event.recall_id,
      bridge_expansion: event.bridge_expansion,
      origin: event.origin,
      query_origin: event.query_origin,
      // #1752: queryOrigin still reads a legacy row's origin from dimensions.
      dimensions: {
        experiment_session: dims?.experiment_session,
        hook_source: dims?.hook_source,
        origin: dims?.origin,
      },
      tool_name: event.tool_name,
    };
  }
  if (kind === "recall_episode" && event.acted_on === true)
    return {
      kind,
      ts,
      acted_on: true,
      recall_id: event.recall_id,
      memory_id: event.memory_id,
      dimensions: event.dimensions,
    };
  if (kind === "load_memory" && event.found !== false && (event.follows_recall || event.from_hook_recall))
    return { kind, ts, follows_recall: event.follows_recall, from_hook_recall: event.from_hook_recall };
  return null;
}

/**
 * One in-band mint run: telemetry log → reaches → bridges on disk. Never
 * touches the reranker. Idempotent: bridge ids are deterministic, re-runs
 * overwrite the same files with a full evidence recount.
 */
export async function runInBandMint(opts: {
  vault: Vault;
  bridgesRoot: string;
  trigger: MintTrigger;
  /** Optional day window for the log read (CLI arg); null = full log. */
  days?: number | null;
  /** Test override for the telemetry log dir. */
  logDir?: string;
  /** Test override for the clock the TTL is measured against. */
  now?: Date;
}): Promise<MintOutcome> {
  const events = await readEventLog(
    opts.logDir,
    opts.days ?? null,
    opts.trigger === "daemon-interval" ? { select: selectMintEvent } : undefined
  );
  // #704: only owner prompts and explicit MCP recalls teach bridges.
  const reaches = reconstructReaches(bridgeTeachingEvents(events));
  const now = opts.now ?? new Date();
  let outcome: MintOutcome = { minted: 0, reaches: reaches.length, written: 0, pruned: 0 };
  if (reaches.length > 0) {
    const result = harvestBridges(reaches, memoryTermsGetter(opts.vault));
    // #672: a bridge is written on its first reach (MIN_BRIDGE_EVIDENCE = 1).
    // A single-reach candidate whose reach is already older than the TTL is
    // born expired — it would only be pruned again below, so it is not written.
    // `minted` keeps counting every candidate; the gap to `written` is exactly
    // those aged-out anecdotes.
    const keep = result.bridges.filter((b) => b.evidence >= MIN_BRIDGE_EVIDENCE && !isExpiredUnconfirmed(b, now));
    const written = await writeBridges(opts.bridgesRoot, keep, now);
    outcome = { minted: result.minted, reaches: result.reaches, written, pruned: 0 };
  }
  // #672: every pass also drops the unconfirmed bridges whose window closed.
  outcome.pruned = await pruneUnconfirmedBridges(opts.bridgesRoot, now);
  // #704: bridges minted from harness text before the origin gate leave the
  // pool. Idempotent — the mint cannot produce such a bridge any more, so
  // after the first pass this finds nothing.
  outcome.archived = await archiveMachineBridges(opts.bridgesRoot, now);
  // #129: a bridge whose fires never lead to a load or an acted-on episode
  // is demoted, and archived after one more window without an outcome.
  const demotion = await demoteIdleBridges(opts.bridgesRoot, events, now);
  outcome.demoted = demotion.demoted;
  outcome.restored = demotion.restored;
  outcome.archived += demotion.archived;
  const record: LastMintRecord = {
    ts: new Date().toISOString(),
    host: hostname(),
    trigger: opts.trigger,
    ...outcome,
  };
  await recordLastMint(opts.bridgesRoot, record);
  await writeMintTelemetry(record);
  return outcome;
}

/**
 * #705: record one far-harvest run (`bastra bridges harvest`) as a
 * `bridges_mint` event with trigger `cli-harvest`. Before, only the in-band
 * mint recorded itself, so a pool filled by the harvest read "written 0" in
 * `bastra doctor`. `reaches` is the number of far cases the reranker judged.
 */
export async function recordHarvestRun(run: { minted: number; reaches: number; written: number }): Promise<void> {
  await writeMintTelemetry({
    ts: new Date().toISOString(),
    host: hostname(),
    trigger: "cli-harvest",
    pruned: 0,
    ...run,
  });
}

/** Read the per-box last-mint marker; null when no mint ever ran here. */
export async function readLastMint(bridgesRoot: string): Promise<LastMintRecord | null> {
  try {
    const raw = await readFile(join(bridgesRoot, LAST_MINT_FILE), "utf8");
    const parsed = JSON.parse(raw) as LastMintRecord;
    return typeof parsed === "object" && parsed !== null && typeof parsed.ts === "string" ? parsed : null;
  } catch {
    return null;
  }
}

async function recordLastMint(bridgesRoot: string, record: LastMintRecord): Promise<void> {
  try {
    await mkdir(bridgesRoot, { recursive: true });
    await writeFile(join(bridgesRoot, LAST_MINT_FILE), JSON.stringify(record, null, 2) + "\n", "utf8");
  } catch {
    // Observability must never break the mint itself.
  }
}

/** Same event-log discipline as the hook clients: append-only, never throws. */
async function writeMintTelemetry(record: LastMintRecord): Promise<void> {
  if (envOff("BASTRA_TELEMETRY", "NEXUS_TELEMETRY")) return;
  try {
    const logDir = envFirst("BASTRA_LOG_PATH", "NEXUS_LOG_PATH") ?? testRunLogDir() ?? join(bastraDataDir(), "logs");
    await mkdir(logDir, { recursive: true });
    const event = {
      kind: "bridges_mint",
      ts: record.ts,
      // #363: no Claude session touches this path (CLI subcommand or
      // daily daemon trigger) — null is the honest value, matching
      // ollama_lifecycle, not a boot-id lie.
      session_id: null,
      host: record.host,
      trigger: record.trigger,
      minted: record.minted,
      reaches: record.reaches,
      written: record.written,
      pruned: record.pruned,
      archived: record.archived ?? 0,
      demoted: record.demoted ?? 0,
      restored: record.restored ?? 0,
    };
    await appendFile(join(logDir, `events-${record.ts.slice(0, 10)}.jsonl`), JSON.stringify(event) + "\n", "utf8");
  } catch {
    // Telemetry must never break the mint.
  }
}
