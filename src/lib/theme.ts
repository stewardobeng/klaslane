import { useSyncExternalStore } from "react";

export type Theme = "light" | "dark";

const storageKey = "chalkline.theme";
const themeChanged = "chalkline-theme";

export const initializeTheme = `try { document.documentElement.classList.toggle("dark", localStorage.getItem("${storageKey}") !== "light"); } catch {}`;

function applyTheme(theme: Theme) {
  document.documentElement.classList.toggle("dark", theme === "dark");
}

function subscribe(notify: () => void) {
  function sync(event: StorageEvent) {
    if (event.key !== storageKey && event.key !== null) return;
    applyTheme(event.newValue === "light" ? "light" : "dark");
    notify();
  }
  window.addEventListener("storage", sync);
  window.addEventListener(themeChanged, notify);
  return () => {
    window.removeEventListener("storage", sync);
    window.removeEventListener(themeChanged, notify);
  };
}

function currentTheme(): Theme {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

export function useTheme() {
  return useSyncExternalStore(subscribe, currentTheme, (): Theme => "dark");
}

export function setTheme(theme: Theme) {
  applyTheme(theme);
  try {
    localStorage.setItem(storageKey, theme);
  } catch {
    // The current page can use the selected theme even when storage is unavailable.
  }
  window.dispatchEvent(new Event(themeChanged));
}
