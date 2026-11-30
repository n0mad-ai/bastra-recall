/**
 * `bastra bridges` — the shared learned-recall layer (#120).
 *
 * The pool lives in `bridgesPath()` (~/.bastra/bridges since #648) under
 * bridges/<lang>/*.json. `bastra bridges enable` flips the sharedRecall toggle so
 * the daemon loads that pool and uses it to widen recall queries. Sharing goes
 * through PRs only.
 *
 * A bridge is a language-tagged vocabulary-expansion rule {lang, trigger_terms,
 * expansion_terms} — no memory id or vault content (see learned-recall/bridges.ts).
 *
 * Local-first: toggle off ⇒ the daemon never builds the pool; nothing leaves the
 * machine. Contribution is opt-in and PR-only — there is no auto-egress.
 * (Local mints — CLI or the daemon's own #353 schedule — write new local bridge
 * files into `bridgesPath()`; they only ever leave via the PR flow.)
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { SearchIndex, Vault } from "@bastra-recall/core";
import {
  getSharedRecallEnabled,
  setSharedRecallEnabled,
  getSharedRecallLanguage,
  setSharedRecallLanguage,
  getSharedRecallLive,
  setSharedRecallLive,
  clearSharedRecallLanguage,
  resolveGenerationModel,
} from "../settings.js";
import { envFirst } from "../env.js";
import {
  BridgePool,
  distinctiveTerms,
  isConfirmedBridge,
  MIN_BRIDGE_EVIDENCE,
  scrubBridge,
  type Bridge,
} from "../learned-recall/bridges.js";
import {
  readEventLog,
  writeBridges,
  extractCandidatePools,
  harvestFarBridges,
  bridgeTeachingEvents,
  listLocalBridgeFiles,
} from "../learned-recall/harvest.js";
import { runInBandMint, readLastMint, recordHarvestRun, memoryTermsGetter } from "../learned-recall/mint-job.js";
import { contributionVerdict, verifyBridges, STRATA, SERVING_K, type VerifyReport } from "../learned-recall/verify.js";
import { ollamaChat, listOllamaModels, resolveRerankModel } from "../learned-recall/reranker.js";
import { isSupportedLanguage, SUPPORTED_LANGUAGES } from "../learned-recall/language.js";
import { recordRerankVerdicts, type RerankVerdict } from "../training-signal.js"; // #1128-capture
import { bridgesPath, legacyPoolRoot, migrateBridgesPool } from "../learned-recall/pool-path.js";
import { usageWordsIn } from "./usage-words.js";
import { bridgesWordsIn } from "./bridges-words.js";
import { taskCliLanguage } from "./task-cli-words.js";

/** Where `bastra bridges contribute` points the reviewed PR. */
const BRIDGES_CONTRIBUTION_REPO = "https://github.com/n0mad-ai/bastra-commons";

/** Pseudonymous, stable verifier key: a short hash of the git email. The real
 *  name only appears in the PR; the hash just makes the signature deterministic. */
function verifierId(): string {
  const r = spawnSync("git", ["config", "user.email"], { stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 });
  const email = r.status === 0 ? String(r.stdout).trim() : "";
  const seed = email || `${homedir()}`;
  return createHash("sha256").update(seed).digest("hex").slice(0, 12);
}

/** #129: how deep the held-out check reads the ranking. Beyond it a gold
 *  counts as not found (reciprocal rank 0). */
const VERIFY_RANK_DEPTH = 50;

/** #129: the pool-level slices of the held-out check, one line each. */
export function formatVerifyReport(r: VerifyReport): string {
  const lines = [
    `held-out check (#129): ${r.cases} labelled case(s) from the candidate-pool log, ${r.folds} folds, near = top ${SERVING_K}`,
  ];
  for (const s of STRATA) {
    const slice = r.pool[s];
    const lift = slice.fired > 0 ? (slice.liftSum / slice.fired).toFixed(3) : "—";
    lines.push(
      `  ${s}: ${slice.cases} case(s), bridges fired on ${slice.fired}, mean Δ reciprocal rank ${lift}, near regressions ${slice.regressions}`
    );
  }
  return lines.join("\n") + "\n";
}

/** #129: write each eligible bridge, scrubbed and signed with the pseudonymous
 *  verifier id, to <bridgesPath>/contribute/<lang>/<id>.json — the files a PR
 *  would add to the contribution repo. Returns what was staged. */
