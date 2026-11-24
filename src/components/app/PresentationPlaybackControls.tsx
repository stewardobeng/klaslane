import { useEffect, useState } from "react";
import { Pause, Play, Square } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { MediaPresentation } from "@/lib/presentation-media";

function timeLabel(seconds: number) {
  if (!Number.isFinite(seconds)) return "–";
  const mins = Math.floor(seconds / 60);
  return `${mins}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

export function PresentationPlaybackControls({ source }: { source: MediaPresentation }) {
  const { media } = source;
  const [playing, setPlaying] = useState(!media.paused && !media.ended);
  const [position, setPosition] = useState(media.currentTime);
  const [duration, setDuration] = useState(media.duration);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    const events = new AbortController();
    const refresh = () => {
      setPlaying(!media.paused && !media.ended);
      setPosition(media.currentTime);
      setDuration(media.duration);
    };
    for (const event of ["play", "pause", "ended", "timeupdate", "durationchange", "seeked"]) {
      media.addEventListener(event, refresh, { signal: events.signal });
    }
    refresh();
    return () => events.abort();
  }, [media]);

  async function togglePlayback() {
    if (!media.paused && !media.ended) {
      media.pause();
      return;
    }
    setStarting(true);
    try {
      await source.play();
    } catch {
      toast.error("Could not play the shared media.");
    } finally {
      setStarting(false);
    }
  }

  return (
    <div
      role="group"
      aria-label={`Shared ${source.kind} playback`}
      className="flex max-w-full min-w-0 items-center gap-1 rounded-lg border bg-card p-1 shadow-md"
    >
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-8 shrink-0"
        aria-label={playing ? "Pause" : "Play"}
        title={playing ? "Pause" : "Play"}
        disabled={starting}
        onClick={() => void togglePlayback()}
      >
        {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-8 shrink-0"
        aria-label="Stop playback"
        title="Stop playback"
        disabled={starting}
        onClick={() => {
          media.pause();
          media.currentTime = 0;
        }}
      >
        <Square aria-hidden="true" />
      </Button>
      <div className="min-w-0 px-1">
        <p title={source.name} className="max-w-48 truncate text-xs font-semibold">
          {source.name}
        </p>
        <p className="text-xs text-muted-foreground tabular-nums">
          {timeLabel(position)} / {timeLabel(duration)}
        </p>
      </div>
    </div>
  );
}
