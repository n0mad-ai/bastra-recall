import { bastraDataDir } from "./platform-paths.js";
/**
 * #892: the one guard every writer under the vault root goes through before it
 * creates a directory there.
 *
 * `mkdir(dir, { recursive: true })` under a vault whose drive is not mounted
 * does not fail: it recreates the whole path, root included, on the parent
 * filesystem. From then on the vault "exists" again, empty, and `/health` and
 * recall stop reporting `vault_missing` — while every memory is on the drive
 * that is not there. The vault lives on a cloud mount (Google Drive) for real
 * users, and a daemon started at login can come up before that mount does.
 *
 * So the decisive question is "has this vault root ever been present?", and it
 * has to survive a restart. A marker inside the vault would vanish with the
 * mount, so the answer lives OUTSIDE it, in the daemon's own state:
 * `~/.bastra/vault-roots.json` maps each vault path to when it was first seen
 * present. A root that is missing now but listed there is a missing mount, and
 * nothing is created. A root never seen is a vault that does not exist yet:
 * only a writer that legitimately makes a vault (a save, `createVaultAt`)
 * passes `createRoot` and may create it; the side writers (locks, audit log,
 * usage sidecar, curator state, embeddings, journals, documents) never do.
 * Even then the root is made non-recursively, only under a parent that
 * exists: on a machine that never saw the path, a missing parent is the
 * likeliest sign of an unmounted drive, so the first save stops instead of
 * building the path on the boot disk. `createVaultAt` (install, wizard) makes
 * the parent chain itself first — the user named that path explicitly.
 *
 * Escape hatch for a vault deliberately moved or deleted: create the folder
 * again (by hand), or point bastra at the new path. A present root is all the
 * guard asks for; the old entry in the marker file is then simply true again.
 */
