/**
 * `bastra doctor` reports which Recall features are switched off, not only
 * which registrations are broken.
 *
 * The finding this exists for: a contributor installed Recall before
 * onboarding existed and learned weeks later that half the features were off —
 * no primary language (every memory authored in English), hooks switched off
 * in his client settings — while doctor called everything healthy, because it
 * only ever asked about registrations.
 *
 * Pinned here: every core feature has an on and an off line, every off line
 * carries the command that turns it on, and the opt-in / experimental features
 * sit under a heading that says they are off on purpose — never with the
 * off-marker the core features use.
 *
 * `collectFeatureState` runs against a temp HOME and an unreachable daemon, so
 * the developer's own settings, vault and live daemon are never read.
 *
 * Runner: node --import tsx --import ./scripts/test-env.mjs --test packages/daemon/__tests__/doctor-features.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { collectFeatureState, featureLines, paraphrasingState, type FeatureState } from "../src/cli/features-note.js";
import { mcpEnvFeatures, type DaemonProbe } from "../src/cli/helpers.js";
import { buildHealthPayload } from "../src/http-health.js";
import { SAVE_NOTICE_MATCHER } from "../src/save-notice-lane.js";

function allOff(): FeatureState {
  return {
    clients: [{ surface: "claude-code", features: { recallHooks: false, stopHook: false, skill: false } }],
    primaryLanguage: undefined,
    onboardingDone: false,
    vaultSize: 3,
    semanticRecall: { state: "off", detail: "keyword search only" },
    paraphrasing: { state: "n/a" },
    reflex: { enabled: false, offBy: "reflex.enabled = false" },
    redaction: false,
    codeAwareness: { repos: 0, offByEnv: false },
    promptImpact: false,
    coverageMap: false,
    docsMode: "off",
    bridges: false,
    ui: false,
    archive: "off",
    archiveLimits: { cap: 10 * 2 ** 30, maxItem: null },
    documentWrite: false,
    androidApp: false,
    battery: { saver: false },
  };
}

function allOn(): FeatureState {
  return {
    clients: [{ surface: "codex", features: { recallHooks: true, stopHook: true, skill: true } }],
    primaryLanguage: "de",
    onboardingDone: true,
    semanticRecall: { state: "on", detail: "ollama" },
    paraphrasing: { state: "on", model: "gemma3:4b", modelPulled: true },
    reflex: { enabled: true },
    redaction: true,
    codeAwareness: { repos: 2, offByEnv: false },
    promptImpact: true,
    coverageMap: true,
    docsMode: "suggest",
    bridges: true,
    ui: true,
    archive: "bastra",
    archiveLimits: { cap: 10 * 2 ** 30, maxItem: null },
    documentWrite: true,
    androidApp: true,
    battery: { saver: true, live: { source: "ac", saving: false } },
  };
}

function lineFor(lines: string[], name: string): string {
  const hit = lines.find((l) => l.includes(`${name}:`));
  assert.ok(hit, `no line for '${name}' in:\n${lines.join("\n")}`);
  return hit;
}

/** The core block ends where the optional heading starts. */
function split(lines: string[]): { core: string[]; optional: string[] } {
  const at = lines.findIndex((l) => l.includes("off by default on purpose"));
  assert.ok(at > 0, "the optional features need their own heading");
  return { core: lines.slice(0, at), optional: lines.slice(at + 1) };
}

test("the contributor's case: no primary language says English and names the command", () => {
  const line = lineFor(featureLines(allOff()), "memory language");
  assert.match(line, /not set, memories are written in English/);
  assert.match(line, /bastra config set language\.primary <code>/);
});

