// Progress-bar drawing shared by the gauge segments (context, block, weekly)
// of SegmentRenderer (#1039). Pure: the only renderer state a bar needs is the
// symbol set, passed in by the caller.

import type { BarDisplayStyle, PowerlineSymbols } from "./renderer-types";
import { hexToAnsi } from "../utils/colors";

interface BarStyleDef {
  filled: string;
  empty: string;
  cap?: string;
  marker?: string;
}

const BAR_STYLES: Record<string, BarStyleDef> = {
  ball: { filled: "─", empty: "─", marker: "●" },
  blocks: { filled: "█", empty: "░" },
  "blocks-line": { filled: "█", empty: "─" },
  capped: { filled: "━", empty: "┄", cap: "╸" },
  dots: { filled: "●", empty: "○" },
  filled: { filled: "■", empty: "□" },
  geometric: { filled: "▰", empty: "▱" },
  line: { filled: "━", empty: "┄" },
  squares: { filled: "◼", empty: "◻" },
};

export function buildBar(s: BarStyleDef, filledCount: number, emptyCount: number, barLength: number): string {
  if (s.marker) {
    const pos = Math.min(filledCount, barLength - 1);
    return s.filled.repeat(pos) + s.marker + s.empty.repeat(barLength - pos - 1);
  }
  if (s.cap) {
    if (filledCount === 0) {
      return s.cap + s.empty.repeat(barLength - 1);
    }
    if (filledCount >= barLength) {
      return s.filled.repeat(barLength);
    }
    return s.filled.repeat(filledCount - 1) + s.cap + s.empty.repeat(emptyCount);
  }
  return s.filled.repeat(filledCount) + s.empty.repeat(emptyCount);
}

export function resolveBarStyleDef(symbols: PowerlineSymbols, style: string): BarStyleDef | null {
  return style === "bar" ? { filled: symbols.bar_filled, empty: symbols.bar_empty } : (BAR_STYLES[style] ?? null);
}

const WEEK_MS = 7 * 24 * 3600 * 1000;

// Local sleep window in hours, e.g. { start: 23, end: 7 } for 23:00 to 07:00.
// Equal start and end means no sleep.
export interface SleepWindow {
  start: number;
  end: number;
}

// Milliseconds of [a, b) that fall inside the sleep window, in local time.
// A window that starts after it ends (23 to 7) crosses midnight.
function sleepOverlapMs(a: number, b: number, sleep: SleepWindow): number {
  if (b <= a || sleep.start === sleep.end) return 0;
  const wraps = sleep.start > sleep.end;
  let total = 0;
  const day = new Date(a);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - 1);
  while (day.getTime() < b) {
    const y = day.getFullYear();
    const m = day.getMonth();
    const d = day.getDate();
    const from = new Date(y, m, d, sleep.start).getTime();
    const to = new Date(y, m, d + (wraps ? 1 : 0), sleep.end).getTime();
    total += Math.max(0, Math.min(b, to) - Math.max(a, from));
    day.setDate(d + 1);
  }
  return total;
}

// Share of the 7-day weekly window already elapsed, in percent 0..100. The window
// ends at resets_at (epoch seconds from rate_limits.seven_day). With a sleep window,
// sleeping hours are left out: the mark stands still at night.
export function weeklyElapsedPct(resetsAtSec: number, nowMs: number = Date.now(), sleep?: SleepWindow | null): number {
  const startMs = resetsAtSec * 1000 - WEEK_MS;
  const endMs = resetsAtSec * 1000;
  const now = Math.min(endMs, Math.max(startMs, nowMs));
  if (!sleep) return ((now - startMs) / WEEK_MS) * 100;
  const awakeTotal = WEEK_MS - sleepOverlapMs(startMs, endMs, sleep);
  const awakeElapsed = now - startMs - sleepOverlapMs(startMs, now, sleep);
  if (awakeTotal <= 0) return 0;
  return Math.min(100, Math.max(0, (awakeElapsed / awakeTotal) * 100));
}

// Positions for a bar that shows only a span around the time mark: `spanDays` on
// each side of now, in quota share (one day is 1/7 of the week). The mark sits at
// the centre (50). The fill maps into 0..100 and is clamped, so anything further
// out than the span runs to the bar's edge.
export function windowPositions(
  usedPct: number,
  elapsedPct: number,
  spanDays = 2
): { barPct: number; markPct: number } {
  const half = spanDays * (100 / 7);
  if (half <= 0) {
    return { barPct: usedPct > elapsedPct ? 100 : usedPct < elapsedPct ? 0 : 50, markPct: 50 };
  }
  const lo = elapsedPct - half;
  const barPct = Math.min(100, Math.max(0, ((usedPct - lo) / (2 * half)) * 100));
  return { barPct, markPct: 50 };
}

// Time marker: ASCII bars get an ASCII pipe, other bars a thin vertical bar.
function paceMarkFor(s: BarStyleDef): string {
  return /^[\x20-\x7e]+$/.test(s.filled) ? "|" : "┃";
}

