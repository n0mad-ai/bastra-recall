/**
 * Route dispatch for the vault-map web UI surface (#207/#208/#215/#216) and
 * its hook-side companions (/hook/import, /hook/onboarding,
 * /hook/session-context). All loopback-only — the host gate in http.ts runs
 * before this dispatcher. Returns true when the request was handled.
 * Split out of http.ts (file-size convention); the route order is preserved.
 */
import { dispatchTaskUi } from "./task-ui-session.js";
import { defaultTaskContext } from "./task-transport.js";
import { callTaskCrud } from "./task-service.js";
import { taskClientToken } from "./task-client-auth.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { buildGraph, type Vault, type SearchIndex } from "@bastra-recall/core";
import type { ToolDeps } from "./tool-handlers.js";
import {
  handleWebUi,
  handleUiAnnotate,
  handleUiAnnotations,
  handleUiSearch,
  handleUiVaultImageGet,
  handleUiVaultImagePost,
} from "./webui.js";
import { handleUiChat, type ChatFn } from "./webui-chat.js";
import { handleUiImproveText } from "./webui-improve.js";
import { handleUiMemoryArchive, handleUiMemoryEdit, handleUiMemoryRestore } from "./webui-memory-edit.js";
import { handleUiSaveMemory } from "./webui-save-memory.js";
import { chatHistory, dispatchChatHistory } from "./chat-history.js";
import { handleHookImport, handleUiImport } from "./import-review.js";
import { handleUiImportVault, handleUiFsBrowse } from "./import-vault.js";
import { handleUiSkills, listSkills } from "./skills-registry.js";
import { handleUiAreas } from "./webui-areas.js";
import { handleUiTelemetry } from "./webui-telemetry.js";
import type { createLiveUpdates } from "./live-updates.js";
import { handleHookOnboarding, handleUiOnboarding } from "./onboarding.js";
import { handleSessionContext, handleSessionContextPost } from "./session-context.js";
import { sendJson } from "./http-util.js";
import { getUiEnabled } from "./settings.js";
import { dispatchUiBackdrop } from "./ui-backdrop.js";
import { dispatchReportMedia } from "./task-report-media.js";
import { tasksPath } from "./task-store.js";
import { dispatchUiGraph, type GraphReadCtx } from "./http-graph-reads.js";
import { hiddenFromCaller } from "./private-access.js";
import { IMPORT_WEBUI_WRITER, writeCallerStore } from "./caller-session.js";

export interface UiRouteCtx extends GraphReadCtx {
  vault: Vault;
  search: SearchIndex;
  toolDeps: ToolDeps;
  /** #216: fresh-memory buffer for the map's live mode (supernova + card) */
  liveUpdates: ReturnType<typeof createLiveUpdates>;
  /** Lokaler Chat-Client für den Such-Copiloten (#207). null = kein lokales
   *  Generierungsmodell verfügbar → /ui/chat antwortet 503. */
  uiChat?: ChatFn | null;
}

type PrefixUiRoute = (req: IncomingMessage, res: ServerResponse, method: string, url: string) => boolean;
/** In order; each answers true when the request is under its own prefix. */
const PREFIX_UI: readonly PrefixUiRoute[] = [
  // Agent window history (chat-history.ts): list, open, delete conversations.
  dispatchChatHistory,
  // Background image of the web UI: local uploads + current settings.
  (req, res, method, url) => dispatchUiBackdrop(req, res, method, url),
  // Images and video clips in task reports (task-report-media.ts).
  (req, res, method, url) => dispatchReportMedia(req, res, method, url, tasksPath()),
];

