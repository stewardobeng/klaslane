import { useRouterState } from "@tanstack/react-router";
import { Download, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

interface InstallPromptEvent extends Event {
  prompt(): Promise<{ outcome: "accepted" | "dismissed" }>;
}

const entryPaths = new Set(["/", "/login", "/register", "/dashboard", "/profile"]);
const dismissalKey = "chalkline.install-dismissed";

function getInstallInstructions() {
  const { userAgent, maxTouchPoints } = navigator;

  if (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) {
    return "In Safari, tap Share, then Add to Home Screen. If shown, turn on Open as Web App and tap Add.";
  }
  if (/Android/.test(userAgent)) {
    return "Open the browser menu and choose Install app or Add to Home screen. If you opened Chalkline inside another app, try opening it in Chrome.";
  }
  if (/Macintosh.*Version\/.*Safari/.test(userAgent)) {
    return "In Safari, choose File → Add to Dock. You can also open Chalkline in Chrome or Edge and use its install option.";
  }
  return "Look for Install in the address bar or browser menu. If it’s unavailable, open Chalkline in Chrome or Edge.";
}

export function InstallAppPrompt() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [available, setAvailable] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [instructions, setInstructions] = useState("");
  const [installEvent, setInstallEvent] = useState<InstallPromptEvent | null>(null);

  useEffect(() => {
    if (!window.isSecureContext) return;

    const standalone = window.matchMedia("(display-mode: standalone)");
    const updateDisplayMode = () => {
      const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone;
      setInstalled(standalone.matches || iosStandalone === true);
    };
    const onInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallEvent(event as InstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setInstallEvent(null);
    };

    window.addEventListener("beforeinstallprompt", onInstallPrompt);
    window.addEventListener("appinstalled", onInstalled);
    standalone.addEventListener("change", updateDisplayMode);
    updateDisplayMode();
    try {
      setDismissed(sessionStorage.getItem(dismissalKey) === "true");
    } catch {
      // Storage can be unavailable in some browser contexts.
    }
    setAvailable(true);

    if (import.meta.env.PROD && "serviceWorker" in navigator) {
      void navigator.serviceWorker.register("/sw.js").catch((error: unknown) => {
        console.warn("Chalkline service worker registration failed", error);
      });
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", onInstallPrompt);
      window.removeEventListener("appinstalled", onInstalled);
      standalone.removeEventListener("change", updateDisplayMode);
    };
  }, []);

  function dismiss() {
    setDismissed(true);
    try {
      sessionStorage.setItem(dismissalKey, "true");
    } catch {
      // The banner is still dismissed for the current page.
    }
  }

  async function install() {
    if (!installEvent) {
      setInstructions(getInstallInstructions());
      return;
    }

    setInstallEvent(null);
    try {
      const { outcome } = await installEvent.prompt();
      if (outcome === "accepted") setInstalled(true);
      else dismiss();
    } catch {
      setInstructions(getInstallInstructions());
    }
  }

  if (!available || dismissed || installed || !entryPaths.has(pathname)) return null;

  return (
    <aside
      aria-label="Install Chalkline"
      className="fixed right-[max(0.75rem,env(safe-area-inset-right))] bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-[max(0.75rem,env(safe-area-inset-left))] z-40 max-w-sm rounded-xl border bg-card p-3 text-card-foreground shadow-lg sm:left-auto"
    >
      <div className="flex items-center gap-2">
        <Download aria-hidden="true" className="size-4 shrink-0 text-primary" />
        <span className="flex-1 text-sm font-semibold">Install Chalkline</span>
        {!instructions && (
          <Button type="button" size="sm" onClick={() => void install()}>
            Install
          </Button>
        )}
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label="Dismiss install prompt"
          onClick={dismiss}
        >
          <X aria-hidden="true" className="size-4" />
        </Button>
      </div>
      <div aria-live="polite">
        {instructions && <p className="mt-2 text-sm text-muted-foreground">{instructions}</p>}
      </div>
    </aside>
  );
}