test("every core feature that is off carries the command that turns it on", () => {
  const lines = featureLines(allOff());
  const expected: Array<[string, RegExp]> = [
    ["claude-code: recall hooks", /bastra install claude-code/],
    ["claude-code: auto-save suggestions (Stop hook)", /bastra install claude-code/],
    ["claude-code: skill", /bastra install claude-code/],
    ["onboarding", /never done .*bastra onboard/],
    ["semantic recall", /bastra embeddings on/],
    ["reflex memories", /bastra config set reflex\.enabled true/],
    [
      "credential redaction",
      /off — notes, documents, drafts, tasks and reports keep credentials.*bastra config set redaction\.enabled true/,
    ],
  ];
  for (const [name, hint] of expected) {
    const line = lineFor(lines, name);
    assert.match(line, /○/, `'${name}' off must use the off marker`);
    assert.match(line, hint, line);
  }
});

test("hooks switched off in the client itself are named, even when every lane is registered", () => {
  const state = allOn();
  state.clients = [
    {
      surface: "claude-code",
      features: {
        recallHooks: true,
        stopHook: true,
        skill: true,
        hooksDisabledBy: '"disableAllHooks": true in ~/.claude/settings.json',
      },
    },
  ];
  const line = lineFor(featureLines(state), "claude-code: recall hooks");
  assert.match(line, /off \("disableAllHooks": true/);
  assert.doesNotMatch(line, /✓/);
});

test("a reflex kill switch from the environment points at the variable, not the file", () => {
  const state = allOff();
  state.reflex = { enabled: false, offBy: "BASTRA_REFLEX=off" };
  assert.match(lineFor(featureLines(state), "reflex memories"), /unset BASTRA_REFLEX/);
});

test("a degraded embedding engine is not reported as on", () => {
  const state = allOn();
  state.semanticRecall = { state: "degraded", detail: "ollama" };
  const line = lineFor(featureLines(state), "semantic recall");
  assert.match(line, /degraded .*bastra embeddings on/);
});

test("optional features that are off are marked intentional, never with the off marker", () => {
  const { optional } = split(featureLines(allOff()));
  const expected: Array<[string, RegExp]> = [
    ["code awareness (experimental)", /bastra code enable/],
    ["change impact in prompts (experimental)", /bastra config set promptImpact\.enabled true/],
    ["coverage map from test runs (experimental)", /bastra config set coverageMap\.enabled true/],
    ["product docs", /bastra config set docs\.mode suggest/],
    ["shared recall bridges", /bastra bridges enable/],
    ["vault map", /bastra config set ui\.enabled true/],
    ["archiving rm + git snapshots (Claude Code)", /bastra config set archive\.enabled on/],
  ];
  for (const [name, hint] of expected) {
    const line = lineFor(optional, name);
    assert.doesNotMatch(line, /○|⚠/, `'${name}' is off on purpose and must not read as a problem`);
    assert.match(line, hint, line);
  }
});

test("everything on: one on-line per feature and no hints anywhere", () => {
  const lines = featureLines(allOn());
  const { core } = split(lines);
  for (const line of core.slice(1)) assert.match(line, /✓/, line);
  assert.ok(
    lines.every((l) => !l.includes("→ bastra")),
    lines.join("\n")
  );
  assert.match(lineFor(lines, "memory language"), /: de$/);
  assert.match(lineFor(lines, "code awareness (experimental)"), /on for 2 repositories/);
});

test("doc2query running on a model that is not pulled is an off-feature with the pull command", () => {
  // The live case: embeddings switched on, the paraphraser started on its
  // generation model, the model was never pulled — every paraphrase 404s and
  // the backfill stops after five. doctor said nothing about any of it.
  // Revert-check: drop the modelPulled === false branch and this line is "✓".
  const state = allOn();
  state.paraphrasing = { state: "on", model: "qwen2.5:7b", modelPulled: false };
  const line = lineFor(featureLines(state), "background paraphrasing (doc2query)");
  assert.match(line, /○/);
  assert.match(line, /qwen2\.5:7b is not pulled/);
  assert.match(line, /→ ollama pull qwen2\.5:7b/);
});

test("doc2query that runs names its model and its off switch; switched off it is a quiet line; no Ollama, no line", () => {
  const on = lineFor(featureLines(allOn()), "background paraphrasing (doc2query)");
  assert.match(on, /✓ .*gemma3:4b.*BASTRA_TRIGGER_EXPAND=0/);

  const off = allOn();
  off.paraphrasing = { state: "off" };
  assert.match(lineFor(featureLines(off), "background paraphrasing (doc2query)"), /· .*: off$/);

  assert.ok(!featureLines(allOff()).some((l) => l.includes("doc2query")), "without Ollama embeddings it cannot run");
});

test("cloud embeddings on the running daemon: doc2query gets no row, not an off line", async () => {
  // doc2query only runs on Ollama embeddings. A daemon on a cloud provider
  // reports trigger_expand: null, which is "cannot run", not "switched off".
  // Revert-check: decide from triggerExpandModel first and this is "off".
  const live = { ok: true, embeddingMode: "openai-text-embedding-3-small", triggerExpandModel: null } as DaemonProbe;
  const s = await paraphrasingState(live, { state: "on", detail: "openai" }, {});
  assert.equal(s.state, "n/a");
});

test("Ollama not answering is not 'not pulled': the on-line carries no pull hint", () => {
  // /api/tags unreachable proves nothing about the model, so modelPulled is
  // unknown. The pull hint would name a command that fails for the same reason.
  const state = allOn();
  state.paraphrasing = { state: "on", model: "qwen2.5:7b", modelPulled: undefined };
  const line = lineFor(featureLines(state), "background paraphrasing (doc2query)");
  assert.match(line, /✓ .*qwen2\.5:7b/);
  assert.doesNotMatch(line, /ollama pull/);
});

test("an established vault without the interview: onboarding is a hint, not an off-feature", () => {
  for (const vaultSize of [1296, undefined]) {
    const state = allOff();
    state.vaultSize = vaultSize;
    const line = lineFor(featureLines(state), "onboarding");
    assert.doesNotMatch(line, /○/, `vaultSize=${vaultSize}: ${line}`);
    assert.match(line, /never done .*bastra onboard/);
  }
});

test("no vault configured: the onboarding line is left out rather than guessed", () => {
  const state = allOff();
  state.onboardingDone = null;
  assert.ok(!featureLines(state).some((l) => l.includes("onboarding")));
});

test("collectFeatureState reads settings, the vault marker and the env switches", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "bastra-doctor-features-"));
  const vault = join(home, "vault");
  await mkdir(join(home, ".bastra"), { recursive: true });
  await mkdir(vault, { recursive: true });
  const saved = { HOME: process.env.HOME, URL: process.env.BASTRA_DAEMON_URL };
  // Port 1 refuses at once: the developer's live daemon is never asked.
  process.env.BASTRA_DAEMON_URL = "http://127.0.0.1:1";
  process.env.HOME = home;
  t.after(async () => {
    process.env.HOME = saved.HOME;
    if (saved.URL === undefined) delete process.env.BASTRA_DAEMON_URL;
    else process.env.BASTRA_DAEMON_URL = saved.URL;
    await rm(home, { recursive: true, force: true });
  });

  const empty = await collectFeatureState([], vault, {});
  assert.ok(empty.proactive, "tasks are available by default from v1.2.0");
  assert.ok(featureLines(empty).join("\n").includes("proactive task cards"));
  const tasksOff = await collectFeatureState([], vault, { BASTRA_TASKS: "0" });
  assert.equal(tasksOff.proactive, undefined, "explicitly disabled tasks must not suggest missing task setup");
  assert.ok(!featureLines(tasksOff).join("\n").includes("proactive task cards"));
  assert.equal(empty.primaryLanguage, undefined);
  assert.equal(empty.onboardingDone, false);
  assert.equal(empty.semanticRecall.state, "off");
  assert.deepEqual(empty.reflex, { enabled: true });
  assert.equal(empty.redaction, true, "credential redaction is on by default");
  assert.equal(empty.promptImpact, false);
  assert.equal(empty.coverageMap, false);
  assert.equal(empty.docsMode, "off");

  await writeFile(
    join(home, ".bastra", "cli-settings.json"),
    JSON.stringify({
      update: { mode: "notify" },
      language: { primary: "de" },
      embedding: { provider: "ollama" },
      reflex: { enabled: false },
      redaction: { enabled: false },
      docs: { mode: "suggest" },
      // A file from before Bastra Commons was removed: the stale group is ignored.
      commons: { enabled: true },
    })
  );
  await writeFile(join(vault, ".onboarding-done"), "onboarded via test\n");
  const set = await collectFeatureState([], vault, { BASTRA_CODE_AWARENESS: "off" });
  assert.equal(set.primaryLanguage, "de");
  assert.equal(set.onboardingDone, true);
  assert.equal(set.semanticRecall.state, "on");
  assert.equal(set.paraphrasing.state, "on", "Ollama embeddings start doc2query unless it is switched off");
  const quiet = await collectFeatureState([], vault, { BASTRA_TRIGGER_EXPAND: "0" });
  assert.equal(quiet.paraphrasing.state, "off");
  assert.deepEqual(set.reflex, { enabled: false, offBy: "reflex.enabled = false" });
  assert.equal(set.redaction, false);
  assert.equal(set.codeAwareness.offByEnv, true);
  assert.equal(set.docsMode, "suggest");
  assert.equal("commons" in set, false);
});

