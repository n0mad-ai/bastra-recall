import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { existsSync } from "node:fs";
import { chmod, mkdtemp, mkdir, readFile, rm, rmdir, symlink, utimes, writeFile } from "node:fs/promises";
import { execFile, spawn } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  ensureVaultDir,
  noteVaultRootPresent,
  vaultRootFirstSeen,
  VaultRootHistoryError,
  VaultRootMissingError,
} from "../src/vault-root-guard.js";

test("a corrupt vault-root history never turns a missing known vault into a new one", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bastra-root-history-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previous = process.env.BASTRA_VAULT_ROOTS_PATH;
  const marker = join(dir, "vault-roots.json");
  process.env.BASTRA_VAULT_ROOTS_PATH = marker;
  t.after(() => {
    if (previous === undefined) delete process.env.BASTRA_VAULT_ROOTS_PATH;
    else process.env.BASTRA_VAULT_ROOTS_PATH = previous;
  });
  await writeFile(marker, "{broken");
  const root = join(dir, "missing-vault");
  await assert.rejects(ensureVaultDir(root, join(root, "memories"), { createRoot: true }), VaultRootHistoryError);
  assert.equal(existsSync(root), false);
  assert.equal(await readFile(marker, "utf8"), "{broken", "the corrupt history is preserved for repair");
});

test("a lost marker is re-persisted and child creation stays inside the root", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bastra-root-history-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previous = process.env.BASTRA_VAULT_ROOTS_PATH;
  const marker = join(dir, "vault-roots.json");
  process.env.BASTRA_VAULT_ROOTS_PATH = marker;
  t.after(() => {
    if (previous === undefined) delete process.env.BASTRA_VAULT_ROOTS_PATH;
    else process.env.BASTRA_VAULT_ROOTS_PATH = previous;
  });
  const root = join(dir, "vault");
  await mkdir(root);
  noteVaultRootPresent(root);
  await rm(marker);
  await ensureVaultDir(root, join(root, "memories", "projects"));
  assert.equal(existsSync(join(root, "memories", "projects")), true);
  assert.ok(JSON.parse(await readFile(marker, "utf8"))[root], "the marker was restored before the writer returned");
  await assert.rejects(ensureVaultDir(root, join(dir, "outside")), /outside vault root/);
  assert.equal(existsSync(join(dir, "outside")), false);
});

test(
  "a differently cased spelling cannot recreate a recorded root on a case-insensitive volume",
  { skip: process.platform !== "darwin" && process.platform !== "win32" },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "bastra-root-case-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const previous = process.env.BASTRA_VAULT_ROOTS_PATH;
    const marker = join(dir, "vault-roots.json");
    process.env.BASTRA_VAULT_ROOTS_PATH = marker;
    t.after(() => {
      if (previous === undefined) delete process.env.BASTRA_VAULT_ROOTS_PATH;
      else process.env.BASTRA_VAULT_ROOTS_PATH = previous;
    });
    const recorded = join(dir, "Vault");
    const alternate = join(dir, "vault");
    await mkdir(recorded);
    if (!existsSync(alternate)) {
      t.skip("temporary volume is case-sensitive");
      return;
    }
    await writeFile(marker, JSON.stringify({ [recorded]: { first_seen: "2026-10-04T00:00:00.000Z" } }));
    await rmdir(recorded);

    assert.equal(vaultRootFirstSeen(alternate), "2026-10-04T00:00:00.000Z");
    await assert.rejects(
      ensureVaultDir(alternate, join(alternate, "memories"), { createRoot: true }),
      VaultRootMissingError
    );
    assert.equal(existsSync(alternate), false);
  }
);

