# Usage guide / Nutzungshandbuch

[English](#english) · [Deutsch](#deutsch)

<a id="english"></a>

## English

Set up your clients, bring in existing memories and use Bastra Recall in everyday work. Start with the [README](../README.md#install) for guided installation; this guide covers examples, manual configuration, the REST API and troubleshooting.

For the Claude Code statusline and Claude/Codex terminal panels, see the
[setup, controls and data limits](../packages/statusline/README.md#english).

### Windows: semantic recall and documents

Windows support is in progress ([#86](https://github.com/n0mad-ai/bastra-recall/issues/86)); real Windows acceptance remains open. These paths are checked on macOS with platform mocks.

**Semantic recall:** Windows includes no bundled Ollama or automatic Ollama/model installation ([#84](https://github.com/n0mad-ai/bastra-recall/issues/84)). Install [Ollama](https://ollama.com) separately, start its server, and run:

```powershell
ollama pull embeddinggemma
bastra embeddings on
bastra doctor
```

Keep external Ollama running yourself. Alternatively, explicitly select OpenAI with `bastra config set embedding.provider openai` and supply `OPENAI_API_KEY` or `BASTRA_EMBEDDING_KEY` in the daemon environment, then restart the daemon. OpenAI sends recall queries and indexed memory text to api.openai.com. A key alone does not enable it. Without a working embedding provider, recall uses keyword search (BM25); `bastra doctor` reports the provider/model state and the Windows setup limitation.

**Documents and OCR.** Recall itself has no text recognition (OCR) and no PDF text extraction, on any platform. `find_document` and `read_document` search and read document text that is already stored in the vault, on Windows too. `save_document` keeps only the text the caller passes in, and works only when the daemon runs with `BASTRA_DOCUMENT_WRITE=1`. OCR for scans is a Recall Pulse feature of the Mac app (coming soon). `open_document` cannot launch the original on Windows; it returns a clear message and the path so you can open it manually.

### Changes in 1.1.1

- Searches for an old value keep that note visible and place its retrieved successor immediately ahead, including replacement chains. The older note keeps its relevance score.
- Reflex triggers and `acted_on` accept supported word forms from closed affix families; this is not arbitrary prefix or fuzzy matching. For example, `delete` and `delegate` remain distinct.
- Recall search also uses those families for a query word longer than the stored form: an unindexed `şablonlarında` or `skriptillä` additionally searches its stems `şablon*` / `skripti*` as prefixes at a lower weight. A word the index holds, a word under seven letters or one with digits is searched as before. [Details](./architecture.md#search-and-recall).
- Code awareness skips extraction when the graph already covers the source tree. Renames, replaced paths and size changes with preserved modification times invalidate it; edits during a build still get a follow-up. Older graph manifests rebuild once after upgrading. On Linux, ignored directories do not consume watches, and removed watches free capacity again.
- Statusline installation and updates preserve your chosen `refreshInterval`; the default stays one second. Each tick reads Git status and ahead/behind together. Resumed Claude sessions resolve terminal/feed information per parent process.
- Concurrent saves recover abandoned claims without allowing two writers to commit the same target. A write conflict can be retried after rereading the note.
- Hint-block attributes are escaped so external metadata cannot break the wrapper boundaries.
- Since 1.2.0, proactive tasks are on by default for new and existing installations; an explicit earlier opt-out is preserved. Disable them with `tasks.enabled=false` in Settings or `BASTRA_TASKS=0`, then restart the daemon and clients/hooks. Existing task data is retained, and remote MCP exposes no `task_*` tools. See the [task guide](./Proactive%20Tasks.md).

### Agent review of local candidates (#157, steps 1–2)

Session starts skip the draft review. Agents can still answer drafts previously shown for review.

<!-- draft-review-decision-rule:en -->
confirm only if the statement is correct, durable beyond that session and not already in the vault. confirm saves nothing; if worth saving, save it yourself with save_memory as usual. reject if it is false, outdated, a one-off request, or already in the vault. If unsure, decide from the evidence available. Leave an unresolved draft unanswered to expire normally.
<!-- /draft-review-decision-rule:en -->

The agent should recall first and check three things: is it correct, is it
durable, does the vault already hold it? Answer with MCP `review_draft`, passing
`id` and `decision: "confirm"` or `decision: "reject"`. The write/full tool
surfaces expose it; the search-only surface does not. Confirmation records only
an agent verdict on the draft. It never saves a note, starts promotion or adds
a promotion gate. Rejection closes the draft with the retained fingerprint
that blocks an identical recapture. Repeated identical answers are idempotent.
Already promoted drafts cannot be rejected with this tool; use the existing
undo workflow for those. A confirmation is evidence, not proof.

`bastra drafts reject <id>... [--json]` lets the owner close named open drafts
directly, including drafts that were never shown in `<draft-review>`. It closes
them the same way a review rejection does: rejected state, no announcement, the
retained fingerprint tombstone against identical recapture and the 180-day
retention. The decision is recorded as `owner_review` on the draft, and the same
text-free `draft_review_rejected` event (IDs and counts) is written. The command
runs under the existing draft lock. Each ID is reported on its own line: rejected,
already rejected, already promoted (use `bastra drafts undo`) or not found. The
exit code is non-zero when any ID was promoted or not found.

The old sentence-quote block remains enabled. A quote shown in the new block is
removed only from the old harvest block in that same SessionStart; other old
quotes remain eligible within the shared budget. The independent recall hint band keeps its existing rules.
The new block is off if any of `BASTRA_PENDING_RELAY=0`,
`BASTRA_SESSION_HARVEST=0` or `BASTRA_DRAFT_HINTS=0` is set in the daemon's
environment (restart after changes); retained candidates stay unread by this
presentation path. Verdict capture and explicit answers can still update draft
metadata. `drafts purge` clears these records together with the other stores.

Review verdicts, the shown-vault marker and the answer use optional fields in
the existing draft file, without a schema migration. Local evaluation receipts
are refreshed once to attach candidate metadata; cached local model verdicts
remain reusable. Review metadata does not invalidate promotion decisions.
Shown/confirmed/rejected telemetry contains draft IDs and counts, never quotes.
The redacted quote reaches the session's assistant, including its cloud provider
when applicable. Redaction is heuristic and has the documented limits.

An agent's separate `save_memory` does **not** directly close the draft. In the
standard dry run, even a subsequent existing-note duplicate check keeps it open;
only the existing sharp-mode duplicate path can close it when all its gates
pass. No additional closing logic was added. Automatic promotion remains off
by default; neither sharp-mode confirmation gating nor retirement of the old
quote block is part of steps 1–2.

### Clearing drafts and stopping the relay

`BASTRA_PENDING_RELAY=0` in the daemon environment, followed by a restart, stops
all pending-relay writes and SessionStart delivery. Existing entries remain on
disk and are not read while disabled. This is independent of capture
(`BASTRA_SESSION_HARVEST=0`) and the unconfirmed hint band (`BASTRA_DRAFT_HINTS=0`).
`bastra drafts purge` clears drafts, vectors, decision receipts and the pending
relay, even when relay delivery is disabled. It validates the relay first, then deletes drafts, then clears the relay.
It preserves an unreadable or malformed relay and reports failure before deleting
drafts; an empty relay is accepted. Failed draft deletion leaves the relay unchanged. Retained relay files
have permissions 0600. It does not clear the harvest queue, optional training
capture or promoted notes; stop capture before clearing to prevent new entries.
See [privacy and retention](./PRIVACY.md#switching-off-and-clearing-drafts).

### Copy-ready blocks with a receipt: `validate_artifact` (#1309)

When an agent hands you text to paste into a size-limited channel, for example
a Discord DM with its 2000-character limit, it can check the text first with
the MCP tool `validate_artifact` (write and full tool surfaces). The tool
splits the final text at paragraph, line, sentence or word boundaries, never
inside a character such as an emoji sequence, and never shortens or rewrites
anything. Block numbers and counts stay outside the copied text: each block is
shown as a label line followed by a code block that holds only the payload.

Example call with an invented message:

```json
{ "text": "Hi Sam,\n\nthe package arrives on Tuesday.", "channel": "discord-dm", "normalize": "none" }
```

For `discord-dm` the defaults are a limit of 2000 and the stricter of the
code-point and UTF-16 counts (`unit_applied: "max(codepoints,utf16)"`), because
the channel's own counting unit is not verified yet. This conservative counting
fallback is enforced even with an explicit `unit`; no weaker override is allowed.
`limit` sets the block limit. Other channels respect an explicit `unit`
(`codepoints` or `utf16`). The only normalization is the
named `crlf-to-lf`; `none` keeps the text byte for byte.

The result lists each block with offsets and count, the separators between
blocks and `reconstruction_ok` (payloads plus separators rebuild the text
exactly). It fails on a line starting with `> `, on counters such as `(1/3)` or
`[123 chars]` inside a payload, and on a single word longer than the limit.
Only when every check passes does it return a `receipt`: a SHA-256 bound to the
text, channel, limit, unit, normalization, optional rule id and revision,
optional task kind and generation, and the validator version. Any edit or
changed parameter gives a different receipt. A receipt proves the mechanical
format, not a good translation or an approval.

### Cookbook

What this actually looks like in a working week.

**1. The convention you stop re-explaining.** You tell Claude Code once that this repo puts route handlers, business logic and DB access in separate files. It saves a `preference` scoped to the project. Six sessions later, in a file it has never opened, the PreToolUse hook surfaces that rule *before* it writes the handler — and it splits the file without being asked.

**2. The bug that only bites twice.** A focus-ring bug takes four iterations to pin down: stacked `:focus` styles on a nested input. When it's fixed, the fix and the *failed path* go in as a `lesson` with `recall_when: ["creating new input component", "writing input or form css"]`. The next time anyone touches an input, the wrong turn is already on the table.

**3. One vault, two tools.** You work out a deployment sequence with Claude Code on Monday. On Thursday you're in another MCP client, ask "how do we ship this again", and get your own Monday answer back — same daemon, same vault, no export step.

**4. The preference that isn't about code.** "German, du-Form, terse, no closing summaries" is a `user-preference`. It costs one save and applies in every project and every client from then on — including the ones you set up next month.

**5. Recall before the plan, not after it.** Ask for a multi-step plan in an area you haven't touched in weeks, and the session hook pulls the topology memory for that subsystem first: which files matter, what was deliberately left undone. The plan starts from where you left off instead of from a fresh reading of the repo.

Memories are plain files — write them by hand in Obsidian if you'd rather, or let the AI save them and correct what it got wrong.

### Reviewed-miss harvester (repository tool)

The [offline harvester](./reviewed-miss-harvester.md) reviews recorded recall
misses and produces a review queue and cue proposals. Run it manually from a
repository checkout; it calls no model, uploads nothing and never writes to the
vault. It is excluded from the published npm package and applies no proposal
by itself.

### The Claude Code reflex layer in detail

Ten hook entries ship by default (eight without Stop/SessionEnd), all speaking to the daemon's loopback HTTP endpoint. The additional PostToolUse write-tool entry reports confirmed saves/edits; `BASTRA_SAVE_NOTICE=0` silences it:

- **`PreToolUse`** (`bastra-recall-hook`) — fires before every `Write`/`Edit`/`MultiEdit`/`NotebookEdit`. Topic-detects from the tool intent and injects `<recall-hints>` as `additionalContext`.
- **`SessionStart`** (`bastra-recall-session-hook`) — fires on `startup`/`resume`/`clear`/`compact`. Preloads top user-prefs + cross-project rules + project-scoped memories as `<session-context>` so the AI knows who, what, and what-not from the first prompt.
- **`UserPromptSubmit`**, **`TaskCreate`/`TodoWrite`/`ExitPlanMode`**, **Bash safety**, and **Bash failure** hooks cover lookup prompts, topology recall before plans, destructive-command safety, and command-failure lesson recall.

The **`Stop`** save-eval hook is on by default. In Claude Code a suggestion goes back to the agent in the same turn as Stop-hook feedback, once per heuristic per session, so it can save while the conversation is still there (#662); Codex gets it with the next prompt of the same conversation; it is never carried into another session. `bastra install` registers Claude Code's `SessionEnd` hook together with it, so a finished session is harvested on the next pass ([after-session harvest](./hooks.md), #675). Opt out of both with `bastra install claude-code --no-stop-hook`. Telemetry (`scripts/stats.ts`) tracks per-hook latency, hint-quality, and follow-through (did the AI actually `load_memory` after a hint).

The hook entry points can run as a **compiled client** (`bastra-hook`, built with `deno compile`, #344) instead of a `node` process, which takes the interpreter start out of every hook call. Plain npm installs get it on demand: `bastra install claude-code` asks once whether to download it (~70 MB, one GitHub Release asset per platform — macOS arm64/x64, Linux x64/arm64 — verified against the sha256 manifest shipped inside the package), `--stub` takes it without asking, `--no-stub` keeps the node client. The answer is remembered across updates. Without the binary every hook runs on the node client: same daemon lanes, just a slower start.

More: [architecture.md](./architecture.md), [hooks.md](./hooks.md), [triggers.md](./triggers.md), [Codex + ChatGPT Desktop](./CODEX.md).

### Fully manual install — fallback

Add the MCP server block to your client's config (`~/.claude.json` for Claude Code, `~/Library/Application Support/Claude/claude_desktop_config.json` for Claude Desktop).

Codex and ChatGPT Desktop share TOML rather than these JSON blocks. Use `bastra install codex` (recommended) or the official `codex mcp add` flow documented in [CODEX.md](./CODEX.md).

**Recommended (forwarder mode — shares one daemon across all sessions):**

```json
"bastra-recall": {
  "command": "node",
  "args": ["/abs/path/to/bastra-recall/packages/daemon/dist/mcp-forwarder.js"],
  "env": {
    "BASTRA_VAULT_PATH": "/abs/path/to/your/vault"
  }
}
```

The forwarder is a thin stdio-MCP wrapper that talks to a single local HTTP daemon (port 6723 by default). All local MCP clients — Claude Code, Claude Desktop, Codex/ChatGPT Desktop, additional sessions — share the same vault state, embedding index, and telemetry. The forwarder starts a daemon on demand, giving an installed managed macOS service a 10-second chance first.

**Standalone mode (one MCP client only, no sharing):**

```json
"bastra-recall": {
  "command": "node",
  "args": ["/abs/path/to/bastra-recall/packages/daemon/dist/index.js"],
  "env": {
    "BASTRA_VAULT_PATH": "/abs/path/to/your/vault"
  }
}
```

For Claude Code, also drop the Skill + hooks by hand:

```bash
bash packages/skill/install.sh        # copies the skill files → ~/.claude/skills/bastra-recall/
bash packages/skill/install-hook.sh   # registers all 7 reflex-layer hooks (opt out of the Stop save-eval with --no-stop-hook)
```

`bastra install claude-code` does both of these for you. Re-run `install.sh` whenever a skill file changes; re-run `install-hook.sh` only if hook binary paths move. To remove the hooks again: `bash packages/skill/install-hook.sh --uninstall` (no daemon build needed).

Every adapter write is **idempotent** (re-runs are no-ops), **atomic** (tmp file + rename), **backed up** (timestamped `.bak-…` next to the original), and **parse-safe** (broken JSON aborts the run instead of corrupting it). Vault path resolves in this order: `--vault <path>` flag → `BASTRA_VAULT_PATH` env → auto-detect from an existing Claude or Codex registration. If none of those produce a path (a fresh machine), an interactive `bastra install` offers to create `~/BastraVault` for you; non-interactive runs (piped, `--yes`, `--dry-run`) keep the clear deterministic error.

### Autostart and daemon ownership

On Windows, the same opt-in commands manage a per-user Task Scheduler task:
`bastra autostart on`, `bastra autostart status`, and `bastra autostart off`.
It runs at your login with your normal user privileges, keeps the daemon warm,
and asks Task Scheduler to restart it after a failure (one-minute interval,
up to 255 attempts). `bastra doctor` warns when an installed task is not running.
Updates refresh only bastra-managed tasks; `--staged` updates the definition
without restarting your current daemon. On Windows, the new code becomes active
after an explicit daemon restart, your next login, or a system restart; the warm
task never exits just to apply it. Existing custom tasks are left alone
unless you explicitly pass `--force`. Autostart remains off by default.
This path has been checked on macOS using platform mocks; acceptance on a real
Windows machine, including login and crash recovery, is still pending.

On macOS, `bastra autostart on` installs an optional managed service;
`bastra autostart status` checks it and `bastra autostart off` removes it.
If the daemon is already healthy, clients use it immediately. Otherwise a
forwarder that finds the managed plist waits up to 10 seconds for the service
before starting its own fallback daemon. No extra setting is needed. The file
is checked without `launchctl`; an installed but unloaded or broken service
therefore gets the same short chance. Fallback is recorded once per forwarder
process in its debug log, without turning the waiting tool call into an error.
The MCP connection opens immediately; a tool call remains pending while the
service starts. Existing cold-start and request deadlines still apply.

On all systems, a headless service encountering a forwarder-owned daemon waits
for its port to become free. It never shuts the client daemon down and does not
open the vault or index while waiting. Checks start after one second, double
the interval, and stop growing at 30 seconds; there is no total wait deadline.
Health checks do not prolong the client daemon's idle lifetime. Normally that
daemon exits after 30 minutes without real work, then the service takes over
at its next check. An explicit idle-shutdown override still applies. Foreign
listeners and other service/direct daemons keep the previous behavior; terminal
and standalone stdio starts are unchanged. Under launchd the waiting process
stays alive instead of repeatedly exiting under `KeepAlive`.

Linux still has no bastra-managed service installation; that follows in
[#566](https://github.com/n0mad-ai/bastra-recall/issues/566). A client can start
first there, but an already running headless service can take over after the
client daemon's idle exit. `BASTRA_FORWARDER_SPAWN=0` remains a workaround when
you want only your service to start the daemon. `bastra doctor` explains when a
client daemon owns the port despite an installed managed macOS service.

### Assistant link: first upgrade from an older launcher

On macOS, an already configured assistant link (for example `jarvis.localhost`)
updates its user-owned launcher automatically when the new daemon first starts,
even when the update was run by an older updater. A staged update takes effect
at the next daemon start. The existing system socket job, hosts entries and
browser settings are retained; this migration needs no administrator dialog and
changes no vault files. Interrupted work resumes on a later daemon start.

The original launcher and runtime state are kept in
`~/.bastra/assistant-address/protocol-1-backup.json`; pinned old code is retained.
For a deliberate downgrade, restore the old installation first, then restore the
backup's `launcher` text to `launch.sh`. The old launcher ignores the new runtime
state. This backup covers only the launcher/runtime state, not later setup,
removal, hosts or browser changes. Use `bastra address status` to diagnose an
incomplete installation and `bastra address setup --yes` for an explicit repair.

### Assistant link: bounded socket helpers

New confirmed macOS address setups use one persistent `Wait=true` job per loopback family. Each launcher replaces itself with Node; launchd admits at most one process per job before any launcher runs. The pair has two managed helper processes, with eight active connections per family; extra connections receive 503 and `Retry-After`. The fixture tests cover real inherited listeners, parallel requests, overload, retirement and the two-job rollback. They do not certify native launchd activation.

Existing root `Wait=false` installations remain compatible and can still start shells outside the Node-slot limit. A daemon/runtime update alone does not change that system configuration. After reviewing the system change, use `bastra address setup <name> --yes` to migrate. `bastra address status` reports `processBound` only when both job files and loaded jobs are confirmed; `processBoundUpgrade` names the migration command otherwise. Before downgrading after this migration, remove both jobs with the current version, then install and configure the earlier version, which does not know the IPv6 companion.

### Web UI — on by default on macOS

Since 1.2.0 the web UI (`bastra map`, `/ui/` on the local daemon) is on by default on macOS. There it answers only to programs of the macOS account that owns the vault. This applies to new installations and to existing ones without a stored choice; the setup preselects the current state. On Linux and other systems this account binding does not exist yet, so the web UI stays off until you switch it on: `bastra map` offers it, or run `bastra config set ui.enabled true`. Linux has not yet been properly tested in real use; that will follow. On Linux, Recall cannot yet check which user account a local request comes from: every program of every user on the computer reaches the local service. Run it there only on a computer with a single user — not on a shared computer, and not in a container that shares its network with others. Private memories stay hidden from such callers there too. If you switched the web UI off before, it stays off; if you switched it on, it stays on. Switch it off with `bastra config set ui.enabled false`. No restart is needed. With an account (`bastra account setup`) the web UI also asks for a user name and password, and it can optionally be opened from outside through your own address: [Remote access](./REMOTE-ACCESS.md#web-ui-through-your-own-address-sign-in). [Settings](./Settings.md#english).

### Edit a memory in the memory browser

In the web UI's memory browser, **Edit** under a memory turns its title, summary and text into fields in the same place, with type, area, sensitivity and recall mode beside them; tags and — for a rule or a plain note — the rule level and *applies when* sit below. **Save** goes through the same `edit_memory` path agents use (audited as the user's change, reindexed at once) and carries the revision the reader showed: if the memory changed meanwhile, nothing is overwritten, your draft stays in the fields, and *Reload* fetches the current version with your draft kept aside to put back. A note you turn into a rule here is a rule right away, not a proposal; a pending agent proposal shows as such with *Adopt as rule* / *Discard proposal*. The chip next to the type says whether a rule applies, is proposed or the memory is only a note. **Archive** moves the memory into the vault trash (`.bastra/trash/`) in one click — *Undo* brings it back. Without the browser, `bastra trash list` shows the archived memories and `bastra trash restore <id>` puts one back where it lived; you can also ask an assistant to restore it with `restore_memory` on the `write` or `full` tool surface (#1471). Restoring never overwrites a live memory and adds an audit entry. If the audit write fails after the memory is back, the tool reports a warning. Changing the area updates the `scope` field used by Recall. The file stays in its current folder. Documents and bookmarks keep their type. A memory you make private disappears at once from views that may not show private memories. An open edit survives switching memories and closing the browser; leaving the page with one asks first. Private memories are editable exactly where the UI shows them.

### Vault care — flag it now, groom it later

Memories age: titles go stale, duplicates creep in, ghosts point at notes you never wrote. bastra-recall turns tending the vault into a two-step loop instead of a chore. From a memory in the web UI's memory browser you flag it — *delete*, *edit* or *note* — and the flags land as checkbox lines in an open `vault-care.md` at the vault root. An unwritten note (a ghost in the Ring or Mindspace/Clouds/Semantic views) gets **Request note** on its card: a *write* flag, so the next session writes it. Your **next AI session sees the open flags automatically** (session hook) and offers to work the list off with you: one guided cleanup pass, your call on every item. No hidden state, no separate app — a markdown checklist any editor can open.

In the memory browser of the web UI, a saved flag can be **edited** later: *Edit* opens its note in the same field, *Save* replaces exactly that entry in `vault-care.md` (kind, date and tick stay; a flag that was changed or removed meanwhile is reported, never overwritten). **Improve text** next to the note field hands a dictated note to your local generation model (Ollama, `generation.model`): fillers, repetitions and self-corrections go, names, numbers and IDs stay, the language stays the note's own. The result replaces the text in the field with *Undo* beside it; nothing is stored until you save.

**Low-signal memories (#642).** The curator's `REPORT.md` has a section *Low-signal memories*: memories that take recall slots but carry little — no or one-word triggers (a hyphenated term such as `Discord-Relay` counts as several words), a trigger that only repeats the summary, almost no body, a title that is only a date. Each entry names its reasons; the list shows 30, most reasons first. Report only: nothing is changed.

**Sync conflict copies (#1485).** When a file sits next to the original and carries the same memory ID, Recall recognizes the documented conflict filenames of Syncthing, Dropbox and Nextcloud. The original stays in the index, and `bastra doctor` lists detected pairs under *sync conflict copies*. Compare the versions and keep the changes you want in the original before removing the copy. For two files with the same memory ID and extension in one folder, the shorter name still keeps the index entry when the longer name extends it, for example `Alpha.md` and `Alpha (1).md`.

**Preview a save (#1484).** `save_memory` with `dry_run: true` runs every check of a real save — credential redaction, quality hints, claim gate, the `replaces`/collision checks — and returns the file it would write (`content`) and whether it would become a rule, a proposal or a note (`delivery`). Nothing is written, indexed or audited.

**Replaced claims (#643).** When a save closely matches a memory that was already replaced (`superseded_by`), `save_quality` says so and names the successor. The save still goes through; passing `replaces: <successor>` marks the change as intended and silences the hint. Repeating the current claim gets no hint. A rewording also suppresses the hint when its character sequences support the current claim only. A save that still includes evidence for the old claim can receive the hint, even if it adds current details. When credential redaction is enabled, the comparison uses the redacted text. If the old and current versions differ only in a redacted value, repeating the old value gets no hint (#1734).

**Where a user instruction came from (#1496).** A save with `write_origin: user-directed` records the transport, client, session and time of the call in `write_origin_evidence`; so does accepting a rule proposal (`edit_memory` with `rulebook_decision`) and saving in the web UI. The receipt and `list_rules` with `verbosity: "full"` show it; a rejection shows it in its receipt and the audit log. Saving, editing, archiving and restoring in the web UI appear in the audit log as the web UI (`webui`). No extra approval step; outside a tool call or the web UI nothing is recorded rather than guessed.

### Updating — what `bastra update` installs

`bastra update` updates Bastra Recall the way you installed it, then registers it again with your AI clients and restarts the background service:

| Installed with | What `bastra update` runs |
| --- | --- |
| The macOS installer or `curl … \| bash` (both use Homebrew), or `brew install` | `brew upgrade bastra-recall` |
| `npm install -g bastra-recall` (the README's npm install) | `npm install -g bastra-recall@latest` |
| `npm install -g @bastra-recall/daemon` | `npm install -g @bastra-recall/daemon@latest` |
| A source checkout | nothing — run `git pull && npm ci && npm run build:deploy` yourself first; `bastra update` then checks the build and re-registers |

It tells the two npm packages apart by where it runs from. If it cannot tell (for example when started with `npx`) and npm fails, the message names both manual commands. `bastra update --dry-run` shows the command before anything runs.

**From 1.1.8 or older, installed with `npm install -g bastra-recall`:** the update is run by the version you have, and up to 1.1.8 it tried the wrong npm package, so `bastra update` and the automatic update stop with an error. Nothing is changed. Update once by hand, then let the new version finish:

```bash
npm install -g bastra-recall@latest
bastra update
```

### Local patches — a fix of your own that survives an update

If you run a local fix — a patch you wrote, or one from a PR that has not landed yet — an update would normally overwrite it. `bastra patches` keeps an ordered series of `git format-patch` files under `~/.bastra/patches/` and reapplies them after every successful update.

```bash
bastra patches add my-fix.patch    # register a patch (ordered in steps of ten)
bastra patches status              # what each patch would do against this install
bastra patches list                # the series, in apply order (the default)
bastra patches remove <id>         # drop one — ids come from `list`
```

An id is the ordering prefix plus a slug of the patch's `Subject:` line, e.g. `010-cyrillic-slugify`. The steps of ten leave room to slot a patch between two existing ones by hand without renumbering the series.

Three outcomes per patch, and the third is the point: a patch that **applies cleanly** is reapplied; one that upstream has **absorbed verbatim** is auto-retired out of the series; and one that **no longer applies** is *set aside, never forced* — the file stays exactly as the updater produced it, and the next session tells you which patch is waiting. A forced apply would produce a file nobody wrote and nobody reviewed, which is worse than a reverted fix.

After the series, the patched CLI is actually started. If it does not boot, every patch from that run is reversed and the install is left as the updater produced it. `bastra patches status` prints the directory patches are addressed from when it differs from the install root — on a source checkout those are two different roots, and that line is the first thing to check when every verdict looks wrong.

### Two copies of one vault — which one is ahead

If the same vault lives in two places — a synced mirror on a second machine, a copy a failover daemon wrote into — `bastra reconcile` tells you, memory by memory, which copy is ahead.

```bash
bastra reconcile                                # list the copies of this vault it finds
bastra reconcile /path/to/other/copy            # the plan (dry run, the default)
bastra reconcile /path/to/other/copy --yes      # carry out the unambiguous copies
bastra reconcile /path/to/other/copy --json     # the plan as JSON
```

"This store" is your vault (`--vault`, `BASTRA_VAULT_PATH`, or the one your clients are registered with). File date, hash and size decide nothing: the daemon rewrites memory files on its own (generated fields, the auto-related block), so the copy it served looks newer while it may hold the older text. Two copies count as the same when their *authored* content matches — body without the generated block, wrapping collapsed, wikilinks in one spelling, frontmatter without generated fields. Memories are matched by their frontmatter `id`, not their filename.

The direction comes from each store's audit log (`.bastra/audit-log.ndjson`): the copy with recorded writes the other lacks is ahead. Anything else is a **conflict** and is only listed, never resolved: writes on both sides, a change no log records (an edit in another editor), a delete on one side, a duplicate id. `--yes` copies only the unambiguous cases; an overwritten file is first copied to `<store>/.bastra/reconcile-backup/<time>/`, a file that changed since the plan is skipped, and nothing is deleted.

Without a path, `bastra reconcile` looks for copies (#339): the vault paths in the client registrations (Claude Code, including per-project ones; Claude Desktop, Cursor, Codex) and `BASTRA_VAULT_PATH` — the folder a forwarder-spawned daemon writes to when the configured one is unreachable —, symlinks onto a store (listed as another path of the same store), and folders carrying a bastra audit log inside sync folders (iCloud Drive and app containers, `~/Library/CloudStorage`, Dropbox, OneDrive, Google Drive, Nextcloud, pCloud, `~/Sync`). Only directory listings are read on the way, so files a sync client keeps in the cloud are not downloaded. A sync-folder hit counts as a copy when its audit log names at least one memory this vault's log names; otherwise it is another vault and left out. With exactly one other copy it prints the dry run against it; `--yes` always takes the path. The clients' own memory folders are not copies of the vault; `bastra doctor` lists them and `bastra import clients` imports them (#674).

### Onboarding — five minutes to a warm start

A fresh vault offers to seed itself. Pick what your memory will mainly hold — code & projects, company & decisions, life & knowledge, or a mix — and answer a handful of persona-aware questions; every answer becomes a profile memory your AI recalls from day one. Two surfaces run it for certain: the web UI opens it on its own on a fresh vault, and `bastra onboard` runs it in the terminal (`bastra onboard --answers <file>` saves prepared answers from a JSON/YAML file, no terminal needed — see `bastra onboard --help`; a file with only the persona is valid, but one where nothing is usable and an entry was skipped — a mistyped question id, a value that is not text — fails with exit code 2 and leaves onboarding open). On top of that, an AI session with hooks (Claude Code, Codex) is handed the interview at session start and usually opens it for you — the most adaptive of the three, it follows up where an answer is thin. Skippable everywhere, never asked twice in a session; across sessions at most once a day and three times in all, then only a one-line mention. "Later" defers it, it does not end it.

### Importing memories — skip the cold start

Bring useful context from other tools with `bastra import`. Lists, chat extracts and rules are staged in `import-review.md` for you and your assistant to review. Whole memory folders are the exception: `bastra import vault` imports them directly into a separate intake area, without reviewing each item first.

```bash
bastra import memories.txt         # a memory list: ChatGPT / Claude / Gemini export, free text — or paste via `bastra import -`
bastra import conversations.json   # a full data export (ChatGPT / Claude) — queued for chunk-wise mining
bastra import rules                # local rules files: CLAUDE.md, AGENTS.md, .cursorrules, .cursor/rules/, ~/.claude/CLAUDE.md
bastra import vault <dir>          # a whole folder of memory files (e.g. a Claude Code memory dir) — no review needed
bastra import clients              # every Claude Code (~/.claude/projects/*/memory) and Codex (~/.codex/memories) memory folder, imported like `vault`
```

A folder import builds each note's `recall_when` from the source's description and title: the memory type word (`feedback`, `reference`, …) stays a tag, never a trigger, and an entry longer than 200 characters is cut at a word boundary (the description stays in `summary`). If that leaves no trigger because the title is itself a type word, the first line of the note's body that says something becomes the trigger. Each such fix is printed as a warning; the note is imported anyway. Only a note that holds nothing but a type word in title, description and body is skipped, with the reason. Notes imported before this change keep their old triggers until you run the same `bastra import vault` again (#710).

A `conversations.json` never stages raw chat history: only **your own messages** are kept (assistant turns dropped), queued locally under `~/.bastra/` — the queue is deleted when mining completes, and `bastra import clear` discards it anytime. Text read by your assistant becomes its context and may be processed by its cloud provider; see [privacy](./PRIVACY.md). Your AI session combs the queue chunk-wise (`bastra import mine`) and stages candidate lessons, decisions and preferences for your review. The web UI has an import dialog (**Import** in its navigation) for the paste path and the folder path.

`import vault` is the fourth path and skips the gate on purpose: a folder of already-structured memory files (Claude Code's `name`/`description`/`type` frontmatter — both its variants — or plain markdown notes) carries every field a memory needs, so it maps deterministically. The set lands isolated under `memories/imported/<label>/` with its own scope and namespaced ids — nothing existing is read or modified, and deleting that one folder removes the whole set. An identical re-import is a true no-op (#530): unchanged memories are not rewritten, no audit event is appended and the `.bastra-imported` marker stays put — the run reports `created · updated · unchanged` so you can see which it was.

**Notes in the clients' own memory folders (#674).** Claude Code keeps a memory folder per project and Codex one per user; an agent that saves there instead of through `save_memory` writes notes recall never reads. `bastra doctor` lists every such folder that holds notes, with how many are not in the vault yet, and `bastra import clients` imports each one like `import vault` under its own label (`claude-code-<project>`, `codex`). The project opened in the home directory itself is `claude-code-home`, a project in `~/home` is `claude-code-home-home`; neither label carries the OS user name (#885). An earlier import of the home directory under `claude-code-users-<name>` (macOS) or `claude-code-home-<name>` (Linux) is moved to the new label on the next `bastra import clients` — folder, ids, links and source stamps — so no note lands in the vault twice; `--dry-run` shows the move without making it. The originals stay where they are; a re-run only writes what changed. `CLAUDE_CONFIG_DIR` and `CODEX_HOME` are honoured.
If a label move was interrupted, run `bastra import clients` again: it recognizes files already rewritten or renamed and finishes the move. If ownership or an old ID is ambiguous, it reports a skip instead of guessing or overwriting another note. Notes, attachments and symlinks in the old folder that this import did not write are left there and named in the output (#1048); only the imported Markdown and its marker move. A disappearing vault stops the move instead of recreating its root. You can move the leftovers wherever they belong.

Link targets that live on another surface (say, your Claude Code skills) can be declared once with `bastra skills add <id>` — declared ids render as solid nodes in the map's own **skills ring** instead of "unwritten" ghosts, and the curator stops reporting them as dangling links. No path, no folder scan, no sync: the id is the whole declaration (also available on any ghost's card in the web UI — **Is a skill**).

### Search and save from the terminal (#1492)

Without an agent, `bastra recall "<question>"` searches the vault and prints the matching memories (id, type and area, the day it was last written, title, summary). `--limit N` caps the hits (1–20, default 5), `--scope` and `--type` narrow the search, `--json` prints the raw answer for scripts.

Run `bastra recall --load <id>` with an ID from the hit list to print the complete Markdown body. For scripts, add `--json` to get the daemon's `load_memory` response, including the body and metadata. The same access rules apply as over REST.

`bastra save --title "…" --type lesson --scope my-project "The text."` saves a memory yourself. The text can also be piped in: `echo "The text." | bastra save --title … --type … --scope …`. Optional: `--summary`, `--recall-when` (repeatable; when the memory should come up), `--tag` (repeatable), `--topic a/b`. Omitting them takes the summary from the first line, the trigger from the title, and the tag and topic from the area. Both commands go through the running daemon's normal `recall` and `save_memory` paths, so a terminal save gets every check an agent's save gets (claim gate, credential redaction, audit, indexing). It is recorded as your own instruction (`write_origin: user-directed`). A save another memory already covers is held and that memory is named (exit 1); a memory with the same title is never overwritten.

`bastra save --dry-run …` shows what the same command would store and writes nothing: the target id and file, whether the memory would be a rule, a proposal or a note, and which fields lost credential values to redaction. It runs every check of the real save, so a save the real command would refuse is refused here too. With `--json` it prints the daemon's preview answer as is, including the complete file it would write. Before sending a preview, the CLI checks the running daemon’s tool schema for `dry_run` support and refuses if it is absent or unavailable.

### Feedback

`bastra feedback bug` / `bastra feedback idea` opens a prefilled GitHub issue form in your browser. The bug form carries a sanitized diagnostics block — version, OS, Node, embedding mode, vault size; never file paths, never vault content — and you review and submit it yourself. The web UI links both forms at the bottom of its side panel.

### Cursor rules

Cursor is not tested. The commands exist: `bastra install cursor` registers the MCP server globally. The behavioural layer — *recall before editing, save durable rules* — is a second step, once per project:

```bash
cd your-project
bastra rules cursor          # writes .cursor/rules/bastra-recall.mdc
```

This is not an oversight. Cursor's User Rules live in its settings UI, not on disk, so there is no global file to install; project rules live in the repo and are version-controlled. That is also the upside — commit the file and everyone on the repo gets the same behaviour. `bastra rules remove cursor` takes it back out.

Claude Code and Claude Desktop need no equivalent step: they share `~/.claude/skills/`, which `bastra install` writes for you.

### Shell completion

```bash
bastra completion zsh  > "${fpath[1]}/_bastra"          # zsh
bastra completion bash > /usr/local/etc/bash_completion.d/bastra
bastra completion fish > ~/.config/fish/completions/bastra.fish
```

Completes subcommands, surfaces (`install <TAB>` → `claude-code`, `cursor`, …) and flags. Start a new shell afterwards.

### Code awareness — what depends on the file you are editing

> **Experimental.** Code awareness uses Graphify to build a code map of a
> repository. It can help an agent find its way into an unfamiliar or large
> repository. For “what breaks if I change this” it measurably did not beat
> plain search on repositories like ours, and it costs context (the dependents
> block before edits) and background CPU (graph refreshes).

Off until you turn it on, per repository:

```bash
bastra code enable          # in the repository you want it for
bastra code                 # what is enabled, and how current it is
bastra code disable         # turn it off again
```

With it on, Recall reads a map of your code and tells the agent, before it
edits a file, which other files import or call into it. It also adds a
`find_code` tool for looking up a symbol by name instead of grepping for it.

The map is built by [Graphify](https://github.com/Graphify-Labs/graphify), a
separate open-source tool Recall installs on request (see
[INSTALL.md](./INSTALL.md)). It runs locally, reads only code, and sends
nothing anywhere — no LLM ever sees your source.

Details worth knowing:

- The map lives in `graphify-out/` inside the repository and is excluded from
  git automatically. It is never committed.
- It refreshes itself after edits, commits and branch switches, usually within
  a few seconds. While it is behind, anything Recall shows from it is marked
  as possibly outdated rather than presented as current.
- Nothing is indexed for a repository you have not enabled.
- `enable` and `disable` work from anywhere inside the repository and take
  effect within a few seconds, without restarting anything. A linked git
  worktree is its own repository and is enabled on its own.
- `BASTRA_CODE_AWARENESS=off` turns the whole feature off without changing
  what you enabled.
- In telemetry, the delivered-block count and token cost use the same delivery
  records. The passive code share means the share of Write/Edit injection,
  not all hook lanes. Build duration includes successful and failed builds,
  excluding lock checks and skipped runs.
- macOS and Linux for now.

**Coverage map from your own test runs (experimental, off by default).** The
graph cannot see a test that reaches your change at runtime only — through a
spawned daemon, the CLI, an HTTP call, a shared fixture. A coverage map can,
and nobody has to run a suite to build it:

```bash
bastra config set coverageMap.enabled true
```

With that on, and only in repositories with code awareness, a test command the
agent runs through Bash (`npm test`, `node --test`, `vitest`, `jest`,
`tsx --test`) is rewritten to run with `NODE_V8_COVERAGE` set, so Node writes
raw coverage into `.bastra-coverage/raw/` inside the repository (the directory
ignores itself in git). Recall folds that in the background, at the same
moments the graph refreshes, into `.bastra-coverage/coverage-map.json` — which
tests executed which files and functions, paths and names only, never source —
and deletes the raw files. The dependents block then carries one more line:
"Tests that ran the changed functions (coverage map, 2 h old): …", at most
five, ranked by how many of the changed functions each test executed, never as
an instruction. `bastra code` and `bastra doctor` show whether a map exists and
how old it is.

Worth knowing before switching it on: the rewrite changes the command the agent
wrote, which is why this is its own switch, and it happens only for Claude
Code; a permission rule that matches on the command prefix, such as
`Bash(npm test:*)`, sees the rewritten command (`export NODE_V8_COVERAGE=…;
npm test`), so Claude Code may ask about a test run it used to allow without
asking; a test run costs about 40 %
more wall time under coverage (measured on `packages/core`: 10.5–10.8 s plain,
14.7–15.4 s with coverage) and leaves about 170 MB of raw output per run until
the next fold; and a process that loads no test file of its own — a daemon a
test spawned — cannot be attributed to its test and is dropped. The map is
attributed per process: where one process runs several test files — Jest
workers, `node --test --test-isolation=none` — every one of those tests is
credited with everything any of them executed. Collection stops on its own if
unfolded raw output reaches 1 GB. With the switch off, a map already on disk
is not read either.

If something looks wrong, `bastra doctor` reports the state of every enabled
repository, and `bastra code rebuild` repairs a broken map after asking.
A busy build lock is retried after 10, 20, 40, 80, 160 and 320 seconds; further
automatic triggers do not shorten these waits. After the seventh locked attempt,
automatic refreshes pause and retry once per hour. A successful attempt
restores normal refresh triggers; a continuing lock keeps the hourly pace.
After three failed builds in a row, automatic refreshes stop until you ask.
Both states are visible: `bastra code` and `bastra doctor` print `refresh
paused` or `refresh stopped` under the repository, with the last error and the
time of the next automatic attempt. `bastra code index` (or `bastra code
rebuild`) is the way back: it builds the map now and tells the running daemon
to clear the pause or stop and resume its own triggers. The refresh log
records the pause as well. Function anchors accept `file.ts#name` and
`file.ts#name()` equally; Windows-style CRLF diffs are read normally.

### REST API (for non-MCP clients)

The daemon exposes a REST API on `http://127.0.0.1:6723/api/v1/` covering every tool the MCP server offers. This is the integration point for clients that can't speak stdio-MCP.

Endpoints (all `POST`, JSON body):

| Endpoint | Tool |
|---|---|
| `/api/v1/recall` | recall |
| `/api/v1/load_memory` | load_memory |
| `/api/v1/save_memory` | save_memory |
| `/api/v1/edit_memory` | edit_memory |
| `/api/v1/find_document` / `read_document` / `open_document` | document search |
| `/api/v1/find_code` | code graph lookup |
| `/api/v1/save_document` / `recategorize_document` / `move_document` | document write (Recall Pulse; needs `BASTRA_DOCUMENT_WRITE=1`) |
| `/api/v1/save_product_doc` | product docs |

In addition, `GET`/`POST /settings/docs` reads/writes the product-docs settings (`{mode, language}`) — loopback-only like `/hook/*`, intended for local UIs such as the Bastra Mac app's options pane.

**Routes under `/ui/` belong to the web UI**, not to integrations: they answer only while it is switched on (`ui.enabled`, see [Web UI](#web-ui--on-by-default-on-macos)) and, with an account, only to a signed-in session. Since 1.3.0 this also holds for two reads that used to answer without it (#1571):

| Endpoint | Meant for | Web UI off |
|---|---|---|
| `GET /ui/vault-image` (optional `?entity=…`) | the web UI: the vault's emblem | `404` with `{"error":"ui disabled"}`; without an image `404` with `{"error":"no vault image"}` |
| `GET /ui/import-count` | the web UI: open import candidates in the navigation | `404` with `{"error":"ui disabled"}` |
| `GET /hook/import` | the session hook on this computer (loopback only): the same count | answers as before |

A local script that needs the count uses `GET /hook/import`. If another client showed the vault image from `/ui/vault-image`, switch the web UI on (`bastra config set ui.enabled true`) or read `vault-image.<ext>` in the vault folder.

**Liveness:** `GET /health` (token-free on loopback) and `GET /api/v1/health` (token + CORS, for browsers) return the same document — `ok`, `version`, `vault_size`, `uptime_seconds`, `started_at`, and the semantic-recall state (`on` / `off` / `degraded`). Neither counts as activity, so probing does not keep the daemon from its idle shutdown. A daemon whose `uptime_seconds` keeps resetting is restarting behind your back.

With 1.3.0, explicit `recall` calls through REST and the local stdio MCP forwarder accept the same search options and share the core hit fields. REST can additionally return `conflict: true` for a memory with an unresolved conflict, while stdio leaves out that flag. Set `min_score` explicitly to apply the same floor to both calls. REST defaults to the configured floor (normally 30) and stdio defaults to 0. With an embedding provider available, both use hybrid search even for short queries and identifiers. The returned `query` counts toward `max_tokens`; a very long query can be shortened in the answer to fit. Use `load_memory` to get a hit’s revision before editing it. Automatic hook hints retain their own search routing. [Hook and tool payloads](./hooks.md).

Auth and CORS:

- **Token:** `bastra token` prints the daemon's API token, minting one on first use (`bastra token rotate` issues a fresh one; `bastra token clear` removes it, locking out browser/REST clients). It's stored in `cli-settings.json`; the daemon reads it at startup, so restart after issuing, rotating, or clearing. `bastra` (the status panel) and `bastra status` show whether a token is set, without printing it. `BASTRA_API_TOKEN` overrides it.
- **Local tools** (CLI, MCP-forwarder — no `Origin` header) reach `/api/v1/*` without a token only when **both** are loopback: the peer socket *and* the `Host` header (`127.0.0.1` / `localhost` / `[::1]`). A foreign `Host` over a loopback socket — DNS rebinding, or a local tunnel/reverse proxy — always needs the token, and so does a request with **no** `Host` header at all: a raw port-forwarder (`socat`, `ssh -L`) adds none, so a missing header is no proof of a direct local client (#526). Set `BASTRA_AUTH_LOOPBACK_SKIP=0` to require the token even for direct local callers.
- **No token configured** (nothing minted, `BASTRA_API_TOKEN` unset or empty) does **not** mean an open daemon. The tokenless direct-local path is the only way in; everything else — a foreign `Host`, a missing `Host`, any browser `Origin` — gets `401`, and no bearer can satisfy it until you run `bastra token` and restart the daemon (#526). So a tunnel is usable only with a token: mint one first, the "it worked without one" setup is gone by design.
- **Browser clients** (any request *with* an `Origin` header) must always present the token **and** be on the CORS allowlist — even over loopback, since the user's browser shares `127.0.0.1` with the daemon and only the `Origin` header tells a real site from a stray one.
- **CORS** is deny-by-default: with `BASTRA_CORS_ORIGIN` unset, **no** browser origin is allowed. For a hosted web app, set an allowlist: `BASTRA_CORS_ORIGIN=https://your.host` (comma-separated for several) — the daemon then reflects only listed origins and a browser blocks the rest. `BASTRA_CORS_ORIGIN=*` remains available as an explicit tunnel/dev opt-in (the daemon logs a warning when combined with a minted token).
- **DNS rebinding** is blocked on both surfaces: the token-less loopback endpoints (`/health`, `/hook/*`, `/vault/count`) answer only requests whose `Host` header is present **and** loopback, and `/api/v1/*` drops its token exemption for any non-loopback `Host` — a rebound page or a tunnel gets a `401`, not data. `BASTRA_ALLOWED_HOSTS` (comma-separated) opens the loopback-only endpoints for tunnel setups; it does **not** make `/api/v1/*` token-free for those hosts.

To reach this daemon from a hosted web app (e.g. a site's admin talking to the user's *local* vault from the browser), set `BASTRA_CORS_ORIGIN` to the site origin, run `bastra token`, and paste the token into the site. When that site is served over **HTTPS** (e.g. `https://bastra.io`), Chrome sends a **Private Network Access** preflight for the public-origin → localhost call; the daemon answers it automatically with `Access-Control-Allow-Private-Network: true` for allowed origins — no extra config. For the manual hosted-page Safari check, use the synthetic [browser bridge probe](./browser-bridge-verification.md). The generated local REST contract lives in [openapi.yaml](./openapi.yaml). ChatGPT (web and phone) and other cloud clients cannot reach `127.0.0.1`; they connect over MCP at `/api/v1/mcp` through your own public HTTPS address. [Remote access](./REMOTE-ACCESS.md) covers the tunnel, the OAuth login and how to revoke clients.

> **Status:** the REST contract is generated from the routes. Remote MCP for ChatGPT web and the ChatGPT iPhone app is included since 1.1.8 and was checked end to end on 2026-10-29. The Custom GPT Action path is [legacy](./openapi-generation.md#legacy-custom-gpt-action): OpenAI retires Custom GPTs on 2026-12-11.

### Model recommendations — when a release suggests a different local text model

**The local text model.** `bastra models` shows the local text model behind keyword expansion, reranking and the draft check, plus what this machine's RAM tier can carry (below 16 GB: none). `bastra models set <tag>` pulls a model and stores the choice in `~/.bastra/cli-settings.json`; the environment variables `BASTRA_EXPAND_MODEL` / `BASTRA_RERANK_MODEL` override the stored choice. The embedding model is a separate thing (`bastra embeddings`) and is not touched by anything described here.

**What a new install is offered, and what runs without a choice.** These are two different things. The installer suggests `tev1:4b` (4.5 GB download) from 16 GB of RAM, offers `gemma4:12b` (8.1 GB) as the more accurate, slower alternative from 24 GB, and suggests `gemma4:12b` from 32 GB; it pulls and stores what you pick. That `tev1:4b` fits a 16 GB machine next to the embedding model is derived from its size — the comparison behind the suggestion ran on one 24 GB machine. An install that never stored a choice keeps running `gemma3:4b`, the built-in fallback, exactly as before: the new suggestion switches nothing on an existing install. It shows up there as the `recommended:` line of `bastra models` and as the recommendation described below. Where no recommendation is open, `bastra models` prints a `to switch:` hint under that line; it always names the model on the `recommended:` line, and where a tier has a heavier alternative, it follows on a line of its own, `alternative:`.

**What a recommendation is.** A release can carry a recommendation: per hardware tier (16 GB, 24 GB, 32 GB and up) a model, its download size, and one sentence on what gets better with that model. It ships inside the release, so showing it needs **no additional network access**. A release without a recommendation shows nothing and changes nothing.

**The current recommendation.** Since 1.1.0 the release carries one, named `2026-10-tev1`:

| RAM of the machine | Recommended model | Download | What the notice says gets better, compared with `gemma3:4b` |
| --- | --- | ---: | --- |
| below 16 GB | none | – | – |
| 16 GB to under 32 GB | `tev1:4b` | 4.5 GB | fewer wrong verdicts in the draft check, much harder to steer with injected text, a more accurate reranker; similar draft-check/reranker answer times, but slower keyword expansion and more notes without phrases |
| 32 GB and up | `gemma4:12b` | 8.1 GB | fewer wrong verdicts in the draft check, harder to steer with injected text, a clearly more accurate reranker — at about three times the answer time |

The numbers behind these sentences are in the [local model comparison](local-model-comparison.md), measured against `gemma3:4b` on one 24 GB machine with invented data. The sentence compares with `gemma3:4b`, also when you run a custom model. If you already use any model named in the active recommendation, no automatic switch notice appears, regardless of the tier: a 24 GB install using `gemma4:12b` is not prompted to move to `tev1:4b`, and a 32 GB install using `tev1:4b` is not prompted to move to `gemma4:12b`. The comparison ignores letter case and accepts a tag starting with a listed tag followed by `-` (for example `gemma4:12b-it-q4_K_M`). Bare names, `:latest`, and other sizes do not count as that model. `bastra models` still shows the tier’s pick and a manual switch command. Keyword expansion took 1.5 s instead of 0.9 s with `tev1:4b`, and 16 of 180 notes received no phrases instead of 1; the similar answer times refer to the draft check and reranking.

**Never switched automatically.** bastra never changes your model on its own — not on update, not with `update.mode auto`, not through the agent. New installs are simply offered the recommended model by the installer. Existing installs are told, and the answer is yours.

**When the notice appears.** All of these have to hold:

- the installed release carries a recommendation, and it has an entry for this machine's tier;
- the machine is at or above the 16 GB tier (below it, no text model runs);
- a text model is in use on this install: Ollama is the embedding provider (only then does the daemon run trigger expansion, the draft check and the search copilot), or you set a text model up yourself — stored with `bastra models set` or pinned by environment variable;
- the model in effect is not already any model named in the active recommendation;
- update notices are not switched off (see "Switching it off" below);
- you have not answered yet — or you answered `later` and 7 days have passed, or the release carries a new recommendation.

**When it does not appear.** If any of the points above fails. In particular: once a model of the active recommendation is in effect, after `switch`, after `dismiss`, and for 7 days after `later`. A model outside that set gets the notice even if you chose it yourself.

**Where it appears.** Five places, all reading one shared note of your answer in `~/.bastra/cli-settings.json`, so an answer given in one place silences the others:

1. **`bastra update`** asks at the end. On a terminal it waits for one of three keys; without a terminal it only prints the notice and never waits.
2. **The catch-up question.** An update is run by the updater that was installed before it, and an updater from before this feature cannot ask. So the first `bastra` command you run on a terminal afterwards asks instead — after the command's own output, without changing its exit code, and once per recommendation. It does not ask when `bastra update` already asked, or when you already answered in the chat or on the command line. It never asks without a terminal on both ends (so not in pipes, scripts, hooks or background runs), and never after `--json`, `--help`, `--version`, `bastra update`, `models`, `config`, `token`, `completion` or `uninstall`. Enter, or anything it does not recognise, counts as `later`. Ctrl-C or end of input records no answer: the other places keep asking, the terminal does not ask a second time. An answer you gave elsewhere a moment earlier is never replaced by the question, and two commands finishing at the same moment ask once: the question is claimed under a lock on the settings file. If that lock cannot be had within a few seconds — another bastra process holds it, or one was interrupted and left it behind — nothing is asked and nothing is written; the question comes with the next command.
3. **`bastra models`** shows the recommendation at any time, also after you dismissed it.
4. **The agent's session start** carries the notice normally once per UTC calendar day per user, shared by Claude Code and Codex across all sessions, until you have answered. Its own marker is `~/.bastra/model-session-hint-shown.txt`, independent of the CLI line: neither path suppresses the other. The day is marked only when the block is included in the prepared hook response. A fresh busy or inaccessible lock skips silently without waiting or marking. A lock older than about ten seconds gets one immediate takeover attempt; the day marker is checked under the lock before a block is inserted. If session starts simultaneously reclaim an orphaned lock, the notice can rarely appear twice on the same day. Like the CLI day marker, a new recommendation ID alone does not bypass that day's marker. The agent is instructed to tell you about it, name the download size and ask. It may run the commands below for you, but only after your explicit answer.
5. **One dim line after CLI commands**, on stderr, normally once per day — wherever the catch-up question does not apply. Parallel commands share the day claim. A day lock older than about ten seconds is reclaimed without waiting; if commands simultaneously reclaim an orphaned lock, the line can rarely appear twice. If the day lock is fresh or unwritable, it silently skips that call without waiting; session start, the update question and catch-up do not use that lock. Not after `bastra update`, `models`, `config`, `token`, `completion`, `help` and `version`. The UTC day changes at 01:00 or 02:00 local time in Central Europe, depending on daylight saving time; the CLI line and agent block use the same day boundary.

**The three answers.** Every notice prints the exact commands; they name the recommendation they answer (and, for a switch, the model):

```bash
bastra models switch <recommendation> <model>   # pull the recommended model, check it, then switch
bastra models later <recommendation>            # keep the current model, ask again in 7 days
bastra models dismiss <recommendation>          # keep it, never ask again for this recommendation
```

- `switch` — see "The safe switch" below. Afterwards nothing asks again for this recommendation.
- `later` — nothing changes; every place stays silent for 7 days and then reminds you (the session start and the dim line; the terminal question is not repeated).
- `dismiss` — nothing changes, and the notice does **not come back** for this recommendation. You may be giving up better recall quality. Every place that offers or confirms `dismiss` says so, and the agent tells you before it runs the command. `bastra models` keeps showing the recommendation, you can still switch later, and a later, new recommendation asks again.

All three work without a terminal.

**An answer only counts for what you were shown.** The commands carry the recommendation's name because the notice and the command can come from two different programs: a daemon that is still the previous version, and a command line that is already the new one. If the recommendation has changed in between, or the command names none, bastra refuses it, says what the current recommendation is, and changes nothing — a yes to one model never downloads another. For the same reason the answer does not depend on the shell it is typed in: if the recommended model happens to be pinned by an environment variable in your shell but not in the daemon, the answer is still recorded and the daemon stops asking.

**The safe switch.** `bastra models switch …` does these things in this order: it pulls the new model (skipped if it is already there), sends it one short real request, and only when that was answered stores the new model together with your answer — in one write, so there is never a new model without the answer or the reverse. The daemon reads the model at start, so restart it afterwards (`bastra update` restarts it, or restart your AI clients).

**Which Ollama the switch talks to.** Every request of the switch — is Ollama running, is the model there, the test request — goes to one address, worked out from `BASTRA_OLLAMA_URL` (default `http://localhost:11434`) before the first request is made. That address has to be on this machine, redirects are refused, and a query or fragment in the configured URL is left out. The switch is refused, without a single request, when the configured URL points to another machine, when it carries a user name or password (`http://user:pass@host`), or when it cannot be read as an http(s) URL. The refusal names at most the host — never the user name, the password, a token or the rest of the URL, in whatever spelling they were written — because what the command prints can end up in a chat transcript. In those cases `bastra models set <tag>` switches without the test request.

**When something fails.** If Ollama is not running, the pull fails or is interrupted, the test request fails or comes back empty, or the setting cannot be saved, the command prints the reason, exits with code 1 and changes nothing: your model stays as it was, and the question stays open. The same holds when `~/.bastra/cli-settings.json` is not valid JSON, or is there but cannot be read (wrong permissions, for example): bastra refuses to write to it rather than replace your other settings with defaults — repair the file or its permissions first. The second case is not special to model decisions: a command that stores a setting reads the file once, changes exactly what it read, and does not write when that one read failed. A model answer or switch is also refused, with a message, when the lock on the settings file cannot be had (another bastra process holds it, or an interrupted one left it behind; it is taken over after about ten seconds) — nothing is written, and you can simply repeat the command.

**Switching back.** The old model is never deleted. After a switch the command prints the exact way back: `bastra models set <previous tag>`. Removing an unused model from disk is yours to do (`ollama rm <tag>`).

**With `BASTRA_EXPAND_MODEL` or `BASTRA_RERANK_MODEL` set.** You get the notice as well. It names the variable and says that it overrides the stored choice: a switch stores the new model, but the variable keeps winning until you remove it and restart the daemon. If the variable already names any model of the active recommendation, there is no notice. The agent's session-start notice shows your current model only when it is a plain model tag (letters, digits and `. _ - : /`); anything else appears as "a custom model", and the variable is named without its value.

**Switching it off.** `BASTRA_UPDATE_CHECK=off` silences the notice at the session start, after CLI commands (the catch-up question and the dim line) and at the end of `bastra update`; so does `bastra config set update.mode off`. `bastra models dismiss <recommendation>` silences one recommendation. `bastra models` always shows it, whatever is switched off.

### Which device Ollama computes on

The Ollama server picks the device, not Bastra: the variables below belong to the environment of the Ollama server, and Bastra has no setting for this.

| I want | Set on the Ollama server |
|---|---|
| the processor only | `CUDA_VISIBLE_DEVICES=-1`, `ROCR_VISIBLE_DEVICES=-1` (Windows: `HIP_VISIBLE_DEVICES=-1`) and `OLLAMA_VULKAN=0` |
| a discrete NVIDIA card | `CUDA_VISIBLE_DEVICES=<UUID>`, the UUID from `nvidia-smi -L`; with an integrated GPU beside it also `OLLAMA_VULKAN=0` |
| a discrete AMD card | with ROCm `ROCR_VISIBLE_DEVICES=<UUID>`, from `rocminfo` (Windows: `HIP_VISIBLE_DEVICES=<number>`); a card that runs through Vulkan `GGML_VK_VISIBLE_DEVICES=<number>` |
| the integrated GPU | `OLLAMA_IGPU_ENABLE=1` (Ollama leaves most integrated GPUs out by default), `GGML_VK_VISIBLE_DEVICES=<its number>`, and hide the discrete card: `CUDA_VISIBLE_DEVICES=-1` (NVIDIA), `ROCR_VISIBLE_DEVICES=-1` (AMD) or on Windows `HIP_VISIBLE_DEVICES=-1` (AMD) |
| the discrete card, because the integrated GPU is unstable under Vulkan | `GGML_VK_VISIBLE_DEVICES=<number of the discrete card>`, for example `1` when it is `Vulkan1` |

`CUDA_VISIBLE_DEVICES` is for NVIDIA, `ROCR_VISIBLE_DEVICES` for AMD with ROCm on Linux, `HIP_VISIBLE_DEVICES` for AMD with ROCm on Windows, `GGML_VK_VISIBLE_DEVICES` for any card that runs through Vulkan. `-1` removes that kind of device; `OLLAMA_VULKAN=0` turns Vulkan off. The numbers of cards can change, so a UUID is the safer choice where there is one. Details: [Ollama, hardware support](https://docs.ollama.com/gpu).

Where to set them ([Ollama FAQ](https://docs.ollama.com/faq)):

- **Linux with systemd:** `systemctl edit ollama.service`, then under `[Service]` one line per variable, such as `Environment="CUDA_VISIBLE_DEVICES=-1"`; afterwards `systemctl daemon-reload` and `systemctl restart ollama`.
- **macOS:** `launchctl setenv NAME value`, then restart the Ollama app. Macs compute through Metal, so the table above is for Linux and Windows.
- **Windows:** quit Ollama from the taskbar, add the variable under *Edit environment variables for your account*, then start Ollama again.

To check, run a search and then `ollama ps`: the PROCESSOR column says `100% GPU`, `100% CPU` or how the model is split.

### Battery mode — keep background Ollama work off the battery (macOS)

Opt-in, off by default: `bastra config set battery.saver on` (or
`BASTRA_BATTERY_SAVER=1` in the daemon's environment, which wins over the file),
then restart the daemon. It checks the power source once a minute with
`pmset -g batt`; a plug change takes effect within 60 s. While the Mac runs on
battery:

- background paraphrasing (doc2query) and its catch-up round wait for AC,
- the embedding model is not warmed at boot, at turn start or at session start,
- the model unloads after 60 s without an embed instead of the configured
  `BASTRA_OLLAMA_IDLE_UNLOAD_MS` window.

An explicit `recall` still uses semantic search; the first one after an unload
is about 0.5–1 s slower because it loads the model. Hook lanes are unchanged.
On Linux and Windows the power source reads `unknown` and nothing is deferred.
`/health` reports `power: {battery_saver, source, saving}`, and `bastra doctor`
shows a "battery saver" row. bastra cannot stop the Ollama app itself or other
Ollama clients; an idle Ollama server without a loaded model costs little.

### Doctor and release diagnostics

`bastra doctor --fix` repairs registrations without enabling intentional opt-ins. A missing save-notice entry alone keeps healthy recall hooks enabled and names the reinstall command. Under daemon origin, a `config_fingerprint` mismatch warns that running behaviour differs from `daemon.env` pins and the macOS managed service environment; paths/secrets/client-only keys are excluded and the exit code is unchanged. Existing unreadable settings are preserved and setting writes stop. See [Doctor](https://github.com/n0mad-ai/bastra-recall/wiki/Doctor), [telemetry](https://github.com/n0mad-ai/bastra-recall/wiki/Telemetry) and the [release checklist](./RELEASING.md).

With a supported native Claude Code or Codex CLI registration, `bastra doctor` checks whether a synthetic `SessionStart` marker reaches the model request. Doctor runs the registered Recall hook in an isolated client profile and captures the request locally before a model answers. The regular Recall session, context assembly from the vault and hook approval in your normal profile are outside the probe.

The probe is unavailable on Windows, with detected managed client settings, with a daemon outside loopback, when Doctor cannot find the native executable, or when the `SessionStart` registration lacks a supported direct Recall command. A custom wrapper around the hook falls into that last case. Other clients, such as Claude Desktop and Cursor, have no native probe for their MCP start context. `bastra doctor --json` omits the probe.

### Replay your own prompts: `bastra doctor --replay`

An offline estimate from the telemetry can mislead: a contributor counted which hint slots the lane scope filter *would* drop, switched it on, and a replay of the same 438 prompts showed it removing ten useful slots to get rid of four (#702). `bastra doctor --replay [--days N]` answers the question the estimate could not — how does recall behave on **your** vault with **your** prompts?

It reads your Claude Code transcripts of the last N days (default 14; `~/.claude/projects/*/*.jsonl`, `CLAUDE_CONFIG_DIR` honoured), keeps every user turn with the working directory Claude Code logged for it, and sends each one through the running daemon's prompt lane — the same code the `UserPromptSubmit` hook runs — in shadow: session ids `replay-<run>-<original session>`, no vault writes, no statusline, no usage sidecar, no draft claims. The replay's telemetry lands in its own `replay-YYYY-MM-DD.jsonl` next to the live `events-*.jsonl`, tagged `dimensions.client: "replay"`; `bastra logs --stats` and the UI report read only `events-*.jsonl`, so a replay never moves a live number. System turns (task notifications, agent mail, `<system-reminder>` blocks) are sent and tagged, not dropped, so their share shows up.

The report lists: the share of system turns; owner prompts, how many the trivial gate skipped and how many got a hint; hint slots and the share taken by the ten most frequent notes; the share of slots on notes the agent actually loaded (`load_memory` calls in the same transcripts); p50/p95 lane latency and the number of timeouts. `--json` prints the same as JSON. Without a vector arm, the same transcripts and settings give the same report twice (each run starts with fresh per-session state); latency and timeouts are measured, so they vary from run to run and stand on their own line. With an embedding provider (Ollama) the hits also depend on whether the vector arm makes its deadline under the current machine load, and the usage-based hint suppression reads the live usage sidecar, so two runs can differ in their hint numbers too. Without transcripts in the window the report says "not evaluable" and asks you to come back after a week; `bastra onboard` runs the replay once at the end for the same reason, on the latest 200 turns so it stays quick; `bastra doctor --replay` replays them all.

To compare two settings profiles on the identical turns, start a second daemon with the candidate environment on another port, point the replay at it with `BASTRA_DAEMON_URL`, and keep each `--json` report; `--compare <report.json>` prints the deltas next to the current run. A daemon from before this version does not know the replay mode; the command refuses to run against it rather than drive the live lane.

### Troubleshooting

- **Ollama says `using already-running ollama on 11434`** — another server answered after the first check. Bastra reuses it without starting a competing server; a brew or systemd start label appears only after that start command succeeded.
- **Daemon not reachable / `ECONNREFUSED`** — the MCP forwarder normally auto-spawns the daemon on the first tool call. Check with `curl -sS http://127.0.0.1:6723/health`; `bastra status` shows the same thing in readable form. If the forwarder was disabled (`BASTRA_FORWARDER_SPAWN=0`), remove that override and restart your AI client.
- **MCP is not registered with Claude Code, Claude Desktop or Codex/ChatGPT Desktop** — run `bastra doctor` to see which config is missing or broken, then re-run `bastra install <surface>`. The config paths are printed in both outputs.
- **A feature seems to do nothing** (memories come out in English, no save suggestions, recall never looks at the vault first) — `bastra doctor` ends with a **features** section: one line per feature, on or off, and for every off item the command that turns it on (`bastra config set language.primary <code>`, `bastra config set reflex.enabled true`, `bastra config set promptImpact.enabled true`, `bastra onboard`, `bastra embeddings on`, `bastra install <surface>` …). Claude Code's own `"disableAllHooks": true` shows up there too. So do two env keys in a client's MCP entry that narrow what the model can do: `BASTRA_TOOL_SURFACE=search` (recall only, the agent can never save) and `BASTRA_MCP_SESSION_CONTEXT=0` (no session context on the first tool call), each with the entry to edit. Features that are off by default on purpose — code awareness, the experimental change-impact block, product docs, the web UI outside macOS, the archiving `rm` for Claude Code — are listed under their own heading as intentional, not as a problem. None of it changes doctor's exit code, and `--fix` never switches a feature on.
- **`the settings file exists but cannot be read`** — `~/.bastra/cli-settings.json` is there, but your user may not read it (or it is a directory). bastra stops instead of writing a fresh file over it, because that would drop every setting in it. Fix the permissions (`chmod 600 ~/.bastra/cli-settings.json`) and run the command again. This holds for every command that stores a setting.
- **`could not get the lock on the settings file`** — a model answer or switch found `~/.bastra/cli-settings.json.lock` held by another bastra process, or left behind by one that was interrupted. Nothing was written. Wait a few seconds and repeat the command; a lock nobody holds any more is taken over after about ten seconds.
- **`could not get the lock on a private bastra store`** — the task store or the assistant addresses are locked by another bastra process, or by one that was interrupted. Nothing was written. Such a lock is never taken over by age: a lock whose process has ended, or that dates from before the last restart of this computer, is taken over automatically; one whose process still runs is not. If it stays blocked, stop the daemon and every bastra command, then run `bastra tasks recover --lock` (it also restores the task backup). If that refuses a live owner, the process number in `~/.bastra/proactive-tasks.json.lock` belongs to a running program: end it if it is a leftover bastra process, or restart the computer. Locks written by version 1.2.0 or older carry no restart marker; with every bastra process stopped, rename that lock file aside.
- **`ESTATEELSEWHERE` / `App state for … was moved into a database`** — this process uses a different database than the one the state was imported into, usually because `BASTRA_DB_PATH` is set in one place (your shell) and not in another (the daemon service), or a `recall.db` was restored from a backup older than the import. Nothing was read or written. Use the same `BASTRA_DB_PATH`, or none, everywhere. To import the original into the active database on purpose, stop all bastra processes and rename the named `.pre-db` file back to its original name.
- **The web UI stays locked: "Recall cannot open its app database"** — sign-in and sessions live in the app database (`~/.bastra/recall.db`, or the file `BASTRA_DB_PATH` names). While it cannot be opened, the web UI is locked on purpose, even without an account. `bastra account status` names the file it tried. Causes and remedies:
  - *Permissions:* the file and its folder must belong to your user: `chmod 700 ~/.bastra`, `chmod 600 ~/.bastra/recall.db`.
  - *Wrong path:* `BASTRA_DB_PATH` points to a folder, a missing drive or a cloud-synced place. Correct or remove it, in your shell and in the daemon service alike, then restart the daemon.
  - *Disk full:* free some space; the database needs to write even to open.
  - *Damaged file, or one from a newer bastra version:* update bastra first. If that does not help, restore a snapshot from `recall.db.backups` as described under [Recovery and downgrade](app-database.md#recovery-and-downgrade); keep the old file.
  - *File missing:* no lock. Bastra creates an empty database, so the account and the settings stored in it are gone until you restore a backup.

  Once the cause is fixed, "Try again" on the page opens the database anew.
- **Vault path missing or not writable** — pass `--vault <path>` during install or set `BASTRA_VAULT_PATH`. The directory must exist and your user must be able to create `.md` files in it; use a throwaway vault while testing.
- **Client daemon running despite autostart** — on macOS the forwarder first waits up to 10 seconds for the installed managed service, then falls back if needed. `bastra doctor` names the client owner. A headless service waits for that daemon to finish its idle lifetime, without interrupting your session. Linux service setup remains separate (#566); `BASTRA_FORWARDER_SPAWN=0` still prevents client starts.
- **Port `6723` already in use** — find the owner with `lsof -i :6723 -P -n`. Either stop the stale process or move the daemon with `BASTRA_HTTP_PORT=<port>` and point forwarders/hooks at the same endpoint via `BASTRA_DAEMON_URL` / `BASTRA_HTTP_URL`.
- **Recall returns nothing, or hits from the wrong vault** — confirm the registered vault with `bastra doctor`. Memory files need valid YAML frontmatter; files that fail validation are skipped. Weak or missing `recall_when` values are the other common cause — that field carries the most search weight.
- **Semantic recall shows `degraded`** — the daemon booted with embeddings on, but the provider stopped answering (Ollama not running, model deleted). `/health` reports `semantic_recall: "degraded"` plus the underlying error; recall keeps working on BM25 alone. Fix with `ollama serve` / `bastra embeddings on`.
- **Statusline costs changed** — cache writes marked as one-hour now use the one-hour price. If the external price table lacks that rate for a model, the display estimates that share at the five-minute rate instead of showing `NaN`.
- **Today in the statusline** — entries from yesterday are not reused after midnight. A valid empty result for a day is still cached, so the display does not reread transcripts on every refresh before the first activity.
- **Multilingual statusline alignment** — non-spacing combining marks do not take a terminal column regardless of script; spacing marks retain their width. Labels with Hebrew, Arabic, Thai or Tamil marks therefore keep their padding aligned.
- **Where logs live** — `bastra logs` renders them readably (`-f` to follow, `--since 1h`, `--source hook|daemon`); one line per event instead of raw JSONL. The files themselves sit outside the vault at `~/.bastra/logs/events-YYYY-MM-DD.jsonl` (override: `BASTRA_LOG_PATH`). The daemon deletes event logs older than **90 days** (`BASTRA_LOG_RETENTION_DAYS`), and the replay logs `replay-YYYY-MM-DD.jsonl` on the same window; the floor is 30 days, because the curator mines that window for reflex promotions and a shorter setting would quietly degrade recall.
- **Convention evidence per session** — `bastra logs --conventions [--since 7d]` reads local logs offline: shown/loaded memory IDs, gate denials/timeouts, harvest stored-wording matches and validator receipts. `followed: receipt|deny-cleared` labels mechanical evidence only; missing attribution, historical vault availability and unlogged first-visible/repair results stay `unknown`. Failed, blocked and unverified attempts remain counted; these counts are not a compliance rate.
- **Reading context ROI** — `bastra logs --stats` reports hint tokens per acted-on load for pre-tool, session and bash-pre hooks. Its line shows how many loads had a matching source; older or unmatched loads are listed as unattributed rather than guessed into the ratio.
- **Reading dimension labels** — the stats tables distinguish rows from before dimension stamping (`pre-#263`), current load/read tool calls without a stamp (`tool call — not stamped`), and recall IDs with no matching `hook_recall` row (`unmatched`). An unmatched row can also be a reflex hint; it does not prove a time-window cut.
- **Reading the `candidates` column** — the use-rate tables in `packages/daemon/scripts/stats.ts` and in the Telemetry tab ("Recall quality": hit bands and hint sources; `candidates` in the `/ui/telemetry` report) count `candidates`: the engine's top-k per hook recall, before the hook applies its score floor, scope filter and per-session dedup. It is not the number of hints a client was shown — that count is not in these tables; the usage sidecar keeps it per memory, all-time. `loaded / candidates` is therefore a lower bound.
- **Reset derived state without losing memories** — stop the daemon, then delete only derived files inside `<vault>/.bastra/`: `embeddings.json` and `embed-cache.json` (or `vectors.db*` with `BASTRA_VECTOR_DB=1`; for a vault in a sync folder the files in `~/.bastra/vectors/`, on Windows `%LOCALAPPDATA%\Bastra\vectors\`) rebuild themselves on the next start. `*.pre-db` are the two JSON files from before the move to `vectors.db`, kept for the way back. Never delete your `.md` files, `audit-log.ndjson`, or `trash/` unless you intend to remove user data.

<a id="deutsch"></a>

## Deutsch

Verbinde deine Clients, übernimm vorhandene Erinnerungen und nutze Bastra Recall im Alltag. Das geführte Setup steht in der [README](../README.md#installation); hier findest du Beispiele, manuelle Konfiguration, REST-API und Fehlerbehebung.

Für die Claude-Code-Statusline und die Claude-/Codex-Terminal-Panels findest du
[Einrichtung, Bedienung und Datengrenzen](../packages/statusline/README.md#deutsch)
in der Panel-Anleitung.

### Windows: semantischer Recall und Dokumente

Windows-Unterstützung ist in Arbeit ([#86](https://github.com/n0mad-ai/bastra-recall/issues/86)); die Abnahme auf einem echten Windows-Rechner bleibt offen. Diese Abläufe werden auf macOS mit Plattform-Mocks geprüft.

**Semantischer Recall:** Unter Windows wird Ollama nicht mitgeliefert und weder Ollama noch das Modell automatisch installiert ([#84](https://github.com/n0mad-ai/bastra-recall/issues/84)). Installiere [Ollama](https://ollama.com) separat, starte dessen Server und führe aus:

```powershell
ollama pull embeddinggemma
bastra embeddings on
bastra doctor
```

Halte externes Ollama selbst am Laufen. Alternativ wählst du OpenAI ausdrücklich mit `bastra config set embedding.provider openai`, setzt `OPENAI_API_KEY` oder `BASTRA_EMBEDDING_KEY` in der Daemon-Umgebung und startest den Daemon neu. OpenAI sendet Recall-Anfragen und den indexierten Notiztext an api.openai.com. Ein Schlüssel allein aktiviert es nicht. Ohne funktionierenden Embedding-Provider arbeitet Recall mit Stichwortsuche (BM25); `bastra doctor` nennt den Provider-/Modellzustand und die Windows-Einschränkung.

**Dokumente und OCR.** Recall selbst hat keine Texterkennung (OCR) und keine PDF-Textextraktion, auf keiner Plattform. `find_document` und `read_document` suchen und lesen Dokumenttext, der schon im Vault liegt, auch unter Windows. `save_document` übernimmt nur den Text, den der Aufrufer mitgibt, und funktioniert nur, wenn der Daemon mit `BASTRA_DOCUMENT_WRITE=1` läuft. OCR für Scans ist eine Funktion von Recall Pulse in der Mac-App (bald verfügbar). `open_document` kann das Original unter Windows nicht starten; es liefert eine klare Meldung und den Pfad zum manuellen Öffnen.

### Änderungen in 1.1.1

- Suchen nach einem alten Wert lassen die alte Notiz sichtbar und setzen ihren gefundenen Nachfolger direkt davor, auch bei Ablösungsketten. Die alte Notiz behält ihren Relevanzscore.
- Reflex-Trigger und `acted_on` erkennen unterstützte Wortformen aus festen Affixfamilien; beliebige Präfixe oder unscharfe Ähnlichkeit reichen nicht. `delete` und `delegate` bleiben beispielsweise getrennt.
- Die Recall-Suche nutzt dieselben Familien für ein Anfragewort, das länger ist als die gespeicherte Form: Ein nicht indexiertes `şablonlarında` oder `skriptillä` sucht zusätzlich seine Stämme `şablon*` / `skripti*` als Präfixe mit geringerem Gewicht. Ein Wort, das im Index steht, ein Wort unter sieben Buchstaben oder eines mit Ziffern wird wie bisher gesucht. [Details](./architecture.md#suche-und-abruf).
- Code-Awareness überspringt die Extraktion, wenn der Graph den Quellbaum bereits abdeckt. Umbenannte oder ersetzte Pfade sowie Größenänderungen bei unveränderter Änderungszeit machen ihn ungültig; Änderungen während eines Builds erhalten einen Folgelauf. Alte Graph-Manifeste werden nach dem Upgrade einmal neu gebaut. Unter Linux verbrauchen ignorierte Verzeichnisse keine Watches; entfernte Watches geben wieder Kapazität frei.
- Statusline-Installation und Updates behalten dein gewähltes `refreshInterval`; der Standard bleibt eine Sekunde. Jeder Tick liest Git-Status und voraus/zurück gemeinsam. Fortgesetzte Claude-Sitzungen bestimmen Terminal-/Feed-Daten je Elternprozess neu.
- Gleichzeitiges Speichern räumt verwaiste Claims auf, ohne zwei Schreibern denselben Ziel-Commit zu erlauben. Nach einem Schreibkonflikt die Notiz erneut lesen und den Aufruf wiederholen.
- Attribute der Hinweisblöcke werden maskiert, damit externe Metadaten ihre Grenzen nicht aufbrechen.
- Seit 1.2.0 sind proaktive Aufgaben bei neuen und bestehenden Installationen standardmäßig an; eine ausdrücklich frühere Abschaltung bleibt erhalten. Mit `tasks.enabled=false` in den Einstellungen oder `BASTRA_TASKS=0` ausschalten, danach Daemon und Clients/Hooks neu starten. Vorhandene Aufgabendaten bleiben erhalten; die MCP-Fernzugangstür bietet keine `task_*`-Werkzeuge. Siehe die [Aufgaben-Anleitung](./Proaktive%20Aufgaben.md).

### Agent prüft lokale Kandidaten (#157, Schritte 1–2)

Sitzungsstarts überspringen die Entwurfsprüfung. Agenten können Entwürfe beantworten, die ihnen bereits zur Prüfung vorgelegt wurden.

<!-- draft-review-decision-rule:de -->
confirm nur, wenn die Aussage stimmt, über die damalige Sitzung hinaus gilt und noch nicht im Vault steht. confirm speichert nichts; falls speichernswert, speichere selbst wie gewohnt mit save_memory. reject, wenn sie falsch oder überholt ist, ein einmaliger Auftrag war oder schon im Vault steht. Entscheide bei Unsicherheit selbst anhand der verfügbaren Belege. Lass einen ungeklärten Entwurf unbeantwortet, damit er regulär verfällt.
<!-- /draft-review-decision-rule:de -->

Der Agent soll zuerst Recall nutzen und drei Fragen prüfen: Stimmt das? Ist es
dauerhaft? Hat der Vault es schon? Er antwortet über MCP `review_draft` mit `id`
und `decision: "confirm"` oder `decision: "reject"`. Die Werkzeugoberflächen
write/full bieten den Aufruf, die reine Suchoberfläche nicht. Bestätigen hält
nur das Agentenurteil am Entwurf fest. Es speichert keine Notiz, startet keine
Übernahme und fügt keine Übernahmesperre hinzu. Ablehnen schließt den Entwurf
mit dem vorhandenen Fingerprint-Sperrvermerk gegen identische Neuerfassung.
Gleiche Antworten sind wiederholbar, ohne doppelte Wirkung. Bereits beförderte
Entwürfe lassen sich hier nicht ablehnen; dafür bleibt der vorhandene
Undo-Ablauf. Eine Bestätigung ist ein Indiz, kein Beweis.

`bastra drafts reject <id>... [--json]` schließt benannte offene Entwürfe direkt
durch den Besitzer, auch solche, die nie in `<draft-review>` gezeigt wurden. Das
wirkt wie eine Ablehnung im Review: Status abgelehnt, keine Ankündigung, der
Fingerprint-Sperrvermerk gegen identische Neuerfassung und 180 Tage Aufbewahrung.
Die Entscheidung steht als `owner_review` am Entwurf; geschrieben wird dasselbe
textfreie Ereignis `draft_review_rejected` (IDs und Zähler). Der Befehl läuft
unter der vorhandenen Entwurfssperre. Jede ID wird einzeln gemeldet: abgelehnt,
schon abgelehnt, schon befördert (dann `bastra drafts undo`) oder nicht gefunden.
Der Exit-Code ist ungleich null, sobald eine ID befördert oder unbekannt war.

Der alte Satz-Zitat-Block bleibt an. Ein im neuen Block gezeigtes Zitat entfällt
nur im alten Harvest-Block desselben SessionStart; andere alte Zitate bleiben im gemeinsamen Budget zulässig.
Das unabhängige Recall-Hinweisband behält seine bisherigen Regeln. Der neue
Block ist aus, sobald einer von `BASTRA_PENDING_RELAY=0`,
`BASTRA_SESSION_HARVEST=0` oder `BASTRA_DRAFT_HINTS=0` in der Daemon-Umgebung
steht (nach Änderungen neustarten). Aufbewahrte Kandidaten werden durch diesen
Vorlageweg nicht gelesen. Lokale Urteile und ausdrückliche Antworten können
weiter Entwurfsmetadaten aktualisieren. `drafts purge` leert diese Datensätze
mit den anderen Ablagen.

Lokale Urteile, der Vorlagevermerk je Vault und die Antwort nutzen Zusatzfelder
in der vorhandenen Entwurfsdatei, ohne Schema-Migration. Lokale Prüfmerker werden
einmal erneuert, um Kandidatenmetadaten anzuhängen; zwischengespeicherte lokale
Modellurteile bleiben verwendbar. Review-Metadaten machen Übernahmeentscheidungen
nicht ungültig. Telemetrie für gezeigt/bestätigt/abgelehnt enthält Entwurfs-IDs
und Zähler, keine Zitate. Das geschwärzte Zitat erreicht den Sitzungsassistenten
und gegebenenfalls dessen Cloud-Anbieter. Die Schwärzung ist eine Heuristik mit
den dokumentierten Grenzen.

Ein gesondertes `save_memory` des Agenten schließt den Entwurf **nicht** direkt.
Im standardmäßigen Probelauf hält ihn auch die spätere bestehende
Dublettenprüfung offen. Nur der vorhandene scharfe Dublettenweg kann ihn bei
erfüllten Sperren schließen. Keine zusätzliche Schließlogik wurde gebaut.
Automatische Übernahme bleibt standardmäßig aus; eine Bestätigungssperre im
scharfen Modus und das Abschalten des alten Zitatblocks gehören nicht zu den
Schritten 1–2.

### Entwürfe leeren und Weitergabe abschalten

`BASTRA_PENDING_RELAY=0` in der Daemon-Umgebung, danach ein Neustart, stoppt alle
Pending-Relay-Schreibvorgänge und die SessionStart-Auslieferung. Vorhandene
Einträge bleiben auf der Platte und werden bei abgeschaltetem Relay nicht gelesen.
Das ist unabhängig von Erfassung (`BASTRA_SESSION_HARVEST=0`) und unbestätigtem
Hinweisband (`BASTRA_DRAFT_HINTS=0`). `bastra drafts purge` leert Entwürfe,
Vektoren, Entscheidungsmerker und den Pending-Relay, auch bei abgeschalteter
Auslieferung. Zuerst wird der Relay geprüft, dann werden Entwürfe gelöscht, danach wird der Relay
geleert. Ein unlesbarer oder beschädigter Relay bleibt erhalten; der Befehl
meldet einen Fehler vor dem Löschen der Entwürfe. Eine leere Relay-Datei wird
akzeptiert; scheitert das Löschen der Entwürfe, bleibt der Relay unverändert.
Ein fehlender Relay wird in der Ausgabe als nicht vorhanden gekennzeichnet. Verbliebene Relay-Dateien haben
Rechte 0600. Harvest-Queue, optionale Trainingsdaten und beförderte Notizen
bleiben erhalten; vor dem Leeren die Erfassung abschalten, damit keine neuen
Einträge entstehen. Siehe [Datenschutz und Aufbewahrung](./PRIVACY.md#abschalten-und-entwürfe-entfernen).

### Kopierfertige Blöcke mit Beleg: `validate_artifact` (#1309)

Gibt dir ein Agent Text zum Einfügen in einen Kanal mit Längengrenze, etwa eine
Discord-DM mit 2000 Zeichen, kann er ihn vorher mit dem MCP-Tool
`validate_artifact` prüfen (Tool-Surfaces write und full). Das Tool teilt den
fertigen Text an Absatz-, Zeilen-, Satz- oder Wortgrenzen, nie mitten in einem
Zeichen wie einer Emoji-Folge, und kürzt oder ändert nichts. Blocknummern und
Zählungen stehen außerhalb des kopierten Texts: Jeder Block erscheint als
Label-Zeile und danach als Codeblock, der nur den Inhalt enthält.

Beispielaufruf mit einer erfundenen Nachricht:

```json
{ "text": "Hallo Sam,\n\ndas Paket kommt am Dienstag.", "channel": "discord-dm", "normalize": "none" }
```

Für `discord-dm` gelten als Vorgabe das Limit 2000 und die strengere der
beiden Zählungen nach Code-Points und UTF-16 (`unit_applied:
"max(codepoints,utf16)"`), weil die Zähleinheit des Kanals noch nicht belegt
ist. Dieser konservative Fallback gilt auch bei explizitem `unit`; eine
schwächere Zählung lässt sich nicht erzwingen. `limit` setzt das Blocklimit.
Andere Kanäle beachten ein explizites `unit` (`codepoints` oder `utf16`). Die
einzige Normalisierung ist das benannte `crlf-to-lf`; `none` lässt den Text
Byte für Byte, wie er ist.

Das Ergebnis nennt jeden Block mit Offsets und Zählung, die Trennstellen
zwischen den Blöcken und `reconstruction_ok` (Inhalte plus Trennstellen ergeben
den Text exakt). Es schlägt fehl bei einer Zeile, die mit `> ` beginnt, bei
Zählern wie `(1/3)` oder `[123 chars]` im Inhalt und bei einem einzelnen Wort,
das länger als das Limit ist. Nur wenn alle Prüfungen bestehen, kommt ein
`receipt`: ein SHA-256 über Text, Kanal, Limit, Einheit, Normalisierung,
optional Regel-ID und Revision, optional Aufgabenart und Generation sowie die
Validator-Version. Jede Änderung am Text oder an einem Parameter ergibt einen
anderen Beleg. Der Beleg prüft das mechanische Format, nicht die Qualität einer
Übersetzung und keine Freigabe.

### Kochbuch

Wie sich das in einer Arbeitswoche tatsächlich anfühlt.

**1. Die Konvention, die du nicht mehr erklärst.** Du sagst Claude Code einmal, dass in diesem Repo Route-Handler, Business-Logik und DB-Zugriff in getrennte Dateien gehören. Das landet als projekt-bezogene `preference`. Sechs Sessions später, in einer Datei, die es nie geöffnet hat, holt der PreToolUse-Hook diese Regel hervor — *bevor* der Handler geschrieben wird. Die Datei wird geteilt, ohne dass du etwas sagst.

**2. Der Bug, der nur zweimal beißt.** Ein Focus-Ring-Bug braucht vier Anläufe: gestapelte `:focus`-Styles auf einem verschachtelten Input. Wenn er sitzt, wandern die Lösung **und der Irrweg** als `lesson` in den Vault, mit `recall_when: ["neue Input-Komponente bauen", "Input- oder Form-CSS schreiben"]`. Beim nächsten Input liegt der Irrweg schon auf dem Tisch.

**3. Ein Vault, zwei Tools.** Montag erarbeitest du mit Claude Code eine Deployment-Reihenfolge. Donnerstag sitzt du in einem anderen MCP-Client, fragst „wie shippen wir das nochmal" — und bekommst deine eigene Montagsantwort zurück. Gleicher Daemon, gleicher Vault, kein Export dazwischen.

**4. Die Präferenz, die nichts mit Code zu tun hat.** „Deutsch, Du-Form, knapp, keine Zusammenfassungen am Ende" ist eine `user-preference`. Ein Save, und sie gilt in jedem Projekt und jedem Client — auch in denen, die du nächsten Monat einrichtest.

**5. Recall vor dem Plan, nicht danach.** Frag nach einem mehrstufigen Plan in einem Bereich, den du seit Wochen nicht angefasst hast: Der Session-Hook zieht zuerst die Topologie-Memory dieses Subsystems — welche Dateien zählen, was bewusst offen blieb. Der Plan setzt dort an, wo du aufgehört hast, statt beim Neulesen des Repos.

Memories sind einfache Dateien — schreib sie von Hand in Obsidian, wenn dir das lieber ist, oder lass die AI speichern und korrigiere, was sie falsch verstanden hat.

### Reviewed-Miss-Harvester (Repo-Werkzeug)

Der [Offline-Harvester](./reviewed-miss-harvester.md#deutsch) prüft aufgezeichnete
Abruflücken und erzeugt eine Prüfwarteschlange und Cue-Vorschläge. Er wird von
Hand aus einem Repo-Checkout gestartet, ruft kein Modell auf, lädt nichts hoch
und schreibt nie in den Vault. Er ist aus dem veröffentlichten npm-Paket
ausgeschlossen und wendet keinen Vorschlag selbst an.

### Der Claude-Code-Reflex-Layer im Detail

Standardmäßig werden zehn Hook-Einträge installiert (acht ohne Stop/SessionEnd), alle über den lokalen HTTP-Endpoint des Daemons. Der zusätzliche PostToolUse-Eintrag für Schreibwerkzeuge meldet bestätigte Speicherungen/Änderungen; `BASTRA_SAVE_NOTICE=0` schaltet ihn stumm:

- **`PreToolUse`** (`bastra-recall-hook`) — feuert vor jedem `Write`/`Edit`/`MultiEdit`/`NotebookEdit`. Erkennt das Thema aus dem Tool-Aufruf und injiziert `<recall-hints>` als `additionalContext`.
- **`SessionStart`** (`bastra-recall-session-hook`) — feuert bei `startup`/`resume`/`clear`/`compact`. Lädt Top-User-Präferenzen + projektübergreifende Regeln + projekt-spezifische Memories als `<session-context>` vor, damit die AI ab dem ersten Prompt weiß: wer, was, und was-nicht.
- **`UserPromptSubmit`**, **`TaskCreate`/`TodoWrite`/`ExitPlanMode`**, **Bash-Safety** und **Bash-Failure** decken Lookup-Prompts, Topology-Recall vor Plänen, Safety bei riskanten Shell-Befehlen und Lesson-Recall bei fehlgeschlagenen Commands ab.

Der **`Stop`** Save-Eval-Hook ist standardmäßig an. In Claude Code geht ein Vorschlag im selben Turn als Stop-Hook-Feedback an den Agenten zurück, einmal pro Heuristik und Session, damit er speichern kann, solange das Gespräch noch da ist (#662); Codex bekommt ihn mit dem nächsten Prompt desselben Gesprächs; in eine andere Session wandert er nie. `bastra install` registriert zusammen mit ihm den `SessionEnd`-Hook von Claude Code, damit eine beendete Session beim nächsten Durchlauf geerntet wird ([Nachlese nach der Session](./hooks.md), #675). Beide abwählen mit `bastra install claude-code --no-stop-hook`. Die Telemetrie (`scripts/stats.ts`) misst pro Hook Latenz, Hint-Qualität und Follow-Through (hat die AI nach einem Hint wirklich `load_memory` gemacht).

Die Hook-Einstiegspunkte können statt als `node`-Prozess als **kompilierter Client** laufen (`bastra-hook`, gebaut mit `deno compile`, #344) — das nimmt jedem Hook-Aufruf den Interpreter-Start. Normale npm-Installationen bekommen ihn auf Wunsch: `bastra install claude-code` fragt einmal, ob er geladen werden soll (~70 MB, ein GitHub-Release-Asset pro Plattform — macOS arm64/x64, Linux x64/arm64 — geprüft gegen das sha256-Manifest im Paket), `--stub` lädt ohne Nachfrage, `--no-stub` bleibt beim node-Client. Die Antwort wird über Updates hinweg gemerkt. Ohne die Binary laufen alle Hooks auf dem node-Client: dieselben Daemon-Lanes, nur ein langsamerer Start.

Mehr: [architecture.md](./architecture.md), [hooks.md](./hooks.md), [triggers.md](./triggers.md), [Codex + ChatGPT Desktop](./CODEX.md).

### Komplett manuelle Installation — Fallback

MCP-Server-Block in die Client-Config eintragen (für Claude Code: `~/.claude.json`, für Claude Desktop: `~/Library/Application Support/Claude/claude_desktop_config.json`).

Codex und ChatGPT Desktop teilen sich TOML statt dieser JSON-Blöcke. Empfohlen ist `bastra install codex`; der offizielle manuelle `codex mcp add`-Weg steht in [CODEX.md](./CODEX.md).

**Empfohlen (Forwarder-Modus — ein Daemon für alle Sitzungen):**

```json
"bastra-recall": {
  "command": "node",
  "args": ["/abs/path/to/bastra-recall/packages/daemon/dist/mcp-forwarder.js"],
  "env": {
    "BASTRA_VAULT_PATH": "/abs/path/to/your/vault"
  }
}
```

Der Forwarder ist ein dünner stdio-MCP-Wrapper, der mit einem einzigen lokalen HTTP-Daemon spricht (Standard-Port 6723). Alle lokalen MCP-Clients — Claude Code, Claude Desktop, Codex/ChatGPT Desktop, weitere Sitzungen — teilen sich denselben Vault-State, Embedding-Index und Telemetry-Stream. Der Forwarder spawnt den Daemon beim ersten Start automatisch, falls noch keiner läuft.

**Standalone-Modus (nur ein MCP-Client, kein Sharing):**

```json
"bastra-recall": {
  "command": "node",
  "args": ["/abs/path/to/bastra-recall/packages/daemon/dist/index.js"],
  "env": {
    "BASTRA_VAULT_PATH": "/abs/path/to/your/vault"
  }
}
```

Für Claude Code zusätzlich Skill + Hooks manuell ablegen:

```bash
bash packages/skill/install.sh        # kopiert die Skill-Dateien → ~/.claude/skills/bastra-recall/
bash packages/skill/install-hook.sh   # registriert alle 7 Reflex-Layer-Hooks (Stop-Save-Eval abwählen mit --no-stop-hook)
```

`bastra install claude-code` erledigt beides für dich. `install.sh` neu ausführen, wenn sich eine Skill-Datei ändert; `install-hook.sh` nur, wenn sich Hook-Binärpfade verschieben. Hooks wieder entfernen: `bash packages/skill/install-hook.sh --uninstall` (ohne gebauten Daemon möglich).

Jeder Adapter-Write ist **idempotent** (Re-Runs sind No-Ops), **atomar** (Tmp-File + Rename), **gesichert** (timestamped `.bak-…` neben dem Original) und **parse-safe** (kaputtes JSON bricht den Lauf ab statt es zu zerstören). Vault-Pfad-Auflösung in dieser Reihenfolge: `--vault <pfad>`-Flag → `BASTRA_VAULT_PATH`-ENV → Auto-Detect aus bestehender Claude- oder Codex-Registrierung. Greift nichts davon (frische Maschine), bietet ein interaktives `bastra install` an, `~/BastraVault` anzulegen; nicht-interaktive Läufe (gepiped, `--yes`, `--dry-run`) behalten die klare, deterministische Fehlermeldung.

### Autostart und Besitz des Daemons

Unter Windows verwalten dieselben freiwilligen Befehle einen Task der
Aufgabenplanung für den aktuellen Nutzer: `bastra autostart on`,
`bastra autostart status` und `bastra autostart off`. Er startet bei deiner
Anmeldung mit normalen Nutzerrechten und hält den Daemon bereit. Nach einem
Fehler versucht die Aufgabenplanung den Neustart im Minutenabstand, bis zu
255-mal. `bastra doctor` meldet einen installierten, aber gestoppten Task.
Updates ändern nur von bastra verwaltete Tasks; `--staged` aktualisiert die
Definition, ohne den laufenden Daemon neu zu starten. Unter Windows wird der neue
Code erst nach einem ausdrücklichen Daemon-Neustart, der nächsten Anmeldung oder
einem Systemneustart aktiv; der warme Task beendet sich dafür nicht selbst.
Eigene Tasks bleiben ohne ausdrückliches `--force` erhalten. Autostart bleibt standardmäßig aus.
Geprüft wurde dieser Pfad auf macOS mit Plattform-Mocks; die Abnahme auf einem
echten Windows-Rechner, einschließlich Anmeldung und Absturzerholung, steht aus.

Auf macOS installiert `bastra autostart on` einen optionalen verwalteten Dienst;
`bastra autostart status` prüft ihn, `bastra autostart off` entfernt ihn.
Ist der Daemon bereits erreichbar, verwenden Clients ihn sofort. Sonst wartet
ein Forwarder mit vorhandener verwalteter plist bis zu 10 Sekunden auf den
Dienst, bevor er selbst einen Ersatz-Daemon startet. Keine zusätzliche
Einstellung nötig. Die Datei wird ohne `launchctl` geprüft; ein installierter,
aber nicht geladener oder defekter Dienst bekommt deshalb dieselbe kurze
Chance. Der Ersatzstart wird einmal je Forwarder-Prozess im Debug-Log
vermerkt, ohne den wartenden Werkzeugaufruf als Fehler zurückzugeben. Die
MCP-Verbindung öffnet sich sofort; ein Werkzeugaufruf bleibt während des
Dienststarts offen. Bestehende Fristen für Kaltstart und Anfragen gelten weiter.

Auf allen Systemen wartet ein Dienst ohne Terminal, wenn ein Forwarder-Daemon
seinen Port hält. Er fährt den Client-Daemon nicht herunter und öffnet während
des Wartens weder Vault noch Index. Die Prüfungen beginnen nach einer Sekunde,
der Abstand verdoppelt sich bis höchstens 30 Sekunden; es gibt keine
Gesamtwartefrist. Health-Abfragen verlängern den Leerlauf des Client-Daemons
nicht. Normalerweise endet dieser nach 30 Minuten ohne echte Arbeit; der Dienst
übernimmt bei seiner nächsten Prüfung. Ein ausdrücklich gesetzter
Leerlauf-Override gilt weiter. Fremde Listener und andere Dienst-/Direkt-Daemons
behalten das bisherige Verhalten; Terminal- und eigenständige stdio-Starts
bleiben unverändert. Unter launchd bleibt der wartende Prozess am Leben,
statt unter `KeepAlive` ständig neu gestartet zu werden.

Unter Linux richtet bastra noch keinen Dienst ein; das folgt mit
[#566](https://github.com/n0mad-ai/bastra-recall/issues/566). Ein Client kann dort
zuerst starten; ein bereits laufender Dienst ohne Terminal übernimmt nach dem
Leerlauf-Ende des Client-Daemons. `BASTRA_FORWARDER_SPAWN=0` bleibt eine
Notlösung, wenn ausschließlich dein Dienst den Daemon starten soll.
`bastra doctor` erklärt, wenn ein Client-Daemon den Port hält, obwohl auf macOS
ein verwalteter Dienst eingerichtet ist.

### Assistenten-Link: erstes Upgrade von einem älteren Launcher

Unter macOS wird ein bereits eingerichteter Assistenten-Link (etwa
`jarvis.localhost`) beim ersten Start des neuen Daemons automatisch umgestellt,
auch wenn noch ein alter Updater das Update ausgeführt hat. Bei einem gestuften
Update geschieht das beim nächsten Daemon-Start. Der bestehende Systemdienst,
Hosts-Einträge und Browser-Einstellungen bleiben erhalten; die Umstellung braucht
keinen Admin-Dialog und ändert keine Vault-Dateien. Ein abgebrochener Lauf wird
bei einem späteren Daemon-Start fortgesetzt.

Der alte Launcher und Laufzeitstand stehen in
`~/.bastra/assistant-address/protocol-1-backup.json`; der alte Programmstand
bleibt erhalten. Für eine bewusste Rückkehr zuerst die alte Installation
wiederherstellen, dann den Text aus `launcher` in der Sicherung nach `launch.sh`
zurückschreiben. Der alte Launcher ignoriert den neuen Laufzeitstand. Diese
Sicherung deckt nur Launcher und Laufzeitstand ab, keine späteren Einrichtungs-,
Entfernungs-, Hosts- oder Browser-Änderungen. `bastra address status` zeigt
unvollständige Einrichtungen; `bastra address setup --yes` repariert sie auf
ausdrücklichen Aufruf.

### Assistenten-Link: begrenzte Socket-Helfer

Neue bestätigte Mac-Adresseinrichtungen verwenden je Loopback-Familie einen dauerhaften `Wait=true`-Job. Der Launcher ersetzt sich durch Node; launchd lässt je Job höchstens einen Prozess zu, bevor der Launcher läuft. Das Paar hat zwei verwaltete Helferprozesse und je Familie acht aktive Verbindungen; weitere erhalten 503 und `Retry-After`. Die Fixtures prüfen echte geerbte Listener, parallele Anfragen, Überlastung, Retirement und die gemeinsame Rücknahme beider Jobs. Sie zertifizieren keine native launchd-Aktivierung.

Bestehende Root-`Wait=false`-Einrichtungen bleiben kompatibel und können weiterhin Shells außerhalb der Node-Platzgrenze starten. Ein Daemon-/Laufzeitupdate ändert diese Systemkonfiguration nicht. Nach Prüfung der Systemänderung migriert `bastra address setup <name> --yes` die Einrichtung. `bastra address status` meldet `processBound` nur bei bestätigten Dateien und geladenen Jobs beider Familien; andernfalls nennt `processBoundUpgrade` den Migrationsbefehl. Nach dieser Migration vor einem Downgrade beide Jobs mit der aktuellen Version entfernen und dann die frühere Version installieren/einrichten; sie kennt den IPv6-Begleiter nicht.

### Weboberfläche — unter macOS standardmäßig an

Seit 1.2.0 ist die Weboberfläche (`bastra map`, `/ui/` am lokalen Daemon) unter macOS standardmäßig an. Dort antwortet sie nur Programmen des macOS-Kontos, dem der Vault gehört. Das gilt für neue Installationen und für bestehende ohne gespeicherte Wahl; die Einrichtung wählt den aktuellen Zustand vor. Unter Linux und anderen Systemen gibt es diese Kontobindung noch nicht; dort bleibt die Weboberfläche aus, bis du sie einschaltest: `bastra map` bietet es an, oder `bastra config set ui.enabled true`. Linux ist im echten Einsatz noch nicht richtig getestet; das wird nachgeholt. Unter Linux kann Recall noch nicht prüfen, von welchem Benutzerkonto eine lokale Anfrage kommt: Jedes Programm jedes Benutzers auf dem Rechner erreicht den lokalen Dienst. Betreibe Recall dort nur auf einem Rechner mit einem einzigen Benutzer – nicht auf einem gemeinsam genutzten Rechner und nicht in einem Container, der sein Netzwerk mit anderen teilt. Private Memories bleiben auch dort für solche Aufrufer verborgen. Wer die Weboberfläche früher ausgeschaltet hat, behält das; wer sie eingeschaltet hat, ebenso. Ausschalten mit `bastra config set ui.enabled false`. Ein Neustart ist nicht nötig. Mit einem Konto (`bastra account setup`) verlangt die Weboberfläche zusätzlich eine Anmeldung mit Nutzername und Passwort und lässt sich optional über die eigene Adresse von außen öffnen: [Fernzugriff](./REMOTE-ACCESS.md#web-ui-through-your-own-address-sign-in) (Englisch). [Einstellungen](./Settings.md#deutsch).

### Memory im Memory-Browser bearbeiten

Im Memory-Browser der Weboberfläche macht **Bearbeiten** unter einem Memory aus Titel, Zusammenfassung und Text Felder an derselben Stelle, daneben Typ, Bereich, Sensitivität und Abrufmodus; darunter Tags und – bei einer Regel oder einer einfachen Notiz – Regelstufe und *gilt wenn*. **Speichern** läuft über denselben `edit_memory`-Weg wie bei Agenten (als Änderung des Nutzers protokolliert, sofort neu indexiert) und schickt die Revision mit, die der Reader zeigte: Wurde das Memory inzwischen geändert, wird nichts überschrieben, dein Entwurf bleibt im Feld, und *Neu laden* holt den aktuellen Stand, während dein Entwurf zum Wiedereinsetzen bereitliegt. Machst du hier eine Notiz zur Regel, gilt sie sofort und ist kein Vorschlag; ein offener Vorschlag eines Agenten erscheint als solcher mit *Als Regel übernehmen* / *Vorschlag verwerfen*. Das Kennzeichen neben dem Typ sagt, ob eine Regel gilt, vorgeschlagen ist oder das Memory nur eine Notiz ist. **Archivieren** verschiebt das Memory mit einem Klick in den Papierkorb des Vaults (`.bastra/trash/`) – *Rückgängig* holt es zurück. Ohne Browser zeigt `bastra trash list` die archivierten Memories, und `bastra trash restore <id>` legt eines dorthin zurück, wo es lag; du kannst auch einen Assistenten bitten, es mit `restore_memory` im Werkzeugsatz `write` oder `full` zurückzuholen (#1471). Beim Wiederherstellen wird keine vorhandene Notiz überschrieben und ein Eintrag ins Änderungsprotokoll geschrieben. Scheitert der Protokolleintrag, nachdem die Notiz schon zurückgeholt wurde, meldet das Werkzeug eine Warnung. Ein Bereichswechsel ändert das Feld `scope`, das Recall für den Abruf verwendet. Die Datei bleibt in ihrem bisherigen Ordner. Dokumente und Lesezeichen behalten ihren Typ. Ein Memory, das du auf privat stellst, verschwindet sofort aus Ansichten, die keine privaten Memories zeigen dürfen. Eine offene Bearbeitung bleibt beim Wechsel des Memories und beim Schließen des Browsers erhalten; wer die Seite damit verlässt, wird vorher gefragt. Private Memories sind genau dort bearbeitbar, wo die Oberfläche sie zeigt.

### Vault-Pflege — jetzt markieren, später aufräumen

Memories altern: Titel veralten, Dubletten schleichen sich ein, Ghosts zeigen auf nie geschriebene Notizen. bastra-recall macht aus der Vault-Pflege einen Zwei-Schritt-Loop statt einer lästigen Pflicht. Im Memory-Browser der Weboberfläche markierst du ein Memory — *delete*, *edit* oder *note* — und die Flags landen als Checkbox-Zeilen in einer offenen `vault-care.md` im Vault-Root. Eine ungeschriebene Notiz (ein Ghost im Ring oder in Mindspace/Clouds/Semantic) bekommt auf ihrer Karte **Schreiben lassen**: ein *write*-Flag, damit die nächste Session sie schreibt. Deine **nächste AI-Session sieht die offenen Flags automatisch** (Session-Hook) und bietet an, die Liste gemeinsam abzuarbeiten: ein geführter Aufräum-Durchgang, jede Entscheidung bleibt bei dir. Kein versteckter State, keine Extra-App — eine Markdown-Checkliste, die jeder Editor öffnen kann.

Im Memory-Browser der Weboberfläche lässt sich eine gespeicherte Markierung später **bearbeiten**: *Bearbeiten* öffnet ihre Notiz im selben Feld, *Speichern* ersetzt genau diesen Eintrag in `vault-care.md` (Art, Datum und Haken bleiben; wurde die Markierung inzwischen geändert oder entfernt, kommt eine Meldung statt eines Überschreibens). **Text verbessern** neben dem Notizfeld gibt eine eingesprochene Notiz an dein lokales Generierungsmodell (Ollama, `generation.model`): Füllwörter, Wiederholungen und Selbstkorrekturen fallen weg, Namen, Zahlen und IDs bleiben, die Sprache bleibt die der Notiz. Das Ergebnis ersetzt den Text im Feld, daneben steht *Rückgängig*; gespeichert wird erst, wenn du speicherst.

**Memories mit wenig Inhalt (#642).** Der `REPORT.md` des Kurators hat einen Abschnitt *Low-signal memories*: Memories, die Plätze im Recall belegen, aber wenig tragen — keine oder einwortige Auslöser (ein Begriff mit Bindestrich wie `Discord-Relay` zählt als mehrere Wörter), ein Auslöser, der nur die Zusammenfassung wiederholt, fast kein Text, ein Titel, der nur ein Datum ist. Jeder Eintrag nennt seine Gründe; gezeigt werden 30, die mit den meisten Gründen zuerst. Nur ein Bericht: Es wird nichts geändert.

**Konfliktkopien von Sync-Diensten (#1485).** Liegt eine Datei neben dem Original und trägt dieselbe Memory-ID, erkennt Recall die dokumentierten Konfliktnamen von Syncthing, Dropbox und Nextcloud. Das Original bleibt im Index. `bastra doctor` listet erkannte Paare unter *sync conflict copies*. Vergleiche die Fassungen und übernimm die gewünschten Änderungen ins Original, bevor du die Kopie entfernst. Bei gleicher Memory-ID und Dateiendung im selben Ordner behält weiterhin der kürzere Name den Indexeintrag, wenn der längere ihn erweitert, etwa bei `Alpha.md` und `Alpha (1).md`.

**Speichern als Vorschau (#1484).** `save_memory` mit `dry_run: true` durchläuft alle Prüfungen eines echten Speicherns — Schwärzen von Zugangsdaten, Qualitätshinweise, Claim-Gate, die Prüfungen zu `replaces` und Kollisionen — und liefert die Datei, die entstünde (`content`), und ob daraus eine Regel, ein Vorschlag oder eine Notiz würde (`delivery`). Nichts wird geschrieben, indexiert oder protokolliert.

**Schon ersetzte Aussagen (#643).** Passt ein Speichern eng zu einem Memory, das bereits ersetzt wurde (`superseded_by`), sagt `save_quality` das und nennt den Nachfolger. Gespeichert wird trotzdem; mit `replaces: <Nachfolger>` ist die Änderung gewollt, und der Hinweis entfällt. Wer die aktuelle Aussage wiederholt, bekommt keinen Hinweis. Auch beim Umformulieren entfällt er, wenn die Zeichenfolgen ausschließlich die aktuelle Aussage stützen. Enthält der gespeicherte Text weiterhin Anhaltspunkte für die alte Aussage, kann der Hinweis auch mit zusätzlichen aktuellen Details erscheinen. Bei eingeschalteter Schwärzung vergleicht Recall den geschwärzten Text. Unterscheiden sich alte und aktuelle Fassung nur in einem geschwärzten Wert, löst das Wiederholen des alten Werts keinen Hinweis aus (#1734).

**Woher eine Nutzeranweisung kam (#1496).** Ein Speichern mit `write_origin: user-directed` hält Transport, Client, Sitzung und Zeitpunkt des Aufrufs in `write_origin_evidence` fest; ebenso das Annehmen eines Regelvorschlags (`edit_memory` mit `rulebook_decision`) und das Speichern in der Oberfläche. Die Quittung und `list_rules` mit `verbosity: "full"` zeigen es; eine Ablehnung zeigt es in ihrer Quittung und im Änderungsprotokoll. Speichern, Bearbeiten, Archivieren und Wiederherstellen in der Oberfläche stehen im Änderungsprotokoll als Oberfläche (`webui`). Kein zusätzlicher Freigabeschritt; außerhalb eines Werkzeugaufrufs oder der Oberfläche wird nichts festgehalten statt geraten.

### Aktualisieren — was `bastra update` installiert

`bastra update` aktualisiert Bastra Recall auf dem Weg, auf dem du es installiert hast, registriert es danach neu bei deinen KI-Clients und startet den Hintergrunddienst neu:

| Installiert mit | Was `bastra update` ausführt |
| --- | --- |
| Dem macOS-Installer oder `curl … \| bash` (beide nutzen Homebrew) oder `brew install` | `brew upgrade bastra-recall` |
| `npm install -g bastra-recall` (die npm-Installation aus der README) | `npm install -g bastra-recall@latest` |
| `npm install -g @bastra-recall/daemon` | `npm install -g @bastra-recall/daemon@latest` |
| Einem Quellcode-Checkout | nichts — erst selbst `git pull && npm ci && npm run build:deploy` ausführen; `bastra update` prüft dann den Build und registriert neu |

Welches der beiden npm-Pakete installiert ist, erkennt es daran, von wo es läuft. Kann es das nicht erkennen (etwa beim Start über `npx`) und npm scheitert, nennt die Meldung beide Befehle zum Selbstausführen. `bastra update --dry-run` zeigt den Befehl, bevor etwas passiert.

**Von 1.1.8 oder älter, installiert mit `npm install -g bastra-recall`:** Das Update führt die Version aus, die du hast, und bis 1.1.8 versuchte sie das falsche npm-Paket. `bastra update` und das automatische Update brechen deshalb mit einem Fehler ab. Geändert wird dabei nichts. Einmal von Hand aktualisieren, den Rest erledigt dann die neue Version:

```bash
npm install -g bastra-recall@latest
bastra update
```

### Lokale Patches — ein eigener Fix, der ein Update übersteht

Wenn du einen lokalen Fix fährst — selbst geschrieben oder aus einem PR, der noch nicht gelandet ist —, würde ein Update ihn normalerweise überschreiben. `bastra patches` hält eine geordnete Serie von `git format-patch`-Dateien unter `~/.bastra/patches/` und spielt sie nach jedem erfolgreichen Update wieder ein.

```bash
bastra patches add my-fix.patch    # Patch registrieren (in Zehnerschritten geordnet)
bastra patches status              # was jeder Patch gegen diese Installation täte
bastra patches list                # die Serie in Anwendungsreihenfolge (Default)
bastra patches remove <id>         # einen entfernen — die ids liefert `list`
```

Eine id besteht aus dem Ordnungspräfix und einem Slug der `Subject:`-Zeile des Patches, z. B. `010-cyrillic-slugify`. Die Zehnerschritte lassen Platz, einen Patch von Hand zwischen zwei bestehende zu schieben, ohne die Serie neu zu nummerieren.

Drei Ausgänge pro Patch, und der dritte ist der Punkt: Ein Patch, der **sauber greift**, wird wieder eingespielt; einer, den Upstream **wortgleich übernommen** hat, fliegt automatisch aus der Serie; und einer, der **nicht mehr passt**, wird *beiseitegelegt, nie erzwungen* — die Datei bleibt exakt so, wie das Update sie erzeugt hat, und die nächste Session sagt dir, welcher Patch wartet. Ein erzwungenes Anwenden erzeugte eine Datei, die niemand geschrieben und niemand geprüft hat — schlimmer als ein zurückgenommener Fix.

Nach der Serie wird die gepatchte CLI tatsächlich gestartet. Bootet sie nicht, wird jeder Patch dieses Laufs zurückgenommen und die Installation bleibt so, wie das Update sie hinterlassen hat. `bastra patches status` nennt das Verzeichnis, aus dem Patches adressiert werden, sobald es vom Install-Root abweicht — bei einem Source-Checkout sind das zwei verschiedene Wurzeln, und diese Zeile ist das Erste, was man prüft, wenn alle Urteile falsch aussehen.

### Zwei Kopien eines Vaults — welche ist vorn

Liegt derselbe Vault an zwei Orten — ein gespiegelter Vault auf einem zweiten Rechner, eine Kopie, in die ein Ersatz-Daemon geschrieben hat —, sagt dir `bastra reconcile` pro Memory, welche Kopie vorn ist.

```bash
bastra reconcile                                    # die gefundenen Kopien dieses Vaults auflisten
bastra reconcile /pfad/zur/anderen/kopie            # der Plan (Probelauf, Standard)
bastra reconcile /pfad/zur/anderen/kopie --yes      # die eindeutigen Kopien ausführen
bastra reconcile /pfad/zur/anderen/kopie --json     # der Plan als JSON
```

„Dieser Store" ist dein Vault (`--vault`, `BASTRA_VAULT_PATH` oder der, bei dem deine Clients registriert sind). Dateidatum, Hash und Größe entscheiden nichts: Der Daemon schreibt Memory-Dateien selbst neu (generierte Felder, der Auto-Related-Block), die von ihm bediente Kopie wirkt also neuer und kann trotzdem den älteren Text halten. Zwei Kopien gelten als gleich, wenn ihr *verfasster* Inhalt übereinstimmt — Body ohne generierten Block, Umbrüche zusammengefasst, Wikilinks in einer Schreibweise, Frontmatter ohne generierte Felder. Memories werden über ihre Frontmatter-`id` zugeordnet, nicht über den Dateinamen.

Die Richtung kommt aus dem Audit-Log jedes Stores (`.bastra/audit-log.ndjson`): Vorn ist die Kopie mit protokollierten Schreibvorgängen, die der anderen fehlen. Alles andere ist ein **Konflikt** und wird nur gemeldet, nie aufgelöst: Schreibvorgänge auf beiden Seiten, eine Änderung, die kein Log kennt (Bearbeitung in einem anderen Editor), ein Löschen auf einer Seite, eine doppelte id. `--yes` kopiert nur die eindeutigen Fälle; eine überschriebene Datei wird vorher nach `<store>/.bastra/reconcile-backup/<zeit>/` kopiert, eine seit dem Plan geänderte Datei übersprungen, gelöscht wird nichts.

Ohne Pfad sucht `bastra reconcile` nach Kopien (#339): die Vault-Pfade in den Client-Registrierungen (Claude Code, auch pro Projekt; Claude Desktop, Cursor, Codex) und `BASTRA_VAULT_PATH` — der Ordner, in den ein vom Forwarder gestarteter Daemon schreibt, wenn der eingestellte nicht erreichbar ist —, Symlinks auf einen Store (als weiterer Pfad desselben Stores gelistet) und Ordner mit bastra-Audit-Log in Sync-Ordnern (iCloud Drive samt App-Containern, `~/Library/CloudStorage`, Dropbox, OneDrive, Google Drive, Nextcloud, pCloud, `~/Sync`). Unterwegs werden nur Verzeichnislisten gelesen, Dateien, die ein Sync-Client nur in der Cloud hält, werden also nicht heruntergeladen. Ein Treffer im Sync-Ordner gilt als Kopie, wenn sein Audit-Log mindestens eine Memory nennt, die auch das Log dieses Vaults nennt; sonst ist es ein anderer Vault und bleibt draußen. Bei genau einer anderen Kopie zeigt es den Probelauf gegen sie; `--yes` braucht immer den Pfad. Die eigenen Memory-Ordner der Clients sind keine Kopien des Vaults; `bastra doctor` listet sie, `bastra import clients` importiert sie (#674).

### Onboarding — in fünf Minuten zum Warmstart

Ein frischer Vault bietet an, sich selbst zu befüllen. Du wählst, was dein Gedächtnis hauptsächlich halten soll — Code & Projekte, Firma & Entscheidungen, Leben & Wissen oder ein Mix — und beantwortest eine Handvoll persona-bewusster Fragen; jede Antwort wird ein Profil-Memory, das deine KI vom ersten Tag an abruft. Zwei Oberflächen führen es verlässlich: Die Weboberfläche öffnet es bei frischem Vault von selbst, `bastra onboard` führt es im Terminal (`bastra onboard --answers <datei>` speichert vorbereitete Antworten aus einer JSON-/YAML-Datei, ganz ohne Terminal — siehe `bastra onboard --help`; eine Datei nur mit der Persona ist gültig, aber eine, in der nichts verwertbar ist und ein Eintrag übergangen wurde — vertippte Fragen-ID, ein Wert, der kein Text ist —, scheitert mit Exit-Code 2 und lässt das Onboarding offen). Darüber hinaus bekommt eine AI-Sitzung mit Hooks (Claude Code, Codex) das Interview beim Sitzungsstart übergeben und beginnt es in aller Regel von selbst — die adaptivste der drei, sie hakt nach, wo eine Antwort dünn ist. Überall überspringbar, nie doppelt in einer Sitzung gefragt; über Sitzungen hinweg höchstens einmal am Tag und insgesamt dreimal, danach nur noch als kurze Zeile. „Später“ schiebt es auf, beendet es aber nicht.

### Memories importieren — den Kaltstart überspringen

Übernimm nützlichen Kontext aus anderen Tools mit `bastra import`. Listen, Chat-Auszüge und Regeln werden in `import-review.md` zur gemeinsamen Prüfung mit deinem Assistenten vorbereitet. Ganze Memory-Ordner sind die Ausnahme: `bastra import vault` importiert sie direkt in einen getrennten Bereich, ohne vorherige Einzelprüfung.

```bash
bastra import memories.txt         # eine Memory-Liste: ChatGPT- / Claude- / Gemini-Export, Freitext — oder Paste via `bastra import -`
bastra import conversations.json   # ein kompletter Daten-Export (ChatGPT / Claude) — wird für Chunk-weises Mining gequeued
bastra import rules                # lokale Rules-Dateien: CLAUDE.md, AGENTS.md, .cursorrules, .cursor/rules/, ~/.claude/CLAUDE.md
bastra import vault <dir>          # ein ganzer Ordner Memory-Dateien (z.B. ein Claude-Code-Memory-Dir) — ohne Review
bastra import clients              # alle Memory-Ordner von Claude Code (~/.claude/projects/*/memory) und Codex (~/.codex/memories), importiert wie `vault`
```

Ein Ordner-Import baut `recall_when` jeder Notiz aus Beschreibung und Titel der Quelle: Das Typwort (`feedback`, `reference`, …) bleibt ein Tag, nie ein Trigger, und ein Eintrag über 200 Zeichen wird an einer Wortgrenze gekürzt (die Beschreibung bleibt in `summary`). Bleibt danach kein Trigger übrig, weil der Titel selbst ein Typwort ist, wird die erste aussagekräftige Zeile des Notiztexts zum Trigger. Jede solche Korrektur erscheint als Warnung; die Notiz wird trotzdem importiert. Nur eine Notiz, die in Titel, Beschreibung und Text nichts als ein Typwort enthält, wird mit Begründung übersprungen. Vorher importierte Notizen behalten ihre alten Trigger, bis du denselben `bastra import vault` erneut ausführst (#710).

Eine `conversations.json` staged nie rohe Chat-History: Nur **deine eigenen Messages** bleiben (Assistant-Antworten fliegen raus), lokal gequeued unter `~/.bastra/` — wird nach dem Mining gelöscht, `bastra import clear` verwirft jederzeit. Vom Assistenten gelesene Abschnitte werden zu seinem Kontext und können bei seinem Cloud-Anbieter verarbeitet werden; siehe [Datenschutz](./PRIVACY.md#deutsch). Deine AI-Session kämmt die Queue Chunk-weise durch (`bastra import mine`) und staged Kandidaten-Lessons, -Entscheidungen und -Präferenzen für deine Review. Die Weboberfläche hat einen Import-Dialog (**Import** in ihrer Navigation) für den Paste-Weg und den Ordner-Weg.

`import vault` ist der vierte Weg und überspringt das Gate bewusst: Ein Ordner bereits strukturierter Memory-Dateien (Claude Codes `name`/`description`/`type`-Frontmatter — beide Varianten — oder schlichte Markdown-Notizen) trägt jedes Feld, das ein Memory braucht, und mappt deshalb deterministisch. Der Satz landet isoliert unter `memories/imported/<label>/` mit eigenem Scope und namespaced ids — nichts Bestehendes wird gelesen oder verändert, und das Löschen dieses einen Ordners entfernt den ganzen Satz. Ein identischer Re-Import ist ein echtes No-Op (#530): Unveränderte Memories werden nicht neu geschrieben, es entsteht kein Audit-Eintrag und der Marker `.bastra-imported` bleibt stehen — der Lauf meldet `created · updated · unchanged`, damit sichtbar ist, was davon zutraf.

**Notizen in den eigenen Memory-Ordnern der Clients (#674).** Claude Code führt pro Projekt einen Memory-Ordner, Codex einen pro Nutzer; ein Agent, der dort statt über `save_memory` speichert, schreibt Notizen, die recall nie liest. `bastra doctor` listet jeden solchen Ordner mit Notizen auf, dazu wie viele davon noch nicht im Vault sind, und `bastra import clients` importiert jeden wie `import vault` unter einem eigenen Label (`claude-code-<projekt>`, `codex`). Das Projekt, das direkt im Home-Verzeichnis geöffnet wurde, heißt `claude-code-home`, ein Projekt in `~/home` heißt `claude-code-home-home`; keines der Labels enthält den Benutzernamen des Systems (#885). Ein früherer Import des Home-Verzeichnisses unter `claude-code-users-<name>` (macOS) oder `claude-code-home-<name>` (Linux) wird beim nächsten `bastra import clients` auf das neue Label umgezogen — Ordner, ids, Links und Quellstempel —, damit keine Notiz doppelt im Vault landet; `--dry-run` zeigt den Umzug, ohne ihn auszuführen. Die Originale bleiben liegen; ein erneuter Lauf schreibt nur, was sich geändert hat. `CLAUDE_CONFIG_DIR` und `CODEX_HOME` werden beachtet.
Wurde ein Label-Umzug unterbrochen, führe `bastra import clients` erneut aus: Bereits geänderte oder umbenannte Dateien werden erkannt und der Umzug fortgesetzt. Sind Besitz oder eine alte ID nicht eindeutig, meldet der Befehl einen Skip, statt eine andere Notiz auf Verdacht zu überschreiben. Notizen, Anhänge und Symlinks im alten Ordner, die dieser Import nicht geschrieben hat, bleiben dort liegen und werden in der Ausgabe genannt (#1048); nur importiertes Markdown und sein Marker ziehen um. Verschwindet der Vault, stoppt der Umzug, statt seinen Root neu anzulegen. Die übrigen Dateien kannst du verschieben, wohin sie gehören.

Link-Ziele, die auf einer anderen Surface leben (etwa deine Claude-Code-Skills), deklarierst du einmal mit `bastra skills add <id>` — deklarierte ids erscheinen als solide Knoten im eigenen **Skills-Ring** der Map statt als „unwritten"-Ghosts, und der Curator meldet sie nicht mehr als dangling links. Kein Pfad, kein Ordner-Scan, kein Sync: Die id ist die ganze Deklaration (auch auf der Karte jedes Ghosts in der Weboberfläche — **Ist ein Skill**).

### Suchen und Speichern im Terminal (#1492)

Ohne Agent durchsucht `bastra recall "<Frage>"` den Vault und zeigt die passenden Memories (ID, Typ und Bereich, Tag der letzten Änderung, Titel, Zusammenfassung). `--limit N` begrenzt die Treffer (1–20, Standard 5), `--scope` und `--type` grenzen die Suche ein, `--json` gibt die Antwort unverändert für Skripte aus.

Mit `bastra recall --load <ID>` und einer ID aus der Trefferliste liest du den vollständigen Markdown-Text im Terminal. Für Skripte gibt `--json` die Antwort des Daemons auf `load_memory` aus, einschließlich Text und Metadaten. Es gelten dieselben Zugriffsregeln wie bei REST.

`bastra save --title "…" --type lesson --scope mein-projekt "Der Text."` speichert selbst ein Memory. Der Text kann auch per Pipe kommen: `echo "Der Text." | bastra save --title … --type … --scope …`. Optional: `--summary`, `--recall-when` (mehrfach; wann das Memory auftauchen soll), `--tag` (mehrfach), `--topic a/b`. Fehlen sie, stammen die Zusammenfassung aus der ersten Textzeile, der Auslöser aus dem Titel und Tag und Thema aus dem Bereich. Beide Befehle laufen über die normalen Wege `recall` und `save_memory` des laufenden Daemons; ein Speichern im Terminal bekommt also dieselben Prüfungen wie das eines Agenten (Claim-Gate, Schwärzen von Zugangsdaten, Audit, Indexierung). Es wird als deine eigene Anweisung festgehalten (`write_origin: user-directed`). Deckt schon ein anderes Memory dieselbe Situation ab, wird nicht gespeichert und dieses Memory genannt (Exit 1); ein Memory mit demselben Titel wird nie überschrieben.

`bastra save --dry-run …` zeigt, was derselbe Befehl speichern würde, und schreibt nichts: Ziel-ID und Datei, ob das Memory eine Regel, ein Vorschlag oder eine Notiz würde, und in welchen Feldern Zugangsdaten geschwärzt würden. Es laufen alle Prüfungen des echten Speicherns; was der echte Befehl ablehnen würde, lehnt auch die Vorschau ab. Mit `--json` kommt die Vorschau-Antwort des Daemons unverändert, samt der vollständigen Datei, die geschrieben würde. Vor der Vorschau prüft die CLI im Tool-Schema des laufenden Daemons, ob er `dry_run` unterstützt; fehlt diese Unterstützung oder ist das Schema nicht erreichbar, bricht sie ab.

### Feedback

`bastra feedback bug` / `bastra feedback idea` öffnet ein vorausgefülltes GitHub-Issue-Formular im Browser. Das Bug-Formular trägt einen sanitisierten Diagnose-Block — Version, OS, Node, Embedding-Modus, Vault-Größe; nie Dateipfade, nie Vault-Inhalte — und du prüfst und sendest es selbst. Die Weboberfläche verlinkt beide Formulare unten in ihrem Seitenbereich.

### Cursor-Rules

Cursor ist nicht getestet. Die Befehle gibt es: `bastra install cursor` registriert den MCP-Server global. Die Verhaltens-Schicht — *Recall vor dem Editieren, dauerhafte Regeln speichern* — ist ein zweiter Schritt, einmal pro Projekt:

```bash
cd dein-projekt
bastra rules cursor          # schreibt .cursor/rules/bastra-recall.mdc
```

Das ist kein Versäumnis: Cursors User Rules liegen in der Settings-UI, nicht auf der Platte — es gibt also keine globale Datei zum Installieren. Projekt-Rules liegen im Repo und sind versioniert. Genau das ist der Vorteil — die Datei committen, und alle im Repo bekommen dasselbe Verhalten. `bastra rules remove cursor` nimmt sie wieder heraus.

Claude Code und Claude Desktop brauchen diesen Schritt nicht: Sie teilen sich `~/.claude/skills/`, das `bastra install` für dich schreibt.

### Shell-Completion

```bash
bastra completion zsh  > "${fpath[1]}/_bastra"          # zsh
bastra completion bash > /usr/local/etc/bash_completion.d/bastra
bastra completion fish > ~/.config/fish/completions/bastra.fish
```

Vervollständigt Subcommands, Surfaces (`install <TAB>` → `claude-code`, `cursor`, …) und Flags. Danach eine neue Shell starten.

### Code-Awareness — was von der Datei abhängt, die du gerade bearbeitest

> **Experimentell.** Code-Awareness baut mit Graphify eine Code-Karte eines
> Repositories. Sie kann einem Agenten helfen, sich in einem unbekannten oder
> großen Repository zurechtzufinden. Bei „was geht kaputt, wenn ich das
> ändere?“ war sie auf Repositories wie unserem messbar nicht besser als eine
> einfache Suche, und sie kostet Kontext (der Block mit abhängigen Dateien vor
> Änderungen) und Rechenzeit im Hintergrund (Aktualisieren der Karte).

Standardmäßig aus, und pro Repository einzuschalten:

```bash
bastra code enable          # im gewünschten Repository
bastra code                 # was aktiv ist und wie aktuell es ist
bastra code disable         # wieder ausschalten
```

Ist es an, liest Recall eine Karte deines Codes und sagt dem Agenten vor einer
Änderung, welche anderen Dateien die bearbeitete importieren oder aufrufen.
Dazu kommt ein Werkzeug `find_code`, das ein Symbol beim Namen findet, statt
danach zu suchen.

Die Karte baut [Graphify](https://github.com/Graphify-Labs/graphify), ein
eigenständiges Open-Source-Werkzeug, das Recall auf Wunsch mitinstalliert
(siehe [INSTALL.md](./INSTALL.md)). Es läuft lokal, liest ausschließlich Code
und schickt nichts irgendwohin — kein Sprachmodell sieht deinen Quelltext.

Was du wissen solltest:

- Die Karte liegt in `graphify-out/` im Repository und wird automatisch von Git
  ausgenommen. Sie wird nie committet.
- Sie aktualisiert sich nach Änderungen, Commits und Branch-Wechseln, meist
  binnen weniger Sekunden. Solange sie hinterherhinkt, wird alles, was Recall
  daraus zeigt, als möglicherweise veraltet gekennzeichnet statt als aktuell
  ausgegeben.
- Für ein Repository, das du nicht aktiviert hast, wird nichts indiziert.
- `enable` und `disable` funktionieren von überall im Repository und wirken
  binnen weniger Sekunden, ohne Neustart. Ein verknüpfter Git-Worktree ist ein
  eigenes Repository und wird für sich aktiviert.
- `BASTRA_CODE_AWARENESS=off` schaltet die ganze Funktion ab, ohne deine
  Aktivierungen zu verändern.
- In der Telemetrie stammen Zahl und Tokenkosten ausgelieferter Blöcke aus
  denselben Auslieferungen. Der passive Code-Anteil bezieht sich auf die
  Write/Edit-Einblendung, nicht auf alle Hook-Spuren. Die Build-Dauer umfasst
  erfolgreiche und fehlgeschlagene Builds, ohne Sperrprüfungen und ausgelassene
  Läufe.
- Vorerst macOS und Linux.

**Coverage-Karte aus den eigenen Testläufen (experimentell, standardmäßig aus).**
Der Graph sieht keinen Test, der deine Änderung nur zur Laufzeit erreicht —
über einen gestarteten Daemon, die CLI, einen HTTP-Aufruf, eine gemeinsame
Fixture. Eine Coverage-Karte sieht das, und niemand muss dafür eine Suite
laufen lassen:

```bash
bastra config set coverageMap.enabled true
```

Ist das an, und nur in Repositories mit Code-Awareness, wird ein Testbefehl, den
der Agent über Bash ausführt (`npm test`, `node --test`, `vitest`, `jest`,
`tsx --test`), so umgeschrieben, dass er mit gesetztem `NODE_V8_COVERAGE` läuft.
Node schreibt dann rohe Coverage nach `.bastra-coverage/raw/` im Repository
(das Verzeichnis ignoriert sich in git selbst). Recall faltet das im
Hintergrund, zu denselben Zeitpunkten wie den Graph-Refresh, zu
`.bastra-coverage/coverage-map.json` — welche Tests welche Dateien und
Funktionen ausgeführt haben, nur Pfade und Namen, nie Quelltext — und löscht die
Rohdaten. Der Abhängigkeiten-Block bekommt eine Zeile mehr: „Tests that ran
the changed functions (coverage map, 2 h old): …", höchstens fünf, sortiert
danach, wie viele der geänderten Funktionen ein Test ausgeführt hat, nie als
Anweisung. `bastra code` und `bastra doctor` zeigen, ob eine Karte existiert und
wie alt sie ist.

Vor dem Einschalten wissenswert: Die Umschreibung ändert den Befehl, den der
Agent geschrieben hat — deshalb ein eigener Schalter, und sie geschieht nur
unter Claude Code; eine Berechtigungsregel auf den Befehlsanfang wie
`Bash(npm test:*)` sieht den umgeschriebenen Befehl
(`export NODE_V8_COVERAGE=…; npm test`), Claude Code fragt dann womöglich bei
einem Testlauf nach, den es vorher ohne Rückfrage erlaubt hat; ein Testlauf braucht
unter Coverage etwa 40 % mehr Zeit (gemessen an `packages/core`: 10,5–10,8 s
ohne, 14,7–15,4 s mit) und hinterlässt bis zur nächsten Faltung rund 170 MB
Rohdaten; und ein Prozess, der keine eigene Testdatei lädt — ein vom Test
gestarteter Daemon — lässt sich keinem Test zuordnen und wird verworfen. Die
Zuordnung geschieht pro Prozess: Wo ein Prozess mehrere Testdateien ausführt —
Jest-Worker, `node --test --test-isolation=none` —, bekommt jeder dieser Tests
alles zugeschrieben, was irgendeiner von ihnen ausgeführt hat. Erreichen
ungefaltete Rohdaten 1 GB, stoppt die Sammlung von selbst. Mit ausgeschaltetem
Schalter wird auch eine schon vorhandene Karte nicht gelesen.

Wenn etwas nicht stimmt: `bastra doctor` nennt den Zustand jedes aktivierten
Repositories, und `bastra code rebuild` repariert eine kaputte Karte nach
Rückfrage. Eine belegte Build-Sperre wird nach 10, 20, 40, 80, 160 und 320
Sekunden erneut versucht; weitere automatische Auslöser verkürzen diese Pausen
nicht. Nach dem siebten gesperrten Versuch werden automatische Aktualisierungen
pausiert und einmal pro Stunde erneut versucht. Ein erfolgreicher Versuch gibt die
normalen Auslöser wieder frei; bleibt die Sperre belegt, bleibt es beim
Stundenabstand. Nach drei fehlgeschlagenen Builds in Folge stoppen automatische
Aktualisierungen, bis du selbst fragst. Beide Zustände sind sichtbar: `bastra
code` und `bastra doctor` zeigen unter dem Repository `refresh paused` oder
`refresh stopped`, mit dem letzten Fehler und dem Zeitpunkt des nächsten
automatischen Versuchs. `bastra code index` (oder `bastra code rebuild`) ist der
Rückweg: Es baut die Karte sofort und sagt dem laufenden Daemon, Pause oder
Stopp aufzuheben und seine eigenen Auslöser wieder zu nutzen. Das
Aktualisierungslog hält die Pause ebenfalls fest.
Funktionsanker akzeptieren `datei.ts#name` und `datei.ts#name()` gleichwertig;
Diffs mit Windows-Zeilenenden (CRLF) werden normal gelesen.

### REST API (für Nicht-MCP-Clients)

Der Daemon exponiert eine REST-API unter `http://127.0.0.1:6723/api/v1/`, die alle Tools des MCP-Servers abdeckt. Das ist der Integrationspunkt für Clients, die kein stdio-MCP sprechen können.

Endpoints (alle `POST`, JSON-Body):

| Endpoint | Tool |
|---|---|
| `/api/v1/recall` | recall |
| `/api/v1/load_memory` | load_memory |
| `/api/v1/save_memory` | save_memory |
| `/api/v1/edit_memory` | edit_memory |
| `/api/v1/find_document` / `read_document` / `open_document` | Document-Suche |
| `/api/v1/find_code` | Code-Graph-Abfrage |
| `/api/v1/save_document` / `recategorize_document` / `move_document` | Document-Schreiben (Recall Pulse; braucht `BASTRA_DOCUMENT_WRITE=1`) |
| `/api/v1/save_product_doc` | Produkt-Doku |

Zusätzlich liest/schreibt `GET`/`POST /settings/docs` die Produkt-Doku-Settings (`{mode, language}`) — loopback-only wie `/hook/*`, gedacht für lokale UIs wie die Options-Pane der Bastra Mac-App.

**Routen unter `/ui/` gehören zur Weboberfläche**, nicht zu Integrationen: Sie antworten nur, solange sie eingeschaltet ist (`ui.enabled`, siehe [Weboberfläche](#weboberfläche--unter-macos-standardmäßig-an)), und mit Konto nur einer angemeldeten Sitzung. Seit 1.3.0 gilt das auch für zwei Abfragen, die vorher ohne sie antworteten (#1571):

| Endpoint | Gedacht für | Weboberfläche aus |
|---|---|---|
| `GET /ui/vault-image` (optional `?entity=…`) | die Weboberfläche: das Bild des Vaults | `404` mit `{"error":"ui disabled"}`; ohne Bild `404` mit `{"error":"no vault image"}` |
| `GET /ui/import-count` | die Weboberfläche: offene Import-Kandidaten in der Navigation | `404` mit `{"error":"ui disabled"}` |
| `GET /hook/import` | den Session-Hook auf diesem Rechner (nur Loopback): dieselbe Zahl | antwortet wie bisher |

Ein lokales Skript, das die Zahl braucht, nimmt `GET /hook/import`. Hat ein anderer Client das Vault-Bild über `/ui/vault-image` gezeigt, schalte die Weboberfläche ein (`bastra config set ui.enabled true`) oder lies `vault-image.<ext>` im Vault-Ordner.

**Liveness:** `GET /health` (auf Loopback ohne Token) und `GET /api/v1/health` (Token + CORS, für Browser) liefern dasselbe Dokument — `ok`, `version`, `vault_size`, `uptime_seconds`, `started_at` und den Zustand des semantischen Recalls (`on` / `off` / `degraded`). Beide zählen nicht als Aktivität, ein Polling hält den Daemon also nicht vom Idle-Shutdown ab. Ein Daemon, dessen `uptime_seconds` immer wieder zurückspringt, startet unbemerkt neu.

Mit 1.3.0 akzeptieren ausdrückliche `recall`-Aufrufe über REST und den lokalen stdio-MCP-Forwarder dieselben Suchoptionen und teilen die grundlegenden Trefferfelder. REST kann für eine Erinnerung mit ungelöstem Konflikt zusätzlich `conflict: true` liefern. Stdio lässt dieses Feld weg. Setze `min_score` ausdrücklich, damit für beide Aufrufe dieselbe Grenze gilt. REST verwendet standardmäßig die konfigurierte Grenze (normalerweise 30), stdio den Wert 0. Ist ein Embedding-Anbieter verfügbar, suchen beide auch bei kurzen Anfragen und Bezeichnern hybrid. Das zurückgegebene Feld `query` zählt zu `max_tokens`. Eine sehr lange Anfrage kann in der Antwort gekürzt werden, damit sie hineinpasst. Vor einer Änderung liefert `load_memory` die Revision des Treffers. Automatische Hook-Hinweise behalten ihre eigene Suchsteuerung. [Daten für Hooks und Werkzeuge](./hooks.md).

Auth und CORS:

- **Token:** `bastra token` zeigt das API-Token des Daemons und erzeugt beim ersten Aufruf eines (`bastra token rotate` erneuert es; `bastra token clear` entfernt es und sperrt Browser-/REST-Clients aus). Es liegt in `cli-settings.json`; der Daemon liest es beim Start, also nach Erzeugen, Erneuern oder Entfernen neu starten. `bastra` (das Status-Panel) und `bastra status` zeigen, ob ein Token gesetzt ist, ohne es anzuzeigen. `BASTRA_API_TOKEN` hat Vorrang.
- **Lokale Tools** (CLI, MCP-Forwarder — kein `Origin`-Header) erreichen `/api/v1/*` nur dann ohne Token, wenn **beides** loopback ist: der Peer-Socket *und* der `Host`-Header (`127.0.0.1` / `localhost` / `[::1]`). Ein fremder `Host` über einen Loopback-Socket — DNS-Rebinding oder ein lokaler Tunnel/Reverse-Proxy — braucht immer das Token, und ein Request **ganz ohne** `Host`-Header ebenfalls: ein roher Port-Forwarder (`socat`, `ssh -L`) ergänzt keinen, ein fehlender Header ist also kein Beweis für einen direkten lokalen Client (#526). Mit `BASTRA_AUTH_LOOPBACK_SKIP=0` wird das Token auch von direkten lokalen Aufrufern verlangt.
- **Kein Token konfiguriert** (keins gemintet, `BASTRA_API_TOKEN` nicht oder leer gesetzt) heißt **nicht** offener Daemon. Dann ist der token-lose direkte lokale Weg der einzige Weg hinein; alles andere — fremder `Host`, fehlender `Host`, jede Browser-`Origin` — bekommt `401`, und kein Bearer kann das erfüllen, solange kein Token existiert: erst `bastra token`, dann Daemon neu starten (#526). Ein Tunnel ist damit nur mit Token nutzbar; das frühere "ging auch ohne" ist bewusst weg.
- **Browser-Clients** (jeder Request *mit* `Origin`-Header) müssen immer das Token tragen **und** auf der CORS-Allowlist stehen — auch über Loopback, denn der Browser des Users teilt sich `127.0.0.1` mit dem Daemon und nur der `Origin`-Header trennt eine echte Seite von einer fremden.
- **CORS** ist deny-by-default: ohne gesetztes `BASTRA_CORS_ORIGIN` ist **keine** Browser-Origin erlaubt. Für eine gehostete Web-App eine Allowlist setzen: `BASTRA_CORS_ORIGIN=https://dein.host` (kommagetrennt für mehrere) — der Daemon spiegelt dann nur gelistete Origins zurück, den Rest blockt der Browser. `BASTRA_CORS_ORIGIN=*` bleibt als explizites Tunnel/Dev-Opt-in (der Daemon warnt, wenn dabei ein Token gemintet ist).
- **DNS-Rebinding** wird auf beiden Flächen geblockt: Die token-losen Loopback-Endpoints (`/health`, `/hook/*`, `/vault/count`) antworten nur auf Requests mit vorhandenem loopback-`Host`, und `/api/v1/*` verliert seine Token-Ausnahme bei jedem nicht-loopback `Host` — eine umgebogene Seite oder ein Tunnel bekommt ein `401`, keine Daten. `BASTRA_ALLOWED_HOSTS` (kommagetrennt) öffnet die loopback-only Endpoints für Tunnel-Setups; `/api/v1/*` wird für diese Hosts dadurch **nicht** token-frei.

Um diesen Daemon aus einer gehosteten Web-App zu erreichen (z.B. das Admin einer Seite, das aus dem Browser auf den *lokalen* Vault des Users zugreift): `BASTRA_CORS_ORIGIN` auf die Seiten-Origin setzen, `bastra token` ausführen und das Token in der Seite hinterlegen. Läuft die Seite über **HTTPS** (z.B. `https://bastra.io`), schickt Chrome für den Public-Origin-→-localhost-Call einen **Private-Network-Access**-Preflight; der Daemon beantwortet ihn für erlaubte Origins automatisch mit `Access-Control-Allow-Private-Network: true` — ohne Zusatzkonfiguration. Für den manuellen Safari-Test von der gehosteten Seite gibt es die synthetische [Browser-Bridge-Probe](./browser-bridge-verification.md). Der generierte lokale REST-Vertrag liegt in [openapi.yaml](./openapi.yaml). ChatGPT (Web und Handy) und andere Cloud-Clients erreichen `127.0.0.1` nicht; sie verbinden sich per MCP unter `/api/v1/mcp` über deine eigene öffentliche HTTPS-Adresse. [Fernzugriff](./REMOTE-ACCESS.md) (Englisch) beschreibt Tunnel, OAuth-Login und das Widerrufen von Clients.

> **Status:** Der REST-Vertrag wird aus den Routen generiert. Remote-MCP für ChatGPT im Web und in der ChatGPT-iPhone-App ist seit 1.1.8 enthalten und wurde am 29.10.2026 durchgehend geprüft. Der Weg über Custom-GPT-Actions ist [veraltet](./openapi-generation.md#legacy-custom-gpt-action): OpenAI stellt Custom GPTs am 11.12.2026 ein.

### Modell-Empfehlungen — wenn ein Release ein anderes lokales Textmodell vorschlägt

**Das lokale Textmodell.** `bastra models` zeigt das lokale Textmodell hinter Stichwort-Erweiterung, Nachsortierung und Entwurfs-Prüfung und dazu, was die RAM-Stufe dieser Maschine trägt (unter 16 GB: keines). `bastra models set <tag>` lädt ein Modell und speichert die Wahl in `~/.bastra/cli-settings.json`; die Umgebungsvariablen `BASTRA_EXPAND_MODEL` / `BASTRA_RERANK_MODEL` überstimmen die gespeicherte Wahl. Das Einbettungsmodell ist etwas anderes (`bastra embeddings`) und bleibt von allem hier Beschriebenen unberührt.

**Was eine Neuinstallation vorgeschlagen bekommt, und was ohne Wahl läuft.** Das sind zwei verschiedene Dinge. Der Installer schlägt ab 16 GB RAM `tev1:4b` vor (4,5 GB Download), bietet ab 24 GB `gemma4:12b` (8,1 GB) als genauere, langsamere Alternative an und schlägt ab 32 GB `gemma4:12b` vor; er lädt und speichert, was du auswählst. Dass `tev1:4b` auf einen 16-GB-Rechner neben das Einbettungsmodell passt, ist aus seiner Größe abgeleitet — der Vergleich hinter dem Vorschlag lief auf einem einzelnen 24-GB-Rechner. Eine Installation, die nie eine Wahl gespeichert hat, läuft weiter mit `gemma3:4b`, dem eingebauten Rückfallwert, genau wie bisher: Der neue Vorschlag stellt an einer bestehenden Installation nichts um. Er zeigt sich dort als Zeile `recommended:` von `bastra models` und als die unten beschriebene Empfehlung. Wo keine Empfehlung offen ist, gibt `bastra models` unter dieser Zeile einen Hinweis `to switch:` aus; er nennt immer das Modell der Zeile `recommended:`, und hat eine Stufe eine größere Alternative, folgt sie in einer eigenen Zeile, `alternative:`.

**Was eine Empfehlung ist.** Ein Release kann eine Empfehlung mitbringen: je Hardware-Stufe (16 GB, 24 GB, ab 32 GB) ein Modell, dessen Downloadgröße und einen Satz dazu, was mit diesem Modell besser wird. Sie steckt im Release selbst, ihre Anzeige braucht also **keinen zusätzlichen Netzzugriff**. Ein Release ohne Empfehlung zeigt nichts und ändert nichts.

**Die aktuelle Empfehlung.** Seit 1.1.0 bringt das Release eine mit, sie heißt `2026-10-tev1`:

| RAM der Maschine | Empfohlenes Modell | Download | Was laut Hinweis besser wird, verglichen mit `gemma3:4b` |
| --- | --- | ---: | --- |
| unter 16 GB | keines | – | – |
| 16 GB bis unter 32 GB | `tev1:4b` | 4,5 GB | weniger falsche Urteile in der Entwurfs-Prüfung, deutlich schwerer durch eingeschleusten Text zu lenken, eine genauere Nachsortierung; ähnliche Antwortzeiten bei Entwurfs-Prüfung/Nachsortierung, aber langsamere Stichwort-Erweiterung und mehr Notizen ohne Phrasen |
| ab 32 GB | `gemma4:12b` | 8,1 GB | weniger falsche Urteile in der Entwurfs-Prüfung, schwerer durch eingeschleusten Text zu lenken, eine klar genauere Nachsortierung — bei etwa dreifacher Antwortzeit |

Die Zahlen hinter diesen Sätzen stehen im [Vergleich lokaler Modelle](local-model-comparison.md#deutsch), gemessen gegen `gemma3:4b` auf einem einzelnen 24-GB-Rechner mit erfundenen Daten. Der Hinweis selbst erscheint auf Englisch. Der Satz vergleicht mit `gemma3:4b`, auch wenn bei dir ein eigenes Modell läuft. Wer bereits ein Modell der aktiven Empfehlung nutzt, bekommt unabhängig von der Stufe keinen automatischen Wechsel-Hinweis: Eine 24-GB-Installation mit `gemma4:12b` wird nicht zu `tev1:4b` aufgefordert, und eine 32-GB-Installation mit `tev1:4b` nicht zu `gemma4:12b`. Der Vergleich ignoriert Groß-/Kleinschreibung und akzeptiert einen Tag, der mit einem aufgeführten Tag und anschließend `-` beginnt (zum Beispiel `gemma4:12b-it-q4_K_M`). Bloße Namen, `:latest` und andere Größen zählen nicht als dieses Modell. `bastra models` zeigt den Vorschlag der Stufe und einen manuellen Wechselbefehl weiterhin. Die Stichwort-Erweiterung dauerte mit `tev1:4b` 1,5 statt 0,9 s, und 16 von 180 Notizen erhielten keine Phrasen statt 1; die ähnlichen Antwortzeiten beziehen sich auf Entwurfs-Prüfung und Nachsortierung.

**Nie automatisch umgestellt.** bastra wechselt dein Modell nie von sich aus — nicht beim Update, nicht mit `update.mode auto`, nicht über den Agenten. Neuinstallationen bekommen das empfohlene Modell einfach vom Installer vorgeschlagen. Bestehende Installationen werden informiert, und die Antwort gehört dir.

**Wann der Hinweis erscheint.** Alle diese Punkte müssen zutreffen:

- das installierte Release bringt eine Empfehlung mit, und sie hat einen Eintrag für die Stufe dieser Maschine;
- die Maschine liegt auf oder über der 16-GB-Stufe (darunter läuft kein Textmodell);
- auf dieser Installation wird ein Textmodell genutzt: Ollama ist der Embedding-Provider (nur dann führt der Daemon Stichwort-Erweiterung, Entwurfs-Prüfung und Such-Copilot aus), oder du hast selbst ein Textmodell eingerichtet — mit `bastra models set` gespeichert oder per Umgebungsvariable festgelegt;
- das wirksame Modell ist nicht schon eines der Modelle der aktiven Empfehlung;
- Update-Hinweise sind nicht abgeschaltet (siehe „Abschalten“ unten);
- du hast noch nicht geantwortet — oder du hast `later` geantwortet und 7 Tage sind vergangen, oder das Release bringt eine neue Empfehlung mit.

**Wann er nicht erscheint.** Sobald einer der Punkte oben nicht zutrifft. Insbesondere: sobald ein Modell der aktiven Empfehlung wirksam ist, nach `switch`, nach `dismiss` und 7 Tage lang nach `later`. Ein Modell außerhalb dieses Satzes bekommt den Hinweis auch dann, wenn du es selbst gewählt hast.

**Wo er erscheint.** An fünf Stellen, die alle einen gemeinsamen Merkzettel deiner Antwort in `~/.bastra/cli-settings.json` lesen — eine Antwort an einer Stelle lässt die anderen verstummen:

1. **`bastra update`** fragt am Ende. Im Terminal wartet es auf eine von drei Tasten; ohne Terminal gibt es nur den Hinweis aus und wartet nie.
2. **Die Nachhol-Abfrage.** Ein Update führt der Updater aus, der vorher installiert war, und ein Updater aus der Zeit vor dieser Funktion kann nicht fragen. Deshalb fragt stattdessen der erste `bastra`-Befehl, den du danach in einem Terminal ausführst — nach der eigenen Ausgabe des Befehls, ohne dessen Exit-Code zu ändern, und einmal je Empfehlung. Sie fragt nicht, wenn `bastra update` schon gefragt hat oder du im Chat oder auf der Kommandozeile schon geantwortet hast. Sie fragt nie ohne Terminal an beiden Enden (also nicht in Pipes, Skripten, Hooks oder Hintergrundläufen) und nie nach `--json`, `--help`, `--version`, `bastra update`, `models`, `config`, `token`, `completion` oder `uninstall`. Enter oder alles, was sie nicht erkennt, zählt als `later`. Strg-C oder Eingabeende merkt keine Antwort: Die anderen Stellen fragen weiter, das Terminal fragt kein zweites Mal. Eine Antwort, die du einen Moment vorher anderswo gegeben hast, wird von der Frage nie ersetzt, und zwei Befehle, die gleichzeitig fertig werden, fragen einmal: Der Anspruch auf die Frage wird unter einer Sperre auf die Einstellungsdatei vergeben. Ist diese Sperre binnen weniger Sekunden nicht zu bekommen — ein anderer bastra-Prozess hält sie, oder einer wurde abgebrochen und hat sie zurückgelassen —, wird nichts gefragt und nichts geschrieben; die Frage kommt beim nächsten Befehl.
3. **`bastra models`** zeigt die Empfehlung jederzeit, auch nachdem du sie abgestellt hast.
4. **Der Sitzungsstart des Agenten** trägt den Hinweis in der Regel einmal je UTC-Kalendertag und Nutzer, gemeinsam für Claude Code und Codex über alle Sitzungen, bis du geantwortet hast. Sein eigener Vermerk liegt in `~/.bastra/model-session-hint-shown.txt`, unabhängig von der CLI-Zeile: Kein Weg unterdrückt den anderen. Der Tag wird nur vermerkt, wenn der Block in der vorbereiteten Hook-Antwort steht. Eine frische belegte oder unzugängliche Sperre wird still ohne Warten oder Vermerk übersprungen. Bei einer Sperre, die älter als etwa zehn Sekunden ist, erfolgt ein einziger sofortiger Übernahmeversuch; vor dem Einfügen des Blocks wird der Tagesvermerk unter der Sperre geprüft. Übernehmen Sitzungsstarts gleichzeitig eine verwaiste Sperre, kann der Hinweis selten am selben Tag zweimal erscheinen. Wie beim CLI-Tagesmerker umgeht eine neue Empfehlungs-ID allein den Vermerk desselben Tages nicht. Der Agent ist angewiesen, dir davon zu erzählen, die Downloadgröße zu nennen und zu fragen. Er darf die Befehle unten für dich ausführen, aber erst nach deiner ausdrücklichen Antwort.
5. **Eine gedimmte Zeile nach CLI-Befehlen**, auf stderr, normalerweise einmal am Tag — überall dort, wo die Nachhol-Abfrage nicht greift. Parallele Befehle teilen sich den Tagesmerker. Eine Tagessperre, die älter als etwa zehn Sekunden ist, wird ohne Warten übernommen; übernehmen Befehle gleichzeitig eine verwaiste Sperre, kann die Zeile selten zweimal erscheinen. Ist die Tagessperre frisch oder nicht schreibbar, entfällt dieser Aufruf still und ohne Warten; Sitzungsstart, Update-Frage und Nachhol-Abfrage verwenden diese Sperre nicht. Nicht nach `bastra update`, `models`, `config`, `token`, `completion`, `help` und `version`. Der UTC-Tag wechselt in Mitteleuropa je nach Sommerzeit um 01:00 oder 02:00 Ortszeit; Terminal-Zeile und Agenten-Block verwenden dieselbe Tagesgrenze.

**Die drei Antworten.** Jeder Hinweis gibt die genauen Befehle aus; sie nennen die Empfehlung, auf die sie antworten (und beim Wechsel das Modell):

```bash
bastra models switch <empfehlung> <modell>   # empfohlenes Modell laden, prüfen, dann umstellen
bastra models later <empfehlung>             # beim aktuellen Modell bleiben, in 7 Tagen erneut fragen
bastra models dismiss <empfehlung>           # dabei bleiben, für diese Empfehlung nie mehr fragen
```

- `switch` — siehe „Der sichere Wechsel“ unten. Danach fragt für diese Empfehlung nichts mehr.
- `later` — nichts ändert sich; alle Stellen schweigen 7 Tage und erinnern dich dann (der Sitzungsstart und die gedimmte Zeile; die Frage im Terminal wird nicht wiederholt).
- `dismiss` — nichts ändert sich, und der Hinweis **kommt** für diese Empfehlung **nicht wieder**. Du verzichtest damit möglicherweise auf bessere Recall-Qualität. Das steht überall, wo `dismiss` angeboten oder bestätigt wird, und der Agent sagt es dir, bevor er den Befehl ausführt. `bastra models` zeigt die Empfehlung weiterhin, du kannst später immer noch wechseln, und eine spätere, neue Empfehlung fragt wieder.

Alle drei funktionieren ohne Terminal.

**Eine Antwort gilt nur für das, was dir gezeigt wurde.** Die Befehle tragen den Namen der Empfehlung, weil Hinweis und Befehl von zwei verschiedenen Programmen kommen können: von einem Daemon, der noch die vorige Version ist, und einer Kommandozeile, die schon die neue ist. Hat sich die Empfehlung dazwischen geändert oder nennt der Befehl keine, lehnt bastra ihn ab, sagt, was die aktuelle Empfehlung ist, und ändert nichts — ein Ja zu einem Modell lädt nie ein anderes. Aus demselben Grund hängt die Antwort nicht von der Shell ab, in der sie getippt wird: Ist das empfohlene Modell zufällig in deiner Shell per Umgebungsvariable festgelegt, im Daemon aber nicht, wird die Antwort trotzdem gespeichert und der Daemon hört auf zu fragen.

**Der sichere Wechsel.** `bastra models switch …` tut diese Dinge in dieser Reihenfolge: Es lädt das neue Modell (entfällt, wenn es schon da ist), schickt ihm eine kurze echte Anfrage und speichert erst, wenn diese beantwortet wurde, das neue Modell zusammen mit deiner Antwort — in einem Schreibvorgang, sodass es nie ein neues Modell ohne die Antwort gibt oder umgekehrt. Der Daemon liest das Modell beim Start, danach also neu starten (`bastra update` startet ihn neu, oder du startest deine KI-Clients neu).

**Mit welchem Ollama der Wechsel spricht.** Jede Anfrage des Wechsels — läuft Ollama, ist das Modell da, die Testanfrage — geht an eine einzige Adresse, die vor der ersten Anfrage aus `BASTRA_OLLAMA_URL` (Standard `http://localhost:11434`) ermittelt wird. Diese Adresse muss auf diesem Rechner liegen, Weiterleitungen werden abgelehnt, und eine Query oder ein Fragment der konfigurierten URL bleibt weg. Der Wechsel wird ohne eine einzige Anfrage abgelehnt, wenn die konfigurierte URL auf einen anderen Rechner zeigt, wenn sie Benutzername oder Passwort trägt (`http://user:pass@host`) oder wenn sie sich nicht als http(s)-URL lesen lässt. Die Ablehnung nennt höchstens den Host — nie den Benutzernamen, das Passwort, ein Token oder den Rest der URL, in welcher Schreibweise auch immer sie eingetragen wurden —, weil die Ausgabe des Befehls in einem Chat-Verlauf landen kann. In diesen Fällen wechselt `bastra models set <tag>` ohne die Testanfrage.

**Wenn etwas scheitert.** Läuft Ollama nicht, scheitert das Laden oder wird es abgebrochen, scheitert die Testanfrage oder kommt leer zurück, oder lässt sich die Einstellung nicht speichern, gibt der Befehl den Grund aus, endet mit Code 1 und ändert nichts: Dein Modell bleibt, wie es war, und die Frage bleibt offen. Dasselbe gilt, wenn `~/.bastra/cli-settings.json` kein gültiges JSON ist oder zwar da ist, aber nicht gelesen werden kann (falsche Rechte zum Beispiel): bastra schreibt dann nicht hinein, statt deine anderen Einstellungen durch Standardwerte zu ersetzen — repariere zuerst die Datei oder ihre Rechte. Der zweite Fall ist keine Besonderheit der Modell-Entscheidungen: Ein Befehl, der eine Einstellung speichert, liest die Datei einmal, ändert genau das Gelesene und schreibt nicht, wenn diese eine Lesung fehlgeschlagen ist. Eine Modell-Antwort oder ein Wechsel wird außerdem mit einer Meldung abgelehnt, wenn die Sperre auf die Einstellungsdatei nicht zu bekommen ist (ein anderer bastra-Prozess hält sie, oder ein abgebrochener hat sie zurückgelassen; nach etwa zehn Sekunden wird sie übernommen) — nichts wird geschrieben, und du kannst den Befehl einfach wiederholen.

**Zurückwechseln.** Das alte Modell wird nie gelöscht. Nach einem Wechsel gibt der Befehl den genauen Weg zurück aus: `bastra models set <vorheriger tag>`. Ein ungenutztes Modell von der Platte zu entfernen ist deine Sache (`ollama rm <tag>`).

**Mit gesetztem `BASTRA_EXPAND_MODEL` oder `BASTRA_RERANK_MODEL`.** Du bekommst den Hinweis ebenfalls. Er nennt die Variable und sagt, dass sie die gespeicherte Wahl überstimmt: ein Wechsel speichert das neue Modell, aber die Variable gewinnt weiter, bis du sie entfernst und den Daemon neu startest. Nennt die Variable bereits ein Modell der aktiven Empfehlung, gibt es keinen Hinweis. Der Hinweis beim Sitzungsstart des Agenten zeigt dein aktuelles Modell nur, wenn es ein schlichter Modell-Tag ist (Buchstaben, Ziffern und `. _ - : /`); alles andere erscheint als „a custom model“, und die Variable wird ohne ihren Wert genannt.

**Abschalten.** `BASTRA_UPDATE_CHECK=off` lässt den Hinweis beim Sitzungsstart, nach CLI-Befehlen (Nachhol-Abfrage und gedimmte Zeile) und am Ende von `bastra update` verstummen; `bastra config set update.mode off` ebenso. `bastra models dismiss <empfehlung>` stellt eine einzelne Empfehlung ab. `bastra models` zeigt sie immer, egal was abgeschaltet ist.

### Auf welchem Gerät Ollama rechnet

Das Gerät wählt der Ollama-Server, nicht Bastra: Die folgenden Variablen gehören in die Umgebung des Ollama-Servers, eine Bastra-Einstellung gibt es dafür nicht.

| Ich möchte | Am Ollama-Server setzen |
|---|---|
| nur den Prozessor | `CUDA_VISIBLE_DEVICES=-1`, `ROCR_VISIBLE_DEVICES=-1` (Windows: `HIP_VISIBLE_DEVICES=-1`) und `OLLAMA_VULKAN=0` |
| eine separate NVIDIA-Karte | `CUDA_VISIBLE_DEVICES=<UUID>`, die UUID aus `nvidia-smi -L`; mit einer integrierten GPU daneben zusätzlich `OLLAMA_VULKAN=0` |
| eine separate AMD-Karte | mit ROCm `ROCR_VISIBLE_DEVICES=<UUID>`, aus `rocminfo` (Windows: `HIP_VISIBLE_DEVICES=<Nummer>`); eine Karte, die über Vulkan läuft, `GGML_VK_VISIBLE_DEVICES=<Nummer>` |
| die integrierte GPU | `OLLAMA_IGPU_ENABLE=1` (die meisten integrierten GPUs lässt Ollama sonst weg), `GGML_VK_VISIBLE_DEVICES=<ihre Nummer>`, und die separate Karte ausblenden: `CUDA_VISIBLE_DEVICES=-1` (NVIDIA), `ROCR_VISIBLE_DEVICES=-1` (AMD) oder unter Windows `HIP_VISIBLE_DEVICES=-1` (AMD) |
| die separate Karte, weil die integrierte GPU unter Vulkan instabil ist | `GGML_VK_VISIBLE_DEVICES=<Nummer der separaten Karte>`, zum Beispiel `1`, wenn sie `Vulkan1` ist |

`CUDA_VISIBLE_DEVICES` gilt für NVIDIA, `ROCR_VISIBLE_DEVICES` für AMD mit ROCm unter Linux, `HIP_VISIBLE_DEVICES` für AMD mit ROCm unter Windows, `GGML_VK_VISIBLE_DEVICES` für jede Karte, die über Vulkan läuft. `-1` nimmt diese Art von Gerät heraus; `OLLAMA_VULKAN=0` schaltet Vulkan ab. Die Nummern der Karten können sich ändern, eine UUID ist deshalb die sicherere Wahl, wo es sie gibt. Einzelheiten: [Ollama, Hardware-Unterstützung](https://docs.ollama.com/gpu).

Wo sie gesetzt werden ([Ollama-FAQ](https://docs.ollama.com/faq)):

- **Linux mit systemd:** `systemctl edit ollama.service`, dann unter `[Service]` eine Zeile je Variable, etwa `Environment="CUDA_VISIBLE_DEVICES=-1"`; danach `systemctl daemon-reload` und `systemctl restart ollama`.
- **macOS:** `launchctl setenv NAME Wert`, dann die Ollama-App neu starten. Macs rechnen über Metal, die Tabelle oben gilt also für Linux und Windows.
- **Windows:** Ollama über die Taskleiste beenden, die Variable unter *Umgebungsvariablen für dieses Konto bearbeiten* anlegen, dann Ollama wieder starten.

Zum Prüfen eine Suche ausführen und danach `ollama ps`: Die Spalte PROCESSOR nennt `100% GPU`, `100% CPU` oder die Aufteilung des Modells.

### Akkumodus — Ollama-Hintergrundarbeit nicht auf dem Akku (macOS)

Optional, standardmäßig aus: `bastra config set battery.saver on` (oder
`BASTRA_BATTERY_SAVER=1` in der Umgebung des Daemons, das hat Vorrang vor der Datei),
dann den Daemon neu starten. Er prüft die Stromquelle einmal pro Minute mit
`pmset -g batt`; ein Ein- oder Ausstecken wirkt innerhalb von 60 s. Solange der Mac
auf Akku läuft:

- wartet das Hintergrund-Paraphrasieren (doc2query) samt Nachholrunde auf Netzstrom,
- wird das Embedding-Modell weder beim Boot noch beim Turn- oder Sitzungsstart vorgewärmt,
- wird das Modell nach 60 s ohne Embed entladen statt nach dem eingestellten
  `BASTRA_OLLAMA_IDLE_UNLOAD_MS`-Fenster.

Ein ausdrückliches `recall` nutzt weiter die semantische Suche; das erste nach einem
Entladen ist etwa 0,5–1 s langsamer, weil es das Modell lädt. Die Hook-Lanes bleiben
unverändert. Unter Linux und Windows lautet die Stromquelle `unknown`, und nichts wird
verschoben. `/health` meldet `power: {battery_saver, source, saving}`, und `bastra doctor`
zeigt eine Zeile „battery saver". Die Ollama-App selbst oder andere Ollama-Clients kann
bastra nicht anhalten; ein untätiger Ollama-Server ohne geladenes Modell kostet wenig.

### Doctor und Release-Diagnose

`bastra doctor --fix` repariert Registrierungen, ohne bewusste Opt-ins einzuschalten. Ein allein fehlender Speicherhinweis-Eintrag lässt gesunde Recall-Hooks aktiv und nennt den Neuinstallationsbefehl. Unter daemon origin warnt ein abweichender `config_fingerprint`, dass das laufende Verhalten von `daemon.env`-Pins und der verwalteten macOS-Dienstumgebung abweicht; Pfade/Geheimnisse/reine Client-Schlüssel sind ausgenommen, der Exit-Code bleibt gleich. Vorhandene unlesbare Einstellungen bleiben erhalten, Einstellungsschreibvorgänge brechen ab. Siehe [Doctor](https://github.com/n0mad-ai/bastra-recall/wiki/Doctor), [Telemetrie](https://github.com/n0mad-ai/bastra-recall/wiki/Telemetry) und [Release-Checkliste](./RELEASING.md#deutsch).

Bei einer unterstützten nativen Anbindung für Claude Code oder Codex CLI prüft `bastra doctor`, ob eine synthetische `SessionStart`-Markierung in der Modellanfrage ankommt. Doctor führt den registrierten Recall-Hook in einem isolierten Client-Profil aus und fängt die Anfrage lokal ab, bevor ein Modell antwortet. Die reguläre Recall-Sitzung, der Aufbau des Kontexts aus dem Vault und die Freigabe des Hooks in deinem normalen Profil liegen außerhalb der Probe.

Die Probe ist unter Windows, bei erkannten verwalteten Client-Einstellungen und bei einem Daemon außerhalb von Loopback nicht verfügbar. Dasselbe gilt, wenn Doctor das native Programm nicht findet oder in der `SessionStart`-Anbindung kein unterstützter direkter Recall-Aufruf steht. Das ist zum Beispiel der Fall, wenn ein eigenes Skript den Hook umschließt. Für den MCP-Startkontext anderer Clients wie Claude Desktop und Cursor gibt es keine native Probe. `bastra doctor --json` lässt die Probe aus.

### Eigene Prompts nachspielen: `bastra doctor --replay`

Eine Offline-Schätzung aus der Telemetrie kann in die Irre führen: Ein Contributor zählte, welche Hint-Slots der Scope-Filter der Lane verwerfen *würde*, schaltete ihn ein, und ein Replay derselben 438 Prompts zeigte, dass er zehn nützliche Slots opfert, um vier loszuwerden (#702). `bastra doctor --replay [--days N]` beantwortet die Frage, die die Schätzung nicht konnte: Wie verhält sich Recall auf **deinem** Vault mit **deinen** Prompts?

Der Befehl liest deine Claude-Code-Transkripte der letzten N Tage (Standard 14; `~/.claude/projects/*/*.jsonl`, `CLAUDE_CONFIG_DIR` wird beachtet), behält jeden User-Turn mit dem Arbeitsverzeichnis, das Claude Code dazu protokolliert hat, und schickt jeden durch die Prompt-Lane des laufenden Daemons — denselben Code, den der `UserPromptSubmit`-Hook ausführt — im Schatten: Session-IDs `replay-<lauf>-<ursprüngliche session>`, keine Vault-Schreibzugriffe, keine Statusline, kein Usage-Sidecar, keine Draft-Claims. Die Telemetrie des Replays landet in einer eigenen `replay-YYYY-MM-DD.jsonl` neben den Live-Dateien `events-*.jsonl`, markiert mit `dimensions.client: "replay"`; `bastra logs --stats` und der UI-Bericht lesen nur `events-*.jsonl`, ein Replay verändert also nie eine Live-Zahl. System-Turns (Task-Benachrichtigungen, Agenten-Nachrichten, `<system-reminder>`-Blöcke) werden mitgeschickt und markiert, nicht verworfen, damit ihr Anteil sichtbar wird.

Der Bericht nennt: den Anteil der System-Turns; die eigenen Prompts, wie viele das Trivial-Gate übersprungen hat und wie viele einen Hinweis bekamen; die Hint-Slots und den Anteil der zehn häufigsten Notizen; den Anteil der Slots auf Notizen, die der Agent tatsächlich geladen hat (`load_memory`-Aufrufe in denselben Transkripten); p50/p95-Latenz der Lane und die Zahl der Timeouts. `--json` gibt dasselbe als JSON aus. Ohne Vektorarm ergeben gleiche Transkripte und Einstellungen zweimal denselben Bericht (jeder Lauf startet mit frischem Session-Zustand); Latenz und Timeouts sind Messwerte, schwanken also von Lauf zu Lauf und stehen in einer eigenen Zeile. Mit Embedding-Provider (Ollama) hängen die Treffer zusätzlich davon ab, ob der Vektorarm unter der aktuellen Last seine Deadline schafft, und die nutzungsbasierte Hint-Unterdrückung liest den Live-Usage-Sidecar; zwei Läufe können sich dann auch in den Hint-Zahlen unterscheiden. Ohne Transkripte im Fenster meldet der Bericht „not evaluable" und bittet, nach einer Woche wiederzukommen; `bastra onboard` führt den Replay aus demselben Grund einmal am Ende aus, auf den letzten 200 Turns, damit es schnell bleibt; `bastra doctor --replay` spielt alle nach.

Um zwei Einstellungsprofile auf identischen Turns zu vergleichen, startest du einen zweiten Daemon mit der Kandidaten-Umgebung auf einem anderen Port, richtest den Replay mit `BASTRA_DAEMON_URL` darauf und hebst jeden `--json`-Bericht auf; `--compare <bericht.json>` druckt die Differenzen neben dem aktuellen Lauf. Ein Daemon aus einer Version vor dieser kennt den Replay-Modus nicht; der Befehl bricht dann ab, statt die Live-Lane zu treiben.

### Fehlerbehebung

- **Ollama meldet `using already-running ollama on 11434`** — nach der ersten Prüfung hat ein anderer Server geantwortet. Bastra nutzt ihn, ohne einen zweiten Server zu starten; ein brew- oder systemd-Start wird nur nach einem erfolgreichen Startbefehl gemeldet.
- **Daemon nicht erreichbar / `ECONNREFUSED`** — der MCP-Forwarder startet den Daemon normalerweise beim ersten Tool-Aufruf selbst. Prüfen mit `curl -sS http://127.0.0.1:6723/health`; `bastra status` zeigt dasselbe in lesbar. Falls der Forwarder abgeschaltet wurde (`BASTRA_FORWARDER_SPAWN=0`), die Variable entfernen und den AI-Client neu starten.
- **MCP ist in Claude Code, Claude Desktop oder Codex/ChatGPT Desktop nicht registriert** — `bastra doctor` zeigt, welche Config fehlt oder kaputt ist, danach `bastra install <surface>` erneut ausführen. Die Config-Pfade stehen in beiden Ausgaben.
- **Eine Funktion scheint nichts zu tun** (Memories kommen auf Englisch, keine Speichervorschläge, Recall schaut nie zuerst in den Vault) — `bastra doctor` endet mit dem Abschnitt **features**: eine Zeile pro Funktion, an oder aus, und für jede ausgeschaltete der Befehl zum Einschalten (`bastra config set language.primary <code>`, `bastra config set reflex.enabled true`, `bastra config set promptImpact.enabled true`, `bastra onboard`, `bastra embeddings on`, `bastra install <surface>` …). Auch Claude Codes eigenes `"disableAllHooks": true` taucht dort auf. Ebenso zwei Env-Schlüssel im MCP-Eintrag eines Clients, die einschränken, was das Modell tun kann: `BASTRA_TOOL_SURFACE=search` (nur Recall, der Agent kann nie speichern) und `BASTRA_MCP_SESSION_CONTEXT=0` (kein Sitzungskontext beim ersten Tool-Aufruf), jeweils mit dem Eintrag, der zu ändern ist. Funktionen, die bewusst standardmäßig aus sind — Code-Awareness, der experimentelle Change-Impact-Block, Produktdoku, die Weboberfläche außerhalb von macOS, das archivierende `rm` für Claude Code — stehen unter einer eigenen Überschrift als gewollt, nicht als Problem. Nichts davon ändert den Exit-Code von doctor, und `--fix` schaltet nie eine Funktion ein.
- **`the settings file exists but cannot be read`** — `~/.bastra/cli-settings.json` ist da, aber dein User darf sie nicht lesen (oder sie ist ein Verzeichnis). bastra hält an, statt eine frische Datei darüberzuschreiben, weil dabei jede Einstellung darin verloren ginge. Rechte korrigieren (`chmod 600 ~/.bastra/cli-settings.json`) und den Befehl erneut ausführen. Das gilt für jeden Befehl, der eine Einstellung speichert.
- **`could not get the lock on the settings file`** — eine Modell-Antwort oder ein Wechsel hat `~/.bastra/cli-settings.json.lock` von einem anderen bastra-Prozess gehalten vorgefunden, oder von einem abgebrochenen zurückgelassen. Es wurde nichts geschrieben. Ein paar Sekunden warten und den Befehl wiederholen; eine Sperre, die niemand mehr hält, wird nach etwa zehn Sekunden übernommen.
- **`could not get the lock on a private bastra store`** — die Aufgaben-Ablage oder die Assistenten-Adressen sind von einem anderen bastra-Prozess gesperrt oder von einem abgebrochenen. Es wurde nichts geschrieben. Diese Sperre wird nie nach Alter übernommen: Eine Sperre, deren Prozess beendet ist oder die von vor dem letzten Neustart des Rechners stammt, wird automatisch übernommen; eine, deren Prozess noch läuft, nicht. Bleibt sie hängen, den Daemon und alle bastra-Befehle beenden, dann `bastra tasks recover --lock` ausführen (stellt dabei auch das Aufgaben-Backup wieder her). Lehnt das einen lebenden Besitzer ab, gehört die Prozessnummer in `~/.bastra/proactive-tasks.json.lock` zu einem laufenden Programm: beenden, wenn es ein liegengebliebener bastra-Prozess ist, oder den Rechner neu starten. Sperren aus Version 1.2.0 oder älter tragen keine Neustart-Kennung; bei beendeten bastra-Prozessen diese Sperrdatei umbenennen.
- **`ESTATEELSEWHERE` / `App state for … was moved into a database`** — dieser Prozess nutzt eine andere Datenbank als die, in die der Zustand übernommen wurde, meist weil `BASTRA_DB_PATH` an einer Stelle gesetzt ist (deine Shell) und an einer anderen nicht (der Daemon-Dienst), oder weil eine `recall.db` aus einem Backup von vor der Übernahme zurückgeholt wurde. Es wurde nichts gelesen oder geschrieben. Überall dasselbe `BASTRA_DB_PATH` setzen oder keins. Um das Original absichtlich in die aktive Datenbank zu übernehmen, alle bastra-Prozesse beenden und die genannte `.pre-db`-Datei auf ihren ursprünglichen Namen zurückbenennen.
- **Die Web-Oberfläche bleibt gesperrt: „Recall kann seine App-Datenbank nicht öffnen“** — Anmeldung und Sitzungen liegen in der App-Datenbank (`~/.bastra/recall.db` oder die Datei aus `BASTRA_DB_PATH`). Solange sie sich nicht öffnen lässt, ist die Web-Oberfläche absichtlich gesperrt, auch ohne Konto. `bastra account status` nennt die Datei, die versucht wurde. Ursachen und Abhilfe:
  - *Rechte:* Datei und Ordner müssen deinem User gehören: `chmod 700 ~/.bastra`, `chmod 600 ~/.bastra/recall.db`.
  - *Falscher Pfad:* `BASTRA_DB_PATH` zeigt auf einen Ordner, ein fehlendes Laufwerk oder einen Cloud-Ordner. Korrigieren oder entfernen, in deiner Shell und im Daemon-Dienst gleichermaßen, danach den Daemon neu starten.
  - *Datenträger voll:* Platz schaffen; die Datenbank muss schon beim Öffnen schreiben.
  - *Datei beschädigt oder von einer neueren bastra-Version:* zuerst bastra aktualisieren. Hilft das nicht, einen Stand aus `recall.db.backups` zurückholen, wie unter [Recovery and downgrade](app-database.md#recovery-and-downgrade) (englisch) beschrieben; die alte Datei aufheben.
  - *Datei fehlt:* keine Sperre. Bastra legt eine leere Datenbank an; das Konto und die darin gespeicherten Einstellungen fehlen dann, bis du ein Backup zurückholst.

  Ist die Ursache behoben, öffnet „Erneut versuchen“ auf der Seite die Datenbank neu.
- **Vault-Pfad fehlt oder ist nicht beschreibbar** — beim Installieren `--vault <pfad>` übergeben oder `BASTRA_VAULT_PATH` setzen. Der Ordner muss existieren und dein User dort `.md`-Dateien anlegen dürfen; zum Testen einen Wegwerf-Vault nehmen.
- **Client-Daemon läuft trotz Autostart** — auf macOS wartet der Forwarder zuerst bis zu 10 Sekunden auf den eingerichteten verwalteten Dienst und startet bei Bedarf selbst. `bastra doctor` nennt den Client als Besitzer. Ein Dienst ohne Terminal wartet dessen Leerlauf-Ende ab, ohne deine Sitzung zu unterbrechen. Die Linux-Einrichtung folgt separat (#566); `BASTRA_FORWARDER_SPAWN=0` verhindert weiterhin Client-Starts.
- **Port `6723` ist belegt** — Besitzer finden mit `lsof -i :6723 -P -n`. Entweder den alten Prozess stoppen oder den Daemon per `BASTRA_HTTP_PORT=<port>` umziehen und Forwarder/Hooks über `BASTRA_DAEMON_URL` / `BASTRA_HTTP_URL` auf denselben Endpoint zeigen lassen.
- **Recall liefert nichts oder Treffer aus dem falschen Vault** — den registrierten Vault mit `bastra doctor` prüfen. Memory-Dateien brauchen gültiges YAML-Frontmatter; ungültige werden übersprungen. Die zweite häufige Ursache sind schwache oder fehlende `recall_when`-Werte — dieses Feld hat das größte Suchgewicht.
- **Semantischer Recall steht auf `degraded`** — der Daemon ist mit Embeddings gestartet, aber der Provider antwortet nicht mehr (Ollama läuft nicht, Modell gelöscht). `/health` meldet `semantic_recall: "degraded"` samt Fehler; Recall läuft auf BM25 weiter. Beheben mit `ollama serve` bzw. `bastra embeddings on`.
- **Statusline-Kosten haben sich geändert** — Cache-Schreibtokens mit 1h-Laufzeit werden jetzt zum 1h-Preis berechnet. Fehlt dieser Wert für ein Modell in der externen Preistabelle, schätzt die Anzeige den Anteil zum 5m-Preis, statt `NaN` auszugeben.
- **Heute in der Statusline** — Einträge von gestern werden nach Mitternacht nicht als heutige Nutzung wiederverwendet. Auch ein gültiges leeres Tagesergebnis bleibt im Cache, damit die Anzeige vor der ersten Aktivität nicht bei jedem Refresh die Transkripte neu liest.
- **Mehrsprachige Ausrichtung der Statusline** — nichtabstandnehmende kombinierende Zeichen verbrauchen unabhängig von der Schrift keine Terminalspalte; abstandnehmende Zeichen behalten ihre Breite. Beschriftungen mit hebräischen, arabischen, thailändischen oder tamilischen Zeichen bleiben dadurch ausgerichtet.
- **Wo die Logs liegen** — `bastra logs` zeigt sie lesbar an (`-f` zum Mitlaufen, `--since 1h`, `--source hook|daemon`): eine Zeile pro Event statt rohem JSONL. Die Dateien selbst liegen außerhalb des Vaults unter `~/.bastra/logs/events-YYYY-MM-DD.jsonl` (überschreibbar mit `BASTRA_LOG_PATH`). Event-Logs älter als **90 Tage** löscht der Daemon selbst (`BASTRA_LOG_RETENTION_DAYS`), die Replay-Logs `replay-YYYY-MM-DD.jsonl` im selben Fenster; die Untergrenze sind 30 Tage, weil der Curator dieses Fenster für Reflex-Promotions auswertet — ein kleinerer Wert würde den Recall still verschlechtern.
- **Konventionsbelege pro Session** — `bastra logs --conventions [--since 7d]` liest lokale Logs offline: gezeigte/geladene Memory-IDs, Gate-Denials/Timeouts, gespeicherte Wortlauttreffer beim Harvest und Validator-Receipts. `followed: receipt|deny-cleared` bezeichnet nur mechanische Belege. Unbekannte Zuordnung, der historische Vault-Stand und nicht geloggte erste sichtbare/Reparatur-Ergebnisse bleiben `unknown`. Fehlerhafte, blockierte und ungeprüfte Versuche zählen weiter; daraus wird keine Befolgungsquote.
- **Context-ROI lesen** — `bastra logs --stats` zeigt Hint-Tokens pro verwendetem Load für Pre-Tool-, Session- und Bash-Pre-Hooks. Die Zeile nennt, wie viele Loads eine zuordenbare Quelle hatten; ältere oder nicht passende Loads werden als nicht zuordenbar ausgewiesen statt in die Quote geraten.
- **Dimensions-Etiketten lesen** — die Statistik trennt Zeilen vor der Dimensions-Erfassung (`pre-#263`), aktuelle Load-/Read-Tool-Calls ohne Stempel (`tool call — not stamped`) und Recall-IDs ohne passende `hook_recall`-Zeile (`unmatched`). Ein solcher Treffer kann auch ein Reflex-Hinweis sein und beweist keinen Schnitt am Zeitfenster.
- **Die Spalte `candidates` lesen** — die Use-Rate-Tabellen in `packages/daemon/scripts/stats.ts` und im Telemetrie-Tab („Recall quality": Trefferbänder und Hinweisquellen; `candidates` im `/ui/telemetry`-Report) zählen `candidates`: die Top-k der Engine je Hook-Recall, bevor der Hook Score-Untergrenze, Scope-Filter und Dedup pro Session anwendet. Das ist nicht die Zahl der Hinweise, die ein Client gesehen hat — diese Zahl steht nicht in diesen Tabellen; der Usage-Sidecar führt sie je Memory über die gesamte Laufzeit. `loaded / candidates` ist deshalb eine Untergrenze.
- **Abgeleiteten Zustand zurücksetzen, ohne Memories zu verlieren** — Daemon stoppen, dann ausschließlich abgeleitete Dateien in `<vault>/.bastra/` löschen: `embeddings.json` und `embed-cache.json` (mit `BASTRA_VECTOR_DB=1`: `vectors.db*`; bei einem Vault im Sync-Ordner die Dateien in `~/.bastra/vectors/`, unter Windows `%LOCALAPPDATA%\Bastra\vectors\`) bauen sich beim nächsten Start neu auf. `*.pre-db` sind die beiden JSON-Dateien aus der Zeit vor dem Umzug nach `vectors.db`, aufgehoben für den Rückweg. Niemals die `.md`-Dateien, `audit-log.ndjson` oder `trash/` löschen, außer du willst bewusst Nutzerdaten entfernen.