/**
 * The Claude Code adapter fills the per-client row. Its paths are resolved
 * from HOME at import time, so it runs in a child with a temp HOME — the
 * developer's real ~/.claude files are never read.
 */
function claudeCodeFeaturesIn(home: string): unknown {
  const adapter = new URL("../src/cli/adapters/claude-code.ts", import.meta.url).href;
  const r = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "-e",
      `import(${JSON.stringify(adapter)}).then(async (m) => { const r = await m.claudeCodeAdapter.doctor(); process.stdout.write(JSON.stringify(r.features ?? null)); })`,
    ],
    { env: { ...process.env, HOME: home, BASTRA_DAEMON_URL: "http://127.0.0.1:1" }, encoding: "utf8" }
  );
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test("claude-code: disableAllHooks, a missing Stop hook and a missing skill reach the features row", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "bastra-doctor-features-cc-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, ".claude"), { recursive: true });
  await writeFile(
    join(home, ".claude.json"),
    JSON.stringify({
      mcpServers: { "bastra-recall": { command: "node", args: [join(home, "forwarder.js")] } },
    })
  );
  const lane = (sub: string) => ({
    hooks: [{ type: "command", command: `${join(home, "bastra-hook")} ${sub}`, __bastraRecall: true }],
  });
  await writeFile(
    join(home, ".claude", "settings.json"),
    JSON.stringify({
      disableAllHooks: true,
      hooks: {
        SessionStart: [{ matcher: "startup|resume|clear|compact|fork", ...lane("session") }],
        SubagentStart: [lane("session")],
        SessionEnd: [lane("session")],
        UserPromptSubmit: [lane("prompt")],
        PreToolUse: [
          { matcher: "Write|Edit|MultiEdit|NotebookEdit", ...lane("write") },
          { matcher: "TodoWrite|TaskCreate|ExitPlanMode", ...lane("todo") },
          { matcher: "Bash", ...lane("bash-pre") },
          { matcher: "*", ...lane("gate") },
        ],
        PostToolUse: [
          { matcher: "Bash", ...lane("bash-fail") },
          { matcher: SAVE_NOTICE_MATCHER, ...lane("bash-fail") },
        ],
        PostToolUseFailure: [{ matcher: "Bash", ...lane("bash-fail") }],
      },
    })
  );
  const features = claudeCodeFeaturesIn(home) as Record<string, unknown>;
  assert.equal(features.recallHooks, true);
  assert.equal(features.stopHook, false);
  assert.equal(features.skill, false);
  assert.match(String(features.hooksDisabledBy), /"disableAllHooks": true/);
});

