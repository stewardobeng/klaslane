import { redirect } from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";
import { API_BASE } from "./api";

const sessionPath = `${API_BASE}/auth/browser-session`;
export const publicEntryHeaders = { "Cache-Control": "private, no-store", Vary: "Cookie" };

async function checkBrowserSession(url: string, headers?: Headers) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const result = await fetch(url, {
      method: "HEAD",
      ...(headers && { headers }),
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    });
    if (result.status === 204) return true;
    if (result.status === 401) return false;
    throw new Error("Could not verify your browser session");
  } finally {
    clearTimeout(timeout);
  }
}

const hasBrowserSession = createIsomorphicFn()
  .server(() => {
    const access = getCookie("gr_at");
    const refresh = getCookie("gr_rt");
    const csrf = getCookie("gr_csrf");
    if (!access && !(refresh && csrf)) return false;

    const cookies = [
      access && `gr_at=${encodeURIComponent(access)}`,
      refresh && `gr_rt=${encodeURIComponent(refresh)}`,
      csrf && `gr_csrf=${encodeURIComponent(csrf)}`,
    ].filter(Boolean).join("; ");
    const apiOrigin = process.env["KLASLANE_API_ORIGIN"] || "http://127.0.0.1:8000";
    return checkBrowserSession(new URL(sessionPath, apiOrigin).href, new Headers({ Cookie: cookies }));
  })
  .client(() => checkBrowserSession(sessionPath));

export async function redirectSignedIn() {
  if (await hasBrowserSession()) {
    throw redirect({ to: "/dashboard", replace: true, headers: publicEntryHeaders });
  }
}
