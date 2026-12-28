# Memory Schema / Memory-Schema

[English](#english) · [Deutsch](#deutsch)

<a id="english"></a>

## English

This schema defines one stored memory or document sidecar. Files are plain markdown with YAML frontmatter so they remain editable in Obsidian and by hand.

The schema supports:

1. autonomous saves when a durable lesson, preference, workflow, decision, or project fact is learned;
2. pre-action recall through `recall_when`;
3. cross-project reuse through scope, tags, topics, wikilinks, and `related_via`;
4. document and bookmark retrieval through the same vault/search layer;
5. local privacy controls through `sensitivity`.

### Storage Layout

The configured vault root comes from `BASTRA_VAULT_PATH` (legacy `NEXUS_VAULT_PATH` is accepted).

The vault scanner walks recursively and loads any `.md` file whose frontmatter has a recognized `type`. Ordinary Obsidian notes can live next to memories and are ignored.

Current write routing:

| Kind | Folder |
|---|---|
| user preferences | `memories/user/` |
| all-project memories | `memories/all-projects/` |
| project-scoped memories | `memories/projects/<scope>/` |
| bookmarks | `bookmarks/` |
| document sidecars | `dokumentationen/<scope>/` |

Legacy flat vaults still load because scanning is recursive and does not require files to be under those folders.

The active text index is in-memory MiniSearch/BM25. Optional embeddings are stored at `<vault>/.bastra/embeddings.json`, or with `BASTRA_VECTOR_DB=1` in `vectors.db` beside it (in the local data directory for a vault in a sync folder). Audit logs and trash are stored under `<vault>/.bastra/`.

### Rulebook metadata (additive)

Optional `rulebook: always|on-demand` selects the delivery tier. `applies_when` is a nonblank description in the user's language; new declarations require it, while older loaded notes can use their summary (response marker `applies_when_derived: true`). `rulebook_proposed: {rulebook, applies_when}` stores unconfirmed metadata separately. Existing files need no migration. See [rulebook scope and implementation status](rulebook.md#schema-stage); delivery and bounded gate/Stop checks are implemented with the documented host and evidence limits.

### Minimal Frontmatter

All normal memories and document sidecars share these required fields:

```yaml
---
id: css-input-focus-ring-stacking
title: "Don't stack focus styles on inputs"
type: lesson
summary: "Stacking ring + outline + custom :focus on nested inputs causes double focus rings. Use a single :focus-visible style."
topic_path: [css, input, focus]
tags: [css, input, focus-ring, ui-bug]
scope: all-projects
recall_when:
  - creating new input component
  - writing input or form css
  - focus or accessibility styling
related: [css-effects-stacking-antipattern]
related_via: []
sensitivity: team
source: "carnexus, recurring lesson"
confidence: 0.95
created: 2026-04-15
updated: 2026-05-01
---
```

The markdown body follows the frontmatter. For lessons, lead with the rule, then explain why it matters and how to apply it.

### Core Fields

| Field | Required | Meaning |
|---|---:|---|
| `id` | yes | Stable slug. Usually filename without `.md`. |
| `title` | yes | Human-readable title shown in recall hits. |
| `type` | yes | Memory/document kind. See type table below. |
| `summary` | yes | One dense sentence, max 400 characters. |
| `topic_path` | yes | Hierarchical topic path, e.g. `[bastra-recall, search, ranking]`. |
| `tags` | yes | Flat retrieval tags. At least one. |
| `scope` | yes | Applicability boundary, e.g. `all-projects`, `user-preference`, or a project name. |
| `recall_when` | yes | Concrete future contexts where this memory should surface. |
| `recall_when_expanded` | no | Machine-generated doc2query paraphrases of the triggers (#117), indexed at a lower weight. Written by the `TriggerExpander`; absent until expanded. |
| `recall_when_expanded_src` | no | Short hash of the source fields the paraphrases were derived from; the expander regenerates only when it changes. |
| `related` | no | Manual related memory ids. Body wikilinks are mirrored here by the save path. |
| `related_via` | no | Automatic related edges from embedding similarity. Defaults to `[]`. |
| `sensitivity` | no | `private`, `team`, or `public`. Defaults to `team`. |
| `source` | no | Provenance or reason this memory exists. |
| `confidence` | no | Number from `0` to `1`. Defaults to `1.0`. |
| `created` | yes | ISO date. Auto-set by save paths. |
| `updated` | yes | ISO date. Auto-set by save/update paths. |

### Types

Recognized `type` values:

| Type | Meaning |
|---|---|
| `lesson` | Anti-pattern or correction learned from failure |
| `preference` | Stable project-scoped or working preference |
| `project-fact` | Stable fact about a project or feature area |
| `meta-working` | Durable fact about how the assistant should work |
| `decision` | Committed design/product/architecture decision |
| `workflow` | Repeatable process or checklist |
| `reference` | Pointer to an external or internal resource |
| `user-preference` | Cross-project user preference |
| `bookmark` | Saved URL with bookmark metadata |
| `doc` | Document sidecar for file/document retrieval |

### Recall Fields

`recall_when` is the most important retrieval field. It is boosted above title, tags, topic path, summary, and body in the MiniSearch index. If embeddings are enabled, the same authored text also contributes to semantic recall because it is included in the embedding text.

`recall_when_expanded` (doc2query, #117) holds LLM-generated paraphrases of the triggers in *different* words, so a reworded query weeks later still fires on the lexical layer without any query-time model cost. A local Ollama model generates them offline at write time (and backfills existing memories); only paraphrases that retrieve their own memory in a self-test are kept. They are indexed below the hand-written `recall_when` (weight 2 vs 5). The feature is on by default when Ollama is the embedding provider; set `BASTRA_TRIGGER_EXPAND=0` to disable it.

Good values describe future actions:

```yaml
recall_when:
  - creating new input component
  - writing input or form css
  - focus or accessibility styling
```

Weak values are generic:

```yaml
recall_when:
  - css
  - frontend
```

The current matching stack is BM25 with prefix/fuzzy search, optionally fused with vector search through Reciprocal Rank Fusion. It is not SQLite/FTS5.

**Keep phrases short — the reflex lane matches token-AND.** For ordinary recall the phrases are scored, so a long one still contributes. For the reflex lane (`recall_mode: reflex`, see below) they are *matched*: `phraseMatchesContext` (`packages/daemon/src/reflex.ts:71`) requires **every** content token of the phrase — everything ≥ 3 characters that is not a stopword — to be present in the prompt. Exact tokens or supported word forms satisfy this token-AND: closed suffix families for German, English, Finnish, Turkish, Russian, Japanese and Korean, plus fixed Arabic/Hebrew article or clitic prefixes and Swahili ki-/vi-. No arbitrary prefix or fuzzy scoring. This heuristic can match unrelated words sharing a stem and allowed endings (for example German `nicht`/`nichts` or `Fehler`/`fehlen`); unknown forms need explicit trigger expansion. German ge-participles are currently unsupported. Daniel authorized word-form matching on 2026-10-14, superseding the exact-token-only decision of 2026-09-21 in #565. A sentence-length `recall_when` entry is therefore a dead reflex trigger: the prompt would have to contain all of its words. Three to six content words is the working range.

The stopword list that softens this (`PHRASE_STOPWORDS`, per-language data in `packages/core/src/stopwords.ts`) covers **German and English only**; a language is one entry there (#707). In another language the function words are not recognised as function words, which cuts both ways: a phrase of common words has no stopwords removed, so it becomes a scatter trigger that fires whenever those everyday words happen to co-occur. Authoring reflex triggers in a third language means leaning on distinctive terms — names, identifiers, domain nouns — rather than on phrasing.

A phrase can list alternatives: `or`, `oder` and `или` (per-language data, `ALTERNATIVE_WORDS` in `packages/core/src/stopwords.ts`) or a free-standing `/` or `|` in any script split it, and each alternative matches on its own (#707). `draft message / reply` fires on "draft a message".

### Relationships

`related` is a manual list of memory ids. The save path also extracts `[[memory-id]]` wikilinks from the body and mirrors them into `related`, excluding links in the auto-related section.

`related_via` is maintained by the optional `RelatedEnricher`:

```yaml
related_via:
  - id: css-effects-stacking-antipattern
    reason: "cosine 0.812"
    score: 0.812
```

When recall is called with `expand_hops: 1`, one-hop `related_via` neighbors can be added to the result set with a reduced score.

The auto-related body section is managed between marker comments:

```markdown
## Auto-Related <!-- bastra:auto-related:start -->

- [[css-effects-stacking-antipattern]] (cosine 0.81)

<!-- bastra:auto-related:end -->
```

Do not manually edit inside that section.

### Lifecycle And Ranking Fields

These optional fields affect staleness and recall ranking:

| Field | Meaning |
|---|---|
| `valid_until` | Explicit ISO date after which the memory expires. From that date on, hooks no longer show it automatically (prompt, session start, reflex rules); `recall` still finds it, marked `expired_on` (#1468) |
| `expires_after_days` | Override for type-based expiration defaults |
| `last_reviewed_at` | ISO date of the last manual review |
| `stale_status` | Optional persisted status: `fresh`, `aging`, `stale`, `expired` |
| `obsolete` | If true, the memory is filtered out of normal recall |
| `replaces` | Memory id this one is the new version of — settable via `save_memory` |
| `superseded_by` | Newer memory that supersedes this one — stamped by the daemon, never by a caller |
| `siblings` | Memory ids this one deliberately stands beside — set via `save_memory`'s `sibling_of` |

Staleness is computed lazily during recall. Stale and expired memories are downranked; obsolete memories are removed from normal search results.

For impossible calendar dates the loader reports the affected field. It
uses the file's modification date for `created` and `updated` and omits
`last_reviewed_at`. An impossible `valid_until` is reported while keeping
its existing expiry behavior. Valid quoted ISO dates keep the year as written.
The loader leaves the note file as it was (#1731, #1737).

#### Verification anchor (#235)

`verify_cmd` is an optional command that could prove what a memory claims —
`test -f packages/daemon/src/reflex.ts`, `curl -s localhost:6723/health`. It
exists because `project-fact` memories assert states of the world, and exactly
those age silently into false statements that keep being recalled as true.
Calendar staleness and the curator's usage windows are both blind to content
truth; an anchor is not.

An anchor has to check the claim the memory actually makes (#467). When the
summary states a **count** — "27 recurring failure modes" — the anchor must print
a number comparable to it (`grep -cE '<pattern>' <file>`), not test that one item
exists: a presence check stays green while the count goes stale. `load_memory`
adds that reminder to its hint whenever the summary states a number followed by a word.

**Nothing executes it.** Not the daemon, not the curator, not a hook. It is
stored, and `load_memory` shows it alongside a hint. Whoever loads the memory
decides, under their own permission rules. That is what keeps this stage free of
new attack surface.

Two properties of the wording are deliberate, because the field carries a
command: the hint states that the command comes out of vault *content* rather
than from bastra, so it is data to be judged and not an instruction to follow;
and it defers explicitly to the session's permission rules. The import path
cannot introduce an anchor — `mapFile` builds memories from a fixed field list,
so a foreign vault's frontmatter never reaches the field. What remains is a file
placed into the vault by hand, which is the same trust boundary as the memory
body itself.

A failed anchor as a *staleness signal*, three-verdict discipline
(confirmed / refuted / unverifiable) and drift-binding to a source block are
stage 2 and need their own security round.

#### Derived claims (#467, #609)

A memory often states something it took from a file: a count, a setting, a
version, a sentence. When the file moves on, the note keeps the old wording.
`derived_claims` binds the claim itself — not the note, and not the whole file:

```yaml
derived_claims:
  - id: modes
    source: catalog/failure-modes.md
    resolver: count.markdown-numbered-list.v1
    expect: 27                    # what the note says
  - id: timeout
    source: ops/deploy.md
    resolver: quote.v1
    exact: "timeout: 30s"
```

At `load_memory` the daemon resolves each claim read-only and returns the result
next to the note under `derived.claims` with `verbosity: "full"`, and as the
`derived:` head line of the default text form. The note and its source keep their own bytes; the value
lives in the source, so a count stays a single source of truth rather than a
second cache.

| verdict | meaning |
|---|---|
| `matches` | the source still says what the note says |
| `differs` | the note says 27, the source says 29 |
| `gone` | the quoted string is out of the source |
| `ambiguous` | the quoted string stands there more than once, so nothing is picked |
| `unverifiable` | the source sits outside the vault, behind a symlink that leaves it, over 1 MB, is a directory, or is missing |
| `observed` | a count claim without `expect`: the value on its own, the #467 shape |

| resolver | what it does |
|---|---|
| `count.markdown-numbered-list.v1` | counts numbered Markdown list items and compares them with `expect` |
| `quote.v1` | `exact` stands in the source once; it survives unrelated edits and line moves, where a hash or a line number would not |
| `sha256.v1` | the digest of the whole source against the `expect` the note recorded |

This follows the verdict discipline of #235: a discrepancy is shown to the
reader, `unverifiable` stays neutral, and the decision belongs to whoever loads
the memory. Nothing here edits, expires or demotes a note.

**Scope of the read.** A claim's source is read through one door: inside the
vault, a regular file, up to 1 MB, resolved through `realpath` first so a
vault-relative spelling that walks out through a symlink is reported
`unverifiable`. A source with `..` or a leading `/` is refused at save time. A
note without `derived_claims` reads no file at all. This is the trust boundary
of #235 and of the #467 branch.

**Writing the declaration.** The `save_memory` description carries the field and
the claim shape, so a model that has just read a file declares the claim in the
same call, with the value copied from what it read. Values that come out of a
file go stale when the file changes; decisions, reasons and preferences stay as
prose. The optional `case_ref` is an opaque link to an independent case; Bastra
stores it and leaves it alone.

**Stale, not broken.** `differs` and `gone` are how a stale claim shows up: the
note is still loaded, the verdict sits next to it, and nothing throws. A missing
source is `unverifiable`, not an error. `sha256.v1` hashes the bytes on disk, so
its `expect` is exactly what `shasum -a 256 <file>` prints. A hand-edited claim
that fails validation is dropped on load like any other damaged optional field;
the note itself still loads.

**In `bastra doctor`.** A `derived claims` note runs the same read-only
resolvers over every memory that declares claims and lists the ones out of step
with their source (`differs`, `gone`, `ambiguous`) by memory id, the first five
by name and the rest as a count; `unverifiable` claims are only counted. Silent
when no memory declares a claim, never changes the exit code, writes nothing.

#### Supersession (#164)

`replaces` and `superseded_by` are the two halves of one directed edge. Passing
`replaces: <id>` to `save_memory` writes the forward half on the new memory and
stamps the backward half onto the predecessor.

**The predecessor stays in the living vault.** It is not moved to the trash, not
dropped from the index, and not marked `obsolete`. It keeps resolving by its id,
so older citations keep working, and `load_memory` on it reveals that a newer
version exists. This is deliberately *not* what `archive_memory` does — that
retires a memory and removes it from the active index. Per the V1→V2 architecture
contract (C-059), historicity comes from the version status, never from a change
of location: a predecessor that gets moved away is not historical, it is gone.

In `recall`, when both versions are retrieved into the same candidate lane,
the successor's score is raised to at least the predecessor's score plus 0.001
after fusion and the other ranking multipliers, before the top-k cut. Chains
propagate relevance from oldest to newest. This also applies to BM25-only
recall. Predecessors and unrelated candidates keep their scores, so a strong
old-value match is not buried beneath unrelated results. A targeted search
matching only the predecessor still finds it; successors are never injected
into unrelated queries or across filters. Missing successors, self-links and
cycles leave scores unchanged. Direct and hop lanes remain separate. This
ordering correction (#1206, #1229, #1240) does not implement the future
Historical zone or the broader accessibility projection (§7.1 of the evolution
contract).

Batch recall (`queries`) enforces the same successor ordering after merging
the full result union and before top-k. It preserves the selected single-query
scores, so the final batch order can differ from descending score order.
The optional `superseded_by` hit field carries the edge through MCP and the
HTTP forwarder; it does not add successor hits to a query.

Save refuses a `replaces` that points at a nonexistent memory, or at the memory
being saved, before writing anything.

#### The claim gate (#360)

Two memories that declare the same situation both answer that cue, and recall
has no way to say which one is meant. Before the gate, that happened silently:
the trigger-collision advisory (#300) warned at save time but decided nothing,
the write went through, and afterwards nobody looked again.

A save is now **held** when one of its `recall_when` phrases is fully contained
in an existing memory's trigger — every content word of the incoming phrase
already appears in theirs. Nothing is written, and the result carries
`claim_gate.claimed` naming the memory that got there first, both triggers, and
the save's `save_quality` advisory.

The threshold is full containment and nothing softer. The 0.80–0.99 similarity
band mixes genuine restatements with templated triggers whose only distinguishing
word is a proper noun, and no number separates the two classes (#325) — so the
boundary is a property of the measure rather than a value someone picked.

Two memories declaring one situation are exactly one of three things, and the
daemon adjudicates none of them:

| Answer | Field | Meaning |
|---|---|---|
| Successor | `replaces: <id>` | One chain — the older wording is out of date |
| Contradiction | `conflict_with: <id>` | Both current, incompatible; diverted into a conflict block (#205) |
| Siblings | `sibling_of: [<id>]` | Several entities, permanently valid at once |

A fourth way out is narrowing the save's own trigger until it no longer claims
the other's situation.

##### Does the text add anything?

Naming the collision is not enough to act on. A second memory on one cue that
says nothing new is a save to **drop**; one carrying a new fact is an **edit to
the first**. Those are opposite actions, so the refusal carries what is needed
to tell them apart, without a second roundtrip:

| Field | What it holds |
|---|---|
| `existing_body` | The colliding memory's authored text (excerpt past 2000 chars) |
| `delta.covered` | 0–1, share of the incoming body's content words already present |
| `delta.new_terms` | The content words that would be added, in order |

The auto-related block and any conflict block are stripped first — they are
machine-appended, and their wikilinked ids would otherwise show up as
vocabulary the author never wrote.

There is **no threshold** on `covered`. Prose never reaches 1.0: one stray
filler word the other memory happens not to use drags a verbatim restatement to
0.83, so any cut would be a number picked to make a fixture pass. An empty
`new_terms` is a fact rather than a threshold, and a list of two filler words
tells the agent as much as a score would.

`covered` is vocabulary only. It cannot see that *"we use Postgres"* and *"we
use MySQL"* are opposites — that is the agent's reading, and the contradiction
path is where it lands. What the measure provides is the cheap half: the words
the text would add, so the agent only reads closely when there is something to
read.

**Cost.** Measured on a 982-memory vault: 0.000 ms when nothing collides (the
comparison never runs), 0.184 ms when something does — against the 3.0 ms
`save_quality` already spent before any of this existed, so 5.7% of the save
path in the rare case and nothing in the common one. The curator sweep is
23 ms, once per pass, in idle.

`sibling_of` lands in the `siblings` frontmatter list, **merged** with whatever
the file already carries — quittances accumulate, and an empty list clears
nothing. It is recorded on one side only; the curator checks both directions, so
a second stamp would buy nothing and cost a write into a file the save never
touched.

Answers are subtracted **per id**: a save that supersedes A and also collides
with B has answered for A only, and is still held for B.

`overwrite=true` is never gated — an overwrite names its target, which is itself
an answer, and re-saving a memory must not be blocked by its own triggers.

Pairs that predate the gate are found by the curator and listed in REPORT.md
under *Claimed twice*; the human decides there and nothing is mutated.

#### Valence And Reflex Fields (#217)

Optional fields modelling the human-memory axes *feeling* and *reflex*:

| Field | Meaning |
|---|---|
| `salience` | `0`–`1`: how emotionally charged the capture moment was. High salience slows aging (effective expiration days × `1 + salience`) and may rank higher — the ranking multiplier runs shadow-only by default and goes live only via `BASTRA_SALIENCE_RANK=live` after a measured lift (`salience-lift` eval). |
| `emotion` | Tone of the capture moment: `frustration`, `success`, `risk`, `neutral`. Drives the capture rules and tints the glow core in the vault map. |
| `recall_mode` | `reflex` or `deliberate` (absent = `deliberate`). Reflex memories may self-inject — budgeted, max 2 per turn — when one of their `recall_when` phrases hard-matches a prompt (deterministic token-AND with exact tokens or supported word forms; false word pairs are possible, no fuzzy scoring). Set `reflex` ONLY after the user explicitly confirmed a promotion; the curator proposes candidates via the pending-suggestions relay, it never wires them itself. |

The curator protects bound rules from demotion and consolidation. The origin marker alone confers no exemption. The curator applies this to new and existing notes without rewriting their frontmatter.

The curator also proposes memories with `write_origin: user-directed`, `salience >= 0.8` and `emotion: frustration`, provided `recall_mode` is absent and the memory is neither superseded nor obsolete. These proposals carry `user-directed-frustration` as evidence and appear only once per memory, using the persisted `reflex_suggested` state (including previous telemetry proposals). The explicit-confirmation promotion path stays the same.

Capture rules: frustration signals ("schon wieder", emphatic caps) → `emotion: frustration`, `salience: 0.8`; a hard-won fix after >2 iterations → `emotion: success`, `salience: 0.7`; explicit user marking ("merk dir das gut") → `salience: 0.9`. Omit all three fields for routine saves — never invent them. On overwrite without these fields, existing values are preserved (same rule as `write_origin`).

`write_origin_evidence` (#1496) appears only next to `write_origin: user-directed`: `{ transport, client, session, at }` of the tool call that saved the instruction (`null` = the transport does not say). The daemon sets it from the transport, never from the caller's arguments. An overwrite without `write_origin` keeps it; a save that sets `user-directed` itself gets the one of its own call, and so does an `edit_memory` that makes the note user-directed (accepting a rule proposal with `rulebook_decision`, or the user's rule declaration in the web UI); any other origin carries none. The web UI's own writes carry `transport: webui`, `client: bastra-web-ui`, `session: null`. A finding aid, not authentication. A hand-damaged value is dropped on load.

### Privacy Field

`sensitivity` controls which callers can see a memory:

| Value | Meaning |
|---|---|
| `private` | Hidden from external MCP/REST callers, and unwritable by them (#464). Only a trusted local transport reads or changes it |
| `team` | Default; visible to local AI tools |
| `public` | Safe for broader cross-surface exposure |

Both recall and direct load paths enforce this filter.

### Augmentation Fields

General optional fields:

| Field | Meaning |
|---|---|
| `affects_files` | Repo paths this memory applies to |
| `status` | Free-form state such as `stable`, `in-progress`, `planned`, `open` |
| `issues` | Related issue ids such as `#42` |

Bookmark-only fields:

| Field | Meaning |
|---|---|
| `url` | Saved URL |
| `categories` | Bookmark categories |
| `read_status` | `unread`, `read`, or `archived` |
| `og_image` | Open Graph image URL |
| `saved_at` | ISO timestamp |
| `source_app` | App/source that saved the bookmark |

Document-only fields:

| Field | Meaning |
|---|---|
| `original_path` | Original file path for the document |
| `linked_file` | If true, original remains outside the vault |
| `document_category` | `vertrag`, `rechnung`, `notiz`, `code`, `bild`, or `sonstiges` |
| `folder_path` | Folder path used by document tools |
| `needs_review` | Auto-inbox review flag |
| `ai_suggested_folder` | Suggested target folder for review UI |
| `content_hash` | SHA-256 content hash for duplicate detection |
| `content_size` | Original file size in bytes |
| `location` | Optional geo metadata: `{ lat, lon, place?, source? }` |

### Body

Recommended body for lessons:

```markdown
## Rule
State the rule or fix directly.

## Why
Explain the failure path and root cause.

## How to apply
Name the future situation where this should change behavior.

## See also
[[other-memory-id]]
```

Document sidecars usually store a short pointer to the original file plus extracted text:

```markdown
> Sidecar for `/path/to/original.pdf`.

## Extracted content

...
```

### Examples

#### Lesson

```yaml
---
id: css-input-focus-ring-stacking
title: "Don't stack focus styles on inputs"
type: lesson
summary: "Stacking ring + outline + custom :focus on nested inputs causes double focus rings. Use single :focus-visible, no extra ring/outline."
topic_path: [css, input, focus]
tags: [css, input, focus-ring, ui-bug, antipattern]
scope: all-projects
recall_when:
  - creating new input component
  - writing input or form css
  - focus or accessibility styling
related: []
related_via: []
sensitivity: team
source: "recurring UI bug"
confidence: 0.95
created: 2026-04-15
updated: 2026-05-01
---
```

#### User Preference

```yaml
---
id: pref-plan-format-recommendation-not-options
title: "Prefer recommendations over option menus"
type: user-preference
summary: "When proposing a plan, give one recommendation, the main tradeoff, and at most one follow-up question."
topic_path: [user, communication, planning]
tags: [communication, plans, decisions]
scope: user-preference
recall_when:
  - proposing a plan
  - presenting options
  - architectural decision request
related: []
related_via: []
sensitivity: team
confidence: 1
created: 2026-05-01
updated: 2026-05-01
---
```

#### Bookmark

```yaml
---
id: mcp-spec-bookmark
title: "Model Context Protocol specification"
type: bookmark
summary: "Reference bookmark for the MCP specification."
topic_path: [references, mcp]
tags: [mcp, protocol, reference]
scope: all-projects
recall_when:
  - checking MCP protocol details
related: []
related_via: []
sensitivity: public
url: "https://modelcontextprotocol.io/"
categories: [ai, protocol]
read_status: unread
saved_at: 2026-05-01T12:00:00.000Z
confidence: 1
created: 2026-05-01
updated: 2026-05-01
---
```

#### Document Sidecar

```yaml
---
id: doc-contract-2026
title: "Contract 2026"
type: doc
summary: "vertrag: Contract 2026"
topic_path: [documents, contracts]
tags: [contract, 2026]
scope: documents
recall_when:
  - find document Contract 2026
  - contract 2026
related: []
related_via: []
sensitivity: team
original_path: "/Users/example/Documents/Contract 2026.pdf"
linked_file: false
document_category: vertrag
folder_path: contracts
confidence: 1
created: 2026-05-01
updated: 2026-05-01
---
```

`save_document` keeps non-Latin letters and combining marks in new document
IDs; Latin accents still fold. When `overwrite: true` updates a document saved
before the Unicode ID change, its existing sidecar ID remains stable.

### Validation Rules

The current Zod schema rejects files that have a recognized memory `type` but invalid frontmatter. Required validations include:

- non-empty `id`, `title`, `summary`, `scope`;
- `summary` length at most 400 characters;
- recognized `type`;
- non-empty `topic_path`, `tags`, and `recall_when`;
- `confidence` between `0` and `1`;
- valid enum values for `sensitivity`, `read_status`, and location source when present;
- positive integer lifecycle overrides where required.

Files without a recognized `type` are treated as ordinary notes and skipped, not as schema failures.

The save path rejects duplicate ids at the destination path unless `overwrite: true` is passed. It does not require `scope` to come from a registry.

`overwrite: true` permits an update; it does not give a stale writer permission to replace a newer file. `saveMemory` compares the target again under an exclusive per-path commit claim. Concurrent or stale saves fail with `MemoryWriteConflictError` (`code: "BASTRA_WRITE_CONFLICT"`) and must retry from the current file. Callers that inspect provenance or ownership before saving pass the approved raw file as `expectedTarget` (`null` for a confirmed-absent target), extending the same comparison back to that inspection. See [Architecture: Write commit contract](./architecture.md#write-commit-contract).

### Explicit convention validator (#1323)

A convention may declare a mechanical check in optional frontmatter:

```yaml
validator:
  tool: validate_artifact
  channel: discord-dm
  limit: 2000
  unit: utf16
```

`tool` is `validate_artifact`; `channel` is any nonempty channel name supported
by the existing copy-block validator, without a new channel enumeration.
`limit` is a positive integer; `unit` is `codepoints` or `utf16`.
This declaration stores data and never executes a tool automatically. Task,
reflex/gate and must-load activation bind it to the convention ID and the file's
current revision. The daemon reads metadata and revision from the same source
bytes. A changed or removed declaration replaces the earlier active metadata
on the next prompt refresh or real load; it is never inferred from prose.

Absence means no declared validator and keeps all previous defaults. Old nodes
remain valid without migration. Lenient load drops malformed optional validator
metadata and marks the field as damaged in memory; the file is untouched.
Save/edit reject malformed declarations. `save_memory` accepts the optional
field and preserves it on overwrite when omitted. `edit_memory` accepts it in
`frontmatter`. In either write API, explicit `validator: null` removes the field;
this write instruction does not persist a null frontmatter value.
`load_memory` shows the declaration in its default text head (`validator:`) and in the full frontmatter.

### Compatibility Promise (1.0)

From 1.0 on, this schema is under a stated compatibility promise. The package version carries the contract.

**Stable across all 1.x releases**

- Markdown with YAML frontmatter stays the source of truth; files remain editable in Obsidian and by hand.
- The ten required fields keep their name, type, and meaning: `id`, `title`, `type`, `summary`, `topic_path`, `tags`, `scope`, `recall_when`, `created`, `updated`.
- The recognized `type` values stay valid and keep their meaning.
- The documented optional fields keep their name and meaning. Their absence stays legal and keeps its documented default.
- `id` stays the stable key; a memory keeps resolving under the id it was written with.
- **No 1.x reader requires a format-version field in frontmatter.** A file that carries none is fully valid, today and in every later 1.x release. Whether such a field is added later is left open; it would be optional and never a load requirement.
- Loader leniency is part of the promise, not an implementation detail: missing required fields are repaired from filename, body, and mtime; a frontmatter block that does not parse as a whole is rescued entry by entry; an invalid *optional* field is dropped rather than costing the node; unknown keys are ignored, not rejected; an over-long `summary` is clamped on load. Repairs are in-memory and are never written back — the file on disk stays as you wrote it. Tightening any of this is a breaking change, not a bug fix.
- A file with no recognized `type` stays an ordinary note and is skipped.
- A vault written by any 1.x release stays readable by every later 1.x release, with no migration step.

**Unknown keys: read, and carried through a re-save**

Unknown frontmatter keys are tolerated on **load** — they never cost a memory its place in the index. Since 29 August 2026 a `save_memory` with `overwrite: true` also carries them through: the save path still rebuilds frontmatter from its known field list, and appends every key it does not manage itself, unchanged. The fields it does manage keep their own rules and win any name collision.

This is behaviour, not a guarantee. The schema promise still covers reading unknown keys, not preserving them across every write — other paths write into a vault, and a later one may not carry them. Hand-added data that must survive under all circumstances still belongs in the body.

**Not covered by the promise**

- Ranking, hit order, scores, staleness curves, and trigger weights. These change in minor and patch releases.
- The shape of `recall` output. It is not part of the *schema* promise; it falls under the API contract, which follows the same SemVer rules — bound, but elsewhere.
- Machine-written projections — `recall_when_expanded`, `recall_when_expanded_src`, `related_via`, `superseded_by`, `stale_status`, `injection_flags`, and the in-memory `damaged` annotation. The field names and their rough meaning are covered; their content, their computation, and when they get written are not.
- Everything under `<vault>/.bastra/` — embeddings, audit log, trash, and any later projection. Internal storage, free to change.
- The write-routing folders under `memories/`. Scanning is recursive, so these are a convention for new writes, not a load requirement. Routes may change; the readability of existing layouts may not.

**Breaking (major bump)**

Removing, renaming, or retyping a required field; removing a `type` or changing what it means; removing or reinterpreting a documented optional field; tightening the loader so that a file which used to load no longer loads; breaking id resolution; or requiring a migration without which an existing vault no longer loads.

**Additive (minor bump)**

New optional fields, always tolerant of absence; new `type` values; more loader leniency; new projections under `.bastra/`; changed ranking and trigger behavior; new write routes alongside the existing ones.

**Security exception, narrowly drawn**

The loader may be tightened without a major bump only when all four hold: it closes a specific, named vulnerability; the change is called out in the changelog as a security-driven tightening; an affected file produces a **visible error** rather than being dropped silently; and the rest of the vault stays as readable as the vulnerability allows. This is not a licence for parser cleanup — it covers the real case and nothing else.

**Migration**

No 1.x release rewrites existing files in bulk to produce its own format. Where a new field is needed, its absence is a defined default — as a missing `write_origin` reads as `agent-session` and a missing `recall_mode` as `deliberate` today.

<a id="deutsch"></a>

## Deutsch

Optionale Regelbuch-Felder: `rulebook: always|on-demand`, die Anwendungsbeschreibung `applies_when` und getrennte Vorschläge in `rulebook_proposed: {rulebook, applies_when}`. Neue Deklarationen brauchen die Beschreibung, bestehende Dateien werden nicht migriert. Der [Umsetzungsstand](rulebook.md#schema-stage) beschreibt die umgesetzte Zustellung und begrenzte Prüfung samt Host- und Beleggrenzen.


Dieses Schema beschreibt eine gespeicherte Erinnerung oder einen Dokument-Sidecar. Dateien sind reines Markdown mit YAML-Frontmatter, damit sie in Obsidian und von Hand bearbeitbar bleiben.

Das Schema unterstützt:

1. autonomes Speichern, sobald eine dauerhafte Lesson, Präferenz, ein Workflow, eine Entscheidung oder ein Projektfakt gelernt wurde;
2. Recall vor einer Aktion über `recall_when`;
3. projektübergreifende Wiederverwendung über Scope, Tags, Topics, Wikilinks und `related_via`;
4. Abruf von Dokumenten und Lesezeichen über dieselbe Vault-/Suchschicht;
5. lokale Datenschutzsteuerung über `sensitivity`.

### Ablagestruktur

Die konfigurierte Vault-Wurzel kommt aus `BASTRA_VAULT_PATH` (das alte `NEXUS_VAULT_PATH` wird akzeptiert).

Der Vault-Scanner durchläuft die Ordner rekursiv und lädt jede `.md`-Datei, deren Frontmatter einen erkannten `type` hat. Gewöhnliche Obsidian-Notizen können neben Erinnerungen liegen und werden ignoriert.

Aktuelles Schreib-Routing:

| Art | Ordner |
|---|---|
| Nutzerpräferenzen | `memories/user/` |
| Erinnerungen für alle Projekte | `memories/all-projects/` |
| projektbezogene Erinnerungen | `memories/projects/<scope>/` |
| Lesezeichen | `bookmarks/` |
| Dokument-Sidecars | `dokumentationen/<scope>/` |

Alte flache Vaults werden weiterhin geladen, weil der Scan rekursiv ist und nicht verlangt, dass Dateien in diesen Ordnern liegen.

Der aktive Textindex ist MiniSearch/BM25 im Arbeitsspeicher. Optionale Embeddings liegen unter `<vault>/.bastra/embeddings.json`, mit `BASTRA_VECTOR_DB=1` daneben in `vectors.db` (bei einem Vault im Sync-Ordner im lokalen Datenverzeichnis). Audit-Logs und Papierkorb liegen unter `<vault>/.bastra/`.

### Minimales Frontmatter

Alle normalen Erinnerungen und Dokument-Sidecars teilen diese Pflichtfelder:

```yaml
---
id: css-input-focus-ring-stacking
title: "Don't stack focus styles on inputs"
type: lesson
summary: "Stacking ring + outline + custom :focus on nested inputs causes double focus rings. Use a single :focus-visible style."
topic_path: [css, input, focus]
tags: [css, input, focus-ring, ui-bug]
scope: all-projects
recall_when:
  - creating new input component
  - writing input or form css
  - focus or accessibility styling
related: [css-effects-stacking-antipattern]
related_via: []
sensitivity: team
source: "carnexus, recurring lesson"
confidence: 0.95
created: 2026-04-15
updated: 2026-05-01
---
```

Der Markdown-Body folgt auf das Frontmatter. Bei Lessons steht die Regel am Anfang, danach folgt, warum sie wichtig ist und wie sie anzuwenden ist.

### Kernfelder

| Feld | Pflicht | Bedeutung |
|---|---:|---|
| `id` | ja | Stabiler Slug. Meist der Dateiname ohne `.md`. |
| `title` | ja | Lesbarer Titel, der in Recall-Treffern angezeigt wird. |
| `type` | ja | Art der Erinnerung bzw. des Dokuments. Siehe Typentabelle unten. |
| `summary` | ja | Ein dichter Satz, höchstens 400 Zeichen. |
| `topic_path` | ja | Hierarchischer Themenpfad, z. B. `[bastra-recall, search, ranking]`. |
| `tags` | ja | Flache Abruf-Tags. Mindestens einer. |
| `scope` | ja | Geltungsgrenze, z. B. `all-projects`, `user-preference` oder ein Projektname. |
| `recall_when` | ja | Konkrete künftige Situationen, in denen diese Erinnerung auftauchen soll. |
| `recall_when_expanded` | nein | Maschinell erzeugte doc2query-Umschreibungen der Trigger (#117), mit geringerem Gewicht indiziert. Vom `TriggerExpander` geschrieben; fehlt, bis erweitert wurde. |
| `recall_when_expanded_src` | nein | Kurzer Hash der Quellfelder, aus denen die Umschreibungen abgeleitet wurden; der Expander erzeugt nur neu, wenn er sich ändert. |
| `related` | nein | Manuell verknüpfte Erinnerungs-IDs. Wikilinks im Body spiegelt der Speicherpfad hierher. |
| `related_via` | nein | Automatische Verknüpfungen aus Embedding-Ähnlichkeit. Standard `[]`. |
| `sensitivity` | nein | `private`, `team` oder `public`. Standard `team`. |
| `source` | nein | Herkunft oder Grund, warum diese Erinnerung existiert. |
| `confidence` | nein | Zahl von `0` bis `1`. Standard `1.0`. |
| `created` | ja | ISO-Datum. Wird von den Speicherpfaden automatisch gesetzt. |
| `updated` | ja | ISO-Datum. Wird von den Speicher-/Update-Pfaden automatisch gesetzt. |

### Typen

Erkannte `type`-Werte:

| Typ | Bedeutung |
|---|---|
| `lesson` | Anti-Pattern oder Korrektur, aus einem Fehler gelernt |
| `preference` | Stabile projektbezogene oder Arbeitspräferenz |
| `project-fact` | Stabiler Fakt über ein Projekt oder einen Funktionsbereich |
| `meta-working` | Dauerhafter Fakt darüber, wie der Assistent arbeiten soll |
| `decision` | Verbindliche Design-, Produkt- oder Architekturentscheidung |
| `workflow` | Wiederholbarer Ablauf oder Checkliste |
| `reference` | Verweis auf eine externe oder interne Ressource |
| `user-preference` | Projektübergreifende Nutzerpräferenz |
| `bookmark` | Gespeicherte URL mit Lesezeichen-Metadaten |
| `doc` | Dokument-Sidecar für den Datei-/Dokumentabruf |

### Recall-Felder

`recall_when` ist das wichtigste Abruffeld. Im MiniSearch-Index ist es höher gewichtet als Titel, Tags, Themenpfad, Summary und Body. Sind Embeddings aktiv, trägt derselbe geschriebene Text auch zum semantischen Recall bei, weil er im Embedding-Text enthalten ist.

`recall_when_expanded` (doc2query, #117) enthält von einem LLM erzeugte Umschreibungen der Trigger in *anderen* Worten, sodass eine Wochen später anders formulierte Anfrage auf der lexikalischen Ebene trotzdem greift – ohne Modellkosten zur Abfragezeit. Ein lokales Ollama-Modell erzeugt sie offline beim Schreiben (und füllt bestehende Erinnerungen nach); behalten werden nur Umschreibungen, die in einem Selbsttest ihre eigene Erinnerung finden. Sie werden unterhalb des handgeschriebenen `recall_when` indiziert (Gewicht 2 statt 5). Die Funktion ist standardmäßig an, wenn Ollama der Embedding-Anbieter ist; mit `BASTRA_TRIGGER_EXPAND=0` schaltest du sie ab.

Gute Werte beschreiben künftige Handlungen:

```yaml
recall_when:
  - creating new input component
  - writing input or form css
  - focus or accessibility styling
```

Schwache Werte sind allgemein:

```yaml
recall_when:
  - css
  - frontend
```

Der aktuelle Matching-Stack ist BM25 mit Präfix-/Fuzzy-Suche, optional über Reciprocal Rank Fusion mit Vektorsuche kombiniert. Es ist nicht SQLite/FTS5.

**Halte Phrasen kurz – die Reflex-Lane vergleicht per Token-UND.** Beim gewöhnlichen Recall werden die Phrasen bewertet, eine lange trägt also trotzdem bei. In der Reflex-Lane (`recall_mode: reflex`, siehe unten) werden sie dagegen *abgeglichen*: `phraseMatchesContext` (`packages/daemon/src/reflex.ts:71`) verlangt, dass **jedes** inhaltliche Token der Phrase – alles ab 3 Zeichen, das kein Stoppwort ist – im Prompt vorkommt. Exakte Tokens oder unterstützte Wortformen erfüllen dieses Token-UND: feste Endungsfamilien für Deutsch, Englisch, Finnisch, Türkisch, Russisch, Japanisch und Koreanisch sowie feste arabische/hebräische Artikel- oder Klitikpräfixe und Swahili ki-/vi-. Keine beliebigen Präfixe oder Fuzzy-Bewertung. Diese Heuristik kann verschiedene Wörter mit gleichem Stamm und erlaubten Endungen verwechseln (etwa `nicht`/`nichts` oder `Fehler`/`fehlen`); unbekannte Formen brauchen eine explizite Trigger-Erweiterung. Deutsche ge-Partizipien werden derzeit nicht unterstützt. Daniel erlaubte Wortformen am 14.10.2026 und hob damit die Entscheidung vom 21.09.2026 in #565 zum ausschließlich exakten Abgleich auf. Ein `recall_when`-Eintrag in Satzlänge ist deshalb ein toter Reflex-Trigger: Der Prompt müsste alle seine Wörter enthalten. Drei bis sechs Inhaltswörter sind der praktikable Bereich.

Die Stoppwortliste, die das abmildert (`PHRASE_STOPWORDS`, Daten pro Sprache in `packages/core/src/stopwords.ts`), deckt **nur Deutsch und Englisch** ab; eine Sprache ist dort ein Eintrag (#707). In einer anderen Sprache werden Funktionswörter nicht als solche erkannt, und das wirkt in beide Richtungen: Aus einer Phrase aus Allerweltswörtern werden keine Stoppwörter entfernt, sie wird also zu einem Streu-Trigger, der immer dann feuert, wenn diese Alltagswörter zufällig zusammen vorkommen. Wer Reflex-Trigger in einer dritten Sprache schreibt, sollte sich auf markante Begriffe stützen – Namen, Bezeichner, Fachnomen – statt auf Formulierungen.

Eine Phrase kann Alternativen aufzählen: `or`, `oder` und `или` (Daten pro Sprache, `ALTERNATIVE_WORDS` in `packages/core/src/stopwords.ts`) oder ein freistehendes `/` bzw. `|` in jeder Schrift teilen sie, und jede Alternative matcht für sich (#707). `Nachricht entwerfen / Antwort entwerfen` greift bei „Nachricht entwerfen".

### Beziehungen

`related` ist eine manuelle Liste von Erinnerungs-IDs. Der Speicherpfad extrahiert außerdem `[[memory-id]]`-Wikilinks aus dem Body und spiegelt sie in `related`; Links im Auto-Related-Abschnitt sind ausgenommen.

`related_via` wird vom optionalen `RelatedEnricher` gepflegt:

```yaml
related_via:
  - id: css-effects-stacking-antipattern
    reason: "cosine 0.812"
    score: 0.812
```

Wird Recall mit `expand_hops: 1` aufgerufen, können direkte `related_via`-Nachbarn mit reduziertem Score zur Ergebnismenge hinzukommen.

Der Auto-Related-Abschnitt im Body wird zwischen Marker-Kommentaren verwaltet:

```markdown
## Auto-Related <!-- bastra:auto-related:start -->

- [[css-effects-stacking-antipattern]] (cosine 0.81)

<!-- bastra:auto-related:end -->
```

Bearbeite diesen Abschnitt nicht von Hand.

### Lebenszyklus- und Ranking-Felder

Diese optionalen Felder beeinflussen Veralterung und Recall-Ranking:

| Feld | Bedeutung |
|---|---|
| `valid_until` | Explizites ISO-Datum, nach dem die Erinnerung abläuft. Ab diesem Datum zeigen Hooks sie nicht mehr automatisch (Prompt, Sitzungsstart, Reflex-Regeln); `recall` findet sie weiter, markiert mit `expired_on` (#1468) |
| `expires_after_days` | Überschreibt die typabhängigen Ablauf-Standardwerte |
| `last_reviewed_at` | ISO-Datum der letzten manuellen Prüfung |
| `stale_status` | Optional gespeicherter Status: `fresh`, `aging`, `stale`, `expired` |
| `obsolete` | Wenn true, wird die Erinnerung aus dem normalen Recall gefiltert |
| `replaces` | ID der Erinnerung, deren neue Version diese ist – über `save_memory` setzbar |
| `superseded_by` | Neuere Erinnerung, die diese ablöst – vom Daemon gestempelt, nie von einem Aufrufer |
| `siblings` | Erinnerungs-IDs, neben denen diese bewusst steht – gesetzt über `sibling_of` von `save_memory` |

Veralterung wird beim Recall bei Bedarf berechnet. Veraltete und abgelaufene Erinnerungen werden im Ranking herabgestuft; obsolete Erinnerungen werden aus normalen Suchergebnissen entfernt.

Bei einem unmöglichen Kalenderdatum meldet der Loader das betroffene Feld.
Für `created` und `updated` verwendet er das Änderungsdatum der Datei,
`last_reviewed_at` lässt er weg. Ein unmögliches `valid_until` wird gemeldet,
das bisherige Ablaufverhalten bleibt erhalten. Gültige ISO-Daten in
Anführungszeichen behalten das geschriebene Jahr. Die Notizdatei bleibt
unverändert (#1731, #1737).

#### Verifikationsanker (#235)

`verify_cmd` ist ein optionaler Befehl, der belegen könnte, was eine Erinnerung behauptet –
`test -f packages/daemon/src/reflex.ts`, `curl -s localhost:6723/health`. Es
gibt ihn, weil `project-fact`-Erinnerungen Zustände der Welt behaupten, und genau
diese altern unbemerkt zu falschen Aussagen, die weiter als wahr abgerufen werden.
Kalenderbasierte Veralterung und die Nutzungsfenster des Kurators sind beide blind
für die inhaltliche Wahrheit; ein Anker ist es nicht.

Ein Anker muss die Behauptung prüfen, die die Erinnerung tatsächlich aufstellt (#467). Nennt
die Summary eine **Anzahl** – „27 wiederkehrende Fehlermuster“ –, muss der Anker eine
damit vergleichbare Zahl ausgeben (`grep -cE '<pattern>' <file>`), statt zu prüfen, ob ein
Element existiert: Eine Existenzprüfung bleibt grün, während die Anzahl veraltet. `load_memory`
ergänzt diesen Hinweis, sobald die Summary eine Zahl gefolgt von einem Wort enthält.

**Nichts führt ihn aus.** Nicht der Daemon, nicht der Kurator, kein Hook. Er wird
gespeichert, und `load_memory` zeigt ihn zusammen mit einem Hinweis an. Wer die Erinnerung
lädt, entscheidet – nach den eigenen Berechtigungsregeln. Dadurch schafft diese Stufe
keine neue Angriffsfläche.

Zwei Eigenschaften der Formulierung sind Absicht, weil das Feld einen
Befehl trägt: Der Hinweis sagt, dass der Befehl aus Vault-*Inhalt* stammt und nicht
von bastra, also Daten sind, die zu bewerten sind, und keine Anweisung, der zu folgen ist;
und er verweist ausdrücklich auf die Berechtigungsregeln der Sitzung. Der Importpfad
kann keinen Anker einschleusen – `mapFile` baut Erinnerungen aus einer festen Feldliste,
sodass das Frontmatter eines fremden Vaults das Feld nie erreicht. Übrig bleibt eine Datei,
die von Hand in den Vault gelegt wird; das ist dieselbe Vertrauensgrenze wie beim Body
der Erinnerung selbst.

Ein fehlgeschlagener Anker als *Veralterungssignal*, eine Drei-Urteile-Disziplin
(bestätigt / widerlegt / nicht prüfbar) und Drift-Bindung an einen Quellblock sind
Stufe 2 und brauchen eine eigene Sicherheitsrunde.

#### Abgeleitete Behauptungen (#467, #609)

Eine Erinnerung nennt oft etwas, das sie aus einer Datei übernommen hat: eine Anzahl,
eine Einstellung, eine Version, einen Satz. Ändert sich die Datei, behält die Notiz den
alten Wortlaut. `derived_claims` bindet die Behauptung selbst – nicht die ganze Notiz und
nicht die ganze Datei:

```yaml
derived_claims:
  - id: modes
    source: catalog/failure-modes.md
    resolver: count.markdown-numbered-list.v1
    expect: 27                    # was die Notiz sagt
  - id: timeout
    source: ops/deploy.md
    resolver: quote.v1
    exact: "timeout: 30s"
```

Beim `load_memory` löst der Daemon jede Behauptung nur lesend auf und gibt das Ergebnis
neben der Notiz unter `derived.claims` zurück, mit `verbosity: "full"`, und als
Kopfzeile `derived:` in der schlanken Textform. Notiz und Quelle behalten ihre Bytes; der Wert steht in der Quelle.

| Urteil | Bedeutung |
|---|---|
| `matches` | die Quelle sagt noch, was die Notiz sagt |
| `differs` | die Notiz sagt 27, die Quelle 29 |
| `gone` | der zitierte Text steht nicht mehr in der Quelle |
| `ambiguous` | der zitierte Text steht mehrfach da, also wird nichts ausgewählt |
| `unverifiable` | die Quelle liegt außerhalb des Vaults, hinter einem hinausführenden Symlink, ist größer als 1 MB, ein Ordner oder fehlt |
| `observed` | eine Zählung ohne `expect`: nur der Wert, die Form aus #467 |

| Resolver | was er tut |
|---|---|
| `count.markdown-numbered-list.v1` | zählt nummerierte Markdown-Listeneinträge und vergleicht mit `expect` |
| `quote.v1` | `exact` steht genau einmal in der Quelle; übersteht fremde Änderungen und verschobene Zeilen |
| `sha256.v1` | der Digest der Bytes der ganzen Quelle gegen das `expect` der Notiz (gleich der Ausgabe von `shasum -a 256 <datei>`) |

Es gilt die Urteilsdisziplin aus #235: Eine Abweichung wird dem Leser gezeigt,
`unverifiable` bleibt neutral, entscheiden tut, wer die Erinnerung lädt. Nichts hier
bearbeitet, entwertet oder stuft eine Notiz herab. `differs` und `gone` sind die
Markierung „veraltet“; die Notiz lädt trotzdem, und nichts wirft einen Fehler. Eine
fehlende Quelle ist `unverifiable`, kein Fehler. Eine von Hand kaputt editierte
Behauptung wird beim Laden wie jedes beschädigte optionale Feld verworfen; die Notiz
lädt weiter.

**Reichweite des Lesens.** Die Quelle wird durch eine einzige Tür gelesen: im Vault,
reguläre Datei, höchstens 1 MB, vorher per `realpath` aufgelöst. Eine Quelle mit `..`
oder führendem `/` wird schon beim Speichern abgelehnt. Eine Notiz ohne
`derived_claims` liest keine Datei.

**Die Deklaration schreiben.** Die Beschreibung von `save_memory` nennt das Feld und die
Form einer Behauptung, damit ein Modell, das gerade eine Datei gelesen hat, die
Behauptung im selben Aufruf deklariert. Entscheidungen, Gründe und Vorlieben bleiben
Prosa. `case_ref` ist ein optionaler, undurchsichtiger Verweis; Bastra speichert ihn nur.

**In `bastra doctor`.** Ein Abschnitt `derived claims` wendet dieselben Resolver nur
lesend auf alle Erinnerungen mit Behauptungen an und nennt die, die nicht mehr zur
Quelle passen (`differs`, `gone`, `ambiguous`), nach Memory-ID – die ersten fünf mit
Namen, den Rest als Anzahl; `unverifiable` wird nur gezählt. Still, wenn keine
Erinnerung Behauptungen deklariert; ändert nie den Exit-Code und schreibt nichts.

#### Ablösung (#164)

`replaces` und `superseded_by` sind die beiden Hälften einer gerichteten Kante. Wird
`replaces: <id>` an `save_memory` übergeben, schreibt das die Vorwärtshälfte in die neue Erinnerung und
stempelt die Rückwärtshälfte auf den Vorgänger.

**Der Vorgänger bleibt im lebenden Vault.** Er wird nicht in den Papierkorb verschoben, nicht
aus dem Index entfernt und nicht als `obsolete` markiert. Er bleibt über seine ID auflösbar,
sodass ältere Zitate weiter funktionieren, und `load_memory` zeigt bei ihm, dass eine neuere
Version existiert. Das ist bewusst *nicht* das, was `archive_memory` tut – das
setzt eine Erinnerung zur Ruhe und entfernt sie aus dem aktiven Index. Nach dem V1→V2-Architekturvertrag
(C-059) ergibt sich Historizität aus dem Versionsstatus, nie aus einem
Ortswechsel: Ein Vorgänger, der wegverschoben wird, ist nicht historisch, er ist weg.

Wenn `recall` beide Versionen in derselben Kandidatengruppe findet, wird der
Score des Nachfolgers nach der Fusion und den übrigen Ranking-Faktoren auf
mindestens den Vorgänger-Score plus 0.001 angehoben, vor dem Top-k-Schnitt.
Ketten reichen Relevanz von der ältesten zur neuesten Version weiter. Das gilt
auch für reinen BM25-Recall. Vorgänger und unbeteiligte Kandidaten behalten ihre
Scores; ein starker Treffer auf einen alten Wert wird dadurch nicht unter
unpassenden Ergebnissen begraben. Eine gezielte Suche, die nur den Vorgänger
trifft, findet ihn weiterhin; Nachfolger werden nicht in unpassende Suchanfragen
oder über Filtergrenzen hinweg eingefügt. Fehlende Nachfolger, Selbstverweise
und Zyklen lassen Scores unverändert. Direkte Treffer und Hop-Treffer bleiben
getrennt. Diese Reihenfolgekorrektur (#1206, #1229, #1240) implementiert weder
die künftige Historical-Zone noch die umfassendere Erreichbarkeitsprojektion
(§7.1 des Evolutionsvertrags).

Batch-Recall (`queries`) stellt die Nachfolger-Reihenfolge nach dem Zusammenführen
aller Treffer und vor Top-k wieder her. Die ausgewählten Einzelquery-Scores
bleiben unverändert; die Batch-Reihenfolge kann deshalb von absteigenden Scores
abweichen. Das optionale Trefferfeld `superseded_by` transportiert die Kante
über MCP und den HTTP-Forwarder, ohne Nachfolger-Treffer zur Suche hinzuzufügen.

Das Speichern lehnt ein `replaces` ab, das auf eine nicht existierende Erinnerung oder auf die
gerade gespeicherte Erinnerung zeigt, bevor irgendetwas geschrieben wird.

#### Das Claim-Gate (#360)

Zwei Erinnerungen, die dieselbe Situation deklarieren, beantworten beide diesen Auslöser, und Recall
kann nicht sagen, welche gemeint ist. Vor dem Gate geschah das stillschweigend:
Der Hinweis auf Trigger-Kollisionen (#300) warnte beim Speichern, entschied aber nichts,
der Schreibvorgang ging durch, und danach sah niemand mehr hin.

Ein Speichervorgang wird jetzt **angehalten**, wenn eine seiner `recall_when`-Phrasen vollständig
im Trigger einer bestehenden Erinnerung enthalten ist – jedes Inhaltswort der neuen Phrase
kommt dort bereits vor. Es wird nichts geschrieben, und das Ergebnis enthält
`claim_gate.claimed` mit der Erinnerung, die zuerst da war, beiden Triggern und
dem `save_quality`-Hinweis des Speichervorgangs.

Die Schwelle ist vollständiges Enthaltensein und nichts Weicheres. Der Ähnlichkeitsbereich 0,80–0,99
mischt echte Wiederholungen mit schablonenhaften Triggern, deren einziges unterscheidendes
Wort ein Eigenname ist, und keine Zahl trennt die beiden Klassen (#325) – die
Grenze ist also eine Eigenschaft des Maßes und kein Wert, den jemand gewählt hat.

Zwei Erinnerungen, die eine Situation deklarieren, sind genau eines von drei Dingen, und der
Daemon entscheidet keines davon:

| Antwort | Feld | Bedeutung |
|---|---|---|
| Nachfolger | `replaces: <id>` | Eine Kette – die ältere Formulierung ist überholt |
| Widerspruch | `conflict_with: <id>` | Beide aktuell, unvereinbar; in einen Konfliktblock umgeleitet (#205) |
| Geschwister | `sibling_of: [<id>]` | Mehrere Entitäten, dauerhaft gleichzeitig gültig |

Ein vierter Ausweg ist, den eigenen Trigger des Speichervorgangs so weit einzuengen, dass er die
Situation der anderen nicht mehr beansprucht.

##### Fügt der Text etwas hinzu?

Die Kollision zu benennen reicht nicht, um zu handeln. Eine zweite Erinnerung zu einem Auslöser, die
nichts Neues sagt, ist ein Speichervorgang zum **Verwerfen**; eine mit einem neuen Fakt ist eine **Bearbeitung
der ersten**. Das sind entgegengesetzte Handlungen, deshalb enthält die Ablehnung, was nötig ist,
um sie zu unterscheiden, ohne zweiten Roundtrip:

| Feld | Inhalt |
|---|---|
| `existing_body` | Der geschriebene Text der kollidierenden Erinnerung (Auszug ab 2000 Zeichen) |
| `delta.covered` | 0–1, Anteil der Inhaltswörter des neuen Bodys, die bereits vorkommen |
| `delta.new_terms` | Die Inhaltswörter, die hinzukämen, in Reihenfolge |

Der Auto-Related-Block und ein etwaiger Konfliktblock werden zuerst entfernt – sie sind
maschinell angehängt, und ihre verlinkten IDs würden sonst als
Vokabular auftauchen, das der Autor nie geschrieben hat.

Für `covered` gibt es **keine Schwelle**. Prosa erreicht nie 1,0: Ein einzelnes
Füllwort, das die andere Erinnerung zufällig nicht verwendet, zieht eine wörtliche Wiederholung auf
0,83, jeder Schnitt wäre also eine Zahl, gewählt, damit ein Fixture besteht. Ein leeres
`new_terms` ist ein Fakt und keine Schwelle, und eine Liste aus zwei Füllwörtern
sagt dem Agenten so viel wie ein Score.

`covered` betrachtet nur das Vokabular. Es kann nicht erkennen, dass *„wir nutzen Postgres“* und *„wir
nutzen MySQL“* Gegensätze sind – das ist die Lesart des Agenten, und dafür gibt es den Widerspruchspfad.
Das Maß liefert die günstige Hälfte: die Wörter,
die der Text hinzufügen würde, sodass der Agent nur dann genau liest, wenn es etwas zu
lesen gibt.

**Kosten.** Gemessen in einem Vault mit 982 Erinnerungen: 0,000 ms, wenn nichts kollidiert (der
Vergleich läuft nie), 0,184 ms, wenn etwas kollidiert – gegenüber den 3,0 ms,
die `save_quality` schon vorher verbrauchte, also 5,7 % des Speicherpfads
im seltenen Fall und nichts im häufigen. Der Kurator-Durchlauf braucht
23 ms, einmal pro Durchgang, im Leerlauf.

`sibling_of` landet in der Frontmatter-Liste `siblings`, **zusammengeführt** mit dem, was
die Datei bereits enthält – Quittungen sammeln sich an, und eine leere Liste löscht
nichts. Es wird nur auf einer Seite vermerkt; der Kurator prüft beide Richtungen,
ein zweiter Stempel brächte also nichts und kostete einen Schreibvorgang in eine Datei, die der Speichervorgang nie
angefasst hat.

Antworten werden **pro ID** abgezogen: Ein Speichervorgang, der A ablöst und zugleich
mit B kollidiert, hat nur für A geantwortet und wird für B weiterhin angehalten.

`overwrite=true` wird nie vom Gate aufgehalten – ein Überschreiben benennt sein Ziel, was selbst
eine Antwort ist, und das erneute Speichern einer Erinnerung darf nicht von ihren eigenen Triggern blockiert werden.

Paare, die älter als das Gate sind, findet der Kurator und listet sie in REPORT.md
unter *Claimed twice*; dort entscheidet der Mensch, und nichts wird verändert.

#### Valenz- und Reflex-Felder (#217)

Optionale Felder, die die Achsen *Gefühl* und *Reflex* des menschlichen Gedächtnisses abbilden:

| Feld | Bedeutung |
|---|---|
| `salience` | `0`–`1`: wie emotional aufgeladen der Moment der Erfassung war. Hohe Salienz verlangsamt das Altern (effektive Ablauftage × `1 + salience`) und kann höher ranken – der Ranking-Multiplikator läuft standardmäßig nur im Shadow und wird erst über `BASTRA_SALIENCE_RANK=live` nach einem gemessenen Zugewinn (`salience-lift`-Eval) wirksam. |
| `emotion` | Tonlage des Erfassungsmoments: `frustration`, `success`, `risk`, `neutral`. Steuert die Erfassungsregeln und färbt den Glow-Kern in der Vault-Map. |
| `recall_mode` | `reflex` oder `deliberate` (fehlt = `deliberate`). Reflex-Erinnerungen dürfen sich selbst einspeisen – budgetiert, höchstens 2 pro Turn –, wenn eine ihrer `recall_when`-Phrasen hart auf einen Prompt passt (deterministisches Token-UND mit exakten Tokens oder unterstützten Wortformen; falsche Wortpaare sind möglich, keine Fuzzy-Bewertung). Setze `reflex` NUR, nachdem der Nutzer eine Hochstufung ausdrücklich bestätigt hat; der Kurator schlägt Kandidaten über das Pending-Suggestions-Relay vor, verdrahtet sie aber nie selbst. |

Der Kurator schützt geltende Regeln vor Abwertung und Zusammenführung. Die Herkunftsangabe allein gewährt keinen Schutz. Das gilt für neue und bestehende Notizen, deren Frontmatter der Kurator dafür nicht umschreibt.

Der Kurator schlägt auch Erinnerungen mit `write_origin: user-directed`, `salience >= 0.8` und `emotion: frustration` vor, sofern `recall_mode` fehlt und die Erinnerung weder abgelöst noch obsolet ist. Diese Vorschläge tragen `user-directed-frustration` als Beleg und erscheinen nur einmal pro Erinnerung; dafür wird der persistierte `reflex_suggested`-State genutzt (einschließlich früherer Telemetrievorschläge). Die Hochstufung erfordert weiterhin die ausdrückliche Nutzerbestätigung.

Erfassungsregeln: Frustrationssignale („schon wieder“, nachdrückliche Großschreibung) → `emotion: frustration`, `salience: 0.8`; ein hart erarbeiteter Fix nach >2 Iterationen → `emotion: success`, `salience: 0.7`; ausdrückliche Markierung durch den Nutzer („merk dir das gut“) → `salience: 0.9`. Bei Routine-Speicherungen alle drei Felder weglassen – nie erfinden. Beim Überschreiben ohne diese Felder bleiben vorhandene Werte erhalten (dieselbe Regel wie bei `write_origin`).

`write_origin_evidence` (#1496) steht nur neben `write_origin: user-directed`: `{ transport, client, session, at }` des Werkzeugaufrufs, der die Anweisung gespeichert hat (`null` = der Transport sagt es nicht). Der Daemon setzt es aus dem Transport, nie aus den Argumenten des Aufrufers. Beim Überschreiben ohne `write_origin` bleibt es erhalten; ein Speichern, das `user-directed` selbst setzt, bekommt das seines Aufrufs, ebenso ein `edit_memory`, das die Notiz zu `user-directed` macht (Annehmen eines Regelvorschlags mit `rulebook_decision` oder die Regelangabe des Nutzers in der Oberfläche); jede andere Herkunft trägt keins. Schreibvorgänge der Oberfläche tragen `transport: webui`, `client: bastra-web-ui`, `session: null`. Ein Fundstellen-Hinweis, keine Authentifizierung. Ein von Hand beschädigter Wert wird beim Laden verworfen.

### Datenschutzfeld

`sensitivity` steuert, welche Aufrufer eine Erinnerung sehen können:

| Wert | Bedeutung |
|---|---|
| `private` | Für externe MCP-/REST-Aufrufer verborgen und von ihnen nicht beschreibbar (#464). Nur ein vertrauenswürdiger lokaler Transport liest oder ändert sie |
| `team` | Standard; für lokale KI-Werkzeuge sichtbar |
| `public` | Unbedenklich für breitere Sichtbarkeit über Oberflächen hinweg |

Sowohl Recall als auch direkte Ladepfade setzen diesen Filter durch.

### Ergänzungsfelder

Allgemeine optionale Felder:

| Feld | Bedeutung |
|---|---|
| `affects_files` | Repo-Pfade, für die diese Erinnerung gilt |
| `status` | Freier Zustand wie `stable`, `in-progress`, `planned`, `open` |
| `issues` | Zugehörige Issue-IDs wie `#42` |

Nur für Lesezeichen:

| Feld | Bedeutung |
|---|---|
| `url` | Gespeicherte URL |
| `categories` | Lesezeichen-Kategorien |
| `read_status` | `unread`, `read` oder `archived` |
| `og_image` | Open-Graph-Bild-URL |
| `saved_at` | ISO-Zeitstempel |
| `source_app` | App/Quelle, die das Lesezeichen gespeichert hat |

Nur für Dokumente:

`save_document` behält nichtlateinische Buchstaben und kombinierende Zeichen
in neuen Dokument-IDs; lateinische Akzente werden weiter gefaltet. Bei
`overwrite: true` bleibt die bisherige Sidecar-ID eines älteren Dokuments erhalten.

| Feld | Bedeutung |
|---|---|
| `original_path` | Ursprünglicher Dateipfad des Dokuments |
| `linked_file` | Wenn true, bleibt das Original außerhalb des Vaults |
| `document_category` | `vertrag`, `rechnung`, `notiz`, `code`, `bild` oder `sonstiges` |
| `folder_path` | Ordnerpfad, den die Dokumentwerkzeuge verwenden |
| `needs_review` | Prüf-Markierung der Auto-Inbox |
| `ai_suggested_folder` | Vorgeschlagener Zielordner für die Prüfoberfläche |
| `content_hash` | SHA-256-Inhaltshash zur Duplikaterkennung |
| `content_size` | Ursprüngliche Dateigröße in Bytes |
| `location` | Optionale Geo-Metadaten: `{ lat, lon, place?, source? }` |

### Body

Empfohlener Body für Lessons:

```markdown
## Rule
State the rule or fix directly.

## Why
Explain the failure path and root cause.

## How to apply
Name the future situation where this should change behavior.

## See also
[[other-memory-id]]
```

Dokument-Sidecars speichern meist einen kurzen Verweis auf die Originaldatei plus extrahierten Text:

```markdown
> Sidecar for `/path/to/original.pdf`.

## Extracted content

...
```

### Beispiele

#### Lesson

```yaml
---
id: css-input-focus-ring-stacking
title: "Don't stack focus styles on inputs"
type: lesson
summary: "Stacking ring + outline + custom :focus on nested inputs causes double focus rings. Use single :focus-visible, no extra ring/outline."
topic_path: [css, input, focus]
tags: [css, input, focus-ring, ui-bug, antipattern]
scope: all-projects
recall_when:
  - creating new input component
  - writing input or form css
  - focus or accessibility styling
related: []
related_via: []
sensitivity: team
source: "recurring UI bug"
confidence: 0.95
created: 2026-04-15
updated: 2026-05-01
---
```

#### Nutzerpräferenz

```yaml
---
id: pref-plan-format-recommendation-not-options
title: "Prefer recommendations over option menus"
type: user-preference
summary: "When proposing a plan, give one recommendation, the main tradeoff, and at most one follow-up question."
topic_path: [user, communication, planning]
tags: [communication, plans, decisions]
scope: user-preference
recall_when:
  - proposing a plan
  - presenting options
  - architectural decision request
related: []
related_via: []
sensitivity: team
confidence: 1
created: 2026-05-01
updated: 2026-05-01
---
```

#### Lesezeichen

```yaml
---
id: mcp-spec-bookmark
title: "Model Context Protocol specification"
type: bookmark
summary: "Reference bookmark for the MCP specification."
topic_path: [references, mcp]
tags: [mcp, protocol, reference]
scope: all-projects
recall_when:
  - checking MCP protocol details
related: []
related_via: []
sensitivity: public
url: "https://modelcontextprotocol.io/"
categories: [ai, protocol]
read_status: unread
saved_at: 2026-05-01T12:00:00.000Z
confidence: 1
created: 2026-05-01
updated: 2026-05-01
---
```

#### Dokument-Sidecar

```yaml
---
id: doc-contract-2026
title: "Contract 2026"
type: doc
summary: "vertrag: Contract 2026"
topic_path: [documents, contracts]
tags: [contract, 2026]
scope: documents
recall_when:
  - find document Contract 2026
  - contract 2026
related: []
related_via: []
sensitivity: team
original_path: "/Users/example/Documents/Contract 2026.pdf"
linked_file: false
document_category: vertrag
folder_path: contracts
confidence: 1
created: 2026-05-01
updated: 2026-05-01
---
```

### Validierungsregeln

Das aktuelle Zod-Schema weist Dateien zurück, die einen erkannten Erinnerungs-`type`, aber ungültiges Frontmatter haben. Zu den Pflichtprüfungen gehören:

- nicht leere `id`, `title`, `summary`, `scope`;
- `summary` höchstens 400 Zeichen lang;
- erkannter `type`;
- nicht leere `topic_path`, `tags` und `recall_when`;
- `confidence` zwischen `0` und `1`;
- gültige Enum-Werte für `sensitivity`, `read_status` und die Location-Quelle, sofern vorhanden;
- positive ganze Zahlen für Lebenszyklus-Überschreibungen, wo verlangt.

Dateien ohne erkannten `type` gelten als gewöhnliche Notizen und werden übersprungen, nicht als Schemafehler behandelt.

Der Speicherpfad lehnt doppelte IDs am Zielpfad ab, sofern nicht `overwrite: true` übergeben wird. Er verlangt nicht, dass `scope` aus einer Registry stammt.

`overwrite: true` erlaubt eine Aktualisierung; es gibt einem veralteten Schreiber nicht das Recht, eine neuere Datei zu ersetzen. `saveMemory` vergleicht das Ziel erneut unter einem exklusiven Commit-Claim pro Pfad. Gleichzeitige oder veraltete Speichervorgänge scheitern mit `MemoryWriteConflictError` (`code: "BASTRA_WRITE_CONFLICT"`) und müssen ausgehend von der aktuellen Datei neu versuchen. Aufrufer, die vor dem Speichern Herkunft oder Besitz prüfen, übergeben die freigegebene Rohdatei als `expectedTarget` (`null` für ein bestätigt fehlendes Ziel) und dehnen damit denselben Vergleich bis zu dieser Prüfung aus. Siehe [Architektur: Write-Commit-Vertrag](./architecture.md#write-commit-contract).

### Kompatibilitätsversprechen (1.0)

Ab 1.0 steht dieses Schema unter einem erklärten Kompatibilitätsversprechen. Die Paketversion trägt den Vertrag.

**Stabil über alle 1.x-Releases**

- Markdown mit YAML-Frontmatter bleibt die maßgebliche Quelle; Dateien bleiben in Obsidian und von Hand bearbeitbar.
- Die zehn Pflichtfelder behalten Name, Typ und Bedeutung: `id`, `title`, `type`, `summary`, `topic_path`, `tags`, `scope`, `recall_when`, `created`, `updated`.
- Die erkannten `type`-Werte bleiben gültig und behalten ihre Bedeutung.
- Die dokumentierten optionalen Felder behalten Name und Bedeutung. Ihr Fehlen bleibt zulässig und behält seinen dokumentierten Standardwert.
- `id` bleibt der stabile Schlüssel; eine Erinnerung bleibt unter der ID auflösbar, mit der sie geschrieben wurde.
- **Kein 1.x-Leser verlangt ein Formatversionsfeld im Frontmatter.** Eine Datei ohne ein solches Feld ist vollständig gültig, heute und in jedem späteren 1.x-Release. Ob ein solches Feld später hinzukommt, bleibt offen; es wäre optional und nie Voraussetzung zum Laden.
- Die Nachsicht des Loaders ist Teil des Versprechens, kein Implementierungsdetail: Fehlende Pflichtfelder werden aus Dateiname, Body und mtime ergänzt; ein Frontmatter-Block, der als Ganzes nicht parst, wird Eintrag für Eintrag gerettet; ein ungültiges *optionales* Feld wird verworfen, statt den Knoten zu kosten; unbekannte Schlüssel werden ignoriert, nicht abgelehnt; eine zu lange `summary` wird beim Laden gekürzt. Reparaturen passieren im Arbeitsspeicher und werden nie zurückgeschrieben – die Datei auf der Festplatte bleibt so, wie du sie geschrieben hast. Irgendetwas davon zu verschärfen ist eine inkompatible Änderung, kein Bugfix.
- Eine Datei ohne erkannten `type` bleibt eine gewöhnliche Notiz und wird übersprungen.
- Ein Vault, den irgendein 1.x-Release geschrieben hat, bleibt für jedes spätere 1.x-Release lesbar, ohne Migrationsschritt.

**Unbekannte Schlüssel: gelesen und beim erneuten Speichern mitgeführt**

Unbekannte Frontmatter-Schlüssel werden beim **Laden** toleriert – sie kosten eine Erinnerung nie ihren Platz im Index. Seit dem 29. August 2026 führt auch ein `save_memory` mit `overwrite: true` sie mit: Der Speicherpfad baut das Frontmatter weiterhin aus seiner bekannten Feldliste neu auf und hängt jeden Schlüssel, den er nicht selbst verwaltet, unverändert an. Die Felder, die er verwaltet, behalten ihre eigenen Regeln und gewinnen bei Namenskollisionen.

Das ist Verhalten, keine Garantie. Das Schema-Versprechen deckt weiterhin das Lesen unbekannter Schlüssel ab, nicht ihren Erhalt über jeden Schreibvorgang – andere Pfade schreiben in einen Vault, und ein späterer führt sie womöglich nicht mit. Von Hand ergänzte Daten, die unter allen Umständen erhalten bleiben müssen, gehören weiterhin in den Body.

**Nicht vom Versprechen abgedeckt**

- Ranking, Trefferreihenfolge, Scores, Veralterungskurven und Trigger-Gewichte. Diese ändern sich in Minor- und Patch-Releases.
- Die Form der `recall`-Ausgabe. Sie ist nicht Teil des *Schema*-Versprechens; sie fällt unter den API-Vertrag, der denselben SemVer-Regeln folgt – verbindlich, aber an anderer Stelle.
- Maschinell geschriebene Projektionen – `recall_when_expanded`, `recall_when_expanded_src`, `related_via`, `superseded_by`, `stale_status`, `injection_flags` und die Arbeitsspeicher-Annotation `damaged`. Die Feldnamen und ihre ungefähre Bedeutung sind abgedeckt; ihr Inhalt, ihre Berechnung und wann sie geschrieben werden, nicht.
- Alles unter `<vault>/.bastra/` – Embeddings, Audit-Log, Papierkorb und jede spätere Projektion. Interner Speicher, frei änderbar.
- Die Schreib-Routing-Ordner unter `memories/`. Der Scan ist rekursiv, sie sind also eine Konvention für neue Schreibvorgänge, keine Voraussetzung zum Laden. Routen dürfen sich ändern; die Lesbarkeit bestehender Strukturen nicht.

**Inkompatibel (Major-Sprung)**

Ein Pflichtfeld entfernen, umbenennen oder seinen Typ ändern; einen `type` entfernen oder seine Bedeutung ändern; ein dokumentiertes optionales Feld entfernen oder umdeuten; den Loader so verschärfen, dass eine früher ladbare Datei nicht mehr lädt; die ID-Auflösung brechen; oder eine Migration verlangen, ohne die ein bestehender Vault nicht mehr lädt.

**Additiv (Minor-Sprung)**

Neue optionale Felder, stets tolerant gegenüber ihrem Fehlen; neue `type`-Werte; mehr Nachsicht des Loaders; neue Projektionen unter `.bastra/`; geändertes Ranking- und Trigger-Verhalten; neue Schreibrouten neben den bestehenden.

**Sicherheitsausnahme, eng gefasst**

Der Loader darf ohne Major-Sprung nur verschärft werden, wenn alle vier Bedingungen erfüllt sind: Die Änderung schließt eine konkrete, benannte Sicherheitslücke; sie wird im Changelog als sicherheitsbedingte Verschärfung ausgewiesen; eine betroffene Datei erzeugt einen **sichtbaren Fehler**, statt stillschweigend verworfen zu werden; und der Rest des Vaults bleibt so lesbar, wie die Sicherheitslücke es zulässt. Das ist kein Freibrief für Parser-Aufräumarbeiten – es deckt den echten Fall ab und sonst nichts.

**Migration**

Kein 1.x-Release schreibt bestehende Dateien massenhaft um, um sein eigenes Format herzustellen. Wo ein neues Feld nötig ist, ist sein Fehlen ein definierter Standard – so wie heute ein fehlendes `write_origin` als `agent-session` und ein fehlendes `recall_mode` als `deliberate` gelesen wird.