test("claude-code: no MCP registration means no features row", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "bastra-doctor-features-cc-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  assert.equal(claudeCodeFeaturesIn(home), null);
});

test("/health says which generation model the paraphraser runs, and null when none", () => {
  // doctor can only name the model the daemon actually started when the
  // daemon says it: the switch and the model live in its service environment.
  // Revert-check: drop the trigger_expand spread from buildHealthPayload.
  const base = {
    vaultSize: () => 0,
    version: "t",
    embedding: { on: true, source: "test" } as never,
    updateState: () => null,
  };
  assert.deepEqual(buildHealthPayload({ ...base, triggerExpand: () => ({ model: "gemma3:4b" }) }).trigger_expand, {
    model: "gemma3:4b",
  });
  assert.equal(buildHealthPayload({ ...base, triggerExpand: () => null }).trigger_expand, null);
  assert.ok(!("trigger_expand" in buildHealthPayload(base)), "a daemon that does not wire it does not claim a value");
});

test("#635: a search-only tool surface and a disabled session context show as off, with the edit that restores them", () => {
  // Revert-check: drop the toolSurface / sessionContextOff rows from featureLines.
  const state = allOn();
  state.clients = [
    {
      surface: "codex",
      features: {
        recallHooks: true,
        stopHook: true,
        skill: true,
        toolSurface: "search",
        sessionContextOff: true,
        mcpConfig: "/h/.codex/config.toml",
      },
    },
  ];
  const lines = featureLines(state);
  const surface = lineFor(lines, "codex: saving from the agent");
  assert.match(surface, /○ .*off \(BASTRA_TOOL_SURFACE=search/);
  assert.match(surface, /→ set BASTRA_TOOL_SURFACE=write in the bastra-recall entry of \/h\/\.codex\/config\.toml/);
  assert.doesNotMatch(surface, /⚠/, "a narrowed surface is an off-state, not a breakage");
  const ctx = lineFor(lines, "codex: session context on the first tool call");
  assert.match(ctx, /○ .*BASTRA_MCP_SESSION_CONTEXT=0.*→ remove BASTRA_MCP_SESSION_CONTEXT/);
  // Defaults print no row at all.
  assert.ok(!featureLines(allOn()).some((l) => l.includes("saving from the agent") || l.includes("session context")));
});

test("#635: mcpEnvFeatures reads a Codex transport and a JSON server block alike, and only non-defaults", () => {
  const codexTransport = {
    type: "stdio",
    command: "node",
    args: ["/f.js"],
    env: { BASTRA_TOOL_SURFACE: " Search ", BASTRA_MCP_SESSION_CONTEXT: "0" },
  };
  assert.deepEqual(mcpEnvFeatures(codexTransport, "/c.toml"), {
    toolSurface: "search",
    sessionContextOff: true,
    mcpConfig: "/c.toml",
  });
  for (const env of [
    { BASTRA_TOOL_SURFACE: "write" },
    { BASTRA_TOOL_SURFACE: "full" },
    { BASTRA_MCP_SESSION_CONTEXT: "1" },
    {},
  ]) {
    assert.deepEqual(mcpEnvFeatures({ command: "node", args: [], env }, "/x.json"), {}, JSON.stringify(env));
  }
  assert.deepEqual(mcpEnvFeatures(undefined, "/x.json"), {});
});

test("#635 claude-code: both env keys in ~/.claude.json reach the features row", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "bastra-doctor-features-cc-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(
    join(home, ".claude.json"),
    JSON.stringify({
      mcpServers: {
        "bastra-recall": {
          command: "node",
          args: [join(home, "forwarder.js")],
          env: { BASTRA_TOOL_SURFACE: "search", BASTRA_MCP_SESSION_CONTEXT: "0" },
        },
      },
    })
  );
  const features = claudeCodeFeaturesIn(home) as Record<string, unknown>;
  assert.equal(features.toolSurface, "search");
  assert.equal(features.sessionContextOff, true);
  assert.equal(features.mcpConfig, join(home, ".claude.json"));
});

