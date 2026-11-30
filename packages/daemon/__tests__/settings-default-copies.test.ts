/**
 * #1510: readers outside settings.ts and what they return for an unset setting.
 * Each result must equal the registry default. The archive helpers, the battery
 * switch and the redaction reader keep their own fallback (the registry imports
 * the archive parser; the redaction reader serves stdlib-only clients), so the
 * equality is pinned here. The other readers take the registry default directly.
 *
 * Everything runs in a temp HOME and database; real settings are never read.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SETTINGS_REGISTRY } from "../src/settings-registry.js";
import {
  archiveCap,
  archiveMaxItem,
  DEFAULT_CAP_BYTES,
  DEFAULT_RETAIN,
  parseRetain,
  parseSize,
  retainDays,
} from "../src/rm-archive-reconcile.js";
import { batterySaverEnabled } from "../src/power-source.js";
import { redactionEnabled } from "../src/user-text-redaction.js";
import { taskNotificationStatus } from "../src/task-notification.js";
import { reflexConfig } from "../src/reflex.js";
import { PROMPT_IMPACT_DEFAULT } from "../src/code-graph/prompt-impact-settings.js";
import { COVERAGE_MAP_DEFAULT } from "../src/code-graph/coverage-map-settings.js";

test("#1510: the archive fallbacks are the registry defaults", () => {
  assert.deepEqual(DEFAULT_RETAIN, parseRetain(SETTINGS_REGISTRY.archive.retain.default));
  assert.deepEqual(retainDays({}), DEFAULT_RETAIN);
  assert.equal(DEFAULT_CAP_BYTES, parseSize(SETTINGS_REGISTRY.archive.cap.default));
  assert.equal(archiveCap({}), DEFAULT_CAP_BYTES);
  assert.equal(archiveMaxItem({}), SETTINGS_REGISTRY.archive.maxItem.default);
});

test("#1510: the battery switch falls back to the registry default", () => {
  assert.equal(batterySaverEnabled(undefined, {}), SETTINGS_REGISTRY.battery.saver.default);
});

test("#1510: exported feature defaults are the registry defaults", () => {
  assert.equal(PROMPT_IMPACT_DEFAULT, SETTINGS_REGISTRY.promptImpact.enabled.default);
  assert.equal(COVERAGE_MAP_DEFAULT, SETTINGS_REGISTRY.coverageMap.enabled.default);
});

test("#1510: readers without stored settings return the registry defaults", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bastra-default-copies-"));
  const saved = { ...process.env };
  t.after(async () => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    await rm(dir, { recursive: true, force: true });
  });
  process.env.HOME = dir;
  process.env.USERPROFILE = dir;
  process.env.LOCALAPPDATA = "";
  process.env.BASTRA_DB_PATH = join(dir, "recall.db");
  for (const name of ["BASTRA_REFLEX", "BASTRA_REFLEX_MAX_PER_TURN"]) delete process.env[name];

  assert.equal(redactionEnabled(), SETTINGS_REGISTRY.redaction.enabled.default, "redaction reader");
  assert.equal(
    (await taskNotificationStatus("darwin")).enabled,
    SETTINGS_REGISTRY.tasks.notifications.default,
    "task notifications"
  );
  assert.deepEqual(
    await reflexConfig(),
    { enabled: SETTINGS_REGISTRY.reflex.enabled.default, maxPerTurn: SETTINGS_REGISTRY.reflex.maxPerTurn.default },
    "reflex"
  );
});