import {
  closeSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export class VaultRootMissingError extends Error {
  readonly code = "VAULT_MISSING";
  constructor(
    readonly vaultRoot: string,
    readonly firstSeen: string | null,
    missingParent?: string
  ) {
    super(
      missingParent
        ? `the vault at ${vaultRoot} cannot be created: its parent directory ${missingParent} does not exist ` +
            `(often a drive that is not mounted). Refusing to create the path; mount the drive or create the parent directory first.`
        : firstSeen
          ? `the vault at ${vaultRoot} is missing — it was present before (first seen ${firstSeen}) but is not now ` +
            `(unmounted drive, dropped network share). Refusing to recreate it; remount it and retry. ` +
            `If the vault was moved or deleted on purpose, create the folder again or point bastra at the new path.`
          : `the vault at ${vaultRoot} is missing — nothing has been saved there yet, or the drive holding it is not mounted. ` +
            `Refusing to create it from here; a save creates a new vault.`
    );
    this.name = "VaultRootMissingError";
  }
}

export type VaultRootHistoryCause = "corrupt" | "unwritable" | "conflict" | "locked" | "unknown";

/** Two sentences: the marker file, the cause (when known) and the repair. */
export class VaultRootHistoryError extends Error {
  readonly code = "VAULT_ROOT_HISTORY_UNAVAILABLE";
  constructor(
    readonly markerPath: string,
    readonly cause: VaultRootHistoryCause = "unknown"
  ) {
    const dir = dirname(markerPath);
    super(
      cause === "corrupt"
        ? `Bastra refuses every vault write: the vault-root history ${markerPath} is empty or corrupt. If the vault is mounted, delete that file; it is rewritten on the next save.`
        : cause === "unwritable"
          ? `Bastra refuses every vault write: the vault-root history ${markerPath} cannot be written. Fix the permissions of ${dir}; the file is rewritten on the next save.`
          : cause === "conflict"
            ? `Bastra refused this vault write: other processes kept replacing the vault-root history ${markerPath} while this vault was being recorded. Retry the save; the file itself is intact.`
            : cause === "locked"
              ? `Bastra refused this vault write: another process held the lock ${historyLockPath(markerPath)} on the vault-root history ${markerPath} too long. Retry the save; if no Bastra process is running, delete that lock file.`
              : `Bastra refuses every vault write: the vault-root history ${markerPath} is empty or corrupt, or ${dir} is not writable. If the vault is mounted, delete that file (it is rewritten on the next save); otherwise fix the permissions of ${dir}.`
    );
    this.name = "VaultRootHistoryError";
  }
}

type RootEntry = { first_seen: string };

/**
 * A test process that did not choose a marker file gets a throwaway one, so a
 * suite run never writes its temp vaults into the developer's `~/.bastra` —
 * the same `NODE_TEST_CONTEXT` default as the daemon's `testRunLogDir()`.
 */
let testRootsPath: string | undefined;
export function vaultRootsPath(): string {
  const chosen = process.env.BASTRA_VAULT_ROOTS_PATH;
  if (chosen) return chosen;
  if (process.env.NODE_TEST_CONTEXT) {
    testRootsPath ??= join(mkdtempSync(join(tmpdir(), "bastra-test-vault-roots-")), "vault-roots.json");
    return testRootsPath;
  }
  return join(bastraDataDir(), "vault-roots.json");
}

/** Null means unreadable or corrupt; only ENOENT means no history yet. */
function readRoots(): Map<string, RootEntry> | null {
  let raw: string;
  try {
    raw = readFileSync(vaultRootsPath(), "utf8");
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? new Map() : null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const roots = new Map<string, RootEntry>();
    for (const [key, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object" || typeof (value as RootEntry).first_seen !== "string") return null;
      roots.set(key, { first_seen: (value as RootEntry).first_seen });
    }
    return roots;
  } catch {
    return null;
  }
}

/** Why {@link readRoots} returned null: a file that reads fine but does not
 * parse is corrupt; a read that fails (not ENOENT) leaves the cause open. */
function historyReadError(): VaultRootHistoryError {
  let cause: VaultRootHistoryCause = "corrupt";
  try {
    readFileSync(vaultRootsPath(), "utf8");
  } catch {
    cause = "unknown";
  }
  return new VaultRootHistoryError(vaultRootsPath(), cause);
}

/** Throws the guard's {@link VaultRootHistoryError} when the root history is
 * unreadable or corrupt — for a caller that must stop before its own writes. */
export function assertVaultRootHistory(): void {
  if (!readRoots()) throw historyReadError();
}

/** Roots this process has seen present (and recorded, as far as it could). */
const seen = new Set<string>();
const persisted = new Set<string>();

/** A missing path may have been recorded with another spelling on a
 * case-insensitive macOS/Windows volume. False STOP on a case-sensitive volume
 * is safer than recreating a known vault on its unmounted parent filesystem. */
function sameRootKey(a: string, b: string): boolean {
  return (
    a === b || ((process.platform === "darwin" || process.platform === "win32") && a.toLowerCase() === b.toLowerCase())
  );
}

function firstSeenIn(roots: Map<string, RootEntry>, key: string): string | null {
  for (const [stored, entry] of roots) if (sameRootKey(stored, key)) return entry.first_seen;
  return null;
}

function seenThisRun(key: string): boolean {
  for (const stored of seen) if (sameRootKey(stored, key)) return true;
  return false;
}

/** Temporary library/benchmark vaults have process-local history, never an
 * implicit write to the user's home. An explicit marker keeps durable history
 * even there (as does the isolated test runner). Compare physical paths so a
 * symlink under /tmp onto a persistent vault still gets recorded. */
function persistsRoot(root: string): boolean {
  if (process.env.BASTRA_VAULT_ROOTS_PATH || process.env.NODE_TEST_CONTEXT) return true;
  const physical = (path: string): string => {
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  };
  const key = physical(root);
  const tempRoots = [tmpdir(), ...(process.platform === "win32" ? [] : ["/tmp"])];
  return !tempRoots.some((dir) => {
    const temp = physical(dir);
    if (dirname(temp) === temp) return false; // TMPDIR=/ must not disable all history
    const child = relative(temp, key);
    return child === "" || (child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child));
  });
}

/**
 * When this vault root was first seen present, from this process or the
 * marker file; null for a root never seen. A path, not an id: the question is
 * whether THIS path ever held a vault.
 */
export function vaultRootFirstSeen(vaultRoot: string): string | null {
  const key = resolve(vaultRoot);
  const roots = readRoots();
  return (roots && firstSeenIn(roots, key)) || (seenThisRun(key) ? "earlier in this run" : null);
}

/**
 * Record that this vault root is present. Once per root and process; the file
 * is written only when the root is not listed yet. Best-effort: a state dir
 * that cannot be written leaves the in-process knowledge, which is what the
 * guard had before the marker existed.
 */
export function noteVaultRootPresent(vaultRoot: string): void {
  recordVaultRoot(vaultRoot);
}

/** #1659: how often a registration re-merges after another process replaced
 * the history with a copy that lacks this root. Under the lock below this only
 * happens with a writer that ignores the lock. */
const RECORD_ATTEMPTS = 5;

/** #1659: the lock file next to the history that serializes read, merge and
 * rename across processes. */
function historyLockPath(markerPath: string): string {
  return `${markerPath}.lock`;
}

/** How long a writer waits for the lock in total. The holder only
 * reads, merges and renames one small file, so a longer wait means a hung or
 * stuck holder; the save then stops with cause "locked" instead of hanging. */
const LOCK_WAIT_MS = 2_000;
/** #1827: the wait of the synchronous {@link noteVaultRootPresent}, which
 * blocks the thread. It outlasts a healthy holder; a missed note is retried on
 * the next call, and no writer proceeds before its root is recorded. */
const NOTE_LOCK_WAIT_MS = 50;
/** Only fall back to age when the owner cannot be identified locally. A
 * suspended local writer may resume and rename its old copy at any time. */
const LOCK_STALE_MS = 30_000;
const sleepCell = new Int32Array(new SharedArrayBuffer(4));

/** True when the lock at `path` (last modified `mtimeMs`) belongs to no
 * running holder. Unreadable or unparsable content (a holder that died between
 * create and write) is judged by age alone. */
function lockAbandoned(path: string, mtimeMs: number): boolean {
  const expired = Date.now() - mtimeMs > LOCK_STALE_MS;
  let owner: { pid?: unknown; host?: unknown };
  try {
    owner = JSON.parse(readFileSync(path, "utf8")) as { pid?: unknown; host?: unknown };
  } catch {
    return expired;
  }
  if (owner?.host !== hostname() || typeof owner.pid !== "number" || !Number.isSafeInteger(owner.pid) || owner.pid <= 0)
    return expired;
  try {
    process.kill(owner.pid, 0);
    return false;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "ESRCH" || (code !== "EPERM" && expired);
  }
}

/** One reclaimer per inode. Moving the lock aside would briefly expose a
 * replacement lock to a third writer. Pin the inode, then recheck both the
 * owner (inode reuse) and the path before removing it. */
function reclaimLock(path: string, ino: number): boolean {
  const claim = `${path}.stale-${ino}`;
  try {
    linkSync(path, claim);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EEXIST") return false;
    throw err;
  }
  try {
    const pinned = lstatSync(claim);
    if (!pinned.isFile() || pinned.ino !== ino || !lockAbandoned(claim, pinned.mtimeMs)) return false;
    if (lstatSync(path, { throwIfNoEntry: false })?.ino !== ino) return false;
    unlinkSync(path);
    return true;
  } finally {
    unlinkSync(claim);
  }
}

/**
 * Run `fn` while holding the history lock, in one attempt without waiting.
 * Returns "locked" when the lock is held or was only just reclaimed; the
 * caller waits and tries again. `fn` is synchronous, so the lock is never held
 * across an await. Filesystem errors other than a held lock propagate.
 */
function withHistoryLock<T>(markerPath: string, fn: () => T): T | "locked" {
  const path = historyLockPath(markerPath);
  let fd: number;
  try {
    fd = openSync(path, "wx", 0o600);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    // Never follow symlinks, read a FIFO or move a directory on takeover.
    const held = lstatSync(path, { throwIfNoEntry: false });
    if (held && !held.isFile()) throw new Error("expected a regular history lock file");
    if (held && lockAbandoned(path, held.mtimeMs)) reclaimLock(path, held.ino);
    return "locked";
  }
  try {
    const ino = fstatSync(fd).ino;
    writeFileSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), ts: Date.now() }));
    // A suspended creator can outlive an empty lock's expiry. A reclaimer
    // already checking that empty file holds a second link until it finishes.
    const current = lstatSync(path, { throwIfNoEntry: false });
    if (current?.ino !== ino || current.nlink !== 1) return "locked";
    return fn();
  } finally {
    try {
      if (lstatSync(path, { throwIfNoEntry: false })?.ino === fstatSync(fd).ino) unlinkSync(path);
    } catch {
      // already gone or unreadable; the next holder judges it by owner and age
    } finally {
      closeSync(fd);
    }
  }
}