test("the history-unavailable stop names the marker file, the cause and the repair (#1049)", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bastra-root-history-msg-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previous = process.env.BASTRA_VAULT_ROOTS_PATH;
  const marker = join(dir, "vault-roots.json");
  process.env.BASTRA_VAULT_ROOTS_PATH = marker;
  t.after(() => {
    if (previous === undefined) delete process.env.BASTRA_VAULT_ROOTS_PATH;
    else process.env.BASTRA_VAULT_ROOTS_PATH = previous;
  });
  await writeFile(marker, "");
  const root = join(dir, "vault");
  await mkdir(root);
  const err = await ensureVaultDir(root, root).then(
    () => null,
    (e: unknown) => e
  );
  assert.ok(err instanceof VaultRootHistoryError);
  assert.equal(
    err.message,
    `Bastra refuses every vault write: the vault-root history ${marker} is empty or corrupt. If the vault is mounted, delete that file; it is rewritten on the next save.`
  );
});

test(
  "an unwritable state directory says to fix its permissions (#1049)",
  { skip: process.getuid?.() === 0 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "bastra-root-history-perm-"));
    const state = join(dir, "state");
    await mkdir(state);
    t.after(async () => {
      await chmod(state, 0o700);
      await rm(dir, { recursive: true, force: true });
    });
    const previous = process.env.BASTRA_VAULT_ROOTS_PATH;
    const marker = join(state, "vault-roots.json");
    process.env.BASTRA_VAULT_ROOTS_PATH = marker;
    t.after(() => {
      if (previous === undefined) delete process.env.BASTRA_VAULT_ROOTS_PATH;
      else process.env.BASTRA_VAULT_ROOTS_PATH = previous;
    });
    const root = join(dir, "vault");
    await mkdir(root);
    await chmod(state, 0o500);
    const err = await ensureVaultDir(root, root).then(
      () => null,
      (e: unknown) => e
    );
    assert.ok(err instanceof VaultRootHistoryError);
    assert.equal(
      err.message,
      `Bastra refuses every vault write: the vault-root history ${marker} cannot be written. Fix the permissions of ${state}; the file is rewritten on the next save.`
    );
  }
);

/**
 * #1659: two processes register different roots against one history file.
 * Barrier files fix the order, not timing. The child hooks the history lock
 * (`openSync(<marker>.lock, "wx")`) and its first `renameSync`:
 *
 * - "stale-read": A takes the lock and holds its rename until B has read the
 *   empty history and is about to take the lock too. Without the lock B would
 *   rename that stale copy over A's.
 * - "late-rename": B reads `{}` and pauses before its rename; A starts only
 *   then. Without the lock A writes, reads back and finishes, and B's late
 *   rename drops A. With it A has to wait for B's lock; B renames as soon as A
 *   is seen blocked (or done, which is the unlocked failure).
 */
const RACE_CHILD = `
import fs from "node:fs";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
const [scenario, role, root, barrier, guardUrl] = process.argv.slice(1);
const lockPath = process.env.BASTRA_VAULT_ROOTS_PATH + ".lock";
const cell = new Int32Array(new SharedArrayBuffer(4));
const wait = (...names) => {
  const until = Date.now() + 15000;
  while (!names.some((name) => fs.existsSync(join(barrier, name)))) {
    if (Date.now() > until) throw new Error("barrier " + names.join("|") + " never opened");
    Atomics.wait(cell, 0, 0, 2);
  }
};
const signal = (name) => fs.writeFileSync(join(barrier, name), "");
const open = fs.openSync;
let tried = false;
fs.openSync = (path, flags, mode) => {
  if (String(path) !== lockPath || flags !== "wx") return open(path, flags, mode);
  if (!tried && scenario === "stale-read" && role === "B") {
    wait("A-locked");
    signal("B-ready");
  }
  tried = true;
  try {
    const fd = open(path, flags, mode);
    signal(role + "-locked");
    return fd;
  } catch (e) {
    if (e.code === "EEXIST") signal(role + "-blocked");
    throw e;
  }
};
const rename = fs.renameSync;
let held = false;
fs.renameSync = (from, to) => {
  if (held || String(to) !== process.env.BASTRA_VAULT_ROOTS_PATH) return rename(from, to);
  held = true;
  if (scenario === "stale-read" && role === "A") wait("B-ready");
  if (scenario === "late-rename" && role === "B") {
    signal("B-paused");
    wait("A-blocked", "A-done");
  }
  rename(from, to);
};
syncBuiltinESMExports();
const { ensureVaultDir } = await import(guardUrl);
if (scenario === "late-rename" && role === "A") wait("B-paused");
try {
  await ensureVaultDir(root, root, { createRoot: true });
  signal(role + "-done");
  console.log("ok");
} catch (e) {
  console.log(String(e.code) + ":" + String(e.cause));
}
`;

