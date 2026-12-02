import { SettingsReadLate, readSettingsRecordOffThread } from "../settings-record-thread.js";
import { bastraDataDir } from "../platform-paths.js";
/**
 * Deterministic file-size check in the PreToolUse hook (Daniel, 19.07.2026).
 *
 * The convention (~500 code lines as a guide, >800 for critical review;
 * tests 700/1000) previously depended on the agent remembering it while
 * writing. Feature work repeatedly displaced that consideration, so the hook
 * measures source lines without comments or blank lines before each edit.
 *
 * A compact `<file-size-check>` block makes the measurement available without
 * relying on recall. Pure stdlib, bounded input, kill switch BASTRA_SIZE_CHECK=off.
 *
 * The guide is not a limit: a coherent, justified larger file is fine. The
 * note asks for a modularization review before substantial growth, never
 * an automatic split or a blanket growth ban.
 */
import { constants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { envOff } from "../env.js";
import { escapeAttr } from "../escape-attr.js";
import { countCodeLines } from "../source-line-count/index.js";

const CODE_EXTS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".tsx",
  ".py",
  ".swift",
  ".rs",
  ".go",
  ".css",
  ".scss",
  ".vue",
  ".svelte",
]);
/** Generated blobs / bundles are none of the convention's business. */
const MAX_BYTES = 2 * 1024 * 1024;
// O_NOCTTY: the path may name a terminal device, which is opened before its
// type is known; the daemon must not take it as its controlling terminal.
const NONBLOCKING_TEXT = {
  encoding: "utf8",
  flag: constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOCTTY ?? 0),
} as const;

/**
 * Throwaway contexts the convention does not apply to (#280).
 *
 * Reported case: `webui/mindspace-lab-anims.js` sits at ~1299 lines, so every
 * single edit to it got "over the 800-line ceiling — do NOT grow this file
 * further". Arithmetically correct, wrong advice: it is an animation sandbox
 * that gets deleted, not a module anyone will maintain. The only escape was
 * the all-or-nothing BASTRA_SIZE_CHECK=off, which also silences the check for
 * the real files edited in the same session.
 *
 * Segments are matched WHOLE, so `collaboration/` or `labels/` keep the
 * convention. The basename rule is delimiter-bounded for the same reason —
 * `collab-view.ts` and `foo-labels.ts` must not slip through.
 *
 * They are also matched only BELOW the project anchor (the hook's `cwd`):
 * meant are project-internal throwaway directories. A checkout that merely
 * lives under `~/labs/myapp` or `~/scratch/myapp` would otherwise exempt every
 * file it contains — a silent, un-overridable off switch for the whole project.
 */
const SANDBOX_SEGMENT = /^(sandbox(es)?|labs?|prototypes?|scratch|experiments?)$/;

/** Deliberately WITHOUT `prototype`: as a directory it means throwaway, as a
 *  file-name token it is usually production code about `Object.prototype`
 *  (`prototype-utils.ts`), and exempting that silently would be the one way
 *  this change could hurt. */
const SANDBOX_BASENAME = /(^|[-_.])(sandbox|lab|scratch|experiments?)([-_.]|$)/;

/**
 * True when a path sits in a throwaway context and the size convention should
 * not fire at all. Full exemption, not a raised ceiling: a bigger number would
 * only postpone the same wrong advice, and the agent would still have to argue
 * with a block it cannot act on. Sandbox code has no future readers, which is
 * the entire cost the convention is protecting against.
 *
 * `exemptPaths` comes from cli-settings `size.exemptPaths` (see
 * readSizeSettings) and is matched as a plain case-insensitive substring of
 * the normalized path — no glob engine on purpose, the hook has a 250 ms
 * budget and "webui/mindspace" is the shape users actually write.
 *
 * `cwd` is the project anchor the hook already passes to its skip gate; the
 * directory-segment rule only looks below it (see SANDBOX_SEGMENT).
 */
