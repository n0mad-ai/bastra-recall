/**
 * Content-Hash-Cache für Embeddings (#31, Bonus).
 *
 * Memories werden bei jedem `vault.change`-Event erneut an die Embed-Queue
 * geliefert, auch wenn nur Frontmatter-Felder geändert wurden, die in den
 * Embed-Text gar nicht eingehen (z.B. `last_reviewed_at`, `stale_status`,
 * `related_via`). Das verbrennt Tokens (OpenAI) oder Ollama-Compute.
 *
 * Lösung: Pro Memory den SHA-256 des embed-relevanten Contents speichern.
 * Vor einem Embed-Call vergleichen — wenn unverändert, skippen wir den
 * Provider-Call komplett.
 *
 * Cache-File: `<vault>/.bastra/embed-cache.json`, Form
 * `{ [memId]: { hash, vector_dim, embedded_at } }`.
 *
 * Bei Provider-/Dim-Wechsel wird der Cache durch den vorhandenen Persist-
 * Path-Invalidator (siehe embeddings.ts:load()) ohnehin nicht mehr passen
 * (Vector-Map ist leer → kein vorhandener Vector → Cache-Check schlägt fehl
 * und wir embedden frisch).
 */
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import type { Memory } from "./schema.js";
import { stripAutoRelatedSection } from "./save-text.js";
import { ensureVaultDir } from "./vault-root-guard.js";

/** Obergrenze für den Body-Anteil am Embed-Text (Token-Budget). */
const EMBED_BODY_MAX = 4000;

/**
 * Der Body-Anteil, der in Embed-Text UND Content-Hash eingeht: der Body ohne
 * die Auto-Related-Section, auf `EMBED_BODY_MAX` Zeichen gekappt.
 *
 * #631: Die Section ist Ausgabe des RelatedEnrichers, der aus genau diesem
 * Vektor seine Nachbarn berechnet. Stand sie im Embed-Text, hing der Vektor an
 * der eigenen Ausgabe: neue Section → neuer Vektor → andere Nachbarn → neue
 * Section. Live tauschte ein Memory so seinen fünften Nachbarn im
 * Sekundentakt und hielt Ollama dauerhaft unter Last. Gestrippt wird VOR dem
 * Kappen, damit ein langer Body nicht die Section statt Autorentext abschneidet.
 * Leerraum am Ende zählt nicht: der Enricher normalisiert die Leerzeilen vor
 * der Section beim Schreiben selbst (`rebuildBodyWithAutoSection`), sie wären
 * sonst wieder eine Änderung, die nur aus seiner eigenen Ausgabe stammt.
 * Ein Helfer für beide Stellen, damit Text und Hash nie auseinanderlaufen.
 */
export function embedBody(m: Memory): string {
  return stripAutoRelatedSection(m.body).trimEnd().slice(0, EMBED_BODY_MAX);
}

export interface EmbedCacheEntry {
  hash: string;
  vector_dim: number;
  embedded_at: string;
}

export interface EmbedCacheFile {
  version: 1;
  provider: string;
  dim: number;
  entries: Record<string, EmbedCacheEntry>;
}

/**
 * Stable hash über den embed-relevanten Content. Identisch zum Format,
 * das `buildEmbedText()` in embeddings.ts produziert — wir hashen aber die
 * Quellfelder direkt, damit der Hash unabhängig von Format-Änderungen am
 * Embed-Text stabil bleibt (insgesamt sind die Felder das, was zählt).
 */
export function hashEmbedContent(m: Memory): string {
  const fm = m.fm;
  const seed = [fm.title, fm.tags.join(","), fm.recall_when.join("\n"), fm.summary, embedBody(m)].join("|");
  return createHash("sha256").update(seed).digest("hex");
}

export class EmbedCache {
  private entries = new Map<string, EmbedCacheEntry>();
  private providerId: string;
  private dim: number;

  constructor(
    private readonly vaultRoot: string,
    private readonly cachePath: string,
    providerId: string,
    dim: number
  ) {
    this.providerId = providerId;
    this.dim = dim;
  }

