/**
 * #1767: one stderr diagnostic stays one line, whatever it names. File names,
 * frontmatter ids and parser messages come from the vault — outside input — and
 * daemon stderr ends up in /tmp/bastra-daemon.err, which people read raw.
 * `bastra logs` escapes the same way at its output (#1786). A raw line break there forges a log line; a raw ESC drives the
 * reader's terminal. Escaped rather than dropped, so the line still names the
 * exact file and id. Covers C0, DEL, C1, the Unicode line/paragraph separators
 * and the bidi overrides and isolates.
 */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu;

export function diagnosticLine(text: string): string {
  // After the escape no raw line break is left, so the two drops below change
  // nothing. They are the barrier CodeQL's js/log-injection recognises — an
  // empty replacement of a named break — which an escaping callback is not
  // (alerts 244-249; same form as forLog in daemon/src/call-corruption.ts).
  return text
    .replace(UNSAFE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)
    .replaceAll("\n", "")
    .replaceAll("\r", "");
}
