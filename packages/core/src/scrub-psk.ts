/** Length of a piece at `pos` that belongs to the value whatever it contains:
 * an escaped separator (`first\;second`) or a `${NAME}` reference, one piece
 * as in `valueSpans` (`DB_PASSWORD=Pr0d${ENV}Hunter2`). 0 when there is none. */
function opaquePiece(text: string, pos: number): number {
  const c = text[pos];
  if (c === "\\") return /[\r\n]/.test(text[pos + 1] ?? "\n") ? 0 : 2;
  if (c !== "$") return 0;
  return /^\$\{[a-z_][a-z0-9_]*\}/i.exec(text.slice(pos, pos + 130))?.[0].length ?? 0;
}
/** After blanks at `next`: a `-flag` or a `key=` that starts the next field. */
function startsNextField(text: string, next: number): boolean {
  if (/^--?[a-z]/i.test(text.slice(next, next + 3))) return true;
  const key = /^[\p{L}_][\p{L}\p{N}_.-]{0,127}/u.exec(text.slice(next, next + 128));
  if (!key) return false;
  let end = next + key[0].length;
  while (text[end] === " " || text[end] === "\t") end++;
  return text[end] === "=";
}
/** Explicit PSK command/XML/prose syntax; no conversation intent classification. */
export function pskLineEnd(text: string, start: number): number {
  for (let pos = start; pos < text.length; pos++) {
    const opaque = opaquePiece(text, pos);
    if (opaque) {
      pos += opaque - 1;
      continue;
    }
    const c = text[pos];
    if ("\r\n,;<>}]".includes(c)) return pos;
    if (c !== " " && c !== "\t") continue;
    let next = pos;
    while (text[next] === " " || text[next] === "\t") next++;
    if (startsNextField(text, next)) return pos;
    pos = next - 1;
  }
  return text.length;
}
/** A lone token that reads as a key rather than a word: letters with a digit
 * or symbol, two or more lower-to-upper changes, or at least eight digits. */
export function secretShaped(value: string): boolean {
  if (/^\d+$/.test(value)) return value.length >= 8;
  return /\p{L}/u.test(value) && (/[\d!#$%*+^~?]/.test(value) || (value.match(/\p{Ll}\p{Lu}/gu)?.length ?? 0) >= 2);
}
/** `markLoose` redacts only quoted or secret-shaped tokens (prose and commands
 * without `=`); `markKey` redacts a fixed argument position whatever its shape. */
export function scanPskForms(
  text: string,
  markLoose: (start: number, tokens?: number) => void,
  markKey: (start: number) => void,
  mark: (start: number, length: number) => void,
  isReference: (value: string) => boolean
): void {
  for (const m of text.matchAll(/(?:^|[\s;])(?:wifi-sec\.psk|802-11-wireless-security\.psk|-psk)[ \t]+/gi))
    markLoose(m.index! + m[0].length);
  // Vendor sub-keywords (`local`, `ascii-text`, `address <ip> <mask> key`) precede the key.
  for (const m of text.matchAll(/(?:^|[\s;])pre-shared-key[ \t]+/gi)) markLoose(m.index! + m[0].length, 5);
  for (const m of text.matchAll(/(?:^|\r?\n)[ \t]*wpa-psk[ \t]+/gi)) markLoose(m.index! + m[0].length);
  // Exactly `<ssid> <key>`: more words mean prose, a shell operator is not a key.
  const commandEnds = (pos: number): boolean => {
    while (text[pos] === " " || text[pos] === "\t") pos++;
    return pos >= text.length || "\r\n|;&>#)`".includes(text[pos]);
  };
  for (const m of text.matchAll(
    /(\bwpa_passphrase[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s|;&<>]+)[ \t]+)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s|;&<>"'`)]+)/gi
  )) {
    if (commandEnds(m.index! + m[0].length)) markKey(m.index! + m[1].length);
  }
  for (const m of text.matchAll(/:[ \t]*PSK[ \t]+/gi)) markLoose(m.index! + m[0].length);
  // One failed closing-tag search per tag kind, not per repeated opener.
  const asciiLower = text.replace(/[A-Z]/g, (c) => c.toLowerCase()),
    missing = new Set<string>();
  const tags = /<(psk|keyMaterial|pre-shared-key)>/gi;
  let opening: RegExpExecArray | null;
  while ((opening = tags.exec(text))) {
    const tag = opening[1].toLowerCase();
    if (missing.has(tag)) continue;
    const start = opening.index + opening[0].length,
      close = `</${tag}>`,
      end = asciiLower.indexOf(close, start);
    if (end < 0) {
      missing.add(tag);
      continue;
    }
    const value = text.slice(start, end).trim();
    if (!isReference(value) && !/^\{\{[^{}]*\}\}$/.test(value)) mark(start, end - start);
    tags.lastIndex = end + close.length;
  }
  // DE ist/lautet and EN is are explicitly supported binding words. The
  // optional label context is bounded; whitespace is traversed once per run.
  for (const m of text.matchAll(/\b(?:PSK|Pre[ -]Shared[ -]Key)\b/gi)) {
    let pos = m.index! + m[0].length;
    if (text[pos] !== " " && text[pos] !== "\t") continue;
    while (text[pos] === " " || text[pos] === "\t") pos++;
    const limit = pos + 48;
    while (pos <= limit && pos < text.length) {
      const word = /^[^\s:]{1,49}/.exec(text.slice(pos, pos + 49));
      if (!word) break;
      const end = pos + word[0].length,
        verb = word[0].toLowerCase();
      if (verb === "ist" || verb === "lautet" || verb === "is") {
        let start = end;
        while (text[start] === " " || text[start] === "\t") start++;
        const colon = text[start] === ":";
        if (colon) {
          start++;
          while (text[start] === " " || text[start] === "\t") start++;
        }
        if (start > end || colon) markLoose(start);
        break;
      }
      pos = end;
      while (text[pos] === " " || text[pos] === "\t") pos++;
      if (pos === end) break;
    }
  }
}
