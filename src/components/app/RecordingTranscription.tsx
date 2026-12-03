import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, API_BASE } from "@/lib/api";

export function RecordingTranscription({
  recordingId,
  canStart,
  playback = false,
}: {
  recordingId: string;
  canStart: boolean;
  playback?: boolean;
}) {
  const player = useRef<HTMLVideoElement>(null);
  const [search, setSearch] = useState("");
  const cache = useQueryClient();
  const queryKey = ["recording-transcript", recordingId];
  const { data, isError } = useQuery({
    queryKey,
    queryFn: () => api.recordingTranscript(recordingId),
    refetchInterval: (query) => {
      const state = query.state.data?.state;
      return state && !["idle", "completed", "failed"].includes(state) ? 10_000 : false;
    },
  });
  const start = useMutation({
    mutationFn: () => api.transcribeRecording(recordingId),
    onSuccess: (job) => cache.setQueryData(queryKey, job),
  });
  const lines = data?.result?.sentences.filter((line) =>
    `${line.speaker_name ?? ""} ${line.text}`.toLowerCase().includes(search.trim().toLowerCase()),
  ) ?? [];
  if (!playback && !canStart && (!data || data.state === "idle" || data.state === "failed")) return null;
  return (
    <div className="w-full space-y-2">
      {playback && (
        <video
          ref={player}
          className="aspect-video w-full rounded-lg bg-black"
          controls
          playsInline
          preload="metadata"
          src={`${API_BASE}/recordings/${recordingId}/file`}
          aria-label="Lesson recording"
        >
          {data?.result && (
            <track kind="captions" label="Automatic captions" src={`${API_BASE}/recordings/${recordingId}/captions.vtt`} />
          )}
        </video>
      )}
      {canStart && (data?.state === "idle" || data?.state === "failed") && (
        <Button
          variant="outline"
          size="sm"
          disabled={start.isPending}
          onClick={() => {
            if (window.confirm("Send this recording’s audio to Fireflies for transcription?"))
              start.mutate();
          }}
        >
          {data.state === "failed" ? "Retry transcription" : "Transcribe with Fireflies"}
        </Button>
      )}
      {data && !["idle", "completed", "failed"].includes(data.state) && (
        <p role="status" className="text-muted-foreground">
          {data.error ?? "Transcription in progress…"}
        </p>
      )}
      {(start.error || (data?.state === "failed" && data.error) || isError) && (
        <p role="alert" className="text-destructive">
          {start.error?.message ?? data?.error ?? "Could not load the transcript."}
        </p>
      )}
      {data?.result && (
        <details>
          <summary className="cursor-pointer font-semibold">Transcript and summary</summary>
          <div className="mt-2 max-h-96 space-y-2 overflow-y-auto rounded-lg border p-3 wrap-anywhere">
            {data.result.summary?.overview && (
              <p className="whitespace-pre-wrap">{data.result.summary.overview}</p>
            )}
            {data.result.summary?.action_items && (
              <p className="whitespace-pre-wrap">{data.result.summary.action_items}</p>
            )}
            <Input value={search} onChange={(event) => setSearch(event.target.value)}
              aria-label="Search transcript" placeholder="Search transcript" />
            {lines.length === 0 && <p className="text-muted-foreground">No matching transcript lines.</p>}
            {lines.map((line, index) => (
              <p key={index}>
                {playback && Number.isFinite(line.start_time) && line.start_time >= 0 && (
                  <button type="button" className="mr-2 rounded font-mono text-primary underline"
                    onClick={() => {
                      if (player.current) {
                        player.current.currentTime = line.start_time;
                        void player.current.play().catch(() => undefined);
                      }
                    }}
                  >
                    {Math.floor(line.start_time / 60)}:{String(Math.floor(line.start_time % 60)).padStart(2, "0")}
                  </button>
                )}
                <span className="font-semibold">{line.speaker_name ?? "Speaker"}</span> ·{" "}
                {line.text}
              </p>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
