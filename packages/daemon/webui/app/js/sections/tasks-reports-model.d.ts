/** Types of the part of tasks-reports-model.js the daemon reads: the question status (task-report-status.ts)
 *  and the report media (task-report-media.ts, task-reports.ts). */
export type ReportBlock = { kind: "md"; text: string } | { kind: "table"; head: string[]; rows: string[][] };

export function reportBlocks(md: unknown): ReportBlock[];
export function askOf(text: string, previous?: string): { question: string; options: string[]; at: number } | null;
export const OPTION_MAX: number;
export const MEDIA_NAME: RegExp;
export function mediaOf(line: string): { caption: string; name: string; url: string; video: boolean } | null;
export function mediaNamesIn(text: string): Set<string>;
