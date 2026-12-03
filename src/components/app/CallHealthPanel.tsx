import { useQuery } from "@tanstack/react-query";
import { api, formatWhen } from "@/lib/api";

const eventNames: Record<string, string> = {
  connect_failed: "Media connection failed",
  capacity_rejected: "Room could not reserve capacity",
  poor_connection: "Connection degraded",
  reconnected: "Connection recovered",
  microphone_failed: "Microphone could not open",
  recording_start_failed: "Recording could not start",
};

export function CallHealthPanel() {
  const { data, isError } = useQuery({
    queryKey: ["admin-call-health"],
    queryFn: api.callHealth,
    refetchInterval: 30_000,
  });
  return (
    <section className="space-y-4 rounded-2xl border bg-card p-4 sm:p-5" aria-labelledby="call-health">
      <h2 id="call-health" className="text-lg font-bold">Call health</h2>
      {isError && <p role="alert" className="text-sm text-destructive">Call health could not be refreshed.</p>}
      {!data && !isError && <p role="status" className="text-sm text-muted-foreground">Loading call health…</p>}
      {data && (
        <>
          <dl aria-label="Call events over the last 24 hours" className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {[
              ["Media connections", data.counts.connected],
              ["Connection failures", data.counts.connect_failed],
              ["Capacity failures", data.counts.capacity_rejected],
              ["Recoveries", data.counts.reconnected],
              ["Recordings ready", data.recordings_ready],
              ["Recording failures", data.recordings_failed + (data.counts.recording_start_failed ?? 0)],
            ].map(([label, count]) => (
              <div key={label} className="rounded-lg border px-3 py-2">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="text-lg font-semibold tabular-nums">{count ?? 0}</dd>
              </div>
            ))}
          </dl>
          <h3 className="text-sm font-semibold">Media provider capacity</h3>
          {data.providers.length === 0 && <p role="alert" className="text-sm">No media providers enabled.</p>}
          {data.providers.map((provider) => {
            const full = provider.reserved + provider.room_limit > provider.capacity;
            return (
              <div key={provider.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm">
                <p className="min-w-0 font-medium wrap-anywhere">{provider.name}</p>
                <p className={provider.reachable && !full ? "text-muted-foreground" : "text-destructive"}>
                  {provider.reachable
                    ? `${provider.reserved}/${provider.capacity} seats reserved · ${provider.connected} connected${full ? " · No new room capacity" : ""}`
                    : "Unreachable"}
                </p>
              </div>
            );
          })}
          <details>
            <summary className="cursor-pointer text-sm font-semibold">Recent incidents</summary>
            <ul className="mt-2 divide-y text-sm">
              {data.recent.map((item, index) => (
                <li key={`${item.at}-${index}`} className="flex flex-wrap justify-between gap-1 py-2">
                  <span className="min-w-0 wrap-anywhere">{eventNames[item.event] ?? item.event} · {item.class_title}</span>
                  <span className="text-muted-foreground">
                    {formatWhen(item.at)}{item.duration_ms !== null ? ` · ${(item.duration_ms / 1000).toFixed(1)} s` : ""}
                  </span>
                </li>
              ))}
              {data.recent.length === 0 && <li className="py-2 text-muted-foreground">No incidents reported in the last 24 hours.</li>}
            </ul>
          </details>
        </>
      )}
    </section>
  );
}