type RecordOutcome = "recorded" | "failed" | "conflict" | "locked";

const lockRetryMs = (): number => 5 + Math.floor(Math.random() * 10);

/** {@link recordVaultRootOnce} until the lock is had, blocking the thread. */
function recordVaultRoot(vaultRoot: string): RecordOutcome {
  const until = performance.now() + NOTE_LOCK_WAIT_MS;
  for (;;) {
    const outcome = recordVaultRootOnce(vaultRoot);
    if (outcome !== "locked" || performance.now() >= until) return outcome;
    Atomics.wait(sleepCell, 0, 0, lockRetryMs());
  }
}

/** The same for a writer: it waits longer and leaves the event loop free (#1827). */
async function recordVaultRootForWrite(vaultRoot: string): Promise<RecordOutcome> {
  const until = performance.now() + LOCK_WAIT_MS;
  for (;;) {
    const outcome = recordVaultRootOnce(vaultRoot);
    if (outcome !== "locked" || performance.now() >= until) return outcome;
    await sleep(lockRetryMs());
  }
}

/**
 * One attempt at {@link noteVaultRootPresent}, with its outcome. A root already listed needs
 * no lock. Otherwise read, merge and rename run under the history lock, so a
 * concurrent registration cannot rename a stale copy over this one (#1659).
 * The read-back after each rename stays as a backstop against a writer that
 * ignores the lock; "conflict" means the root kept disappearing although every
 * write succeeded, "locked" that another process has the lock.
 */
