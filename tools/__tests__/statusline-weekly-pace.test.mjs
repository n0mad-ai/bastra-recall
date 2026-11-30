// Weekly pace view: time mark, sleep window, span around the mark, 1/8-cell fill, spent and reserve colours.
import test from "node:test";
import assert from "node:assert/strict";
import {
  weeklyElapsedPct,
  windowPositions,
  formatPercentageWithBar,
} from "../../packages/statusline/src/segments/renderer-bars.ts";
import { SegmentRenderer } from "../../packages/statusline/src/segments/renderer.ts";
import { DEFAULT_CONFIG } from "../../packages/statusline/src/config/defaults.ts";

const UNICODE_SYMBOLS = {
  bar_filled: "▪",
  bar_empty: "▫",
};

test("weeklyElapsedPct: 6 of 168 hours is about 3.57%", () => {
  const nowMs = 1_000_000_000_000;
  const resetsAtSec = nowMs / 1000 + 162 * 3600;
  const pct = weeklyElapsedPct(resetsAtSec, nowMs);
  assert.ok(Math.abs(pct - (100 * 6) / 168) < 1e-9, `got ${pct}`);
});

test("weeklyElapsedPct: clamps to 0..100", () => {
  const nowMs = 1_000_000_000_000;
  assert.equal(weeklyElapsedPct(nowMs / 1000 + 10 * 24 * 3600, nowMs), 0);
  assert.equal(weeklyElapsedPct(nowMs / 1000 - 3600, nowMs), 100);
});

test("formatPercentageWithBar: unicode bar gets ┃ at the time position", () => {
  const out = formatPercentageWithBar(
    UNICODE_SYMBOLS,
    7,
    "bar",
    "6h",
    weeklyElapsedPct(1_000_000_000 + 162 * 3600, 1_000_000_000_000)
  );
  assert.equal(out, "┃▪▫▫▫▫▫▫▫▫▫ 7% (6h)");
});

test("formatPercentageWithBar: without elapsedPct the output is unchanged", () => {
  const out = formatPercentageWithBar(UNICODE_SYMBOLS, 7, "bar", "6h");
  assert.equal(out, "▪▫▫▫▫▫▫▫▫▫ 7% (6h)");
});

test("formatPercentageWithBar: ASCII bar gets | instead of ┃", () => {
  const asciiSymbols = {
    bar_filled: "=",
    bar_empty: "-",
  };
  const out = formatPercentageWithBar(asciiSymbols, 50, "bar", null, 100);
  assert.equal(out, "==========| 50%");
});

test("formatPercentageWithBar: cellCount 28 gives 28 cells, mark at 1/28 of the window", () => {
  // 7% of 28 cells = 2 filled; 3.57% of the window = 1 cell → mark after the first cell
  const elapsed = (100 * 6) / 168;
  const out = formatPercentageWithBar(UNICODE_SYMBOLS, 7, "bar", "6h", elapsed, 28);
  const bar = out.split(" ")[0];
  assert.equal(Array.from(bar).length, 29);
  assert.equal(bar, "▪┃▪" + "▫".repeat(26));
});

test("blocks-eighths: 8% of 28 cells = 2 full blocks + a quarter block", () => {
  // 8% of 224 eighths = 18 eighths → 2 full cells, 2/8 partial (▎)
  const out = formatPercentageWithBar(UNICODE_SYMBOLS, 8, "blocks-eighths", null, null, 28);
  assert.equal(out, "██▎" + " ".repeat(25) + " 8%");
});

test("blocks-eighths: mark sits between cells on the fine bar", () => {
  const elapsed = (100 * 6) / 168;
  const out = formatPercentageWithBar(UNICODE_SYMBOLS, 8, "blocks-eighths", null, elapsed, 28);
  assert.equal(out, "█┃█▎" + " ".repeat(25) + " 8%");
});

test("blocks-eighths: 0% is all empty, 100% is all full", () => {
  assert.equal(formatPercentageWithBar(UNICODE_SYMBOLS, 0, "blocks-eighths", null, null, 28), " ".repeat(28) + " 0%");
  assert.equal(
    formatPercentageWithBar(UNICODE_SYMBOLS, 100, "blocks-eighths", null, null, 28),
    "█".repeat(28) + " 100%"
  );
});

const PINK = "\x1b[38;2;247;118;142m";
const FG = "\x1b[38;2;1;2;3m";
const BLUE = "\x1b[38;2;122;162;247m";
const NEUTRAL = "\x1b[38;2;192;202;245m";
const SPENT = "\x1b[38;2;86;95;137m";

// Visible characters only, colour escapes removed.
function vis(s) {
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}

