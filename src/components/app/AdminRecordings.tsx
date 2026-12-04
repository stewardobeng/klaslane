import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Cpu, HardDrive, MemoryStick, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { StatusPill } from "@/components/app/AppShell";
import { Button } from "@/components/ui/button";
import { api, formatBytes, formatWhen, hasRecordingMedia, type AdminRecording } from "@/lib/api";

const recordingsKey = ["admin", "recordings"] as const;
const systemUsageKey = ["admin", "system-usage"] as const;

export function SystemUsageCards() {
  const { data, error } = useQuery({
    queryKey: systemUsageKey,
    queryFn: api.systemUsage,
    refetchInterval: 15000,
  });

  return (
    <section aria-labelledby="server-usage-heading" className="space-y-3">
      <h2 id="server-usage-heading" className="text-lg font-bold tracking-tight">
        Server usage
      </h2>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error.message}
        </p>
      )}
      {data ? (
        <>
          <div className="grid gap-2 sm:grid-cols-3 sm:gap-4">
            {[
              { icon: Cpu, label: "CPU", percent: data.cpu_percent, detail: "Host CPU load" },
              {
                icon: MemoryStick,
                label: "Memory",
                percent: (data.memory.used_bytes / data.memory.total_bytes) * 100,
                detail: `${formatBytes(data.memory.used_bytes)} of ${formatBytes(data.memory.total_bytes)}`,
              },
              {
                icon: HardDrive,
                label: "Storage",
                percent: (data.storage.used_bytes / data.storage.total_bytes) * 100,
                detail: `${formatBytes(data.storage.used_bytes)} of ${formatBytes(data.storage.total_bytes)} on the recordings volume`,
              },
            ].map(({ icon: Icon, label, percent, detail }) => (
              <div key={label} className="rounded-xl border bg-card p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2 text-sm font-semibold">
                    <Icon className="size-4 text-primary" aria-hidden="true" />
                    {label}
                  </span>
                  <span className="font-bold tabular-nums">{percent.toFixed(1)}%</span>
                </div>
                <progress
                  aria-label={`${label} usage`}
                  value={percent}
                  max={100}
                  className="mt-2 h-2 w-full accent-primary"
                />
                <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            Saved recordings across all providers · {formatBytes(data.recording_bytes)}
          </p>
        </>
      ) : (
        !error && <p className="text-sm text-muted-foreground">Loading server usage…</p>
      )}
    </section>
  );
}

export function AdminRecordings() {
  const client = useQueryClient();
  const [deleting, setDeleting] = useState<string | null>(null);
  const {
    data: recordings = [],
    error,
    isPending,
  } = useQuery({
    queryKey: recordingsKey,
    queryFn: api.adminRecordings,
    refetchInterval: 15000,
  });
  const canDelete = (recording: AdminRecording) =>
    recording.status === "completed" || recording.status === "failed";

  async function remove(recording?: AdminRecording) {
    const message = recording
      ? `Permanently delete this recording from “${recording.class_title}”?`
      : "Permanently delete all finished and failed recordings across all classes?";
    if (deleting || !window.confirm(message)) return;
    setDeleting(recording?.id ?? "all");
    try {
      if (recording) {
        await api.deleteRecording(recording.id);
        toast.success("Recording deleted");
      } else {
        const result = await api.deleteAllRecordings();
        const summary = `${result.deleted} deleted · ${result.skipped} in progress · ${result.failed} failed to delete`;
        if (result.failed) toast.warning(summary);
        else toast.success(summary);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete recordings");
    } finally {
      await Promise.all([
        client.invalidateQueries({ queryKey: recordingsKey }),
        client.invalidateQueries({ queryKey: systemUsageKey }),
      ]);
      setDeleting(null);
    }
  }

  return (
    <section aria-labelledby="admin-recordings-heading" className="rounded-2xl border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 sm:px-5">
        <h2 id="admin-recordings-heading" className="text-lg font-bold tracking-tight">
          Recordings
        </h2>
        <Button
          type="button"
          size="sm"
          variant="destructive"
          disabled={deleting !== null || !recordings.some(canDelete)}
          onClick={() => void remove()}
        >
          <Trash2 aria-hidden="true" />
          {deleting === "all" ? "Deleting…" : "Delete all recordings"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="p-4 text-sm text-destructive">
          {error.message}
        </p>
      )}
      {!error && recordings.length === 0 && (
        <p className="p-4 text-sm text-muted-foreground">
          {isPending ? "Loading recordings…" : "No recordings yet."}
        </p>
      )}
      <ul className="max-h-[32rem] divide-y overflow-y-auto">
        {recordings.map((recording) => (
          <li key={recording.id} className="flex flex-wrap items-center gap-2 px-4 py-3 sm:px-5">
            <div className="min-w-0 flex-1 basis-40">
              <p className="text-sm font-semibold wrap-anywhere">{recording.class_title}</p>
              <p className="text-xs text-muted-foreground">
                {formatWhen(recording.started_at)} · {formatBytes(recording.size_bytes)}
              </p>
            </div>
            <StatusPill status={recording.status} />
            {hasRecordingMedia(recording) && (
              <a
                href={`/api/v1/recordings/${recording.id}/file`}
                target="_blank"
                rel="noreferrer"
                className="px-1 text-xs font-semibold underline underline-offset-4"
              >
                Download
              </a>
            )}
            {canDelete(recording) && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={deleting !== null}
                onClick={() => void remove(recording)}
              >
                <Trash2 aria-hidden="true" />
                {deleting === recording.id ? "Deleting…" : "Delete"}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
