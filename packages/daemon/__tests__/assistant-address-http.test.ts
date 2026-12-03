import { freeLoopbackPort, unavailableAddressStatusPort } from "./assistant-address-status-fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Vault, SearchIndex } from "@bastra-recall/core";
import { startHttpServer } from "../src/http.js";
import { Telemetry } from "../src/telemetry.js";
import { settingsFilePath } from "../src/settings.js";

test("#1332: actual settings route preserves local CSRF and performs no system change without consent", async (t) => {
  assert.ok(process.env.BASTRA_TEST_RUN_ROOT, "requires isolated test profile");
  const root = await mkdtemp(join(tmpdir(), "assistant-http-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const settingsPath = settingsFilePath();
  await mkdir(join(settingsPath, ".."), { recursive: true });
  await writeFile(settingsPath, JSON.stringify({ ui: { enabled: true } }));
  const hostsPath = join(root, "hosts"),
    helperPath = join(root, "helper.plist"),
    runtimeDir = join(root, "runtime"),
    firefoxRoot = join(root, "firefox");
  await writeFile(hostsPath, "127.0.0.1 localhost\n");
  await mkdir(firefoxRoot);
  await mkdir(runtimeDir);
  await writeFile(join(runtimeDir, "managed"), `bastra-assistant-address:${process.getuid?.() ?? 0}\n`);
  await writeFile(
    join(runtimeDir, "current.json"),
    JSON.stringify({ protocol: 2, version: "a".repeat(64), daemonUrl: "http://127.0.0.1:9" })
  );
  const vaultDir = join(root, "vault");
  await mkdir(vaultDir);
  const vault = new Vault(vaultDir);
  await vault.init();
  const search = new SearchIndex(vault);
  search.start();
  let admins = 0;
  const handle = await startHttpServer({
    port: await freeLoopbackPort(),
    vault,
    search,
    telemetry: new Telemetry(),
    version: "test",
    toolDeps: { vault, search, telemetry: new Telemetry(), vaultPath: vaultDir },
    documentWriteEnabled: false,
    embedding: { on: false, providerId: null, source: "none" },
    assistantAddress: {
      gatewayPort: await unavailableAddressStatusPort(t),
      port: 0,
      settingsPath,
      hostsPath,
      helperPath,
      runtimeDir,
      firefoxRoot,
      home: root,
      uid: String(process.getuid?.() ?? 0),
      username: "fixture",
      platform: "darwin",
      ensureRuntime: async () => {},
      openBrowser: async () => {},
      runAdmin: async (plan) => {
        admins++;
        await writeFile(hostsPath, plan.hostsAfter);
        if (plan.helperAfter) await writeFile(helperPath, plan.helperAfter);
      },
    },
  });
  t.after(async () => {
    await handle.close();
    search.stop();
    await vault.stop?.();
  });
  const base = `http://127.0.0.1:${handle.port}`;
  assert.equal(
    JSON.parse(await readFile(join(runtimeDir, "current.json"), "utf8")).daemonUrl,
    base,
    "HTTP startup publishes its actual bound port without replacing helper code"
  );
  const post = (path: string, body: unknown, origin = base) =>
    fetch(base + path, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  assert.equal((await post("/ui/assistant-address", { name: "jarvis" }, "https://evil.example")).status, 403);
  const saved = await post("/ui/assistant-address", { name: "Jarvis" });
  assert.equal(saved.status, 200);
  const savedBody = (await saved.json()) as any;
  assert.equal(savedBody.name, "jarvis", "address name");
  assert.equal(savedBody.displayName, "Jarvis", "the name as typed");
  assert.equal(admins, 0);
  const obsolete = await post("/ui/assistant-address/setup", { systemConsent: true });
  assert.equal(obsolete.status, 404);
  assert.equal(admins, 0);
  const setup = await post("/ui/assistant-address", { name: "Jarvis", systemConsent: true });
  assert.equal(setup.status, 200, await setup.text());
  assert.equal(admins, 1);
  assert.match(await readFile(hostsPath, "utf8"), /jarvis/);
  assert.equal((await post("/ui/assistant-address", { name: "ruby" })).status, 409);
  assert.equal((await post("/ui/assistant-address", { name: "ruby", systemConsent: true })).status, 200);
  assert.doesNotMatch(await readFile(hostsPath, "utf8"), /jarvis/);
  const idn = await post("/ui/assistant-address", { name: "Jürgen", systemConsent: true });
  assert.equal(idn.status, 200, "special characters are a valid name");
  const idnBody = (await idn.json()) as any;
  assert.deepEqual(
    [idnBody.displayName, idnBody.name, idnBody.readableName, idnBody.targetName, idnBody.targetReadableName],
    ["Jürgen", "xn--jrgen-kva", "jürgen", "xn--jrgen-kva", "jürgen"],
    "the daemon names both forms; the UI derives nothing"
  );
  assert.match(await readFile(hostsPath, "utf8"), /127\.0\.0\.1 xn--jrgen-kva xn--jrgen-kva\.localhost/);
  const before = admins;
  const none = await post("/ui/assistant-address", { name: "🤖", systemConsent: true });
  assert.equal(none.status, 200, "a name without derivable address is still saved");
  const noneBody = (await none.json()) as any;
  assert.deepEqual(
    [noneBody.displayName, noneBody.name, noneBody.targetName],
    ["🤖", "xn--jrgen-kva", null],
    "the previous address stays"
  );
  assert.equal(admins, before, "nothing is set up");
  const invalid = await post("/ui/assistant-address", { name: "a\nb", systemConsent: true });
  assert.equal(invalid.status, 400);
  assert.equal(((await invalid.json()) as any).code, "invalid_name");
});
