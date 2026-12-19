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
    head[line.slice(0, at)] = line.slice(at + 2);
  }
  return head;
}
