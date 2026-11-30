import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { pidAlive } from "../utils/tick-cache";

export interface FollowTarget {
  client: "claude" | "codex";
  sessionId: string;
  transcript: string | null;
}
interface SessionRecord {
  sessionId?: string;
  surfaceId?: string;
  transcriptPath?: string;
  updatedAt?: number;
  hookEventName?: string;
  pid?: number;
  pidStartSeconds?: number;
}

interface SessionStore {
  sessions?: Record<string, SessionRecord | null>;
  activeSessionsBySurface?: Record<string, SessionRecord | null>;
}

type Stores = Partial<Record<FollowTarget["client"], SessionStore>>;
type Candidate = FollowTarget & { at: number; record: SessionRecord | null | undefined };
const execFileAsync = promisify(execFile);

async function codexSessionEnded(record: SessionRecord | null | undefined): Promise<boolean> {
  if (record?.hookEventName === "SessionEnd") return true;
  const pid = record?.pid;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) return false;
  if (!pidAlive(pid)) return true;
  const startedAt = record?.pidStartSeconds;
  if (!Number.isFinite(startedAt)) return false;

  // A reused PID is a different process generation. cmux timestamps the original process in Unix seconds.
  try {
    const { stdout } = await execFileAsync("ps", ["-p", String(pid), "-o", "stat=", "-o", "lstart="], {
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
      timeout: 500,
    });
    const [state, ...date] = stdout.trim().split(/\s+/);
    const started = Date.parse(`${date.join(" ")} UTC`) / 1000;
    return state?.startsWith("Z") === true || (Number.isFinite(started) && started !== startedAt);
  } catch {
    return !pidAlive(pid);
  }
}

async function liveTarget(candidate: Candidate): Promise<FollowTarget | null> {
  const { client, sessionId, transcript, record } = candidate;
  if (client === "codex" && (await codexSessionEnded(record))) return null;
  return { client, sessionId, transcript };
}

/** The session cmux last recorded for this surface, across both clients. Newest record wins. */
export async function sessionForSurface(stores: Stores, surface: string): Promise<FollowTarget | null> {
  const key = surface.toLowerCase();
  let best: Candidate | null = null;
  for (const client of ["claude", "codex"] as const) {
    const store = stores[client];
    const records = Object.values(store?.sessions ?? {})
      .filter(
        (r): r is SessionRecord =>
          typeof r?.sessionId === "string" && typeof r.surfaceId === "string" && r.surfaceId.toLowerCase() === key
      )
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    // cmux marks the session that currently owns a surface; older records for it are history.
    const active = Object.entries(store?.activeSessionsBySurface ?? {}).find(([id]) => id.toLowerCase() === key)?.[1];
    const record = records.find((r) => r.sessionId === active?.sessionId) ?? (active ? null : records[0]);
    const sessionId = record?.sessionId ?? active?.sessionId,
      at = Math.max(record?.updatedAt ?? 0, active?.updatedAt ?? 0);
    if (typeof sessionId !== "string" || !/^[a-zA-Z0-9_-]+$/.test(sessionId) || (best && best.at >= at)) continue;
    best = {
      client,
      sessionId,
      transcript: typeof record?.transcriptPath === "string" ? record.transcriptPath : null,
      at,
      record,
    };
  }
  // Check the winner only. Once the most recent session ends, an older record is still history.
  return best ? liveTarget(best) : null;
}

/** Follows one cmux pane: whichever tab is selected there, and whichever session runs in it. */
export class PaneFollower {
  private surface: string | null = null;
  private target: FollowTarget | null = null;
  private checkedAt = 0;
  constructor(
    readonly workspace: string,
    readonly pane: string,
    readonly home = os.homedir()
  ) {}
  private selected(): Promise<string | null> {
    return new Promise((resolve) =>
      execFile(
        "cmux",
        ["--json", "--id-format", "uuids", "list-panes", "--workspace", this.workspace],
        { timeout: 3000 },
        (err, stdout) => {
          if (err) return resolve(this.surface); // cmux busy: keep the last known tab
          try {
            const result: { panes?: { id?: unknown; selected_surface_id?: unknown }[] } = JSON.parse(stdout);
            const pane = result.panes?.find((p) => String(p.id).toLowerCase() === this.pane.toLowerCase());
            resolve(typeof pane?.selected_surface_id === "string" ? pane.selected_surface_id : null);
          } catch {
            resolve(this.surface);
          }
        }
      )
    );
  }
  async poll(now = Date.now()): Promise<FollowTarget | null> {
    if (now - this.checkedAt < 1000) return this.target;
    this.checkedAt = now;
    this.surface = await this.selected();
    if (!this.surface) {
      this.target = null;
      return null;
    }
    const stores: Stores = {};
    for (const client of ["claude", "codex"] as const) {
      try {
        stores[client] = JSON.parse(
          await readFile(path.join(this.home, ".cmuxterm", client + "-hook-sessions.json"), "utf8")
        );
      } catch {
        /* client not in use */
      }
    }
    this.target = await sessionForSurface(stores, this.surface);
    return this.target;
  }
}
