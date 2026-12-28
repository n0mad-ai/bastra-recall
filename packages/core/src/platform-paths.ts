/** Host paths shared by the daemon, hooks and installers. Vault-local .bastra
 * directories are intentionally separate from this host-level data directory. */
import { lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, posix, resolve, win32 } from "node:path";

export interface HostPathOptions {
  platform?: NodeJS.Platform;
  home?: string;
  env?: NodeJS.ProcessEnv;
}

export function hostPaths(opts: HostPathOptions = {}) {
  const platform = opts.platform ?? process.platform;
  const home = opts.home ?? homedir();
  const env = opts.env ?? process.env;
  const path = platform === "win32" ? win32 : posix;
  const roaming = env.APPDATA || path.join(home, "AppData", "Roaming");
  const local = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const claudeDesktopDir =
    platform === "win32"
      ? path.join(roaming, "Claude")
      : platform === "darwin"
        ? path.join(home, "Library", "Application Support", "Claude")
        : path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "Claude");
  // These clients use home-directory dotfiles on Windows too, not AppData.
  const codexDir = env.CODEX_HOME || path.join(home, ".codex");
  return {
    dataDir: platform === "win32" ? path.join(local, "Bastra") : path.join(home, ".bastra"),
    claudeDesktopDir,
    claudeDesktopConfig: path.join(claudeDesktopDir, "claude_desktop_config.json"),
    claudeCodeConfig: path.join(home, ".claude.json"),
    claudeCodeSettings: path.join(home, ".claude", "settings.json"),
    cursorDir: path.join(home, ".cursor"),
    cursorConfig: path.join(home, ".cursor", "mcp.json"),
    codexDir,
    codexConfig: path.join(codexDir, "config.toml"),
    codexHooks: path.join(codexDir, "hooks.json"),
  };
}

/** Keep the optional home argument for callers that already isolate state. */
export function bastraDataDir(home: string = homedir(), opts: Omit<HostPathOptions, "home"> = {}): string {
  return hostPaths({ ...opts, home }).dataDir;
}

/** A network path or a known sync folder, by its spelling. */
function namesSyncFolder(path: string): boolean {
  return (
    /^(?:\\\\|\/\/)/u.test(path) ||
    /(?:^|[\\/])(?:CloudStorage|Google Drive|GoogleDrive[^\\/]*|Dropbox|OneDrive[^\\/]*|Mobile Documents)(?:[\\/]|$)/iu.test(
      path
    )
  );
}

/** The physical form of an existing path, else its absolute one. */
export function physicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** `path`, as written or behind its links, is on a network path or in a known sync folder. */
export function isInSyncFolder(path: string): boolean {
  return namesSyncFolder(path) || namesSyncFolder(physicalPath(path));
}

/** The absolute form of `path`, or an error when it is on a network path, in a known sync folder or a symlink. */
export function localStatePath(path: string, what: string): string {
  // Check spelling and physical ancestors, including aliases to sync folders.
  const check = (value: string) => {
    if (namesSyncFolder(value)) throw new Error(`${what} must use local storage outside sync folders`);
  };
  check(path);
  const absolute = resolve(path);
  let ancestor = absolute;
  while (true) {
    try {
      const entry = lstatSync(ancestor);
      if (entry.isSymbolicLink()) {
        // The link itself, or one that leads nowhere.
        if (ancestor === absolute || !statSync(ancestor, { throwIfNoEntry: false }))
          throw new Error(`${what} must use local regular files, not symlink endpoints`);
      }
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      ancestor = dirname(ancestor);
    }
  }
  check(realpathSync(ancestor));
  return absolute;
}
