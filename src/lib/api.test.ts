import { afterEach, describe, expect, it, vi } from "vitest";
import { api, formatBytes, relativeTime } from "./api";

describe("browser authentication", () => {
  afterEach(() => {
    document.cookie = "gr_csrf=; Max-Age=0; Path=/";
    vi.unstubAllGlobals();
  });

  it("renews once for concurrent expired requests and retries them", async () => {
    document.cookie = "gr_csrf=test-csrf; Path=/";
    let renewed = false;
    let finishRefresh: (() => void) | undefined;
    const refreshPending = new Promise<void>((resolve) => {
      finishRefresh = resolve;
    });
    const requests = vi.fn(async (url: string, options: RequestInit) => {
      if (url.endsWith("/auth/refresh")) {
        expect(new Headers(options.headers).get("X-CSRF-Token")).toBe("test-csrf");
        await refreshPending;
        renewed = true;
        return Response.json({});
      }
      return renewed
        ? Response.json([])
        : Response.json({ detail: "Token expired" }, { status: 401 });
    });
    vi.stubGlobal("fetch", requests);

    const pending = Promise.all([api.classrooms(), api.classes()]);
    await vi.waitFor(() => expect(requests).toHaveBeenCalledTimes(3));
    finishRefresh?.();
    await expect(pending).resolves.toEqual([[], []]);
    expect(requests.mock.calls.filter(([url]) => url.endsWith("/auth/refresh"))).toHaveLength(1);
  });

  it("renews an expired session before reporting a real classroom access denial", async () => {
    document.cookie = "gr_csrf=test-csrf; Path=/";
    let renewed = false;
    const requests = vi.fn(async (url: string) => {
      if (url.endsWith("/auth/refresh")) {
        renewed = true;
        return Response.json({});
      }
      return renewed
        ? Response.json({ detail: "This session is available to approved classroom members only" }, { status: 403 })
        : Response.json({ detail: "Sign in to open this classroom session" }, { status: 401 });
    });
    vi.stubGlobal("fetch", requests);

    await expect(api.klass("session")).rejects.toMatchObject({ status: 403 });
    expect(requests.mock.calls.map(([url]) => url)).toEqual([
      "/api/v1/classes/session",
      "/api/v1/auth/refresh",
      "/api/v1/classes/session",
    ]);
  });

  it("does not try renewal for a rejected sign-in or an anonymous visitor", async () => {
    const requests = vi.fn(async () => Response.json({ detail: "Unauthorized" }, { status: 401 }));
    vi.stubGlobal("fetch", requests);
    await expect(api.me()).rejects.toMatchObject({ status: 401 });
    document.cookie = "gr_csrf=test-csrf; Path=/";
    await expect(
      api.login({ email: "learner@example.org", password: "invalid-password" }),
    ).rejects.toMatchObject({ status: 401 });
    expect(requests).toHaveBeenCalledTimes(2);
  });
});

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
