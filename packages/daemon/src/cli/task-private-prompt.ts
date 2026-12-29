/** Hidden owner input from the controlling terminal, never argv/env/stdin. */
import { openSync } from "node:fs";
import { ReadStream, WriteStream } from "node:tty";

/** What a hidden prompt makes of the keys: `feed` takes each piece as the terminal delivers it. */
export interface HiddenInput {
  feed(chunk: Buffer): "more" | "done" | "cancelled";
  value(): string;
}

/** The Owner token: only its own characters count, anything else is ignored. */
export function tokenInput(): HiddenInput {
  let value = "";
  return {
    feed(chunk) {
      for (const char of chunk.toString("utf8")) {
        if (char === "\u0003" || char === "\u0004") return "cancelled";
        if (char === "\r" || char === "\n") return "done";
        if (char === "\u007f") value = value.slice(0, -1);
        else if (/^[A-Za-z0-9_-]$/.test(char) && value.length < 1024) value += char;
      }
      return "more";
    },
    value: () => value,
  };
}

export async function taskPrivatePrompt(label: string, keys: HiddenInput = tokenInput()): Promise<string> {
  if (!process.stdin.isTTY) throw new Error("Owner input requires an interactive terminal");
  const fd = openSync("/dev/tty", "r+");
  const input = new ReadStream(fd);
  const output = new WriteStream(openSync("/dev/tty", "w"));
  input.setRawMode(true);
  output.write(label);
  input.resume();
  return new Promise((resolve, reject) => {
    const finish = (error?: Error) => {
      input.setRawMode(false);
      input.pause();
      output.end("\n");
      input.destroy();
      if (error) reject(error);
      else resolve(keys.value());
    };
    input.on("data", (chunk: Buffer) => {
      const state = keys.feed(chunk);
      if (state === "cancelled") finish(new Error("Owner input cancelled"));
      else if (state === "done") finish();
    });
    input.on("error", finish);
  });
}
