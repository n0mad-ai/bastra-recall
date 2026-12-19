/**
 * Start-up phase 2 (#1039): the recall switches resolved once at boot — the
 * evidence gate.
 *
 * Moved verbatim out of `main()` in `index.ts`.
 */
import { getEvidenceGateEnabled } from "./settings.js";

export async function resolveRecallOptions(): Promise<{ evidenceGateOn: boolean }> {
  // #264: einmal gelesen, nicht je Recall — der Hook-Pfad ist der
  // frequentierteste und verträgt keinen Datei-Zugriff pro Aufruf. Ein
  // Umschalten wirkt nach einem Daemon-Neustart; der Rückfall bei einem DEFEKT
  // ist davon unabhängig und sofort (fail-open in runHookRecall).
  const evidenceGateOn = await getEvidenceGateEnabled();
  if (evidenceGateOn) {
    console.error(
      "[bastra-recall] evidence gate: ACTIVE — no_answer suppresses hits (#264/#422); BASTRA_EVIDENCE_GATE=0 is the instant off-switch"
    );
  } else {
    // #422: seit dem Default `true` ist AUS die Abweichung, die man sehen muss.
    console.error(
      "[bastra-recall] evidence gate: OFF (settings or BASTRA_EVIDENCE_GATE) — legacy bands serve every hit"
    );
  }

  return { evidenceGateOn };
}
