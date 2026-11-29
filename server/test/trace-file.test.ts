import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jsonlTrace, type RevealTrace } from "../src/narration/trace.js";

const record: RevealTrace = {
  v: 1,
  at: "2026-11-29T21:00:00.000Z",
  game: "abcd1234",
  round: 1,
  totalRounds: 6,
  kind: "round",
  arm: "ai",
  source: "ai",
  outcome: "shown",
  latencyMs: 1400,
  reactions: { tomato: 0, laugh: 1, shark: 0 },
  humans: 1,
  bots: 2,
};
const dir = mkdtempSync(join(tmpdir(), "insider-trace-"));
afterEach(() => vi.restoreAllMocks());

describe("trace file (playtest evidence)", () => {
  it("creates the file at startup and reports its resolved path", () => {
    const trace = jsonlTrace(join(dir, "sub", "..", "t1.jsonl"));
    expect(trace.file).toBe(join(dir, "t1.jsonl"));
    expect(readFileSync(trace.file, "utf8")).toBe("");
    trace(record);
    expect(JSON.parse(readFileSync(trace.file, "utf8"))).toEqual(record);
  });

  it("stops startup with a clear message when the folder is missing", () => {
    expect(() => jsonlTrace(join(dir, "missing", "t2.jsonl"))).toThrow(
      /NARRATION_TRACE_FILE is not writable/,
    );
  });

  it("after startup, warns once and never throws into play", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const trace = jsonlTrace(join(dir, "t3.jsonl"));
    rmSync(dir, { recursive: true });
    expect(() => {
      trace(record);
      trace(record);
    }).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