export function dispatchUiRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  url: string,
  ctx: UiRouteCtx
): boolean {
  const { vault, search, toolDeps, liveUpdates } = ctx;
  if (dispatchUiGraph(req, res, method, url, ctx)) return true;
  if (dispatchTaskUi(req, res, method, url, defaultTaskContext(toolDeps, true))) return true;

  // Vault care (#207): flags from the map, appended to vault-care.md in the
  // vault (open format — an AI session works the list off). Loopback-only
  // like /ui, gated on ui.enabled inside the handlers.
  if (method === "GET" && url === "/ui/annotations") {
    careVisibility(ctx)
      .then((visible) => handleUiAnnotations(res, toolDeps.vaultPath, undefined, visible))
      .catch(() => sendJson(res, 500, { error: "ui error" }));
    return true;
  }
  if (dispatchImportCount(res, method, url, toolDeps.vaultPath)) return true;
  // Visual import (#208): the map's import dialog stages candidates the
  // same way `bastra import` does. Staging only, never saves memories.
  if (method === "POST" && url === "/ui/import") {
    handleUiImport(req, res, toolDeps.vaultPath).catch(() => sendJson(res, 500, { error: "import error" }));
    return true;
  }
  // Folder import (#215): the map's sibling of `bastra import vault <dir>` —
  // ingest a whole memory folder into the isolated imported/ subtree, then
  // reconcile so the new nodes show on the map at once. Writes directly (no
  // staging), but only into memories/imported/.
  if (method === "POST" && url === "/ui/import-vault") {
    handleUiImportVault(req, res, toolDeps.vaultPath, () => vault.reconcile()).catch(() =>
      sendJson(res, 500, { error: "import error" })
    );
    return true;
  }
  // Skills registry (#215): declare ("mark as skill" on a ghost) — classifies
  // the node into the skills ring on the next graph render.
  if (method === "POST" && url === "/ui/skills") {
    handleUiSkills(req, res).catch(() => sendJson(res, 500, { error: "skills error" }));
    return true;
  }
  // Folder picker for the import dialog (#215): directory names only.
  if (method === "GET" && url.startsWith("/ui/fs")) {
    handleUiFsBrowse(req, res).catch(() => sendJson(res, 500, { error: "fs error" }));
    return true;
  }
  // Live updates (#216): freshly saved memories for the map's live mode.
  if (method === "GET" && url.startsWith("/ui/updates")) {
    // Private entries only for a proven owner account, like the graph.
    liveUpdates
      .handleUiUpdates(req, res, undefined, ctx.privateGraph === true)
      .catch(() => sendJson(res, 500, { error: "updates error" }));
    return true;
  }
  // Areas manager (#216): list / create / rename / delete the vault's
  // top-level areas. Bulk folder moves heal with one reconcile.
  if ((method === "GET" || method === "POST") && url === "/ui/areas") {
    handleUiAreas(req, res, toolDeps.vaultPath, () => vault.reconcile()).catch(() =>
      sendJson(res, 500, { error: "areas error" })
    );
    return true;
  }
  if (method === "POST" && url === "/ui/annotate") {
    careVisibility(ctx)
      .then((visible) => handleUiAnnotate(req, res, toolDeps.vaultPath, undefined, visible))
      .catch(() => sendJson(res, 500, { error: "ui error" }));
    return true;
  }
  // Onboarding interview: needed-flag for the session hook (loopback, not
  // ui-gated) and the map dialog's catalog + answer submission (ui-gated).
  if (method === "GET" && url === "/hook/onboarding") {
    handleHookOnboarding(res, toolDeps.vaultPath, vault.size()).catch(() =>
      sendJson(res, 500, { error: "onboarding error" })
    );
    return true;
  }
  if ((method === "GET" || method === "POST") && url === "/ui/onboarding") {
    handleUiOnboarding(req, res, toolDeps.vaultPath, vault.size()).catch(() =>
      sendJson(res, 500, { error: "onboarding error" })
    );
    return true;
  }
  // Session-context for hookless clients (Claude Desktop, Cursor): the MCP
  // forwarder appends this to the FIRST tool result of a client session —
  // the same context the SessionStart hook injects in Claude Code.
  // Loopback-only (Host-Gate above), read-only, no auth — like /hook/care.
  if (method === "GET" && url === "/hook/session-context") {
    handleSessionContext(req, res, toolDeps, vault).catch(() => sendJson(res, 500, { error: "session-context error" }));
    return true;
  }
  // #265: derselbe Pfad, projektbewusst und mit Budgets. GET bleibt der
  // projektlose Forwarder-Vertrag; POST nimmt cwd/project/source/budget und
  // liefert die Blockliste, den §9.4-Marker und die Budgetbilanz daneben.
  if (method === "POST" && url === "/hook/session-context") {
    handleSessionContextPost(req, res, toolDeps, vault).catch(() =>
      sendJson(res, 500, { error: "session-context error" })
    );
    return true;
  }
  // Telemetry tab (#463): the stats.ts series as JSON over the user's own
  // event logs. Read-only, loopback-only, gated on ui.enabled inside.
  if (method === "GET" && url.startsWith("/ui/telemetry")) {
    handleUiTelemetry(req, res, url).catch(() => sendJson(res, 500, { error: "telemetry error" }));
    return true;
  }
  // Semantic search for the map's search box (#207) — hybrid recall, lean.
  if (method === "GET" && url.startsWith("/ui/search")) {
    handleUiSearch(res, url, search).catch(() => sendJson(res, 500, { error: "ui error" }));
    return true;
  }
  // Search copilot (#207): chat that deepens a search — local Ollama
  // generation model only, loopback-only like the rest of /ui.
  if (method === "POST" && url === "/ui/chat") {
    const getBody = (id: string) => {
      const m = vault.get(id);
      return m && m.fm.sensitivity !== "private" ? m.body : null;
    };
    const isPrivate = (id: string) => vault.get(id)?.fm.sensitivity === "private";
    // Same read the tasks area does (task_list as the local agent principal).
    const listTasks = async (): Promise<unknown> => {
      const token = taskClientToken();
      if (!token) return null;
      const result = (await callTaskCrud(defaultTaskContext(toolDeps, true), `Bearer ${token}`, "task_list", {})) as {
        tasks?: unknown;
      };
      return result.tasks ?? [];
    };
    handleUiChat(req, res, {
      search,
      chat: ctx.uiChat ?? null,
      getBody,
      history: chatHistory,
      isPrivate,
      listTasks,
    }).catch(() => sendJson(res, 500, { error: "ui error" }));
    return true;
  }
  // Exact "METHOD /path" routes: a new one is a table entry, not a branch.
  if (dispatchExactUi(req, res, method, url, ctx)) return true;
  // Routes that own a path prefix: a new one is an entry in PREFIX_UI, not a branch.
  if (PREFIX_UI.some((dispatch) => dispatch(req, res, method, url))) return true;

  if (dispatchVaultImage(req, res, method, url, toolDeps.vaultPath)) return true;

  // Vault map web UI (#207): static viewer, opt-in via ui.enabled. Sits
  // outside /api/v1/* → loopback-only through the host gate above.
  if (method === "GET" && (url === "/ui" || url.startsWith("/ui/"))) {
    handleWebUi(req, res, url).catch(() => sendJson(res, 500, { error: "ui error" }));
    return true;
  }

  return false;
}