// One letter per visible character: n = time mark, s = spent (dark), b = reserve (blue),
// r = red (must not appear), f = segment fg.
function colours(s) {
  const map = { [NEUTRAL]: "n", [SPENT]: "s", [PINK]: "r", [BLUE]: "b", [FG]: "f" };
  const letters = [];
  let cur = "f";
  for (const tok of s.match(/\x1b\[[0-9;]*m|[\s\S]/gu) ?? []) {
    if (tok.startsWith("\x1b")) cur = map[tok] ?? "f";
    else letters.push(cur);
  }
  return letters.join("");
}

test("overspend: cells past the mark are spent-dark, the same as the rest of the spend", () => {
  // 50% of 10 cells = 5 full blocks; mark at 20% = before cell 2, so cells 2..4 are over pace
  const out = formatPercentageWithBar(UNICODE_SYMBOLS, 50, "blocks-eighths", null, 20, 10, FG);
  assert.equal(vis(out), "██┃███" + " ".repeat(5) + " 50%");
  assert.equal(colours(out), "ss" + "n" + "sss" + "f".repeat(9));
});

test("headroom: the gap from fill to mark is blue, the rest is blank", () => {
  // 10% = 1 full cell; mark before cell 2, so cell 1 is headroom (blue)
  const out = formatPercentageWithBar(UNICODE_SYMBOLS, 10, "blocks-eighths", null, 20, 10, FG);
  assert.equal(vis(out), "██┃" + " ".repeat(8) + " 10%");
  assert.equal(colours(out), "sbn" + "f".repeat(12));
});

test("headroom: fill behind the mark, blue gap up to the mark, locked track after it", () => {
  // 20% of 10 cells = 2 full blocks; mark at 50% = before cell 5; cells 2..4 are headroom
  const out = formatPercentageWithBar(UNICODE_SYMBOLS, 20, "blocks-eighths", null, 50, 10, FG);
  assert.equal(vis(out), "█████┃" + " ".repeat(5) + " 20%");
  assert.equal(colours(out), "ss" + "bbb" + "n" + "f".repeat(9));
});

test("sleep: at 06:00 after a night of sleep the mark has not moved", () => {
  const weekStart = new Date(2026, 10, 18, 0, 0, 0).getTime();
  const resetsAt = (weekStart + 7 * 24 * 3600 * 1000) / 1000;
  const now = weekStart + 6 * 3600 * 1000;
  assert.equal(weeklyElapsedPct(resetsAt, now, { start: 23, end: 7 }), 0);
});

test("sleep: sleeping hours leave the scale, awake hours are measured against awake time", () => {
  const weekStart = new Date(2026, 10, 18, 0, 0, 0).getTime();
  const resetsAt = (weekStart + 7 * 24 * 3600 * 1000) / 1000;
  const now = weekStart + 12 * 3600 * 1000;
  // first 12 h: 7 h asleep, 5 h awake; the week has 168 - 56 = 112 awake hours
  assert.ok(Math.abs(weeklyElapsedPct(resetsAt, now, { start: 23, end: 7 }) - (5 / 112) * 100) < 1e-6);
  // without a sleep window the same moment is 12 of 168 hours
  assert.ok(Math.abs(weeklyElapsedPct(resetsAt, now) - (12 / 168) * 100) < 1e-9);
});

test("window: the mark sits at the centre, the span is two days on each side", () => {
  const day = 100 / 7;
  assert.ok(Math.abs(windowPositions(7, 7, 2).barPct - 50) < 1e-9);
  assert.ok(Math.abs(windowPositions(7 + 2 * day, 7, 2).barPct - 100) < 1e-9);
  assert.ok(Math.abs(windowPositions(7 - 2 * day, 7, 2).barPct - 0) < 1e-9);
  assert.equal(windowPositions(100, 7, 2).barPct, 100);
  assert.equal(windowPositions(7, 7, 2).markPct, 50);
});

test("window: fill exactly on the mark has no colour, the rest of the span is blank", () => {
  // used = elapsed: fill ends at the centre cell (14 of 28)
  const out = formatPercentageWithBar(UNICODE_SYMBOLS, 50, "blocks-eighths", null, 50, 28, undefined, 7);
  assert.equal(out, "█".repeat(14) + "┃" + " ".repeat(14) + " 7%");
});

test("window: a lead inside the span is spent-dark, no red", () => {
  // fill at 75% of the span: 21 cells, mark at cell 14, so cells 14..20 are past the mark
  const out = formatPercentageWithBar(UNICODE_SYMBOLS, 75, "blocks-eighths", null, 50, 28, FG, 7);
  assert.equal(vis(out), "█".repeat(14) + "┃" + "█".repeat(7) + " ".repeat(7) + " 7%");
  assert.equal(colours(out), "s".repeat(14) + "n" + "s".repeat(7) + "f".repeat(10));
});

test("overspend: without a restore colour nothing is painted", () => {
  const out = formatPercentageWithBar(UNICODE_SYMBOLS, 50, "blocks-eighths", null, 20, 10);
  assert.equal(out, "██┃███" + " ".repeat(5) + " 50%");
});

test("renderWeekly: without pace the segment is unchanged; with pace it draws the window", () => {
  const colors = {
    weeklyBg: "BG",
    weeklyFg: FG,
    weeklyBold: false,
    contextWarningBg: "WBG",
    contextWarningFg: "WFG",
    contextWarningBold: false,
  };
  const r = new SegmentRenderer(DEFAULT_CONFIG, { ...UNICODE_SYMBOLS, weekly_cost: "W" });
  const nowSec = Date.now() / 1000;
  // half of the week elapsed, 30% used: one day behind an even pace
  const hook = { rate_limits: { seven_day: { used_percentage: 30, resets_at: nowSec + 3.5 * 24 * 3600 } } };
  const plain = r.renderWeekly(hook, colors, { enabled: true, displayStyle: "blocks" });
  assert.doesNotMatch(plain.text, /┃/);
  const paced = r.renderWeekly(hook, colors, {
    enabled: true,
    displayStyle: "blocks-eighths",
    pace: true,
    barLength: 28,
    showIcon: false,
  });
  assert.equal(paced.bgColor, "BG");
  assert.match(vis(paced.text), /┃/);
  assert.match(vis(paced.text), / 30%$/);
  assert.match(colours(paced.text), /s+b+n/);
});
