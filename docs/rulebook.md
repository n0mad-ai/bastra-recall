# Rulebook / Regelbuch

Tracking: [#1336](https://github.com/n0mad-ai/bastra-recall/issues/1336), under [#1276](https://github.com/n0mad-ai/bastra-recall/issues/1276).

## Contract and implementation status

- A: `rulebook: always` delivers complete bodies within an explicit 8,000-character budget. Overflow names missing rules.
- B: `rulebook: on-demand` delivers a complete description index; overflow uses cursor pagination with catalog hash, total count and end marker. The model loads applicable bodies. Keywords and embeddings never decide membership.
- C: check evidence before mutations, and at Stop, on verified hook hosts, only when the rules changed since the last confirmed check of the session (#1591, owner decision B) (see [Round check](#round-check-and-bounded-actionstop-control)). Reads remain available. At most two denials per round, then allow and report a violation. Observable outages fail open and are counted. No human input is needed to unblock an autonomous run.

A+B delivery, bounded C checking, category-based action rules and the synthetic multilingual Phase 5 replay are implemented. See the dated host-probe evidence for review findings and limits. Semantic compliance can be checked only where an appropriate validator exists. Hookless clients receive one advisory notice. Answer language remains `language.primary`.

User-directed new rules bind immediately. New agent rule proposals remain separate from the binding catalog and hash. By explicit Owner decision (2026-10-31, #1336), agent changes to existing rules apply directly without a proposal or confirmation, including changes that weaken a rule.

## Sequence

0. Track scope, milestone, labels and rationale (complete).
1. Additive schema and projections, runtime defaults without vault migration (implemented and counter-reviewed).
2. Complete A+B delivery and pagination (implemented and counter-reviewed).
3. Bounded gate, evidence and measured host coverage (implemented; see dated host-probe evidence).
4. Category-based action rules after parity (implemented; uncategorized legacy fallbacks remain).
5. Invented multilingual and unattended-run verification (synthetic replay implemented; no general live-model reliability certification).

Each implementation phase starts with failing tests and ends with green targeted checks, a commit on main and counter-review. No deployment in this task.

## Pattern rationale

Small always-on context plus a description index and model-loaded bodies follows [Claude Code memory](https://code.claude.com/docs/en/memory) and [skills](https://code.claude.com/docs/en/skills), [Cursor rules](https://cursor.com/docs/context/rules), [Kiro steering](https://kiro.dev/docs/steering/) and [Hermes memory](https://hermes-agent.nousresearch.com/docs/user-guide/features/memory). [Claude Code hooks](https://code.claude.com/docs/en/hooks) supply an action boundary. Explicit overflow makes delivery limits visible; it does not establish semantic compliance.

## Deutsch

Das Regelbuch wird schrittweise gebaut: vollständige Zustellung oder ehrliche Überlaufhinweise und begrenzte Prüfung vor Änderungen sowie am Stop, aber nur, wenn sich die Regeln seit der letzten bestätigten Prüfung der Sitzung geändert haben (#1591). Lesen bleibt frei, autonome Läufe bleiben ohne menschliche Eingabe arbeitsfähig. Semantische Befolgung ist nur mit passenden Validatoren prüfbar. Noch nicht umgesetzte Phasen sind keine Produktgarantie.

## Schema stage

Optional fields are `rulebook: always|on-demand`, `applies_when` (a nonblank description in any language) and `rulebook_proposed: {rulebook, applies_when}`. A new declaration sent to save_memory requires the description; loading an older note without it falls back to its summary. Ordinary refreshes preserve these fields.

Runtime defaults require `write_origin: user-directed`, without modifying notes. Within that set, active conventions and floors default to always; user-preference, meta-working and reflex default to on-demand. No other legacy membership is inferred. Explicit declarations take priority. Obsolete and superseded notes are excluded. Session/floor membership is supplied by the caller, never guessed from words. Rulebook catalog and kernel project the daemon’s Vault index. Direct recall/load source validation remains a separate path; the catalog does not reread files in a hook. A summary fallback is marked `applies_when_derived: true` in responses; this marker is not persisted. Mixed direct metadata and `rulebook_proposed` edits are rejected.

New user-directed declarations bind as metadata immediately. Autonomous agent declarations without a user-directed attestation remain separate proposals. Edits to existing rules (body, declaration, applies_when, categories, validator limit/unit/channel/removal, sensitivity, supersession and archive) apply directly, also through MCP edit_memory/save_memory/archive_memory. write_origin is agent-supplied provenance/lifecycle metadata. In save_memory the agent can itself set write_origin:user-directed, which immediately binds a new declaration/validator. Bastra trusts the agent’s attestation that the human dictated the rule; this is an intentional trust boundary, not independently authenticated user-origin evidence. It does not attest user approval or permission to send. Correspondence workflow stages are separate agent self-reports, not consent evidence. Existing-rule status requires a valid declaration already present before the write or a user-directed legacy declaration resolved without session activation/floors. A validator alone never establishes that status. Without a user-directed attestation, an agent adding a validator to a non-rule creates a proposal; a later edit cannot promote that proposal into a binding rule.

This intentionally permits an agent to weaken or retire a rule. The Owner accepted that source-edit risk. Direct CLI/UI/Bash edits are equivalent changes, not a bypass of a source-protection guarantee. No confirmation UI is required for edits; explicit new proposals remain unconfirmed.

## Complete delivery and catalog

The A+B delivery stage runs on startup, resume, clear, compact and fork in the shared Claude Code/Codex session lane. It also serves the existing tool-call re-delivery cadence. Membership comes from explicit declarations and the authorized structural defaults above; no search rank, keyword, language or embedding threshold removes a rule.

`list_rules()` is a read-only tool on search, write and full surfaces. It returns IDs, titles, delivery tiers, scope, descriptions, `catalog_hash`, `total`, `next_cursor` and `end`. Over MCP a page is plain text: the page fields, a `---` line, then one block per rule; `verbosity: "full"` returns JSON that adds `revision` and `write_origin_evidence`. `POST /api/v1/list_rules` always returns that JSON. Follow next_cursor until end=true, then use load_memory(id) for relevant bodies. A cursor retains the hook's project scope. If binding content changes between pages, the next result restarts at offset zero with restarted=true and a fresh hash. Proposal fields do not confer membership and are excluded from the binding hash. There is no 40-entry or top-k catalog cap; completeness is tested with 1, 18, 100 and 500 rules.

Always texts are whole, never clipped. The fixed A budget is 8,000 characters including entry headers (approximately 2,000 tokens for Latin text; tokenization varies by language). The B index uses at most 8,000 characters and shares the complete kernel's 9,400-character ceiling; any remainder is explicitly reachable through list_rules(cursor). The full session additionalContext stays below 10,000 characters, including other session sections. When those other sections would push it over the limit, they are deferred as whole sections with a notice; the complete kernel is preserved. These limits describe supported delivery, not a semantic-compliance guarantee.

An always text that is too large or whose current source cannot be read is named as overflow, with the remaining IDs available in the paged catalog. Doctor lists all affected IDs and suggests shortening or changing the tier to on-demand. The hook never claims that every always body was restored when one did not fit.

Both doctor and the context header report the total of possible legacy rules without user confirmation, across servable vault scopes. These candidates remain unbound; no file is rewritten and no confirmation is requested by the hook. A later user-facing review/confirmation command is not implemented in this stage.

The action/Stop check evidence and bounded enforcement contract (C) is implemented with the host limits below. Clients without hooks can read the catalog, but receive advisory guidance rather than guaranteed lifecycle injection or action enforcement.

A rule past its own `valid_until` is neither hidden nor in force (#1468, owner decision 24.11.2026). The kernel leaves it out of the Always texts and the index and names it in a short block of its own ("Expired – please decide with the user", in the user's `language.primary`), with its end date. The block returns at every session start until the user changes or removes the end date or archives the rule. `list_rules` marks such a rule with `expired_on`.

A deleted or archived rule leaves the per-turn **Conventions in force**
block after the complete, reachable index of the vault bound to that rule
confirms its absence. An incomplete scan, a move in progress or a different
vault does not clear the active rule (#1696).

## Deutsch: Zustellung

Always-Regeln kommen bei Start, Resume und Kontextwechsel vollständig an, soweit sie ins feste Budget passen. Zu große oder nicht lesbare Regeltexte werden ausdrücklich gemeldet; Doctor nennt alle betroffenen IDs. Der vollständige Katalog bleibt ohne Suchfilter über list_rules(cursor) erreichbar. Über MCP ist eine Seite reiner Text: die Seitenfelder, eine Zeile `---`, dann ein Block je Regel; `verbosity: "full"` liefert JSON und ergänzt `revision` und `write_origin_evidence`. `POST /api/v1/list_rules` liefert immer dieses JSON. Die letzte Seite trägt end=true, Gesamtzahl und Hash. Ändert sich der Katalog, beginnt die nächste Antwort mit neuem Hash von vorn.

Der Hook bleibt unter der Host-Grenze. Vollständige Regeltexte werden nie abgeschnitten. Die Zahl möglicher Legacy-Regeln ohne Bestätigung steht sichtbar in Doctor und Kopfzeile; sie werden nicht automatisch übernommen. Eine spätere Sammelbestätigung in UI/CLI ist noch nicht enthalten. Die begrenzte Aktionsprüfung und Stop-Kontrolle sind mit den unten genannten Host-Grenzen umgesetzt.


Eine Regel nach ihrem eigenen `valid_until` wird weder still ausgeblendet noch gilt sie weiter (#1468). Der Regelkern nennt sie in einem kurzen eigenen Block „Abgelaufen – bitte mit dem Nutzer entscheiden“ mit Enddatum, bei jedem Sitzungsstart, bis der Nutzer das Enddatum ändert oder entfernt oder die Regel archiviert.

Eine gelöschte oder archivierte Regel fällt aus dem Block der geltenden
Konventionen, sobald der vollständige und erreichbare Index des Vaults, zu dem
die Regel gehört, ihr Fehlen bestätigt. Ein unvollständiger Scan, eine laufende
Verschiebung oder ein anderer Vault lassen die Regel aktiv (#1696).

## Round check and bounded action/Stop control

`rulebook_check({applicable: ["rule-id"]})` records the agent's honest self-report for the current session, context generation and prompt round. `applicable: []` alone is not a decision for correspondence IDs; each such ID must be loaded/declared applicable or explicitly not_applicable with its reason in the current round. It is available on every MCP surface, including search. This is not a complete-catalog protocol or an action-bound proof. Bastra does not classify prompt meaning or validate the applicability judgment. A successful full `load_memory` of a binding rule in this round also supplies evidence for a known caller session; a missing actor ID defaults to main; an explicit lean dismissal, an old load, a stale cached body, a different session or a hint does not. A check without a transport session may supply the exact hook `session_id`; a known transport session takes precedence. A subagent must supply its own `agent_id` to keep its receipt separate. A Claude Code subagent omitting that ID cannot be distinguished from main; these self-reports are not authenticated worker isolation. Codex hook events without agent_id use the main actor of their own session; separate Codex threads have separate sessions. Unmarked, unattributed hook calls cannot inherit a main-thread receipt and retain the bounded fail-open fallback. Explicit worker loads are not main-thread receipts.

The catch-all PreToolUse lane applies C when the scoped rulebook is nonempty. C does not deny known read tools, Bastra's read/check tools or simple syntactically read-only shell commands. Until Phase 4, existing legacy must-load/reflex rules can still interrupt readers under their original finite claim rules. Recall's own MCP tools (every tool of the bastra-recall server, in plugin and canonical spellings) are never held by this gate, so saving always works (#1591, owner decision B); a pending must-load waits for the next other tool. Unknown MCP schemas, dynamic shell commands and opaque programs cannot be certified read-only; they are treated as potentially mutating, without guessing which rule applies. The effect classifier is a technical allowlist, not a language/intent classifier. It cannot prove the effects of arbitrary executables or shell startup configuration. Existing pending-must-load and action-reflex lanes remain active until Phase 4, including after a successful rulebook check. They remain independent of C's two-attempt round allowance: pending hints interrupt once per booked claim, reflex rules once per rule/session. Exhausting C cannot spend or suppress those claims. A timed-out undelivered denial leaves the legacy claim available. Known reads bypass C catalog work except when periodic context delivery is due. Both old and new reasons are collected in the same call, consuming one C attempt when C also denies.

Before the first potentially mutating action, missing evidence causes at most **two C denials per actor/round**. The prompt fixes the round's project from the working directory; gate, Stop and `rulebook_check` all answer that project's catalog, so a `cd` mid-round takes effect with the next prompt (#1805). A declared ID of a current rule scoped to another project counts as applicable and is named in `other_project_ids`. After that, actions pass and each unchecked observation is audited. A receipt holds while the catalog it answered is unchanged (#1591, owner decision B): the catalog fingerprint covers every rule's ID, source revision and expiry. A new, edited, removed or newly expired rule ends the receipt at once, at the next prompt or the next action/Stop boundary of the same round. A new prompt resets denial counts; compact/clear/fork creates a fresh context generation and ends every receipt. A full load that finishes while a check runs does not void that check, as long as it read the revision the check's catalog holds; a newer declaration, a new action obligation or a changed revision still does (#1753). A load during which another rule changed still answers its own must-load, activation and action obligation, but never counts as a check of the changed catalog (#1754). A catalog outage at the prompt is no rule change. Correspondence declarations and action-bound rules keep their per-round and per-action duties. No question, approval or endless retry is introduced. Bastra failure is fail-open. The hook client and daemon spool observable failures locally; the next prompt reports the pending unchecked observations. Counters describe observations and can overlap when a timeout is seen by both client and daemon. Storage failure itself is observable only as far as local storage remains usable.

For every nonempty rulebook, including always-only catalogs, whose last confirmed check no longer holds, the prompt hook adds a short factual reminder before the answer, including a ready-to-use `rulebook_check` example with its exact `session_id` (and `agent_id` when supplied). Claude Code and version-verified Codex Stop lanes check evidence even for a response with no tools, without interpreting the pasted message. Missing evidence requests continuation **once per actor/round**: Claude Code receives `hookSpecificOutput.additionalContext` (non-error feedback); version-verified Codex retains `decision: block`. Both carry the same request to check the applicable rulebook. Only rounds with actual correspondence evidence additionally require explicit decisions for remaining correspondence IDs; unrelated rounds do not invent that work. Structural correspondence includes every validator and explicit correspondence category, without migration or language cues. Further Stops log a violation and continue. The existing independent artifact-validation repair remains in place. Stop continuation does not guarantee that the initial answer was hidden before display. Codex CLI 0.162.1 and 0.166.0 Stop block/continuation and continue:false precedence are runtime-verified by the local scripted-provider probe. Stop checking is enabled only for those exact Codex versions and requires the Stop hook to be installed; Desktop, IDE and other versions remain uncertified. Deferred harvest and save evaluation run exactly once on the continuation. [Runtime observations](rulebook-host-probes.md) distinguish observed boundaries from verified denial; the [host matrix](../packages/daemon/src/host-capabilities.ts) retains per-tool limits.

The checked/deny/unchecked audit rows contain IDs and counters, not prompt or artifact text. The first hookless forwarder context includes an explicit advisory notice. Hooks preserve the source-edit policy above; this stage guarantees checking at covered boundaries, not immutable rule content or semantic compliance.

## Deutsch: Prüfung

Der Agent prüft den Index selbst. Jede Korrespondenzregel (Validator oder ausdrückliche Kategorie) braucht pro Runde eine Entscheidung je ID: anwendbar, vollständig geladen oder begründet nicht anwendbar. Ein leeres applicable:[] reicht dafür nicht. Die Korrespondenz-Entscheidung gilt nur für diese Runde. Die allgemeine Prüfung gilt weiter, solange sich die Regeln nicht geändert haben; eine neue, geänderte oder abgelaufene Regel verlangt sofort eine neue Prüfung, compact/clear ebenfalls (#1591). Recalls eigene Werkzeuge werden nie gesperrt. Vor Änderungen wird ohne Beleg höchstens zweimal abgelehnt, danach läuft die Aktion mit Verstoßmeldung weiter. Der Prompt legt das Projekt der Runde aus dem Arbeitsverzeichnis fest; Sperre, Stop und `rulebook_check` antworten alle aus dessen Katalog, ein `cd` mitten in der Runde wirkt also ab dem nächsten Prompt (#1805). Eine erklärte ID einer gültigen Regel aus einem anderen Projekt zählt als anwendbar und steht in `other_project_ids`. C sperrt bekannte Lesewerkzeuge nicht; bis Phase 4 bleiben die bisherigen Legacy-Unterbrechungen mit ihren bisherigen einmaligen Claims unabhängig von der C-Begrenzung erhalten; unbekannte Werkzeug-Schemas und opake Programme gelten vorsorglich als möglicherweise verändernd. Eine vollkommene Seiteneffektanalyse wird nicht behauptet.

Claude Code und die separat belegten Codex CLI 0.162.1 und 0.166.0 halten auch eine reine Textantwort ohne Beleg einmal am Stop an. Der Agent kann die Prüfung selbst erledigen, ohne den Nutzer zu fragen. Codex-Stop ist nur für die exakt geprüfte CLI-Version und einen eingerichteten Stop-Hook belegt. Ungeprüfte MCP-Schreibsperren und fortgesetzte Prozesse bleiben ausdrücklich außerhalb der Garantie. Ausfälle und Durchläufe ohne Beleg werden beim nächsten Prompt sichtbar gemeldet, soweit die lokale Speicherung funktioniert. Antworten und Hinweise richten sich nach `language.primary`; das Regelbuch entscheidet nicht über die Antwortsprache.


## Catalog cache and actor attribution

Catalog metadata, rule bodies and byte revisions come from the daemon's in-memory Vault index, as the rule kernel did before Phase 3. There are no hook-side file reads, scan slots, background rebuilds or stale-while-revalidate windows. Parallel sessions share an index view; Vault.on invalidates that view on add/change/remove. Project, floor and active membership and time-based staleness are projected separately for each caller. The IDs-only projection still contains no text/validator/revision metadata and cannot be rendered as a kernel or catalog page. An empty indexed body is valid: its row and revision remain, without a source-unavailable or overflow warning.

The watcher and the existing periodic reconcile keep this index up to date. If a cloud mount misses an event (#199), the catalog can reflect the previous index state until reconcile/reindex succeeds, including privacy or rule changes. It does not promise independent two-second disk validation or immediate detection of an external edit. See the [index freshness boundary](rulebook-host-probes.md#index-source-and-cloud-mount-freshness-boundary-fix-round-7).

The forwarder uses the Claude Code statusline session and ignores inherited `CODEX_THREAD_ID`, which can belong to a launching foreign host. No Codex MCP load-to-session attribution is certified by this adapter: Codex uses `rulebook_check` with the session from the prompt/hook. No Codex `env_vars` forwarding support is assumed. REST transports may carry `x-bastra-agent-id` (main or an explicit worker ID); missing actors default to main for normal loads and checks. Explicit workers stay separate. A missing statusline alone does not establish missing hook support. Other Codex versions remain uncertified. See [probe details and attribution limits](rulebook-host-probes.md).


The action C stage has its own short deadline (150 ms under the default 500 ms gate budget), so catalog errors or slowness do not suppress legacy gates. Undelivered C action reservations are released after timeouts or later gate-write failures, guarded by actor/context/round; recovery still depends on usable state storage. The forwarder's process walk stops at a nearer Codex host instead of borrowing a launching Claude host's feed. See the [primary-source review of Gate versus MCP subagent identity](rulebook-host-probes.md#claude-subagent-identity-gate-versus-mcp-load): hook agent IDs are available, while automatic per-call worker attribution on the shared MCP load connection is not established.

Deutsch: Endet ein vollständiges Laden, während eine Prüfung läuft, macht es diese Prüfung nicht ungültig, solange es dieselbe Revision gelesen hat wie der geprüfte Katalog. Eine neuere Erklärung, eine neue Aktionspflicht oder eine geänderte Revision weist sie weiterhin ab (#1753). Ändert sich während des Ladens eine andere Regel, erfüllt das Laden trotzdem seine eigene Pflicht und aktiviert die Regel, zählt aber nie als Prüfung des geänderten Katalogs (#1754).

Deutsch: Fehler oder langsame Dateizugriffe bei der neuen Prüfung dürfen die alten Unterbrechungen nicht verhindern. Nicht ausgegebene C-Ablehnungen geben ihr Kontingent wieder frei, soweit die Zustandsablage funktioniert. Bei Unteragenten bleibt die Grenze zwischen Hook und Laden wichtig: Der Hook kennt die Agentenkennung; die gemeinsam genutzte MCP-Verbindung liefert sie nicht nachweislich automatisch je Ladevorgang.


Hook-side catalog/check work retains its 150 ms bound. MCP list_rules/rulebook_check and Doctor have a separate five-second bound. Session restoration allows up to 800 ms for index projection, then up to 300 ms for a labelled index fallback if optional floor work fails. Both fit inside the supplied remaining Session-Lane budget, reserving 50 ms for the response. The default session envelope is 1500 ms (Node/stub clients add 100 ms transport margin). Unknown IDs trigger one direct index refresh before rejection within the same five-second deadline. If that retry fails, rulebook_check returns the original IDs answer instead of throwing.

Periodic context delivery claims its current counter atomically. Parallel follow-up calls continue counting independently; a finished context consumes only its own reservation. Failed delivery restores that reservation. Catalog failures back off for five seconds before retrying, so readers do not pay the lookup cost on every call. HTTP aborts can retry delivery immediately; daemon-loss reservations expire. C rollback remains asynchronous and actor/context/round-bound. These are local transport/state observations, not model-reading proof.

Deutsch: Ein langsames Regelbuch verhindert weder die bisherigen Prompt-Hinweise noch Stop-Reparatur und Harvest. Ausgefallene regelmäßige Regelzustellung bleibt vorgemerkt; nach einem Katalogfehler wartet der nächste Versuch fünf Sekunden. Der Gate-Endpunkt bestätigt Sperren und Kontext getrennt; bei einem beobachteten Abbruch vor Ausgabe bleibt der Versuch verfügbar. Das Zurückrollen wartet nicht im Antwortweg auf die Zustandsablage. Deren Ausfall und ein Abbruch nach bereits beendetem Serverversand bleiben Beobachtungsgrenzen.


Deutsch: Der Regelkatalog und seine Texte stammen aus dem bereits geladenen Vault-Index. Hängende Dateien können deshalb nicht bei jedem Hook den Katalog leeren. Erkennt der Watcher eine Änderung, wird die Indexansicht sofort verworfen. Verpasst er eine Cloud-Änderung, bleibt der bisherige Stand bis zum erfolgreichen Abgleich sichtbar; das gilt auch für Datenschutz-Metadaten. Leere Regeltexte sind gültig und lösen keine falsche Quellenwarnung aus. Die getrennten Fristen und die einmalige parallele Regelzustellung bleiben erhalten.


Hook recall hints (including candidatePool), action-time reflex revisions and prompt task conventions use the same indexed revision/metadata source. They do not open rule files; index updates, including privacy and validator changes, depend on watcher/reindex/reconcile. The direct MCP recall/load handlers retain their separate current-byte validation. A read-only catalog request never increments the shared generation; only Vault events invalidate in-flight hook projections.

## Structural action categories and transitional correspondence

Exhausting the two-denial budget does not suppress a newly required GitHub rule's context (#1396). Outstanding actor/revision-specific IDs can be delivered as non-blocking PreToolUse context, without a new denial or a legacy must-load claim. A confirmed hint is deduplicated only within that actor/context/round; it is not a full load. Failed or disconnected context delivery releases its reservation, and an old receipt cannot confirm a later epoch. Actual current full loads and accepted exact-ID exceptions remain answered.

Rules may declare optional `rule_categories: [github-issues-prs]` or `[correspondence]` (both values are fixed across users; no migration). Categories are metadata, never inferred from titles, `topic_path` or `applies_when`. User-directed categorized rules enter the catalog even with no matching search words. Category changes to existing rules through MCP apply directly, including category removal. Current values are visible in `list_rules` and loads.

The Bash AST identifies GitHub issue/PR mutations, including existing wrapper/API forms. The hook obtains every scoped, nonprivate binding rule of `github-issues-prs` from the in-memory index. **Uncategorized legacy rules keep the previous GitHub query until categorized.** The old GitHub query is deliberately retained as a transition. Correspondence stage classification and its cue lexicon have been removed; unrelated retrieval/capture matching remains outside this workflow. Unsupported Codex hosts retain the concrete advisory `Relevant conventions (host cannot gate)` context.

Ordinary GitHub note advice is delivered as one optional packet per session (#1391), shared across actors and retained across compact/clear. It never creates a rule obligation or load evidence. A pending atomic reservation prevents concurrent repeats; a failed or disconnected HTTP response releases it, and an unfinished expired reservation can retry. Existing rule claims, revision checks and actor/context boundaries are unchanged. Explicitly categorizing reviewed rules makes their action-time delivery independent of search; discovery remains for other uncategorized rules until they have a verified replacement.

Gewöhnliche GitHub-Notizhinweise erscheinen als ein optionales Paket pro Sitzung (#1391), gemeinsam für alle Agenten und auch nach compact/clear weiterhin nur einmal. Daraus entsteht weder eine Regelpflicht noch ein Ladebeleg. Eine atomare Reservierung verhindert parallele Wiederholungen; fehlgeschlagene oder abgebrochene HTTP-Antworten geben sie wieder frei, abgelaufene unvollständige Reservierungen dürfen erneut versucht werden. Bestehende Regelpflichten, Revisionsprüfungen und Agenten-/Kontextgrenzen bleiben unverändert. Ausdrückliche Kategorien machen die Aktionszustellung geprüfter Regeln von der Suche unabhängig; für andere unkategorisierte Regeln bleibt die Suche bis zu einem nachgewiesenen Ersatz erhalten.

An action-required rule is separate from a round self-report. `rulebook_check({applicable:[]})`, or listing its ID as applicable, cannot fulfill it. Only a successful current full `load_memory` of that exact ID, or `not_applicable:[{id,reason}]` for that exact outstanding ID, discharges it. The exception is audited with its bounded reason, counted as a violation and surfaced in the next prompt. Rules and loads are actor-specific; main loads do not satisfy a worker. Where transport attribution is absent, full loads can supply the exact hook `session_id` and worker `agent_id`; known transport values win. This is self-attribution, not authenticated worker identity. Explicit lean dismissal, cached stale bodies and unrelated sessions do not count. A changed rule revision becomes required again. Requirements survive round checks; action denials share C's cap of two per actor/round, then continue with a violation notice. Existing unrelated legacy claims retain their separate contracts. Failed transport delivery releases its denial reservation.

`rulebook_check.task` accepts translate-only, draft-for-review, approved-copy and none from the main agent. The report alone creates, changes or ends the stage; a new user turn, recall hit, quote, draft heading or output shape never does. All four stage transitions are allowed. The stage is an agent self-report and can be wrong. It is neither evidence of user approval nor sending permission; Bastra does not send messages itself. Displayed state explicitly says that the agent reports the stage, including legacy states with old approval metadata. No task/approval wordlists, regular expressions or language tables match user text, including lexicon data. Structural pasted-content/quote/provenance handling remains. Other retrieval/capture classifiers are unchanged and are inventoried separately.

Every current-round full load or applicable declaration enables the corresponding validator independent of activeTask. Every correspondence ID must be explicitly decided in a round with actual correspondence evidence; inherited task bindings do not replace that declaration. A current-round loaded/applied rule remains protected against later dismissal in the same round. Older task bindings/loads may be declared not applicable in a later round, independently of whether a stage persists. Action-required IDs retain their separate exact-ID/full-load or audited-exception contract. Main reports do not change worker attribution; a worker cannot change the main stage. Reports clear legacy text-inferred channel selection, choose no new channel, and otherwise use all applicable validators conservatively. Existing saved states remain readable without a schema migration.

With declared validators or an active task, Stop checks fenced and quoted blocks since the last actual user turn, independently of the reported stage. Real image-only and slash-command turns start a new window; tool results and injected messages do not. Explicit blocks before tools or a short closing message remain checked. Ordinary prose is never a copy candidate unless the agent reports approved-copy; only prose in the last nonempty assistant text is then considered. A short decoy fence cannot hide longer final prose in approved-copy. Long unmarked final prose without approved-copy remains unmeasured: this is the explicit reporting boundary tracked in #1351, not automatic approval recognition. The actual index131 translation plus German proposal retains zero repairs; the RU/JA acceptance cases use the same mechanism without language matching.

A missing validation receipt requires repair for reported approved-copy. An oversized fence or quote triggers repair in every stage; a receipt does not excuse overlength. Receipts bind task/generation, channel, limit and unit, not subsequently delivered bytes (#1325). Stage changes expire incompatible receipts; the budget belongs to the actor/context/round, independently of task/generation. Repeating the same report within a round does not reset it; a new round gets a new budget, ignoring legacy task attempts. Repair messages distinguish overlength from a missing receipt and name the rule IDs. After a repair request only new output is measured, so a corrected block can succeed. Claude retains at most two requests followed by one exhaustion observation; Codex only records oversized-copy violations without same-turn copy repair. Neither legacy delivered flags nor repairProse flags change what is measured. Current indexed validator revisions apply without opening rule files in the hook; source refresh/deadline/actor/round safeguards and exact-version host certification remain unchanged. Compact may lose loaded-only rules while retaining task state; no new retention guarantee is introduced.

An explicit `not_applicable` decision needs the exact correspondence ID or outstanding action-rule ID and at least ten substantive characters, not punctuation alone. All decisions are audited. Normal correspondence non-applicability is not itself a violation; action-required exceptions retain their visible exception/unchecked treatment. One check can enumerate all IDs or use `not_applicable:[{category:"correspondence",reason:"This round does not prepare correspondence."}]` for every unprotected correspondence ID; current-round and concrete action-required rules are excluded from category dismissal. Only an exact `{id,reason}` entry can dismiss a concrete action-required ID. Category responses list skipped protected IDs. Even an ok:false response names a stage accepted before a rejected dismissal. Accepted exception IDs and rejected protected-ID attempts appear in the next prompt, in the configured language. A protected ID does not discard the other valid declarations in that check. Up to 10,000 entries are accepted without the task-active-convention cap when task is omitted.

Task hints are shown only when the catalog contains a validator or correspondence category. All hook metadata remains index-only. Native host coverage is unchanged; supported Stop repair still follows its existing same-turn host/opt-out limits. No new native runtime or live-model semantic certification was added. The existing session capacity of 20 active conventions remains explicit; model tightening exceeding it is rejected without a new check or task transition. See [probe limits](rulebook-host-probes.md).


## Honest guarantee and measured cost

### Stop output evidence inventory (#1390)

Only a real current owner turn ends the previous round. Native tool results,
compact summaries, notifications and injected text do not create a new owner
turn. The question immediately preceding a current choice remains available.

`UserPromptSubmit` uses the same structural owner-prompt check before starting
a rulebook round (#1376). Task notifications, agent mail and harness-only
context preserve the current round, its check and loaded-rule evidence; they
produce no fresh rulebook notice. Actual owner prompts still start a round.
This adapter test does not certify a new native host version.
Opaque Codex `functions.exec` source and aggregate output are never execution
evidence. Successful daemon save/edit executions now produce a bounded receipt
bound before execution to session, actor, context and round. Known transport
identity wins; without it the agent supplies `session_id` and its worker
`agent_id` (main omits the latter), as for rule loads. This is attribution,
not independent authentication. Stop suppresses covered suggestions only when
native event timestamps establish that the write completed after the evidence;
unknown/equal timestamps retain the work. Failed writes, holds, diversions,
other actors and changed contexts/rounds cannot clear it. Native save calls
also require matching successful write results. No JavaScript is evaluated or
parsed as proof; a daemon restart retains the session ledger.

`UserPromptSubmit` prüft vor einer neuen Regelbuchrunde dieselbe strukturelle
Nutzerherkunft (#1376). Task-Benachrichtigungen, Agentennachrichten und reiner
Harness-Kontext erhalten die aktuelle Runde samt Prüfung und Ladebelegen;
sie erzeugen keinen neuen Regelbuchhinweis. Echte Nutzerprompts beginnen
weiterhin eine Runde. Der Adaptertest zertifiziert keine neue Host-Version.
Opaker Codex-Quelltext in `functions.exec` und dessen Sammelausgabe sind keine
Ausführungsbelege. Erfolgreiche Save/Edit-Handler buchen jetzt begrenzte Belege,
vor Ausführung an Sitzung, Akteur, Kontext und Runde gebunden. Bekannte
Transportherkunft gewinnt; andernfalls meldet der Agent wie beim Laden
`session_id` und seine Worker-`agent_id` (Main lässt diese weg). Das ist Zuordnung,
keine unabhängige Authentifizierung. Nur eine durch native Zeitstempel belegte
Speicherung nach dem auslösenden Ereignis unterdrückt den Hinweis; unbekannte
oder gleiche Zeiten lassen die Arbeit offen. Fehler, Holds, Konfliktumleitungen,
fremde Akteure und gewechselte Kontexte/Runden zählen nicht. Native Saves brauchen
ebenfalls ein passendes erfolgreiches Schreibresultat. JavaScript wird niemals
als Beweis ausgewertet; das Sitzungsjournal bleibt beim Daemon-Neustart erhalten.

| Stop path | Evidence and requested work | Bound / no-evidence behavior |
|---|---|---|
| Generic rulebook check (`rulebookBoundary`) | Current nonempty applicable rule catalog plus a missing round check: check the standing rules. | One Stop request per actor/context/round; no invented correspondence IDs. |
| Correspondence declarations | Main's explicitly reported correspondence stage, explicit copy under a current applied validator, or a known native external message/draft/body operation. | Same one-request budget. A native catch-all PreToolUse operation can supply the evidence even when the transcript contains opaque custom-exec source. Its boolean belongs only to the current actor/context/round and is reset on round/context changes. |
| Copy overlength / missing receipt (`checkStopRepair`) | An actually measured current fence/quote, or the main's reported approved-copy stage without the required receipt. | Existing two requests plus exhaustion observation. Workers do not inherit the main task. Codex observes overlength without same-turn repair. |
| Current correction save/reminder | The current emphatic owner request structurally repeats earlier work and a real failed tool attempt intervenes. | Ordinary repetition, lexical frustration cues and old corrections alone request nothing. Save/edit after the event suppresses the reminder. |
| Option decision save | The current owner answer selects an actually offered option; only the answer is current, so the preceding question may lie before its boundary. | Old answered choices do not fire again. No decision-word matching. |
| Question-tool decision save | A current native AskUserQuestion call and its answer structure. | Earlier-round answers and a tool-name mention in prose do not fire. |
| Feature/topology save | Current native shell call containing one unambiguous direct, synchronous git commit command, matched by call ID to git's successful result; existing source-file/cwd checks also apply. | Compound or conditional sources stay unknown even when their overall shell call succeeds. Mentioned, echoed, unreachable, failed and dry-run commands do not prove completion. A successful different call cannot answer for a failed commit. Simple commits including `git commit -n` remain supported. |
| Product documentation | The same evidenced feature-completion event plus enabled product-doc mode. | No independent trigger from prose or old commits. |
| Pending save relay | The same current evidenced save candidates when the host cannot deliver them in the same turn. | Existing post-save suppression and once-per-session heuristic booking remain. |
| Taxonomy drift relay | Global monitoring returns a cluster whose sampled memory ID matches a successful current native save/edit result or an executed handler receipt for this actor/context/round. | Unrelated global clusters request no work at Stop; global drift monitoring remains available. |
| Codegraph boundary / refresh | Confirmed touched files and proven reads; enabled repository refresh. | Boundary facts are parked/deduplicated for the next prompt; no invented edit or immediate agent task. |
| SessionEnd / telemetry | The actual lifecycle event or observed bounded repair outcome. | Books harvest/observations; no extra agent assignment. |

The exported historical lexical detector APIs remain available for legacy
callers and their tests, but the production Stop evaluator no longer calls
them to infer frustration or architectural decisions. Custom-exec JavaScript
strings, comments and conditionals are never parsed into assumed message or
commit execution. Real separately hooked subtools, declared stages and measured
copy retain the positive paths. Missing native execution evidence stays unknown.

No rule bodies, message bytes or tool arguments are persisted in the native
operation evidence flag. It records that correspondence work exists, not user
approval, permission to send, semantic compliance or a successful send.

The model decides applicability and can lie. Bastra supplies no semantic second checker and no new prompt-language word lists. It prevents silent omission at the normal Stop boundary: when the round has a reported correspondence task stage, explicit copy measured under an applied validator, or a native external message/draft tool call, every structural correspondence ID must have an explicit current-round decision, or the bounded passage is audited/reported as unchecked. A normal status/code round without those events does not inherit a correspondence demand from the mere existence of a catalog validator. Tool identities and structured arguments/results are evidence; user/assistant wording and nested JavaScript source are not execution records. At most one rulebook Stop block and two action denials remain; failures are fail-open. Telemetry and local storage retain their existing availability/opt-out limits.

The five-language/two-host replay covers 50 harmless rounds (question, calculation, acknowledgement, code, pure translation): one explicit check each, zero additional Stop blocks and zero copy repairs. The 40 deliberately unchecked harmless rounds each get the one allowed Stop block. This is scripted HTTP/adapter cost, not a live-model or LLM-token measurement. Codex length checks produce observations, not a certified native same-turn repair. Rules with validators and explicit correspondence metadata enter this structural category without rewriting the vault; this runtime classification does not grant writer authority to promote an ordinary note.

The UserPromptSubmit output shares a 10,000-character budget including the round notice. Optional sections are admitted whole before must-load/delivery bookkeeping. The probe measures both SessionStart and UserPromptSubmit output against this limit.

The dead pasted-context hint and its always-false unclear branch have been removed. Structural provenance handling remains; it does not create or change a stage.

User-directed legacy memories with validators are existing rules for direct edits and saves even without an explicit rulebook field. A validator on an ordinary non-user-directed memory cannot establish binding rule authority.

Vault-care entries describe pending work; they never authorize deletion. Only the current user turn naming the specific notes authorizes their deletion, without a repeated question for each named note.


## Release 1.1.8 follow-ups

A worker report attempting to change the main `task` is rejected independently: valid
rule declarations in the same call are still recorded, while task state remains
unchanged. The response remains `ok:false` and explains the partial rejection.
A fully loaded same revision in the current actor/context satisfies renewed
action-load requirements across rounds; compact/clear/fork invalidates that
load evidence. Neither path grants user approval.

Deutsch: Eine Worker-Meldung zum Ändern der Hauptaufgabe wird getrennt abgewiesen. Gültige
Regelerklärungen desselben Aufrufs bleiben wirksam; die Aufgabe bleibt
unverändert und `ok:false` erläutert die Teilablehnung. Eine im selben
Akteur/Kontext vollständig geladene aktuelle Revision erfüllt erneute
Aktions-Ladepflichten auch über Runden hinweg. Compact/Clear/Fork entwertet
diesen Ladebeleg. Ein fehlender Prüfbeleg löst nur bei `approved-copy` eine
Reparatur aus. Übersetzungs-/Entwurfsprosa zählt nicht als Kopiertext; explizite
Fences und Quotes werden weiter auf Länge geprüft. Nur die gemeldete Stufe approved-copy macht finale Prosa zum Kopierkandidaten. Frühere repairProse- oder Liefermarker schalten keine zusätzliche Prosaprüfung ein. Alle vier Stufen sind Agenten-Selbstauskünfte, keine erkannte Nutzerfreigabe. Lange unmarkierte Endprosa ohne approved-copy bleibt ungeprüft (#1351).

### Context notice cadence (#1371)

Prompt procedure guidance is delivered in full on first use, rule-binding or language changes, and context reset/clear/compact. An unchanged later round keeps a short reminder of that round's check and the correspondence exceptions. Round-specific exceptions, ignored dismissals, copy violations and unchecked boundaries remain visible. The IDs-only index carries an opaque binding hash from indexed source revision and declaration (in-memory fallback for revisionless sources); it does not expose rule bodies or add file reads.

Active conventions keep IDs, revisions, task/generation and validator parameters every round. An unchanged view shortens only the explanatory prose. Revision, validator, stage, receipt, surface/actor or context changes restore the full view. A full block that does not fit is not booked as delivered. The prompt HTTP response confirms these markers at successful finish; aborted/empty responses do not. Late confirmation cannot repopulate a reset context. This transport receipt proves delivery to the HTTP client, not that a native host included or followed it. `context-notice-budget.test.ts` checks returned production prompt text and per-surface limits with invented rules.

Codex central server instructions are already sent by both native MCP transports through `InitializeResult.instructions`. [OpenAI documentation](https://developers.openai.com/plugins/build/mcp-server#create-the-server) describes that central channel for Codex and ChatGPT. Repetition introduced by a host's tool projection is outside these native definitions; central delivery after native host compact/reset is not certified here. Neither the `rulebook_check` description nor tool loading policy is shortened.

### Zustellung wiederholter Kontexthinweise (#1371)

Verfahrenshinweise kommen beim ersten Mal, nach einer Änderung der Regelbindung oder Sprache und nach Reset, Clear oder Compact vollständig. In unveränderten Folgerunden bleibt eine kurze Erinnerung an die aktuelle Prüfpflicht und die Korrespondenzausnahmen. Konkrete Ausnahmen, ignorierte Abmeldungen, Kopiertextverstöße und ungeprüfte Grenzen bleiben sichtbar. Der reine ID-Index trägt einen opaken Bindungshash aus indexierter Quellenrevision und Deklaration; bei Quellen ohne Revision greift ein Fallback im Arbeitsspeicher. Dabei werden weder Regeltexte ausgegeben noch zusätzliche Dateien gelesen.

Aktive Konventionen enthalten weiterhin in jeder Runde IDs, Revisionen, Aufgabe, Generation und Validatorparameter. Nur die Erläuterungsprosa wird bei unverändertem Stand kürzer. Änderungen an Revision, Validator, Aufgabenstufe, Prüfbeleg, Oberfläche, Akteur oder Kontext stellen die Vollfassung wieder her. Eine zu große, ausgelassene Vollfassung zählt nicht als zugestellt. Erst der erfolgreiche Abschluss der HTTP-Promptantwort bestätigt die Marker; abgebrochene oder leere Antworten tun das nicht. Eine verspätete Bestätigung kann einen zurückgesetzten Kontext nicht wieder befüllen. Dieser Transportbeleg beweist die Zustellung zum HTTP-Client, nicht die Übernahme oder Befolgung durch den nativen Host. Der Test `context-notice-budget.test.ts` prüft zurückgegebenen Produktions-Prompttext und Grenzen je Fläche mit erfundenen Regeln.

Beide nativen MCP-Transporte liefern die zentrale Codex-Serveranweisung bereits über `InitializeResult.instructions`. Die oben verlinkte OpenAI-Dokumentation beschreibt diesen Kanal für Codex und ChatGPT. Wiederholungen durch die Werkzeugprojektion eines Hosts liegen außerhalb dieser nativen Definitionen; die zentrale Zustellung nach Compact oder Reset im nativen Host ist hier nicht zertifiziert. Weder die Beschreibung von `rulebook_check` noch das Laden von Werkzeugen wird gekürzt.


## Save-time review of rule text (#1378)

Successful `save_memory` creates/overwrites and `edit_memory` operations return an advisory `rule_text_review` for the resulting rule or pending rule proposal, including append and metadata-only edits. Eligibility comes from the committed frontmatter, rather than the incoming fragment or a later index snapshot. Ordinary notes receive no rule review. The advisory is not persisted and does not change delivery or proposal authority.

`status: not-assessed` explicitly requests the agent's judgement of the complete resulting `title`, `summary`, `body` and `applies_when`. It does not claim a defect was detected. Title and summary should express the lasting rule; the body should integrate rule, why and how to apply. Move temporary release, milestone and progress state into a work-state note or issue when appropriate, and integrate addenda instead of chaining updates. Preserve the owner's decision, allowed incident dates, quoted examples and explicit owner time bounds. Review the complete saved memory after partial edits, not just the edited fragment; load it if needed. A successful write must not be repeated merely to acknowledge the advice.

There is no word list, wording matcher, date/version pattern or semantic classifier in this path. The server cannot determine whether a dated passage is an allowed explanation or an inappropriate temporary constraint. It neither rewrites nor rejects a rule based on text form; the agent decides whether a correction is needed. No existing vault content is migrated or cleaned up.

### Deutsch

Erfolgreiches Anlegen/Überschreiben über `save_memory` und Ändern über `edit_memory` liefert für die resultierende Regel oder den Regelvorschlag den beratenden Hinweis `rule_text_review`, auch nach Anhängen und reinen Metadatenänderungen. Entscheidend sind die tatsächlich geschriebenen Metadaten, nicht das eingehende Fragment oder ein späterer Indexstand. Gewöhnliche Notizen erhalten keinen Regelhinweis. Der Hinweis wird nicht gespeichert und ändert weder Zustellung noch Vorschlagsstatus.

`status: not-assessed` fordert ausdrücklich die Prüfung des vollständigen Ergebnisses durch den Agenten an: `title`, `summary`, `body` und `applies_when`. Er behauptet keinen erkannten Fehler. Titel und Zusammenfassung sollen die dauerhafte Regel nennen; der Body soll Regel, Warum und Anwenden zusammenhängend erklären. Zwischenstände zu Releases, Milestones und Fortschritt gehören gegebenenfalls in Arbeitsstand-Notizen oder Issues; Nachträge werden eingearbeitet. Daniels Entscheidung, erlaubte Vorfalldaten, zitierte Beispiele und ausdrücklich zeitliche Ausnahmen bleiben erhalten. Nach Teiländerungen wird das vollständige gespeicherte Ergebnis geprüft und bei Bedarf geladen. Ein erfolgreicher Schreibaufruf wird nicht allein zur Bestätigung des Hinweises wiederholt.

Dieser Pfad verwendet keine Wortlisten, Wortlauterkennung, Datums-/Versionsmuster oder semantischen Klassifikator. Der Server entscheidet nicht, ob ein datierter Absatz ein erlaubter Anlass oder eine unpassende Zwischenstandsvorgabe ist. Es gibt keine automatische Umformulierung oder Ablehnung nach Textform; der Agent beurteilt einen möglichen Änderungsbedarf. Bestehende Vault-Inhalte werden nicht migriert oder bereinigt.

## Chat decisions on rule proposals (#1387)

On the user's explicit chat instruction, load the complete proposal and its revision, then use `edit_memory` with `expected_revision` and `rulebook_decision: {decision: "accept", write_origin: "user-directed"}`. Use `decision: "reject"` to remove only that proposal; an existing bound rule is preserved. An outdated revision or missing attestation writes nothing. The result's `delivery` states whether a rule is active, only proposed, inactive or a note. This field is the agent's attestation of user direction, not independent human authentication. Agents must never accept their own proposals without the user's instruction. No wording recognition or web confirmation page is involved.

`list_rules({proposals:true})` lists pending proposals in the current project/session scope; keep `proposals:true` on every cursor page, then `load_memory(id)` for complete content. HTTP uses the same bodies at the existing `/api/v1/list_rules`, `/load_memory` and `/edit_memory` endpoints with normal authentication. From the relevant project directory, `bastra rules proposals` displays full proposals and revisions; `bastra rules confirm|reject <id> <revision> user-directed` applies the chat decision. `--dry-run` does not write. Historical `archive:true` proposals require the separate `archive_memory` operation on user instruction; the decision endpoint does not invent an archival field.

### Deutsch

Auf ausdrückliche Nutzeranweisung im Chat lädt der Agent den vollständigen Vorschlag samt Revision. Danach setzt `edit_memory` mit `expected_revision` und `rulebook_decision: {decision: "accept", write_origin: "user-directed"}` die Annahme um. `decision: "reject"` entfernt nur den Vorschlag und erhält eine bereits geltende Regel. Veraltete Revision oder fehlende Herkunftsattestierung schreiben nichts. `delivery` nennt, ob eine Regel gilt, nur vorgeschlagen oder inaktiv ist oder eine Notiz bleibt. Das Herkunftsfeld ist die Attestierung des Agenten, keine unabhängige Nutzerprüfung. Agenten dürfen ihre eigenen Vorschläge nie ohne Nutzerauftrag bestätigen. Keine Wortlauterkennung und keine Web-Bestätigungsseite.

`list_rules({proposals:true})` listet offene Vorschläge im bestehenden Projekt-/Sitzungsbereich; jede Cursorseite behält `proposals:true`, der vollständige Inhalt kommt über `load_memory(id)`. HTTP nutzt dieselben Argumente an den vorhandenen `/api/v1/list_rules`-, `/load_memory`- und `/edit_memory`-Endpunkten mit üblicher Authentifizierung. Im passenden Projektverzeichnis zeigt `bastra rules proposals` vollständige Vorschläge und Revisionen; `bastra rules confirm|reject <id> <revision> user-directed` setzt die Chat-Entscheidung um. `--dry-run` schreibt nicht. Historische `archive:true`-Vorschläge brauchen den getrennten Aufruf `archive_memory` auf Nutzeranweisung; der Entscheidungsweg erfindet kein Archivfeld.

## Synthetic E2E observation (#1090)

The [2026-11-10 controlled bridge](../tools/probes/convention-e2e/README.md) pre-registered ten attempts: five tasks on each of two native CLI hosts, with production lane context and full rule loads supplied by the controller. The [synthetic results](../tools/probes/convention-e2e/result-2026-11-10.json) retain rule revision, task/generation, requested model, host version and actual first/final output bytes. Codex CLI 0.167.0, requested gpt-6.1-sol/medium: five first outputs passed the narrow fixture rubric, two mechanically and three by an independent byte-bound assessment. Claude Code 2.1.321, requested opus/medium: five attempts were blocked without isolated authentication. First and eventual correctness are both 5/10; no repair generation was needed. Blocked attempts stay in the denominator. An unrelated onboarding paragraph is tracked separately in #1411, without retroactively changing the rubric.

This small sample does not measure autonomous rule selection, native hook inclusion, native compaction/fork, model backend identity, population reliability or relative error reduction. Requested model identifiers are retained separately from unknown confirmed versions. The 99.9% target remains unestablished. No policy or delivery content was shortened.

### Deutsch

Die [kontrollierte Brücke vom 10.11.2026](../tools/probes/convention-e2e/README.md) legte zehn Versuche vorab fest: fünf Aufgaben auf jeweils zwei nativen CLI-Hosts; der Controller lieferte produktiven Lane-Kontext und vollständige Regelladungen. Die [synthetischen Ergebnisse](../tools/probes/convention-e2e/result-2026-11-10.json) erhalten Regelrevision, Aufgabe/Generation, angefordertes Modell, Host-Version und tatsächliche erste/finale Ausgabebytes. Codex CLI 0.167.0, angefordert gpt-6.1-sol/medium: fünf erste Ausgaben erfüllten die engen Fixture-Kriterien, zwei mechanisch und drei nach unabhängiger bytegebundener Bewertung. Claude Code 2.1.321, angefordert opus/medium: fünf Versuche blieben ohne isolierte Authentisierung blockiert. Erste und abschließende Korrektheit sind jeweils 5/10; eine Reparaturgeneration war nicht nötig. Blockierte Versuche bleiben im Nenner. Ein sachfremder Onboardingabsatz steht getrennt in #1411, ohne rückwirkende Änderung der Bewertungskriterien.

Diese kleine Stichprobe misst weder autonome Regelauswahl noch native Hook-Übernahme, natives Compact/Fork, Modell-Backend-Identität, allgemeine Zuverlässigkeit oder relative Fehlerreduktion. Angeforderte Modellkennungen bleiben von unbekannten bestätigten Versionen getrennt. Das 99,9%-Ziel ist nicht nachgewiesen. Weder Vorgaben noch Zustelltexte wurden gekürzt.