async function raceTwoRoots(scenario: "stale-read" | "late-rename") {
  const dir = await mkdtemp(join(tmpdir(), "bastra-root-history-race-"));
  const marker = join(dir, "vault-roots.json");
  const barrier = join(dir, "barrier");
  const rootA = join(dir, "TempA");
  const rootB = join(dir, "TempB");
  await Promise.all([mkdir(barrier), mkdir(rootA), mkdir(rootB), writeFile(marker, "{}\n")]);
  const guardUrl = new URL("../src/vault-root-guard.ts", import.meta.url).href;
  const run = (role: string, root: string) =>
    promisify(execFile)(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", RACE_CHILD, scenario, role, root, barrier, guardUrl],
      { timeout: 30_000, env: { ...process.env, BASTRA_VAULT_ROOTS_PATH: marker } }
    );
  try {
    const [a, b] = await Promise.all([run("A", rootA), run("B", rootB)]);
    const history = JSON.parse(await readFile(marker, "utf8")) as Record<string, unknown>;
    return {
      a: a.stdout.trim(),
      b: b.stdout.trim(),
      roots: Object.keys(history).sort(),
      expected: [rootA, rootB].sort(),
      lockLeft: existsSync(`${marker}.lock`),
      blocked: existsSync(join(barrier, "A-blocked")) || existsSync(join(barrier, "B-blocked")),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("#1659: concurrent registrations of two roots keep both and let both writers save", async () => {
  const r = await raceTwoRoots("stale-read");
  assert.equal(r.b, "ok");
  assert.equal(r.a, "ok", "A must not be refused although the history is writable");
  assert.deepEqual(r.roots, r.expected);
  assert.equal(r.lockLeft, false, "the history lock is released");
});

test("#1659: a registration that read before another one finished cannot rename a stale copy over it", async () => {
  const r = await raceTwoRoots("late-rename");
  assert.deepEqual(r.roots, r.expected, "both roots are in the history");
  assert.equal(r.a, "ok");
  assert.equal(r.b, "ok");
  assert.equal(r.blocked, true, "A waited for B's lock instead of writing beside it");
  assert.equal(r.lockLeft, false, "the history lock is released");
});

/** Point the guard at a fresh marker in `dir` for one test. */
function useMarker(t: { after: (fn: () => void) => void }, dir: string): string {
  const previous = process.env.BASTRA_VAULT_ROOTS_PATH;
  const marker = join(dir, "vault-roots.json");
  process.env.BASTRA_VAULT_ROOTS_PATH = marker;
  t.after(() => {
    if (previous === undefined) delete process.env.BASTRA_VAULT_ROOTS_PATH;
    else process.env.BASTRA_VAULT_ROOTS_PATH = previous;
  });
  return marker;
}

test("#1659: a dangling lock symlink cannot stall the daemon", { skip: process.platform === "win32" }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bastra-root-history-link-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const marker = useMarker(t, dir);
  await symlink("missing", `${marker}.lock`);
  const guard = new URL("../src/vault-root-guard.ts", import.meta.url).href;
  const script = `
    const { ensureVaultDir } = await import(process.argv[1]);
    await ensureVaultDir(process.argv[2], process.argv[2]).catch(e => console.log(e.code));
  `;
  const result = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", script, guard, dir],
    { timeout: 5000 }
  );
  assert.equal(result.stdout.trim(), "VAULT_ROOT_HISTORY_UNAVAILABLE");
  assert.equal(fs.readlinkSync(`${marker}.lock`), "missing");
  assert.equal(existsSync(marker), false);
});

test("#1659: an old directory at the lock path is left in place", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bastra-root-history-dir-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const marker = useMarker(t, dir);
  const lock = `${marker}.lock`;
  await mkdir(lock);
  await utimes(lock, 1, 1);
  await assert.rejects(ensureVaultDir(dir, dir), VaultRootHistoryError);
  assert.ok(fs.lstatSync(lock).isDirectory());
});

