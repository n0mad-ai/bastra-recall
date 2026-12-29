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
import { PowerlineRenderer } from "../../packages/statusline/src/powerline.ts";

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
// Pace colours as PowerlineTheme resolves them for truecolor; restore is the segment fg.
const PAINT = { spent: SPENT, reserve: BLUE, mark: NEUTRAL, restore: FG };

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
  const out = formatPercentageWithBar(UNICODE_SYMBOLS, 50, "blocks-eighths", null, 20, 10, PAINT);
  assert.equal(vis(out), "██┃███" + " ".repeat(5) + " 50%");
  assert.equal(colours(out), "ss" + "n" + "sss" + "f".repeat(9));
});

test("headroom: the gap from fill to mark is blue, the rest is blank", () => {
  // 10% = 1 full cell; mark before cell 2, so cell 1 is headroom (blue)
  const out = formatPercentageWithBar(UNICODE_SYMBOLS, 10, "blocks-eighths", null, 20, 10, PAINT);
  assert.equal(vis(out), "██┃" + " ".repeat(8) + " 10%");
  assert.equal(colours(out), "sbn" + "f".repeat(12));
});

test("headroom: fill behind the mark, blue gap up to the mark, locked track after it", () => {
  // 20% of 10 cells = 2 full blocks; mark at 50% = before cell 5; cells 2..4 are headroom
  const out = formatPercentageWithBar(UNICODE_SYMBOLS, 20, "blocks-eighths", null, 50, 10, PAINT);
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
  const out = formatPercentageWithBar(UNICODE_SYMBOLS, 75, "blocks-eighths", null, 50, 28, PAINT, 7);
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
    weeklyPaceSpentFg: SPENT,
    weeklyPaceReserveFg: BLUE,
    weeklyPaceMarkFg: NEUTRAL,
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

// ---- Full status line: config pass-through and colour depth ------------------

const RENDER_ENV_KEYS = ["NO_COLOR", "FORCE_COLOR", "COLUMNS", "TERM", "COLORTERM", "CI"];

// Renders a status line whose only segment is the weekly pace view, through
// PowerlineRenderer (config → powerline-segments → renderWeekly → bar).
async function renderPaceLine(weekly, hook, { colorCompatibility = "truecolor", env = {}, theme = "dark" } = {}) {
  const config = structuredClone(DEFAULT_CONFIG);
  config.theme = theme;
  config.display.style = "powerline";
  config.display.charset = "unicode";
  config.display.colorCompatibility = colorCompatibility;
  config.display.autoWrap = false;
  config.display.lines = [{ segments: { weekly: { enabled: true, showIcon: false, ...weekly } } }];
  const saved = Object.fromEntries(RENDER_ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of RENDER_ENV_KEYS) delete process.env[k];
  Object.assign(process.env, env);
  try {
    return await new PowerlineRenderer(config).generateStatusline(hook);
  } finally {
    for (const k of RENDER_ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

const WEEK_START = new Date(2026, 10, 18, 0, 0, 0).getTime();
const RESETS_AT = (WEEK_START + 7 * 24 * 3600 * 1000) / 1000;
const HOUR = 3600 * 1000;
const DAY_PCT = 100 / 7;

function weeklyHook(used) {
  return { session_id: "pace", rate_limits: { seven_day: { used_percentage: used, resets_at: RESETS_AT } } };
}

// Half of the week has passed and the use is one day off an even pace: behind
// leaves a reserve before the mark, ahead draws fill past it. Only the part past
// the mark is visible without colours, so the pass-through tests use AHEAD.
const BEHIND_ONE_DAY = 50 - DAY_PCT;
const AHEAD_ONE_DAY = 50 + DAY_PCT;

test("pace line: barLength from the config sets the cell count", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: WEEK_START + 84 * HOUR });
  const hook = weeklyHook(AHEAD_ONE_DAY);
  // spanDays 2: the fill ends three quarters into the span = 15 of 20 cells
  const out = vis(await renderPaceLine({ displayStyle: "blocks-eighths", pace: true, barLength: 20 }, hook));
  assert.ok(out.includes("█".repeat(10) + "┃" + "█".repeat(5) + " ".repeat(5) + " 64%"), JSON.stringify(out));
});

test("pace line: spanDays from the config sets the span around the mark", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: WEEK_START + 84 * HOUR });
  const hook = weeklyHook(AHEAD_ONE_DAY);
  const line = (weekly) => renderPaceLine({ displayStyle: "blocks-eighths", pace: true, ...weekly }, hook).then(vis);
  // one day ahead: 1 of 1 span days past the mark, 1 of 2, 1 of 4
  assert.ok((await line({ barLength: 8, spanDays: 1 })).includes("████┃████ 64%"));
  assert.ok((await line({ barLength: 8, spanDays: 2 })).includes("████┃██   64%"));
  assert.ok((await line({ barLength: 8, spanDays: 4 })).includes("████┃█    64%"));
  // swapped values (4 cells over 8 span days) draw a different bar
  assert.ok((await line({ barLength: 4, spanDays: 8 })).includes("██┃▎  64%"));
});

