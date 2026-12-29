/**
 * The head of a lean `load_memory` result: `key: value` lines, then a `---`
 * line, then the body (daemon load-memory-text.ts). `{}` for any text without
 * that shape, so a caller can fall back like it does for non-JSON output.
 */
export function loadTextHead(text: string): Record<string, string> {
  const end = text.indexOf("\n---\n");
  if (end < 0) return {};
  const head: Record<string, string> = {};
  for (const line of text.slice(0, end).split("\n")) {
    const at = line.indexOf(": ");
    if (at <= 0) return {};
    head[line.slice(0, at)] = headString(line.slice(at + 2));
  }
  return head;
}

/** The daemon JSON-quotes a value only when it holds a line break; any other
 *  quoted value is the text itself. */
function headString(value: string): string {
  if (!value.startsWith('"')) return value;
  try {
    const decoded: unknown = JSON.parse(value);
    return typeof decoded === "string" && /[\r\n\u2028\u2029]/.test(decoded) ? decoded : value;
  } catch {
    return value;
  }
}
