/**
 * #1744 — the keys of a hidden account password prompt. The browser submits the
 * password exactly as typed or pasted, so nothing is dropped or cut here: format
 * characters (zero-width joiner, soft hyphen) stay, and the length is judged by
 * uiPasswordProblem, which refuses instead of shortening.
 */
import { StringDecoder } from "node:string_decoder";
import type { HiddenInput } from "./task-private-prompt.js";

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function accountPasswordInput(): HiddenInput {
  // A character may arrive split over two chunks.
  const decoder = new StringDecoder("utf8");
  let value = "";
  return {
    feed(chunk) {
      for (const char of decoder.write(chunk)) {
        if (char === "\u0003" || char === "\u0004") return "cancelled";
        if (char === "\r" || char === "\n") return "done";
        // Backspace takes back a whole visible character, a composed emoji included.
        if (char === "\u007f" || char === "\b")
          value = [...graphemes.segment(value)]
            .slice(0, -1)
            .map((s) => s.segment)
            .join("");
        else value += char;
      }
      return "more";
    },
    value: () => value,
  };
}