test("doctor says when the archive directory is not the user's own", () => {
  const line = lineFor(
    featureLines({ ...allOn(), archiveProblem: "the archive directory '/var/tmp' does not belong to you" }),
    "archiving rm + git snapshots (Claude Code)"
  );
  assert.match(line, /○ .*on, but not usable: the archive directory '\/var\/tmp' does not belong to you/);
  assert.match(lineFor(featureLines(allOn()), "archiving rm + git snapshots (Claude Code)"), /✓ .*: on \(/);
});

test("#1474: Codex rulebook gate shows the installed version and whether it is verified", () => {
  const s = allOn();
  s.clients = [
    {
      surface: "codex",
      features: {
        recallHooks: true,
        stopHook: true,
        skill: true,
        rulebookGate: { version: "0.166.0", verified: true },
      },
    },
  ];
  assert.match(lineFor(featureLines(s), "codex: rulebook gate"), /✓.*blocking.*0\.166\.0/);

  s.clients[0].features.rulebookGate = { version: "0.167.0", verified: false };
  const advisory = lineFor(featureLines(s), "codex: rulebook gate");
  assert.match(advisory, /○.*advisory only.*Codex 0\.167\.0 is not verified/);
  assert.match(advisory, /verified: 0\.162\.1, 0\.166\.0/);

  s.clients[0].features.rulebookGate = { version: null, verified: false };
  assert.match(lineFor(featureLines(s), "codex: rulebook gate"), /advisory only.*version unknown/);

  // Clients without a gate (Claude Code) get no such row.
  assert.ok(!featureLines(allOff()).some((l) => l.includes("rulebook gate")));
});

test("#1474: document writing is shown on and off, read from the injected environment", async (t) => {
  assert.match(lineFor(featureLines(allOn()), "document writing (Recall Pulse)"), /✓.*on/);
  assert.match(lineFor(featureLines(allOff()), "document writing (Recall Pulse)"), /·.*off.*BASTRA_DOCUMENT_WRITE=1/);

  const home = await mkdtemp(join(tmpdir(), "bastra-doctor-docwrite-"));
  const saved = { HOME: process.env.HOME, URL: process.env.BASTRA_DAEMON_URL };
  process.env.BASTRA_DAEMON_URL = "http://127.0.0.1:1";
  process.env.HOME = home;
  t.after(async () => {
    process.env.HOME = saved.HOME;
    if (saved.URL === undefined) delete process.env.BASTRA_DAEMON_URL;
    else process.env.BASTRA_DAEMON_URL = saved.URL;
    await rm(home, { recursive: true, force: true });
  });
  assert.equal((await collectFeatureState([], null, {})).documentWrite, false);
  assert.equal((await collectFeatureState([], null, { BASTRA_DOCUMENT_WRITE: "1" })).documentWrite, true);
});

test("Recall Pulse: the Android app row is off by default and names the command", async (t) => {
  assert.match(lineFor(featureLines(allOn()), "Android app (Recall Pulse)"), /✓.*on/);
  assert.match(
    lineFor(featureLines(allOff()), "Android app (Recall Pulse)"),
    /· Android app \(Recall Pulse\): off → bastra config set ui\.android_app true/
  );
  assert.match(
    lineFor(featureLines(allOff(), "de"), "Android-App (Recall Pulse)"),
    /aus → bastra config set ui\.android_app true/
  );
  assert.ok(split(featureLines(allOff())).optional.some((l) => l.includes("Android app (Recall Pulse)")));

  const home = await mkdtemp(join(tmpdir(), "bastra-doctor-android-"));
  const saved = { HOME: process.env.HOME, URL: process.env.BASTRA_DAEMON_URL };
  process.env.BASTRA_DAEMON_URL = "http://127.0.0.1:1";
  process.env.HOME = home;
  t.after(async () => {
    process.env.HOME = saved.HOME;
    if (saved.URL === undefined) delete process.env.BASTRA_DAEMON_URL;
    else process.env.BASTRA_DAEMON_URL = saved.URL;
    await rm(home, { recursive: true, force: true });
  });
  assert.equal((await collectFeatureState([], null, {})).androidApp, false);
});
