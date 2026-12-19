// Images and video clips in a task report (Daniel 19.12.2026): an agent uploads the file to the
// daemon (task-report-media.ts) and writes `![caption](/ui/report-media/<id>)` on a line of its own.
// The reader shows that line as a block: an image as a link to itself at full size in a new tab, an
// MP4 clip with the browser's controls, the caption below either in muted text. Only the report
// reader passes this to the Markdown renderer; a line that is not exactly one such medium stays the
// paragraph it always was (tasks-reports-model.js mediaOf). Styles: css/tasks-report-media.css.
import { h } from "../dom.js";
import { t } from "../i18n.js";
import { mediaOf } from "./tasks-reports-model.js";

function mediaFigure({ caption, url, video }) {
  let media = null;
  // the file is gone (or never was): say so in place of the empty frame
  const gone = () => media.replaceWith(h("span.tk-rep__miss", { text: t("tk.rep.mediaMissing") }));
  media = video
    ? h("video", {
        src: url,
        controls: true,
        preload: "metadata",
        "aria-label": caption || null,
        on: { error: gone },
      })
    : h(
        "a",
        { href: url, target: "_blank", rel: "noopener" },
        h("img", { src: url, alt: caption, loading: "lazy", on: { error: gone } })
      );
  return h("figure.tk-rep__media", null, media, caption ? h("figcaption", { text: caption }) : null);
}

/** The media of the last rendering, by name and caption. A rebuilt reader (a note, a mark, a live
 *  update) takes the same elements again, so a playing clip keeps playing and no image loads twice;
 *  another report starts afresh. */
let lastMedia = new Map();

/** For one rendering of a report: line → its media block, or null for every other line. */
export function mediaPass() {
  const previous = lastMedia,
    next = new Map();
  lastMedia = next;
  return (line) => {
    const m = mediaOf(line);
    if (!m) return null;
    const key = `${m.name}\n${m.caption}`;
    const el = previous.get(key)?.shift() ?? mediaFigure(m);
    next.set(key, [...(next.get(key) ?? []), el]);
    return el;
  };
}
