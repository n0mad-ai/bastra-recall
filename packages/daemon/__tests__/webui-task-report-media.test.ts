// Images and video clips in a task report's reader (Daniel 19.12.2026): a line that is exactly one
// medium of the daemon's report media route becomes a block (image as a link to itself, MP4 with
// controls, caption below); everything else renders as before, in the report reader and in every
// other reader, and the question status reads a media line as no question.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { Node_, h } from "./webui-report-dom.js";
import { questionCheck, asksOwner } from "../src/task-report-status.js";
import { mediaNamesIn, mediaOf } from "../webui/app/js/sections/tasks-reports-model.js";

const read = (path: string) => readFile(new URL(`../webui/app/js/${path}`, import.meta.url), "utf8");
const strip = (src: string) => src.replace(/^import [\s\S]*?;$/gm, "").replace(/^export /gm, "");
const join = async (files: string[]) => (await Promise.all(files.map(read))).map(strip).join("\n");

type Md = (md: string, onLink: (id: string) => void, opts?: { media?: (line: string) => Node_ | null }) => Node_[];
async function modules(): Promise<{ markdown: Md; mediaPass: () => (line: string) => Node_ | null }> {
  const markdown = runInNewContext(
    `${await join(["views/inline-scan.js", "views/code-lines.js", "views/markdown.js"])}\nmarkdown`,
    { h, vault: () => ({ byId: new Map() }) }
  );
  const mediaPass = runInNewContext(
    `${await join(["views/code-lines.js", "sections/tasks-reports-model.js", "sections/tasks-report-media.js"])}\nmediaPass`,
    { h, t: (key: string) => key }
  );
  return { markdown, mediaPass };
}

function html(n: Node_): string {
  if (n.nodeType === 3) return n.textContent;
  const tag = n.tagName.toLowerCase();
  const attrs = Object.entries(n.attrs)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => ` ${k}="${v}"`)
    .join("");
  const cls = n.className ? ` class="${n.className}"` : "";
  const on = Object.keys(n.listeners).length ? ` on="${Object.keys(n.listeners).sort().join(",")}"` : "";
  return `<${tag}${cls}${attrs}${on}>${n.own}${n.children.map(html).join("")}</${tag}>`;
}

const IMG = "/ui/report-media/rm-0123456789abcdef.png";
const MP4 = "/ui/report-media/rm-fedcba9876543210.mp4";

test("an image line becomes a figure: a link to the image in a new tab, lazy, alt and caption", async () => {
  const { markdown, mediaPass } = await modules();
  const [fig] = markdown(`![Startseite nach dem Umbau](${IMG})`, () => {}, { media: mediaPass() });
  assert.equal(
    html(fig),
    `<figure class="tk-rep__media"><a href="${IMG}" rel="noopener" target="_blank">` +
      `<img alt="Startseite nach dem Umbau" loading="lazy" src="${IMG}" on="error"></img></a>` +
      `<figcaption>Startseite nach dem Umbau</figcaption></figure>`
  );
});

test("an MP4 line becomes a video with controls and metadata preload; no caption without alt text", async () => {
  const { markdown, mediaPass } = await modules();
  const media = mediaPass();
  const [clip, bare] = markdown(`![Ablauf beim Speichern](${MP4})\n\n![](${IMG})`, () => {}, { media });
  assert.equal(
    html(clip),
    `<figure class="tk-rep__media"><video aria-label="Ablauf beim Speichern" controls="true" preload="metadata" src="${MP4}" on="error"></video>` +
      `<figcaption>Ablauf beim Speichern</figcaption></figure>`
  );
  assert.equal(bare.children.length, 1, "no empty caption");
});

test("a medium that fails to load says so in its place; the caption stays", async () => {
  const { markdown, mediaPass } = await modules();
  const [fig] = markdown(`![Bild](${IMG})`, () => {}, { media: mediaPass() });
  const img = fig.all().find((n) => n.tagName === "IMG")!;
  for (const fn of img.listeners.error) fn();
  assert.equal(
    html(fig),
    `<figure class="tk-rep__media"><span class="tk-rep__miss">tk.rep.mediaMissing</span><figcaption>Bild</figcaption></figure>`
  );
});