// Left-aligned partial blocks: index 0 = 1/8 cell, index 6 = 7/8 cell.
const EIGHTHS = ["▏", "▎", "▍", "▌", "▋", "▊", "▉"];

// Cells for the 1/8-step fill: full blocks, one partial block, then blank cells.
// Blank empties (not shaded) keep the fill solid.
function eighthsCells(pct: number, barLength: number): { glyphs: string[]; filled: boolean[] } {
  const total = barLength * 8;
  const eighths = Math.max(0, Math.min(total, Math.round((pct / 100) * total)));
  const full = Math.floor(eighths / 8);
  const rest = eighths % 8;
  const glyphs: string[] = [];
  for (let i = 0; i < barLength; i++) {
    if (i < full) glyphs.push("█");
    else if (i === full && rest > 0) glyphs.push(EIGHTHS[rest - 1] ?? " ");
    else glyphs.push(" ");
  }
  return { glyphs, filled: glyphs.map((g) => g !== " ") };
}

// Spent: fill up to and past the time mark. Darker than the mark, so the spend reads as a weight.
const SPENT_FG = hexToAnsi("#565f89", false);
// Reserve: the time mark is past the fill, so this much can still be spent without
// leaving pace. The opposite of overspend, so blue.
const HEADROOM_FG = hexToAnsi("#7aa2f7", false);
// Time mark. Light, so it stays visible against both spent and reserve.
const NEUTRAL_FG = hexToAnsi("#c0caf5", false);

type CellClass = "fill" | "over" | "headroom" | "track";

// Draws the locked track (every cell) with the time mark in front of cell `at`.
// Spent (the fill, before and past the mark) is dark, the gap from the fill end
// to the mark is blue (drawn with fillGlyph), the rest is blank.
// restoreSgr is the segment's own fg and closes every colour run; without it
// nothing is coloured.
function paintBar(
  glyphs: string[],
  filled: boolean[],
  elapsedPct: number | null | undefined,
  mark: string,
  fillGlyph: string,
  restoreSgr?: string
): string {
  if (elapsedPct == null) return glyphs.join("");
  const n = glyphs.length;
  const at = Math.round((Math.min(100, Math.max(0, elapsedPct)) / 100) * n);
  const fillEnd = filled.lastIndexOf(true) + 1;
  const cls = (i: number): CellClass => (i < fillEnd ? (i < at ? "fill" : "over") : i < at ? "headroom" : "track");
  const glyphAt = (i: number): string => (cls(i) === "headroom" ? fillGlyph : (glyphs[i] ?? " "));
  if (restoreSgr === undefined) {
    const cells = Array.from({ length: n }, (_, i) => glyphAt(i));
    return [...cells.slice(0, at), mark, ...cells.slice(at)].join("");
  }
  const close = restoreSgr;
  const colourOf = (c: CellClass): string | null =>
    c === "fill" || c === "over" ? SPENT_FG : c === "headroom" ? HEADROOM_FG : null;
  let out = "";
  let open: string | null = null;
  for (let i = 0; i <= n; i++) {
    if (i === at) {
      if (open !== null) {
        out += close;
        open = null;
      }
      out += NEUTRAL_FG + mark + close;
    }
    if (i === n) break;
    const want = colourOf(cls(i));
    if (want !== open) {
      if (open !== null) out += close;
      if (want !== null) out += want;
      open = want;
    }
    out += glyphAt(i);
  }
  if (open !== null) out += close;
  return out;
}

export function formatPercentageWithBar(
  symbols: PowerlineSymbols,
  pct: number,
  displayStyle?: BarDisplayStyle,
  timeStr?: string | null,
  elapsedPct?: number | null,
  cellCount = 10,
  restoreSgr?: string,
  labelPct?: number
): string {
  const style = displayStyle ?? "text";
  const barLength = Math.max(1, Math.min(60, Math.round(cellCount)));
  let bar: string | null = null;

  if (style === "blocks-eighths") {
    const { glyphs, filled } = eighthsCells(pct, barLength);
    bar = paintBar(glyphs, filled, elapsedPct, "┃", "█", restoreSgr);
  } else {
    const barStyleDef = resolveBarStyleDef(symbols, style);
    if (barStyleDef) {
      const filledCount = Math.round((pct / 100) * barLength);
      const emptyCount = barLength - filledCount;
      const glyphs = Array.from(buildBar(barStyleDef, filledCount, emptyCount, barLength));
      const filled = glyphs.map((_, i) => i < filledCount);
      bar = paintBar(glyphs, filled, elapsedPct, paceMarkFor(barStyleDef), barStyleDef.filled, restoreSgr);
    }
  }

  const label = labelPct ?? pct;
  if (bar === null) return timeStr ? `${label}% (${timeStr})` : `${label}%`;
  return timeStr ? `${bar} ${label}% (${timeStr})` : `${bar} ${label}%`;
}
