/**
 * The text an agent receives from `load_memory` (lean): a short head of
 * `key: value` lines, a line `---`, then the body byte for byte as the handler
 * hands it over — the stored body without the generated Auto-Related block
 * (#1816). Measured on
 * 505 loads (14 days), the indented JSON form spent about a fifth of every
 * load on packaging — escaped line breaks, indentation, fields nobody applies.
 * `verbosity: "full"` keeps the complete JSON. `list_rules` pages follow the
 * same form (#1847).
 *
 * Kept free of daemon state so the stdio forwarder can import it.
 */

/** The parts of a load result the text form reads. */
export interface LoadedMemoryView {
  id: string;
  frontmatter: Record<string, unknown>;
  body: string;
  revision?: string;
  verify?: { cmd: string; hint: string };
  derived?: { claims: unknown[] };
}

/** One line per value: a string that would break the head is JSON-quoted, so
 *  the first `---` line always ends the head, whatever the body holds. */
function headValue(value: unknown): string {
  if (typeof value === "string" && !/[\r\n\u2028\u2029]/.test(value)) return value;
  return JSON.stringify(value);
}

function headLines(result: LoadedMemoryView): [string, unknown][] {
  const fm = result.frontmatter ?? {};
  return [
    ["id", result.id],
    ["title", fm.title],
    ["type", fm.type],
    ["scope", fm.scope],
    ["updated", fm.updated],
    ["revision", result.revision],
    ["rulebook", fm.rulebook],
    ["applies_when", fm.applies_when],
    // validate_artifact takes its channel, limit and unit from here.
    ["validator", fm.validator],
    // edit_memory's rulebook_decision: the agent shows the user what is proposed.
    ["rulebook_proposed", fm.rulebook_proposed],
    // #164: a superseded memory must read as one.
    ["superseded_by", fm.superseded_by],
    // #235 / #467: the anchor and the lazily derived values live only in the reply.
    ["verify_cmd", result.verify?.cmd],
    ["verify_hint", result.verify?.hint],
    ["derived", result.derived?.claims],
  ];
}

function textLines(entries: [string, unknown][]): string {
  return entries
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${key}: ${headValue(value)}`)
    .join("\n");
}

export function loadMemoryText(result: LoadedMemoryView): string {
  return `${textLines(headLines(result))}\n---\n${result.body}`;
}

/** #1847: a `list_rules` page. The page fields come first, so a clipped page
 *  still shows its cursor; then one block per rule, each starting at `id:`.
 *  Left to `full`: `revision` and `write_origin_evidence`, which decide neither
 *  whether a rule applies nor how to load it. */
function rulesPageText(page: Record<string, unknown> & { rules: Record<string, unknown>[] }): string {
  const { rules, ...head } = page;
  const blocks = rules.map(({ revision: _revision, write_origin_evidence: _evidence, ...rule }) =>
    textLines(Object.entries(rule))
  );
  return `${textLines(Object.entries(head))}\n---\n${blocks.join("\n\n")}`;
}

/** What an MCP door puts in the text block of a tool result. The forwarder
 *  gets `result` over the network, so a reply without a body or rules stays JSON. */
export function toolResultText(name: string, args: unknown, result: unknown): string {
  const full = (args as { verbosity?: unknown } | undefined)?.verbosity === "full";
  const view = result as Partial<LoadedMemoryView> | null | undefined;
  if (name === "load_memory" && !full && typeof view?.body === "string" && typeof view.id === "string")
    return loadMemoryText(view as LoadedMemoryView);
  const page = result as { rules?: unknown } | null | undefined;
  if (name === "list_rules" && !full && Array.isArray(page?.rules))
    return rulesPageText(page as Parameters<typeof rulesPageText>[0]);
  return JSON.stringify(result, null, 2);
}