function recordVaultRootOnce(vaultRoot: string): RecordOutcome {
  const key = resolve(vaultRoot);
  seen.add(key);
  if (persisted.has(key) || !persistsRoot(key)) return "recorded";
  const firstSeen = new Date().toISOString();
  try {
    const listed = readRoots();
    if (!listed) return "failed"; // never overwrite a corrupt history with one entry
    if (listed.has(key)) {
      persisted.add(key);
      return "recorded";
    }
    const path = vaultRootsPath();
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    return withHistoryLock(path, () => {
      for (let writes = 0; ; writes++) {
        const roots = readRoots();
        if (!roots) return "failed";
        if (roots.has(key)) {
          persisted.add(key);
          return "recorded";
        }
        if (writes === RECORD_ATTEMPTS) return "conflict";
        roots.set(key, { first_seen: firstSeen });
        const tmp = `${path}.tmp-${process.pid}`;
        writeFileSync(tmp, JSON.stringify(Object.fromEntries(roots), null, 2) + "\n", {
          encoding: "utf8",
          mode: 0o600,
        });
        renameSync(tmp, path);
      }
    });
  } catch {
    return "failed"; // best-effort, see noteVaultRootPresent
  }
}

/** True when the root is a directory right now; records it when it is. */
export function vaultRootPresent(vaultRoot: string): boolean {
  try {
    if (!statSync(vaultRoot).isDirectory()) return false;
  } catch {
    return false;
  }
  noteVaultRootPresent(vaultRoot);
  return true;
}

