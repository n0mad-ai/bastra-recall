// The open report follows the agent's progress notes (#1756): a read that failed once, or that the
// user's own note overtook, is made up for by the next poll although the list itself is unchanged,
// and a note being written stays as it is. Harness: webui-report-view.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ID, REPORTS, view } from "./webui-report-view.js";

const note = (id: number, text: string, progress?: string) => ({
  id: `00000000-0000-4000-9000-00000000000${id}`,
  anchor: { kind: "paragraph", index: 1, excerpt: "Erster Absatz." },
  text,
  created_at: 5,
  ...(progress ? { progress } : {}),
});
const listed = (revision: string) =>
  REPORTS.map((r) => (r.id === ID(1) ? { ...r, note_progress_revision: revision } : r));
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** The view with report 1 open; `daemon.read` answers its later reads. */
async function opened() {
  const { v, context, updateReports } = await view([note(1, "Frage", "alt")]);
  await v.openReport(ID(1));
  const daemon = { reads: 0, read: async (): Promise<unknown> => ({}) };
  const api = context.api as (name: string, input: unknown) => Promise<unknown>;
  context.api = (name: string, input: unknown) => {
    if (name !== "report_read") return api(name, input);
    daemon.reads++;
    return daemon.read();
  };
  const poll = async (revision: string) => {
    updateReports(listed(revision));
    await settle();
  };
  const shown = () => v.R.notes.map((n: { progress?: string }) => n.progress);
  return { v, daemon, poll, shown };
}
const fresh = async () => ({ body: "Erster Absatz.", notes: [note(1, "Frage", "neu")] });

test("#1756: a progress read that fails once is repeated by the next poll with the same list", async () => {
  const { v, daemon, poll, shown } = await opened();
  assert.deepEqual([...shown()], ["alt"]);
  v.notesUi.open({ kind: "paragraph", index: 1, excerpt: "Erster Absatz." });
  v.R.edit.draft.text = "angefangen";
  const draft = v.R.edit;

  daemon.read = async () => Promise.reject(new Error("offline"));
  await poll("r2");
  assert.deepEqual([...shown()], ["alt"]);
  daemon.read = fresh;
  await poll("r2");
  assert.deepEqual([...shown()], ["neu"]);
  assert.equal(v.R.edit, draft, "the note being written stays open");
  assert.equal(v.R.edit.draft.text, "angefangen");

  await poll("r2");
  assert.equal(daemon.reads, 2, "up to date: no further read");
});

test("#1756: a progress read overtaken by the user's own note is repeated, one read at a time", async () => {
  const { v, daemon, poll, shown } = await opened();
  let answer!: (value: unknown) => void;
  daemon.read = () => new Promise((resolve) => (answer = resolve));
  await poll("r2");
  await poll("r2");
  assert.equal(daemon.reads, 1, "the read under way is not doubled");
  v.R.notes = [...v.R.notes]; // storeNote replaces the list while the read runs
  answer(await fresh());
  await settle();
  assert.deepEqual([...shown()], ["alt"], "the older answer does not replace the user's note");
  daemon.read = fresh;
  await poll("r2");
  assert.deepEqual([...shown()], ["neu"]);
});
