import { describe, expect, it } from "vitest";
import type { LogEntry } from "../api";
import { asText, matches, mergeEntries } from "./Console";

const entry = (id: number, over: Partial<LogEntry> = {}): LogEntry => ({
  id,
  time: new Date(2026, 10, 29, 18, 37, 26, 5).getTime(),
  level: "info",
  source: "ipp",
  message: `line ${id}`,
  ...over,
});

describe("console", () => {
  it("merges the backlog with lines that arrived first, without duplicates", () => {
    const live = [entry(5), entry(6)];
    const backlog = [entry(3), entry(4), entry(5)];
    expect(mergeEntries(backlog, live).map((e) => e.id)).toEqual([3, 4, 5, 6]);
  });

  it("keeps only the newest 500 lines", () => {
    const many = Array.from({ length: 520 }, (_, i) => entry(i + 1));
    const kept = mergeEntries(many, []);
    expect(kept).toHaveLength(500);
    expect(kept[0].id).toBe(21);
  });

  it("filters by area and by problems", () => {
    const scan = entry(1, { source: "escl" });
    const stalled = entry(2, { source: "print", level: "error" });
    expect(matches(scan, "scan", false)).toBe(true);
    expect(matches(scan, "print", false)).toBe(false);
    expect(matches(stalled, "print", true)).toBe(true);
    expect(matches(scan, "all", true)).toBe(false);
  });

  it("copies as plain lines for a bug report", () => {
    expect(asText([entry(1, { level: "warn", message: "ipp/print timed out, retrying" })])).toBe(
      "18:37:26.005 WARN  [ipp] ipp/print timed out, retrying",
    );
  });
});