/** Reuse the graph's projection so genuine public ghost/skill targets stay
 * writable, while a hidden memory and an unknown ID are indistinguishable. */
async function careVisibility(ctx: UiRouteCtx): Promise<ReadonlySet<string> | null> {
  if (ctx.privateGraph) return null;
  const nodes = buildGraph(ctx.vault, await listSkills()).nodes;
  // A registered skill alias may share a hidden memory's ID. The underlying
  // memory's sensitivity still wins over the synthetic node's visibility.
  return new Set(
    nodes.filter((node) => !hiddenFromCaller(undefined, ctx.vault.get(node.id)?.fm)).map((node) => node.id)
  );
}

/**
 * Import review (#208): the open candidate count. /hook/import is the session
 * hook's — loopback-only like /hook/care, and not gated on ui.enabled (the hook
 * runs whether or not the web UI is on). #1571: the web UI's nav badge reads
 * the same count at /ui/import-count, under ui.enabled like every /ui route.
 */
function dispatchImportCount(res: ServerResponse, method: string, url: string, vaultPath: string): boolean {
  if (method !== "GET" || (url !== "/hook/import" && url !== "/ui/import-count")) return false;
  const gate = url === "/hook/import" ? Promise.resolve(true) : getUiEnabled();
  gate
    .then((on) => (on ? handleHookImport(res, vaultPath) : sendJson(res, 404, { error: "ui disabled" })))
    .catch(() => sendJson(res, 500, { error: "import error" }));
  return true;
}

// Ring-view center emblem (#207): stored as vault-image.<ext> at the
// vault root — an open file like everything else the daemon writes.
// Path-only match: the viewer cache-busts with ?ts=.
function dispatchVaultImage(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  url: string,
  vaultPath: string
): boolean {
  if (url.split("?")[0] !== "/ui/vault-image") return false;
  if (method === "GET") {
    handleUiVaultImageGet(res, url, vaultPath).catch(() => sendJson(res, 404, { error: "no vault image" }));
    return true;
  }
  if (method === "POST") {
    handleUiVaultImagePost(req, res, url, vaultPath).catch(() => sendJson(res, 500, { error: "ui error" }));
    return true;
  }
  return false;
}

type UiRoute = (req: IncomingMessage, res: ServerResponse, ctx: UiRouteCtx) => Promise<void>;
/** #1469/#1496: a vault write from the web UI runs as the web UI, so its audit entry and the
 *  write_origin evidence of a user-directed save name the web UI instead of nobody. */
const asWebUi =
  (route: UiRoute): UiRoute =>
  (req, res, ctx) =>
    writeCallerStore.run(IMPORT_WEBUI_WRITER, () => route(req, res, ctx));

/** Exact "METHOD /path" routes (no prefix, no query). Add new simple routes
 *  here: the dispatcher's complexity stays the same however many there are. */
// A Map, not an object: a request-chosen key can only ever find one of these
// entries, never an inherited property such as "constructor".
const EXACT_UI_ROUTES = new Map<string, UiRoute>([
  // "Improve text" on a vault-care note: same local chat client, nothing stored.
  ["POST /ui/improve-text", (req, res, ctx) => handleUiImproveText(req, res, ctx.uiChat ?? null)],
  // "Save as memory" under an agent answer (#1445): the normal save_memory path, user-directed.
  ["POST /ui/save-memory", (req, res, ctx) => handleUiSaveMemory(req, res, ctx.toolDeps, undefined, ctx.privateGraph)],
  // Memory browser edits in the reader (#1446): edit_memory / archive_memory / restore, revision-checked.
  ["POST /ui/memory/edit", asWebUi(handleUiMemoryEdit)],
  ["POST /ui/memory/archive", asWebUi(handleUiMemoryArchive)],
  ["POST /ui/memory/restore", asWebUi(handleUiMemoryRestore)],
]);

function dispatchExactUi(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  url: string,
  ctx: UiRouteCtx
): boolean {
  const route = EXACT_UI_ROUTES.get(`${method} ${url}`);
  if (!route) return false;
  route(req, res, ctx).catch(() => sendJson(res, 500, { error: "ui error" }));
  return true;
}
