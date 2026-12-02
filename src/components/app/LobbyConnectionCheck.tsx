import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

export function LobbyConnectionCheck() {
  const controller = useRef<AbortController | null>(null);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState("");
  useEffect(() => () => controller.current?.abort(), []);

  async function check() {
    const pending = new AbortController();
    controller.current = pending;
    setChecking(true);
    setResult("");
    const timeout = window.setTimeout(() => pending.abort(), 5000);
    try {
      const start = performance.now();
      const response = await fetch("/api/v1/readyz", { cache: "no-store", signal: pending.signal });
      if (!response.ok) throw new Error("Service unavailable");
      const milliseconds = Math.round(performance.now() - start);
      setResult(`Klaslane responded in ${milliseconds} ms. Call quality is measured after joining.`);
    } catch {
      setResult("Could not reach Klaslane. Check your internet connection and retry.");
    } finally {
      window.clearTimeout(timeout);
      setChecking(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" disabled={checking} onClick={() => void check()}>
        {checking ? "Checking connection…" : "Check connection"}
      </Button>
      <p role="status" className="text-xs text-muted-foreground">{result}</p>
    </div>
  );
}
