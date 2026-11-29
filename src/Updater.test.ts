import { describe, expect, it } from "vitest";
import { shouldCheck } from "./Updater";

const DAY = 24 * 60 * 60 * 1000;

describe("update check", () => {
  it("asks at most once a day, never in development", () => {
    const now = 10 * DAY;
    expect(shouldCheck(now, null, false)).toBe(true);
    expect(shouldCheck(now, String(now - DAY / 2), false)).toBe(false);
    expect(shouldCheck(now, String(now - DAY), false)).toBe(true);
    expect(shouldCheck(now, null, true)).toBe(false);
  });

  it("checks again when the clock went backwards", () => {
    expect(shouldCheck(DAY, String(5 * DAY), false)).toBe(true);
  });
});
