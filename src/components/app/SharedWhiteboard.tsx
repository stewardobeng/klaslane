import { Excalidraw, serializeAsJSON } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type { ExcalidrawInitialDataState, ExcalidrawProps } from "@excalidraw/excalidraw/types";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";

export default function SharedWhiteboard({ session }: { session?: string }) {
  const [initial, setInitial] = useState<ExcalidrawInitialDataState | null>(null);
  const [problem, setProblem] = useState("");
  const change = useRef<NonNullable<ExcalidrawProps["onChange"]>>(() => {});
  const [retry, setRetry] = useState(0);

  const board = useRef<HTMLDivElement>(null);
  const output = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!session) {
      setInitial({});
      return;
    }
    const key = `klaslane:board-draft:${session}`;
    let disposed = false;
    let latest: Parameters<NonNullable<ExcalidrawProps["onChange"]>> | undefined;
    let synced = "";
    let saving = false;
    let timer: number | undefined;

    const save = async () => {
      window.clearTimeout(timer);
      if (!latest) return;
      const [elements, state, files] = latest;
      const scene = serializeAsJSON(elements, state, files, "local");
      if (scene === synced) return;
      try {
        localStorage.setItem(key, scene);
      } catch {
        /* Large scenes are stored on the server. */
      }
      if (saving) return;
      saving = true;
      try {
        await api.saveBoard(session, scene);
        synced = scene;
        try {
          if (localStorage.getItem(key) === scene) localStorage.removeItem(key);
        } catch {
          /* Storage may be unavailable. */
        }
        if (!disposed) setProblem("");
      } catch {
        if (!disposed) setProblem("Changes are waiting to sync.");
      } finally {
        saving = false;
        if (synced === scene && latest?.[0] !== elements) void save();
      }
    };

    change.current = (...args) => {
      latest = args;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void save(), 350);
    };
    const flush = () => {
      void save();
    };
    window.addEventListener("pagehide", flush);
    window.addEventListener("online", flush);
    window.addEventListener("klaslane:save-board", flush);

    async function load() {
      let draft: string | null = null;
      try {
        draft = localStorage.getItem(key);
      } catch {
        /* Fall back to the server. */
      }
      try {
        const { scene } = await api.board(session!);
        if (disposed) return;
        synced = scene;
        const saved = draft || scene;
        setInitial(saved ? (JSON.parse(saved) as ExcalidrawInitialDataState) : {});
        setProblem("");
      } catch {
        if (disposed) return;
        if (draft) {
          try {
            setInitial(JSON.parse(draft) as ExcalidrawInitialDataState);
          } catch {
            /* Retry below. */
          }
        }
        setProblem("Could not load the saved board.");
      }
    }
    void load();
    return () => {
      disposed = true;
      flush();
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("online", flush);
      window.removeEventListener("klaslane:save-board", flush);
    };
  }, [session, retry]);

  useEffect(() => {
    const canvas = output.current;
    const context = canvas?.getContext("2d", { alpha: false });
    if (!canvas || !context) return;
    let sink: CanvasRenderingContext2D | null = null;
    const receiveSink = (event: Event) => {
      const roomCanvas = (event as CustomEvent<HTMLCanvasElement>).detail;
      sink = roomCanvas?.getContext("2d", { alpha: false }) ?? null;
    };
    window.addEventListener("klaslane:whiteboard-sink", receiveSink);
    let announced = false;
    const timer = window.setInterval(() => {
      const background = board.current?.querySelector<HTMLCanvasElement>(
        "canvas.excalidraw__canvas.static",
      );
      if (!background?.width || !background.height) return;
      const foreground = board.current?.querySelector<HTMLCanvasElement>(
        "canvas.excalidraw__canvas.interactive",
      );
      const scale = Math.min(canvas.width / background.width, canvas.height / background.height);
      const width = background.width * scale;
      const height = background.height * scale;
      const x = (canvas.width - width) / 2;
      const y = (canvas.height - height) / 2;
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(background, x, y, width, height);
      if (foreground?.width && foreground.height)
        context.drawImage(foreground, x, y, width, height);
      if (sink) sink.drawImage(canvas, 0, 0);
      if (!announced) {
        announced = true;
        window.opener?.postMessage("klaslane:whiteboard-ready", window.location.origin);
      }
    }, 1000 / 24);
    return () => {
      window.removeEventListener("klaslane:whiteboard-sink", receiveSink);
      window.clearInterval(timer);
    };
  }, []);

  return (
    <div ref={board} className="fixed inset-0">
      {initial ? (
        <Excalidraw
          theme="light"
          initialData={initial}
          onChange={(...args) => change.current(...args)}
        />
      ) : (
        <div className="p-6">
          {problem ? (
            <button type="button" onClick={() => setRetry((n) => n + 1)}>
              Retry loading board
            </button>
          ) : (
            "Opening board…"
          )}
        </div>
      )}
      {problem && (
        <p
          role="status"
          className="pointer-events-none absolute bottom-3 left-3 z-50 rounded bg-card px-3 py-2 text-sm"
        >
          {problem}
        </p>
      )}
      <canvas id="shared-whiteboard-output" ref={output} width={1920} height={1080} hidden />
    </div>
  );
}
