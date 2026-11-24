import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";

export function RecordingTranscription({
  recordingId,
  canStart,
}: {
  recordingId: string;
  canStart: boolean;
}) {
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
  if (!canStart && (!data || data.state === "idle" || data.state === "failed")) return null;
  return (
    <div className="w-full space-y-2">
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
          <div className="mt-2 max-h-96 space-y-2 overflow-y-auto rounded-lg border p-3">
            {data.result.summary?.overview && (
              <p className="whitespace-pre-wrap">{data.result.summary.overview}</p>
            )}
            {data.result.summary?.action_items && (
              <p className="whitespace-pre-wrap">{data.result.summary.action_items}</p>
            )}
            {data.result.sentences.map((line, index) => (
              <p key={index}>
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