test("#1659: racing reclaimers never expose a live replacement lock to a third writer", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bastra-root-history-reclaim-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const marker = useMarker(t, dir);
  const lock = `${marker}.lock`;
  const replacement = JSON.stringify({ pid: process.pid, host: hostname() });
  await writeFile(lock, JSON.stringify({ pid: 12345, host: hostname() }));
  const kill = process.kill;
  const rename = fs.renameSync;
  let replaced = false;
  let exposed = false;
  process.kill = (pid, signal) => {
    if (replaced || pid !== 12345 || signal !== 0) return kill(pid, signal);
    // B takes the abandoned lock just before A learns that the old owner died.
    replaced = true;
    rename(lock, join(dir, "original"));
    fs.writeFileSync(lock, replacement);
    throw Object.assign(new Error("gone"), { code: "ESRCH" });
  };
  fs.renameSync = (from, to) => {
    rename(from, to);
    if (from === lock && !existsSync(lock)) exposed = true; // C could now enter.
  };
  syncBuiltinESMExports();
  t.after(() => {
    process.kill = kill;
    fs.renameSync = rename;
    syncBuiltinESMExports();
  });
  await assert.rejects(ensureVaultDir(dir, dir), { cause: "locked" });
  assert.equal(replaced, true);
  assert.equal(exposed, false);
  assert.equal(await readFile(lock, "utf8"), replacement);
});

test("#1659: a lock left by a crashed process does not block saving", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bastra-root-history-orphan-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const marker = useMarker(t, dir);
  const gone = await new Promise<number>((done) => {
    const child = spawn(process.execPath, ["-e", ""]);
    child.on("exit", () => done(child.pid!));
  });
  await writeFile(`${marker}.lock`, JSON.stringify({ pid: gone, host: hostname(), ts: Date.now() }));
  const root = join(dir, "vault");
  await mkdir(root);
  const started = Date.now();
  await ensureVaultDir(root, root);
  assert.ok(Date.now() - started < 1_000, "a dead owner's lock is taken over at once");
  assert.ok(JSON.parse(await readFile(marker, "utf8"))[root]);
  assert.equal(existsSync(`${marker}.lock`), false);
});

test("#1659: an aged lock of a holder on another host is taken over", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bastra-root-history-aged-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const marker = useMarker(t, dir);
  const lock = `${marker}.lock`;
  await writeFile(lock, JSON.stringify({ pid: process.pid, host: "elsewhere", ts: 0 }));
  const old = new Date(Date.now() - 60_000);
  await utimes(lock, old, old);
  const root = join(dir, "vault");
  await mkdir(root);
  await ensureVaultDir(root, root);
  assert.ok(JSON.parse(await readFile(marker, "utf8"))[root]);
  assert.equal(existsSync(lock), false);
});

test("#1659: even an aged lock held by a live process stops the save with cause locked, after a bounded wait", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bastra-root-history-held-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const marker = useMarker(t, dir);
  const held = JSON.stringify({ pid: process.pid, host: hostname(), ts: Date.now() });
  await writeFile(`${marker}.lock`, held);
  await utimes(`${marker}.lock`, 1, 1);
  const root = join(dir, "vault");
  await mkdir(root);
  const started = Date.now();
  const err = await ensureVaultDir(root, root).then(
    () => null,
    (e: unknown) => e
  );
  const waited = Date.now() - started;
  assert.ok(err instanceof VaultRootHistoryError);
  assert.equal(err.code, "VAULT_ROOT_HISTORY_UNAVAILABLE");
  assert.equal(err.cause, "locked");
  assert.match(err.message, /vault-roots\.json\.lock/);
  assert.ok(waited >= 1_500 && waited < 10_000, `bounded wait, was ${waited} ms`);
  assert.equal(await readFile(`${marker}.lock`, "utf8"), held, "a live holder's lock is left alone");
  assert.equal(existsSync(marker), false, "nothing was written without the lock");
});