  /** Lädt Cache von Disk; bei Provider-/Dim-Mismatch wird der Cache verworfen. */
  async load(): Promise<void> {
    try {
      const raw = await fs.readFile(this.cachePath, "utf-8");
      const data = JSON.parse(raw) as EmbedCacheFile;
      // An incompatible cache is dropped, but never silently: the whole vault re-embeds on
      // every start until the file is rewritten, and without a line nobody sees why.
      if (data.version !== 1) {
        console.error(
          `[bastra.embeddings] embed-cache ignored: version ${String(data.version)} (want 1) — ${this.cachePath}`
        );
        return;
      }
      if (data.provider !== this.providerId || data.dim !== this.dim) {
        console.error(
          `[bastra.embeddings] embed-cache ignored: built by ${data.provider}/${data.dim}, ` +
            `provider is ${this.providerId}/${this.dim} — ${this.cachePath}`
        );
        return;
      }
      for (const [id, entry] of Object.entries(data.entries)) {
        this.entries.set(id, entry);
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        console.error("[bastra.embeddings] embed-cache load error:", err);
      }
    }
  }

  /** The file as it would be written now; later changes do not reach it. */
  snapshot(): EmbedCacheFile {
    const entries: Record<string, EmbedCacheEntry> = {};
    for (const [id, e] of this.entries) entries[id] = e;
    return { version: 1, provider: this.providerId, dim: this.dim, entries };
  }

  /** Speichert Cache auf Disk. Idempotent — kann debounced aufgerufen werden. */
  async save(data: EmbedCacheFile = this.snapshot()): Promise<void> {
    try {
      await ensureVaultDir(this.vaultRoot, path.dirname(this.cachePath));
      // tmp + rename — kein Torn-Write bei Prozess-Kill mitten im Save.
      // #240/B3: unique per WRITE, not per process. A fixed `.tmp-<pid>` name
      // means two overlapping saves from the same instance interleave their
      // writeFile into one temp file and rename the mixture into place —
      // measured: 13 of 60 rounds published unparsable JSON, and the loser of
      // the rename race logs ENOENT. Both real call sites (delete+save on
      // remove, set+save after a batch) are fire-and-forget, so overlap is
      // the normal case, not an edge case.
      const tmp = `${this.cachePath}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(data));
      await fs.rename(tmp, this.cachePath);
    } catch (err) {
      console.error("[bastra.embeddings] embed-cache persist error:", err);
    }
  }

  /** True wenn ein Eintrag existiert UND einen anderen Hash trägt — der
   *  Vektor gehört dann nachweislich zu einem anderen Inhalt. Ohne Eintrag
   *  false: dann ist über den Vektor nichts bekannt (z.B. von außen
   *  eingespielte Vektoren), und er bleibt stehen. */
  isStale(id: string, hash: string): boolean {
    const e = this.entries.get(id);
    return !!e && e.hash !== hash;
  }

  /** True wenn Cache einen Eintrag mit identischem Hash hat. */
  isFresh(id: string, hash: string): boolean {
    const e = this.entries.get(id);
    return !!e && e.hash === hash;
  }

  /** Eintrag setzen nach erfolgreichem Embed. */
  set(id: string, hash: string): void {
    this.entries.set(id, {
      hash,
      vector_dim: this.dim,
      embedded_at: new Date().toISOString(),
    });
  }

  /** Puts back an entry that is stored elsewhere (vector-store.ts). */
  restore(id: string, entry: EmbedCacheEntry): void {
    this.entries.set(id, entry);
  }

  /** Eintrag löschen — z.B. wenn ein Memory aus dem Vault entfernt wird. */
  delete(id: string): boolean {
    return this.entries.delete(id);
  }

  /** Für Tests / Debug. */
  size(): number {
    return this.entries.size;
  }

  get(id: string): EmbedCacheEntry | undefined {
    return this.entries.get(id);
  }
}
