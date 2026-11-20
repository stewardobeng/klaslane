import { describe, expect, it } from "vitest";
import { formatBytes, relativeTime } from "./api";

describe("formatBytes", () => {
  it("renders em dash for empty values", () => {
    expect(formatBytes(null)).toBe("—");
    expect(formatBytes(0)).toBe("—");
  });

  it("scales to KiB and MiB", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(8_303_468)).toBe("7.9 MB");
  });
});

describe("relativeTime", () => {
  it("describes near-future offsets in minutes", () => {
    const inTen = new Date(Date.now() + 10 * 60_000).toISOString();
    expect(relativeTime(inTen)).toBe("in 10 min");
  });

  it("describes the past in days", () => {
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString();
    expect(relativeTime(twoDaysAgo)).toBe("2 d ago");
  });

  it("treats sub-minute skew as now", () => {
    expect(relativeTime(new Date(Date.now() + 5_000).toISOString())).toBe("now");
  });
});