test("pace line: sleep from the config stops the mark at night", async (t) => {
  // 06:00 after the first night, used = 6 of 168 hours. Without sleep that is an
  // even pace (fill ends at the mark); with sleep 23-7 no awake time has passed,
  // so the use is 6 h ahead: half a cell past the mark.
  t.mock.timers.enable({ apis: ["Date"], now: WEEK_START + 6 * HOUR });
  const hook = weeklyHook((100 * 6) / 168);
  const base = { displayStyle: "blocks-eighths", pace: true, barLength: 8 };
  assert.ok(vis(await renderPaceLine({ ...base, sleep: { start: 23, end: 7 } }, hook)).includes("████┃▌    4%"));
  assert.ok(vis(await renderPaceLine(base, hook)).includes("████┃     4%"));
});

const PACE_BEHIND = { displayStyle: "blocks-eighths", pace: true, barLength: 8 };

test("pace colours: NO_COLOR gives a pace bar without any escape sequence", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: WEEK_START + 84 * HOUR });
  const out = await renderPaceLine(PACE_BEHIND, weeklyHook(BEHIND_ONE_DAY), {
    colorCompatibility: "auto",
    env: { NO_COLOR: "1" },
  });
  assert.doesNotMatch(out, /\x1b/);
  assert.ok(out.includes("████┃     36%"));
});

test("pace colours: ansi depth uses basic colours only, ansi256 uses the 256 palette", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: WEEK_START + 84 * HOUR });
  const ansi = await renderPaceLine(PACE_BEHIND, weeklyHook(BEHIND_ONE_DAY), { colorCompatibility: "ansi" });
  assert.doesNotMatch(ansi, /\x1b\[[34]8;[25];/);
  assert.match(ansi, /\x1b\[34m██/);
  const ansi256 = await renderPaceLine(PACE_BEHIND, weeklyHook(BEHIND_ONE_DAY), { colorCompatibility: "ansi256" });
  assert.doesNotMatch(ansi256, /\x1b\[[34]8;2;/);
  // spent #565f89 → 103, reserve #7aa2f7 → 111, mark #c0caf5 → 189
  assert.match(ansi256, /\x1b\[38;5;103m██.*\x1b\[38;5;111m██.*\x1b\[38;5;189m┃/);
});

test("pace colours: truecolor keeps the spent, reserve and mark colours", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: WEEK_START + 84 * HOUR });
  const out = await renderPaceLine(PACE_BEHIND, weeklyHook(BEHIND_ONE_DAY));
  // every colour run closes with the dark theme's weekly fg #a0c4e8, so the label keeps it
  const weeklyFg = "\x1b[38;2;160;196;232m";
  assert.ok(
    out.includes(`${SPENT}██${weeklyFg}${BLUE}██${weeklyFg}${NEUTRAL}┃${weeklyFg}     36%`),
    JSON.stringify(out)
  );
});

test("#1790: an unusable config value counts as not set", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: WEEK_START + 84 * HOUR });
  const hook = weeklyHook(AHEAD_ONE_DAY);
  const line = (options) => renderPaceLine({ displayStyle: "blocks-eighths", pace: true, ...options }, hook);
  const unset = await line({});
  for (const options of [
    { sleep: { start: 23 } },
    { sleep: { end: 7 } },
    { sleep: { start: "23", end: "7" } },
    { sleep: { start: 23, end: 70 } },
    { sleep: { start: -1, end: 7 } },
    { sleep: true },
    { sleep: null },
    { barLength: "wide" },
    { barLength: null },
    { spanDays: "two" },
    { spanDays: null },
  ])
    assert.equal(await line(options), unset, JSON.stringify(options));
  assert.notEqual(await line({ sleep: { start: 0, end: 12 } }), unset, "a complete window still counts");
});

test("#1790: a clock change that skips midnight does not shift the sleep window of the days after it", () => {
  const previous = process.env.TZ;
  process.env.TZ = "America/Santiago"; // 2026-09-06 starts at 01:00
  try {
    assert.equal(new Date(2026, 8, 6).getHours(), 1, "the time zone data has the clock change");
    const start = new Date(2026, 8, 3, 12).getTime();
    const resetsAt = (start + 7 * 24 * HOUR) / 1000;
    const at = (day, hour, minute = 0) =>
      weeklyElapsedPct(resetsAt, new Date(2026, 8, day, hour, minute).getTime(), { start: 0, end: 6 });
    for (const day of [5, 7, 8, 9]) {
      for (const [hour, minute] of [
        [0, 30],
        [1, 0],
        [6, 0],
      ])
        assert.ok(
          Math.abs(at(day, hour, minute) - at(day, 0)) < 1e-9,
          `September ${day}, ${hour}:${minute}: mark moved`
        );
      assert.ok(at(day, 7) > at(day, 6), `the mark moves by day on September ${day}`);
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