function stageContribution(bridges: Bridge[]): Bridge[] {
  const verifier = verifierId();
  const date = new Date().toISOString().slice(0, 10);
  const staged: Bridge[] = [];
  for (const b of bridges) {
    const scrubbed = scrubBridge(b);
    if (!scrubbed) continue;
    const { first_seen: _local, demoted_at: _never, ...shared } = scrubbed;
    const out: Bridge = { ...shared, verifier, date };
    const dir = join(bridgesPath(), "contribute", out.lang);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${out.id}.json`), JSON.stringify(out, null, 2) + "\n", "utf8");
    staged.push(out);
  }
  return staged;
}

export async function cmdBridges(opts: { sub: string | null; positional?: string[] }): Promise<number> {
  const sub = opts.sub ?? "status";
  const language = await taskCliLanguage().catch(() => "en");
  const w = bridgesWordsIn(language);
  // #648: a CLI mint before the first daemon start after the upgrade must not
  // start a fresh pool next to the old one.
  try {
    migrateBridgesPool();
  } catch (err) {
    process.stderr.write(w.migrateFailed(legacyPoolRoot(), bridgesPath(), (err as Error).message));
  }
  switch (sub) {
    case "enable": {
      await setSharedRecallEnabled(true);
      const hasPool = existsSync(join(bridgesPath(), "bridges"));
      process.stdout.write(w.enabled);
      if (!hasPool) process.stdout.write(w.noPool);
      return 0;
    }
    case "disable": {
      await setSharedRecallEnabled(false);
      process.stdout.write(w.disabled);
      return 0;
    }
    case "language": {
      const lang = opts.positional?.[2] ?? null;
      if (!lang) {
        process.stdout.write(w.languageOverride(await getSharedRecallLanguage()));
        return 0;
      }
      if (lang === "auto") {
        await clearSharedRecallLanguage();
        process.stdout.write(w.languageCleared);
        return 0;
      }
      // Validate against the SAME set the daemon enforces at boot (SUPPORTED_LANGUAGES),
      // so the CLI never confirms an override the daemon would silently discard.
      if (!isSupportedLanguage(lang.toLowerCase())) {
        process.stderr.write(w.languageUnsupported(lang, SUPPORTED_LANGUAGES.join(", ")));
        return 2;
      }
      await setSharedRecallLanguage(lang);
      process.stdout.write(w.languageSet(lang.toLowerCase()));
      return 0;
    }
    case "live": {
      // Owner decision 2026-09-29: bridges widen the query only when switched
      // on here; by default they run in shadow (logged, ranking unchanged).
      const arg = opts.positional?.[2];
      if (arg !== "on" && arg !== "off") {
        process.stdout.write(w.liveState(await getSharedRecallLive()) + usageWordsIn(language).bridgesLive);
        return arg === undefined ? 0 : 2;
      }
      await setSharedRecallLive(arg === "on");
      process.stdout.write(w.liveSwitched(arg === "on"));
      return 0;
    }
    case "mint": {
      // Offline harvest: reconstruct (far query → acted-on memory) reaches from the
      // telemetry log and mint bridges from them. Optional [days] limits the window.
      // Shared core with the daemon's own schedule (#353) — both record last-mint.json
      // and a bridges_mint telemetry event (`harvest` below records the event too, #705).
      const daysArg = opts.positional?.[2];
      const days = daysArg ? parseInt(daysArg, 10) : null;
      const vaultPath = envFirst("BASTRA_VAULT_PATH", "NEXUS_VAULT_PATH");
      if (!vaultPath) {
        process.stderr.write(w.noVaultMint);
        return 1;
      }
      const vault = new Vault(vaultPath);
      await vault.init();
      const outcome = await runInBandMint({
        vault,
        bridgesRoot: bridgesPath(),
        trigger: "cli",
        days: days != null && Number.isFinite(days) ? days : null,
      });
      if (outcome.reaches === 0) {
        process.stdout.write(w.nothingToMint);
        return 0;
      }
      process.stdout.write(
        w.minted(
          { ...outcome, demoted: outcome.demoted ?? 0, archived: outcome.archived ?? 0 },
          join(bridgesPath(), "bridges")
        )
      );
      return 0;
    }
    case "harvest": {
      // Teacher 2: deep harvest over the #121 far slice using the local reranker.
      const daysArg = opts.positional?.[2];
      const days = daysArg ? parseInt(daysArg, 10) : null;
      const events = await readEventLog(undefined, days != null && Number.isFinite(days) ? days : null);
      // #704: the far harvest learns from the same origins as the in-band mint.
      const pools = extractCandidatePools(bridgeTeachingEvents(events));
      if (pools.length === 0) {
        process.stdout.write(w.noPools);
        return 0;
      }
      const vaultPath = envFirst("BASTRA_VAULT_PATH", "NEXUS_VAULT_PATH");
      if (!vaultPath) {
        process.stderr.write(w.noVaultHarvest);
        return 1;
      }
      const vault = new Vault(vaultPath);
      await vault.init();
      const getMemoryInfo = (id: string): { text: string; terms: string[] } | null => {
        const m = vault.get(id);
        if (!m) return null;
        return {
          text: `${m.fm.title} — ${m.fm.summary}`,
          terms: distinctiveTerms([m.fm.title, m.fm.summary, ...m.fm.recall_when, ...m.fm.tags, m.body].join(" ")),
        };
      };
      // Probe what Ollama actually has before firing 50 chat calls: on a machine that
      // never pulled the default model, /api/chat 404s and the run dies at case 1/50
      // with a cryptic error. Resolve to an installed model (or a clear "pull it" hint).
      // #365/6: Der GEWÜNSCHTE Judge kommt aus derselben Auflösung wie im Daemon
      // (settings.ts: BASTRA_EXPAND_MODEL > BASTRA_RERANK_MODEL > generation.model
      // > GENERATION_MODEL_DEFAULT). Vorher las die CLI nur BASTRA_RERANK_MODEL und
      // fiel sonst auf DEFAULT_RERANK_MODEL zurück — ein per `bastra models set`
      // persistiertes Model wurde ignoriert. Der Settings-Key deckt per Definition
      // beide Lanes ab (doc2query UND reranking), und harvest ruft über
      // harvestFarBridges → rerank() exakt diese Lane. Auf einer 24-GB-Box, die
      // gemma4:12b persistiert hat, judgte harvest still auf gemma3:4b — und
      // verlangte im Fehlerfall sogar den Pull eines bewusst abgewählten Models.
      //
      // Bewusster Präzedenz-Wechsel, KEIN reines Superset: sind BEIDE Env-Vars
      // gesetzt, gewinnt hier ab jetzt BASTRA_EXPAND_MODEL über
      // BASTRA_RERANK_MODEL (settings.ts:381) — genau wie im Daemon. Allein
      // gesetzt pinnt BASTRA_RERANK_MODEL den Judge unverändert; nur die
      // Kollision der beiden kippt, und sie kippt zugunsten der Daemon-Parität.
      const preferred = await resolveGenerationModel();
      const ollamaURL = process.env.BASTRA_OLLAMA_URL ?? "http://localhost:11434";
      let installed: string[];
      try {
        installed = await listOllamaModels();
      } catch (err) {
        // #353: "Ollama is up" and "the harvest can reach it" are two different
        // facts when the address is a configured remote — name the gap.
        process.stderr.write(w.ollamaDown(ollamaURL, (err as Error).message, Boolean(process.env.BASTRA_OLLAMA_URL)));
        return 1;
      }
      const choice = resolveRerankModel(installed, preferred);
      if (!choice.model) {
        process.stderr.write(w.modelMissing(preferred));
        return 1;
      }
      if (choice.fellBack) {
        process.stderr.write(w.fellBack(preferred, choice.model));
      }
      const model = choice.model;
      process.stdout.write(w.harvesting(model, pools.length));
      // 8192 statt des 4096-Defaults (#366): der Rerank-Prompt ist der größte
      // im Repo. Der geloggte candidate_pool ist `Math.max(k*4, 20)` groß
      // (core/src/search.ts:310), k geht bis 20 (recall-handler.ts:33) → bis zu
      // 80 Kandidaten, und harvest.ts cappt nicht. buildRerankPrompt schneidet
      // jeden auf 200 Zeichen (reranker.ts:144) ⇒ bis ~16k Zeichen ≈ 4–5,4k
      // Tokens. In 4096 schneidet Ollama vorn ab — also Query und Top-
      // Kandidaten — und `parseRerankAnswer(answer, 80)` mintet die Bridge
      // stillschweigend aus der beschnittenen Liste.
      const verdicts: RerankVerdict[] = []; // #1128-capture
      const result = await harvestFarBridges(pools, getMemoryInfo, ollamaChat({ model, numCtx: 8192 }), {
        onProgress: (done, total) => process.stderr.write(w.judging(done, total)),
        onVerdict: (verdict) => verdicts.push(verdict), // #1128-capture
      });
      await recordRerankVerdicts(verdicts, model); // #1128-capture
      // Same evidence gate as the in-band mint (#672: a first judged reach is
      // written unconfirmed; the next mint pass expires it unless confirmed).
      const written = await writeBridges(
        bridgesPath(),
        result.bridges.filter((b) => b.evidence >= MIN_BRIDGE_EVIDENCE)
      );
      // #705: the doctor's bridge note reads bridges_mint events; without one a
      // pool the harvest filled reported "written 0".
      await recordHarvestRun({ minted: result.minted, reaches: result.judged, written });
      process.stdout.write(w.harvested(result.judged, result.minted, written, join(bridgesPath(), "bridges")));
      return 0;
    }
    case "verify":
    case "contribute": {
      // #129: a bridge may leave this machine only after the held-out check in
      // learned-recall/verify.ts: k-fold over the #121 candidate-pool log, lift
      // ≥ 0 in every slice it fires on, no near regression, not below the
      // foreign-expansion null, confirmed on independent occasions, not demoted.
      // `verify` prints the verdicts; `contribute` also stages the eligible
      // bridges (scrubbed) for a reviewed PR. Nothing is pushed from here — the
      // PR is opened by a person who has read what it carries.
      const daysArg = opts.positional?.[2];
      const days = daysArg ? parseInt(daysArg, 10) : null;
      const vaultPath = envFirst("BASTRA_VAULT_PATH", "NEXUS_VAULT_PATH");
      if (!vaultPath) {
        process.stderr.write(w.noVaultVerify);
        return 1;
      }
      const local = (await listLocalBridgeFiles(bridgesPath()))
        .map((f) => f.bridge)
        .filter(
          (b): b is Bridge =>
            typeof b.id === "string" &&
            typeof b.lang === "string" &&
            Array.isArray(b.trigger_terms) &&
            Array.isArray(b.expansion_terms) &&
            typeof b.evidence === "number"
        );
      // Only a confirmed, undemoted bridge can pass; the rest is not measured.
      const only = new Set(
        local.filter((b) => isConfirmedBridge(b) && typeof b.demoted_at !== "string").map((b) => b.id)
      );
      const events = bridgeTeachingEvents(
        await readEventLog(undefined, days != null && Number.isFinite(days) ? days : null)
      );
      const vault = new Vault(vaultPath);
      await vault.init();
      const search = new SearchIndex(vault);
      search.start();
      let report: VerifyReport;
      try {
        report = verifyBridges({
          events,
          getMemoryTerms: memoryTermsGetter(vault),
          rank: (q) => search.recall(q, { k: VERIFY_RANK_DEPTH, allow_private: true }).map((h) => h.id),
          only,
        });
      } finally {
        search.stop();
        await vault.stop();
      }
      process.stdout.write(formatVerifyReport(report));
      const eligible: Bridge[] = [];
      for (const b of local) {
        const verdict = contributionVerdict(b, report.perBridge.get(b.id));
        process.stdout.write(
          `  ${verdict.eligible ? "✓" : "·"} ${b.id} [${b.lang}] ${b.trigger_terms.join(" ")}${verdict.eligible ? "" : ` — ${verdict.reasons.join("; ")}`}\n`
        );
        if (verdict.eligible) eligible.push(b);
      }
      process.stdout.write(w.passGate(eligible.length, local.length));
      if (sub === "verify" || eligible.length === 0) return 0;
      const staged = stageContribution(eligible);
      process.stdout.write(w.staged(staged.length, join(bridgesPath(), "contribute"), BRIDGES_CONTRIBUTION_REPO));
      return 0;
    }
    case "status": {
      const enabled = await getSharedRecallEnabled();
      const langOverride = await getSharedRecallLanguage();
      const live = await getSharedRecallLive();
      // Honor the same gate as the daemon (index.ts): when disabled, the pool is
      // never built — so status must not imply a live pool either.
      const pool = enabled ? BridgePool.load(bridgesPath()) : null;
      const poolStr = pool
        ? w.poolCount(
            pool.size(),
            pool
              .languages()
              .map((l) => `${l}:${pool.size(l)}`)
              .join(" ") || w.poolNone
          )
        : w.poolOff;
      // #353: a frozen pool must be visible without counting files on disk.
      const lastMint = await readLastMint(bridgesPath());
      const mintStr = lastMint ? w.lastMint(lastMint) : w.neverMinted;
      process.stdout.write(w.status(enabled, langOverride, live, poolStr, join(bridgesPath(), "bridges"), mintStr));
      return 0;
    }
    default:
      process.stderr.write(w.unknownSub(sub));
      return 2;
  }
}