export function isSizeExemptPath(filePath: string, exemptPaths: string[] = [], cwd?: string): boolean {
  const norm = filePath.replace(/\\/g, "/").toLowerCase();
  for (const raw of exemptPaths) {
    const needle = raw.replace(/\\/g, "/").trim().toLowerCase();
    if (needle.length > 0 && norm.includes(needle)) return true;
  }
  const segments = norm.split("/");
  if (SANDBOX_BASENAME.test(segments[segments.length - 1] ?? "")) return true;
  return dirSegmentsBelow(norm, cwd).some((seg) => SANDBOX_SEGMENT.test(seg));
}

/** Directory segments of an already normalized (lowercase, forward-slash) path
 *  that lie strictly below the project anchor. Without an anchor — or for a
 *  file outside it — every directory segment is used: there is nothing to tell
 *  a project directory from one of its ancestors. */
function dirSegmentsBelow(norm: string, cwd?: string): string[] {
  const anchor = (cwd ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const below = anchor.length > 0 && norm.startsWith(`${anchor}/`) ? norm.slice(anchor.length + 1) : norm;
  return below.split("/").slice(0, -1);
}

export interface SizeThresholds {
  guide: number;
  critical: number;
}

/** Convention thresholds for a path, or null when the path is exempt — by file
 *  type (docs, configs, lockfiles, generated code — anything non-code) or by
 *  throwaway context (#280, see isSizeExemptPath).
 *  Guide value resolves env > cli-settings (size.guide — written by the
 *  onboarding interview / `bastra config set size.guide N`) > built-in 500.
 *  `settings` is the pre-read settings size block (see readSizeSettings),
 *  `cwd` the project anchor for the throwaway-directory rule. */
export function thresholdsFor(
  filePath: string,
  settings: { guide?: number; critical?: number; exemptPaths?: string[] } = {},
  cwd?: string
): SizeThresholds | null {
  const ext = extname(filePath).toLowerCase();
  if (!CODE_EXTS.has(ext)) return null;
  // Before the test-file branch: a sandbox test file is just as throwaway.
  if (isSizeExemptPath(filePath, settings.exemptPaths, cwd)) return null;
  const base = basename(filePath).toLowerCase();
  const isTest = /\.(test|spec)\./.test(base) || filePath.includes("__tests__");
  if (isTest) return { guide: 700, critical: 1000 }; // test files keep the fixed convention
  const guide = envNum("BASTRA_SIZE_GUIDE", numOr(settings.guide, 500));
  const critical = Math.max(guide, envNum("BASTRA_SIZE_CRITICAL", numOr(settings.critical, 800)));
  return { guide, critical };
}

function numOr(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 100 && v <= 5000 ? Math.round(v) : fallback;
}

function envNum(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.round(v) : fallback;
}

type SizeSettings = { guide?: number; critical?: number; exemptPaths?: string[] };

/** Der User-Richtwert aus ~/.bastra/cli-settings.json — bewusst ein eigener
 *  Mini-Read (pure stdlib, DB zuerst) statt settings.ts-Import: der Hook hat 250 ms
 *  Budget und braucht exakt zwei Zahlen. Fehler → leeres Objekt. */
export async function readSizeSettings(settingsPath?: string): Promise<SizeSettings> {
  return (await sizeSettingsBefore(settingsPath, Infinity)) ?? {};
}

/** {@link readSizeSettings} within a deadline (#1650): the database read runs
 *  off the event loop; null when it has not answered by `deadline`. */
async function sizeSettingsBefore(
  settingsPath: string = join(bastraDataDir(), "cli-settings.json"),
  deadline: number
): Promise<SizeSettings | null> {
  try {
    const fromDatabase = await readSettingsRecordOffThread(settingsPath, deadline);
    const parsed = JSON.parse(
      fromDatabase === undefined ? await readFile(settingsPath, NONBLOCKING_TEXT) : (fromDatabase ?? "{}")
    ) as {
      size?: { guide?: unknown; critical?: unknown; exemptPaths?: unknown };
    };
    // Non-strings and blanks are dropped rather than rejected: a broken entry
    // must not take the two numbers down with it (#280).
    const exemptPaths = Array.isArray(parsed.size?.exemptPaths)
      ? parsed.size.exemptPaths.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      : [];
    return {
      ...(typeof parsed.size?.guide === "number" ? { guide: parsed.size.guide } : {}),
      ...(typeof parsed.size?.critical === "number" ? { critical: parsed.size.critical } : {}),
      ...(exemptPaths.length > 0 ? { exemptPaths } : {}),
    };
  } catch (error) {
    return error instanceof SettingsReadLate ? null : {};
  }
}

/** The injected note, or null while the file is comfortably under the guide.
 * Fires from ~90 % so responsibilities can be reviewed before substantial growth. */
export function formatSizeNote(filePath: string, lines: number, t: SizeThresholds): string | null {
  if (lines < Math.floor(t.guide * 0.9)) return null;
  const level = lines > t.critical ? "critical" : "guide";
  const msg =
    level === "critical"
      ? `over the ~${t.critical} code-line review threshold (comments and blank lines excluded) — review whether coherent responsibilities should become separate modules before substantial growth; explain why splitting or keeping this file is appropriate. This is a review prompt, not a growth ban.`
      : `at/near the ~${t.guide} code-line guide (comments and blank lines excluded) — before noticeable growth, review modularization; a coherent, justified larger file is fine. Split by responsibilities, not line counts.`;
  return `<file-size-check file="${escapeAttr(basename(filePath))}" lines="${lines}" level="${level}">${msg}</file-size-check>`;
}

/** Read size for each step of {@link readBoundedText}; between steps the deadline is checked. */
const READ_CHUNK = 256 * 1024;

/**
 * #1650: the text of a regular file of at most MAX_BYTES bytes, else null.
 * Anything else (FIFO, device, directory — also behind a symlink) is closed
 * again unread: the non-blocking open returns at once even for a FIFO without
 * a writer, and the type is checked on the opened descriptor, so no swap of
 * the path between a check and the open can slip past it (CodeQL
 * js/file-system-race, alert 243). The byte limit holds even if the file grows
 * after that check. Past `deadline` reading stops; the handle is closed in
 * every case.
 */
async function readBoundedText(filePath: string, deadline: number): Promise<string | null> {
  const handle = await open(filePath, NONBLOCKING_TEXT.flag);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_BYTES) return null;
    // One byte more than expected: filling it means the file grew meanwhile.
    const buf = Buffer.allocUnsafe(info.size + 1);
    let filled = 0;
    while (filled < buf.length) {
      if (Date.now() >= deadline) return null;
      const { bytesRead } = await handle.read(buf, filled, Math.min(READ_CHUNK, buf.length - filled), filled);
      if (bytesRead === 0) return buf.toString("utf8", 0, filled);
      filled += bytesRead;
    }
    return null;
  } finally {
    await handle.close();
  }
}

/** Measure + format in one step — the hook's entry point. Never throws:
 *  a new/unreadable file simply has nothing to warn about. */
/**
 * #1538: `deadline` (epoch ms) bounds the note inside a hook budget. Past it the
 * answer is null — the lane continues without the note, as on any error. The
 * waits (settings, file read) are raced against it and stop at it (#1650);
 * the synchronous line scan starts only before it and is itself bounded by
 * MAX_BYTES.
 */
export async function fileSizeNote(
  filePath: string,
  settingsPath?: string,
  cwd?: string,
  deadline = Infinity
): Promise<string | null> {
  if (envOff("BASTRA_SIZE_CHECK") || Date.now() >= deadline) return null;
  const note = async (): Promise<string | null> => {
    const settings = await sizeSettingsBefore(settingsPath, deadline);
    const t = settings && thresholdsFor(filePath, settings, cwd);
    if (!t || Date.now() >= deadline) return null;
    const raw = await readBoundedText(filePath, deadline);
    if (raw === null || Date.now() >= deadline) return null;
    return formatSizeNote(filePath, countCodeLines(raw, extname(filePath).toLowerCase()), t);
  };
  if (deadline === Infinity) return note().catch(() => null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      note(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()));
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