// Lines that are not exactly one medium of the report media route on a line of its own.
const NOT_MEDIA_LINES = [
  "![extern](https://example.org/a.png)",
  "![data](data:image/png;base64,iVBORw0KGgo=)",
  "![kurz](/ui/report-media/rm-0123.png)",
  "![groß](/ui/report-media/rm-0123456789ABCDEF.png)",
  "![svg](/ui/report-media/rm-0123456789abcdef.svg)",
  "![weg](/ui/report-media/../tasks.json)",
  "![fremd](/ui/backdrop/up-0123456789abcdef)",
  `Text davor ![inline](${IMG})`,
  `![danach](${IMG}) und Text`,
  `- ![in einer Liste](${IMG})`,
  `# ![in einer Überschrift](${IMG})`,
  `<img src="${IMG}">`,
];
// ... plus a medium in fenced and in indented code: code stays code
const NOT_MEDIA = [...NOT_MEDIA_LINES, "```", `![im Code](${IMG})`, "```", `    ![eingerückter Code](${IMG})`].join(
  "\n\n"
);

test("every other line renders exactly as without media, in the report reader too", async () => {
  const { markdown, mediaPass } = await modules();
  const plain = markdown(NOT_MEDIA, () => {}).map(html);
  const withMedia = markdown(NOT_MEDIA, () => {}, { media: mediaPass() }).map(html);
  assert.deepEqual(withMedia, plain);
  assert.ok(!withMedia.some((x) => x.includes("<figure")));
});

test("readers without the switch (memory reader, agent window) keep a media line as the paragraph it was", async () => {
  const { markdown } = await modules();
  assert.deepEqual(
    Array.from(
      markdown(`![Bild](${IMG})`, () => {}),
      html
    ),
    [`<p>![Bild](${IMG})</p>`]
  );
});

test("a rebuilt reader takes the same media elements again, so a playing clip keeps playing", async () => {
  const { markdown, mediaPass } = await modules();
  const body = `![a](${MP4})\n\n![b](${IMG})\n\n![b](${IMG})`;
  const first = markdown(body, () => {}, { media: mediaPass() });
  const second = markdown(body, () => {}, { media: mediaPass() });
  assert.equal(second[0], first[0]);
  assert.equal(second[1], first[1]);
  assert.equal(second[2], first[2]);
  assert.notEqual(second[1], second[2], "the same medium twice is two elements");
  const other = markdown(`![x](${IMG})`, () => {}, { media: mediaPass() });
  assert.notEqual(other[0], first[1], "another caption is another element");
});

test("mediaOf and mediaNamesIn accept only the server's names", () => {
  assert.deepEqual(mediaOf(`  ![ Ein Bild ](${IMG})`), {
    caption: "Ein Bild",
    name: "rm-0123456789abcdef.png",
    url: IMG,
    video: false,
  });
  assert.equal(mediaOf(`![x](${MP4})`)?.video, true);
  for (const line of NOT_MEDIA_LINES) assert.equal(mediaOf(line), null, line);
  assert.deepEqual([...mediaNamesIn(`Text ${IMG} und ![x](${MP4})\n${IMG}\n/ui/report-media/rm-123.png`)].sort(), [
    "rm-0123456789abcdef.png",
    "rm-fedcba9876543210.mp4",
  ]);
});

test("question status: a media line is no question, a marker right under it stays text and is hinted", () => {
  const body = `![Screenshot](${IMG})\n[? Behalten | Entfernen]`;
  assert.equal(asksOwner(body), false);
  assert.deepEqual(questionCheck(body), { asks: 0, unread: ["[? Behalten | Entfernen]"] });
  // a question beside a medium keeps its buttons
  const asked = `![Screenshot](${IMG})\n\nSo lassen? [? Ja | Nein]`;
  assert.equal(asksOwner(asked), true);
  assert.deepEqual(questionCheck(asked), { asks: 1, unread: [] });
});