test("#1827: a writer waiting for the history lock leaves the event loop free, and records once the lock expires", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bastra-root-history-wait-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const marker = useMarker(t, dir);
  const lock = `${marker}.lock`;
  await writeFile(lock, ""); // a holder that died before it wrote its owner
  const root = join(dir, "vault");
  await mkdir(root);
  let settled = false;
  const saving = ensureVaultDir(root, root).finally(() => (settled = true));
  // Only a timer that runs while the writer waits can age the lock in time.
  await new Promise((done) => setTimeout(done, 200));
  assert.equal(settled, false, "the writer still waits for the lock");
  await utimes(lock, 1, 1);
  await saving;
  assert.ok(JSON.parse(await readFile(marker, "utf8"))[root]);
  assert.equal(existsSync(lock), false);
});

test("#1827: noting a present root blocks the thread only briefly on a held lock, and the next note records it", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bastra-root-history-note-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const marker = useMarker(t, dir);
  const held = JSON.stringify({ pid: process.pid, host: hostname(), ts: Date.now() });
  await writeFile(`${marker}.lock`, held);
  const root = join(dir, "vault");
  await mkdir(root);
  const wait = Atomics.wait;
  let slept = 0;
  Atomics.wait = ((cell: Int32Array, index: number, value: number, ms: number) => {
    slept += ms;
    return wait(cell, index, value, ms);
  }) as typeof Atomics.wait;
  t.after(() => {
    Atomics.wait = wait;
  });
  noteVaultRootPresent(root);
  assert.ok(slept > 0 && slept <= 100, `slept ${slept} ms`);
  assert.equal(await readFile(`${marker}.lock`, "utf8"), held, "a live holder's lock is left alone");
  assert.equal(existsSync(marker), false, "nothing was written without the lock");
  await rm(`${marker}.lock`);
  noteVaultRootPresent(root);
  assert.ok(JSON.parse(await readFile(marker, "utf8"))[root]);
});

test("#1659: a history that keeps losing this root reports a concurrent-update conflict", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bastra-root-history-conflict-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previous = process.env.BASTRA_VAULT_ROOTS_PATH;
  const marker = join(dir, "vault-roots.json");
  process.env.BASTRA_VAULT_ROOTS_PATH = marker;
  const other = join(dir, "other-vault");
  const stale = JSON.stringify({ [other]: { first_seen: "2026-11-18T00:00:00.000Z" } });
  const realRename = fs.renameSync;
  // Every rename of ours is immediately overwritten by another writer's stale copy.
  fs.renameSync = (from: fs.PathLike, to: fs.PathLike) => {
    realRename(from, to);
    fs.writeFileSync(to, stale);
  };
  syncBuiltinESMExports();
  t.after(() => {
    fs.renameSync = realRename;
    syncBuiltinESMExports();
    if (previous === undefined) delete process.env.BASTRA_VAULT_ROOTS_PATH;
    else process.env.BASTRA_VAULT_ROOTS_PATH = previous;
  });
  const root = join(dir, "vault");
  await mkdir(root);
  const err = await ensureVaultDir(root, root).then(
    () => null,
    (e: unknown) => e
  );
  assert.ok(err instanceof VaultRootHistoryError);
  assert.equal(err.code, "VAULT_ROOT_HISTORY_UNAVAILABLE");
  assert.equal(err.cause, "conflict");
  assert.match(err.message, /other processes/);
  assert.equal(await readFile(marker, "utf8"), stale, "the other writer's history is left as it is");
});
