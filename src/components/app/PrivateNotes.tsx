import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";

type SaveStatus = "Loading…" | "Saving…" | "Saved" | "Could not sync notes";

const pendingWrites = new Map<string, Promise<unknown>>();

export function PrivateNotes({
  classroomId,
  classId,
  userId,
  fillPanel = false,
}: {
  classroomId?: string | null;
  classId: string;
  userId: string;
  fillPanel?: boolean;
}) {
  const scope = classroomId ? "classrooms" : "classes";
  const id = classroomId || classId;
  const key = `klaslane:notes:${userId}:${id}`;
  const [body, setBody] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState<SaveStatus>("Loading…");
  const flush = useRef<() => void>(() => {});
  const edited = useRef<(value: string) => void>(() => {});

  useEffect(() => {
    let active = true;
    let dirty: string | null = null;
    let timer: number | undefined;
    let saving = false;

    function flushDraft() {
      if (saving || dirty === null) return;
      window.clearTimeout(timer);
      const snapshot = dirty;
      dirty = null;
      saving = true;
      if (active) setStatus("Saving…");
      const previous = pendingWrites.get(key);
      const write = Promise.resolve(previous)
        .catch(() => undefined)
        .then(() => api.saveMyNotes(scope, id, snapshot));
      pendingWrites.set(key, write);
      void write
        .then(
          () => {
            try {
              if (localStorage.getItem(key) === snapshot) localStorage.removeItem(key);
            } catch {
              /* Storage may be unavailable. */
            }
            if (active && dirty === null) setStatus("Saved");
          },
          () => {
            dirty ??= snapshot;
            if (active) setStatus("Could not sync notes");
          },
        )
        .finally(() => {
          saving = false;
          if (pendingWrites.get(key) === write) pendingWrites.delete(key);
          if (dirty !== null && dirty !== snapshot) flushDraft();
        });
    }

    flush.current = flushDraft;
    edited.current = (value) => {
      dirty = value;
      try {
        localStorage.setItem(key, value);
      } catch {
        /* Continue with server autosave. */
      }
      setStatus("Saving…");
      window.clearTimeout(timer);
      timer = window.setTimeout(flushDraft, 500);
    };

    setLoaded(false);
    setStatus("Loading…");
    void Promise.resolve(pendingWrites.get(key))
      .catch(() => undefined)
      .then(async () => {
        if (!active) return;
        let draft: string | null = null;
        try {
          draft = localStorage.getItem(key);
        } catch {
          /* Fall back to server notes. */
        }
        if (draft !== null) {
          setBody(draft);
          setLoaded(true);
          dirty = draft;
          flushDraft();
          return;
        }
        try {
          const result = await api.myNotes(scope, id);
          if (!active) return;
          setBody(result.body);
          setLoaded(true);
          setStatus("Saved");
        } catch {
          if (active) setStatus("Could not sync notes");
        }
      });
    window.addEventListener("online", flushDraft);
    window.addEventListener("pagehide", flushDraft);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener("online", flushDraft);
      window.removeEventListener("pagehide", flushDraft);
      flushDraft();
    };
  }, [scope, id, key]);

  return (
    <div className={fillPanel ? "flex min-h-0 flex-1 flex-col gap-2" : "space-y-2"}>
      <Textarea
        aria-label="Private notes"
        placeholder="Write your notes…"
        value={body}
        disabled={!loaded}
        maxLength={16000}
        className={`bg-background font-mono leading-relaxed ${fillPanel ? "min-h-0 flex-1 resize-none" : "min-h-52 resize-y"}`}
        onChange={(event) => {
          setBody(event.target.value);
          edited.current(event.target.value);
        }}
        onBlur={() => flush.current()}
      />
      <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
        <span role="status">Only you can see these notes. {status}</span>
        {loaded && status === "Could not sync notes" && (
          <Button size="sm" variant="ghost" onClick={() => flush.current()}>
            Retry
          </Button>
        )}
      </div>
    </div>
  );
}