async function inspectRoot(vaultRoot: string, root: string, createRoot: boolean) {
  const roots = readRoots();
  if (!roots) throw historyReadError();
  const present = await stat(root).then(
    (st) => {
      if (!st.isDirectory()) throw new Error(`the vault path ${vaultRoot} is not a directory`);
      return true;
    },
    (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT" || err.code === "ENOTDIR") return false;
      throw err;
    }
  );
  if (!present) {
    const firstSeen = firstSeenIn(roots, root) ?? (seenThisRun(root) ? "earlier in this run" : null);
    if (firstSeen || !createRoot) throw new VaultRootMissingError(vaultRoot, firstSeen);
  }
  return { roots, present };
}

/** The root check for a save preview. It neither creates nor marks a root. */
export async function assertVaultCanStartSave(vaultRoot: string): Promise<void> {
  const root = resolve(vaultRoot);
  const { present } = await inspectRoot(vaultRoot, root, true);
  if (present) return;
  const parent = dirname(root);
  if (!(await stat(parent).catch(() => null))?.isDirectory()) {
    throw new VaultRootMissingError(vaultRoot, null, parent);
  }
}

/**
 * Create `dir` (recursively) under `vaultRoot` — the replacement for every
 * `mkdir(dir, { recursive: true })` under the vault. `dir` may be the root
 * itself. A missing root is created only with `createRoot`, only when it was
 * never seen present, and only when its parent directory exists; otherwise
 * this throws a {@link VaultRootMissingError} and creates nothing.
 */
export async function ensureVaultDir(
  vaultRoot: string,
  dir: string,
  opts: { createRoot?: boolean } = {}
): Promise<void> {
  const root = resolve(vaultRoot);
  const target = resolve(dir);
  const child = relative(root, target);
  if (child === ".." || child.startsWith(`..${sep}`) || isAbsolute(child)) {
    throw new Error(`directory ${dir} is outside vault root ${vaultRoot}`);
  }
  const { roots, present } = await inspectRoot(vaultRoot, root, opts.createRoot === true);
  if (!roots.has(root)) persisted.delete(root); // marker removed since this process last wrote it
  if (!present) {
    // Only this explicit first-create path may make the root, and only one
    // level: a missing parent is an unmounted drive until proven otherwise.
    try {
      await mkdir(root);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT")
        throw new VaultRootMissingError(vaultRoot, null, dirname(root));
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  await mkdirChildren(vaultRoot, root, child);
  if (!(await stat(root).catch(() => null))?.isDirectory()) {
    throw new VaultRootMissingError(vaultRoot, vaultRootFirstSeen(vaultRoot));
  }
  await assertRootRecorded(root);
}

/** Non-recursive children cannot recreate the root if its mount vanishes
 * between the stat in {@link ensureVaultDir} and a later mkdir. */
async function mkdirChildren(vaultRoot: string, root: string, child: string): Promise<void> {
  let current = root;
  for (const part of child ? child.split(sep) : []) {
    current = join(current, part);
    try {
      await mkdir(current);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT")
        throw new VaultRootMissingError(vaultRoot, vaultRootFirstSeen(vaultRoot));
      if ((err as NodeJS.ErrnoException).code !== "EEXIST" || !(await stat(current)).isDirectory()) throw err;
    }
  }
}

/** A writer under a persisted root proceeds only once the history lists it. */
async function assertRootRecorded(root: string): Promise<void> {
  const recorded = await recordVaultRootForWrite(root);
  if (persistsRoot(root) && !readRoots()?.has(root))
    throw new VaultRootHistoryError(
      vaultRootsPath(),
      recorded === "conflict" || recorded === "locked" ? recorded : "unwritable"
    );
}
