import { MobileActions } from "@/components/app/MobileActions";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Copy, Plus, RefreshCw, Server } from "lucide-react";
import { StatusPill } from "@/components/app/AppShell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { api, formatWhen, type LiveKitUsage, type RecordingAssignment } from "@/lib/api";

function providerStatus(provider: LiveKitUsage) {
  if (!provider.enabled) return "paused";
  if (!provider.healthy) return "unavailable";
  if (provider.recording_only) return "available";
  if (provider.reserved + provider.room_limit > provider.capacity) return "full";
  return "available";
}

export function LiveKitProviders() {
  const [providers, setProviders] = useState<LiveKitUsage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<LiveKitUsage | "new" | "new-recorder" | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setProviders(await api.livekitProviders());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load LiveKit providers.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function copyWebhook(path: string) {
    const url = new URL(path, window.location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      setNotice("Webhook URL copied.");
    } catch {
      setNotice(url);
    }
  }

  return (
    <section aria-labelledby="livekit-heading" className="rounded-2xl border bg-card">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b p-3 sm:p-5">
        <div className="flex items-start gap-3">
          <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
            <Server className="size-4" aria-hidden="true" />
          </div>
          <div>
            <h2 id="livekit-heading" className="text-lg font-bold tracking-tight">
              LiveKit providers
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Manage meeting hosts and cloud profiles that only record.
            </p>
          </div>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <Button
            variant="outline"
            size="icon"
            className="shrink-0"
            aria-label="Refresh provider usage"
            disabled={loading}
            onClick={() => void refresh()}
          >
            <RefreshCw className={loading ? "animate-spin" : undefined} aria-hidden="true" />
          </Button>
          <Button
            className="flex-1 px-2 sm:flex-none sm:px-4"
            onClick={() => {
              setNotice("");
              setEditing("new");
            }}
          >
            <Plus aria-hidden="true" /> Add meeting provider
          </Button>
          <Button className="h-auto min-h-10 flex-1 px-2 whitespace-normal sm:flex-none sm:px-4" onClick={() => { setNotice(""); setEditing("new-recorder"); }}>
            <Plus aria-hidden="true" /> Add cloud recording profile
          </Button>
        </div>
      </div>
      {loading && providers.length === 0 && !error && (
        <p className="px-5 py-4 text-sm text-muted-foreground">Checking providers…</p>
      )}
      {error && (
        <p role="alert" className="px-5 py-4 text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="break-all px-5 pt-4 text-sm text-muted-foreground">
          {notice}
        </p>
      )}
      <ul className="divide-y divide-border">
        {providers.map((provider) => {
          const status = providerStatus(provider);
          return (
            <li
              key={provider.id}
              className="flex flex-wrap items-center justify-between gap-3 px-5 py-4"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold wrap-anywhere">{provider.name}</h3>
                  <StatusPill status={status} />
                </div>
                <p className="mt-1 break-all text-xs text-muted-foreground">
                  {provider.url ?? "Built-in server"}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {provider.recording_only
                    ? provider.recording_default ? "Recording only · Standalone default" : "Recording only"
                    : provider.healthy
                      ? `${provider.connected} connected · ${provider.reserved}/${provider.capacity} seats reserved · ${provider.room_limit} seats per room`
                      : `${provider.capacity} seats · Usage unavailable`}
                  {" · "}
                  {provider.recording_configured
                    ? "Recording configured"
                    : "Recording storage required"}
                </p>
              </div>
              <MobileActions label={`Actions for ${provider.name}`}>
                {provider.webhook_path && (
                  <DropdownMenuItem onSelect={() => void copyWebhook(provider.webhook_path!)}>
                    <Copy /> Copy webhook URL
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => { setNotice(""); setEditing(provider); }}>
                  Edit provider
                </DropdownMenuItem>
              </MobileActions>
              <div className="hidden flex-wrap gap-2 sm:flex">
                {provider.webhook_path && (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Copy ${provider.name} webhook URL`}
                    onClick={() => void copyWebhook(provider.webhook_path!)}
                  >
                    <Copy aria-hidden="true" /> Webhook URL
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Edit ${provider.name}`}
                  onClick={() => {
                    setNotice("");
                    setEditing(provider);
                  }}
                >
                  Edit
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      {providers.some((provider) => provider.recording_only) && (
        <RecordingAssignments providers={providers.filter((provider) => provider.recording_only)} />
      )}
      <Dialog
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
      >
        {editing && (
          <ProviderForm
            provider={typeof editing === "string" ? undefined : editing}
            recordingOnly={editing === "new-recorder" || (typeof editing === "object" && editing.recording_only)}
            onSaved={() => {
              if (typeof editing === "string") {
                setNotice(
                  "Provider added and paused. Copy its webhook URL into the LiveKit project, select the same API key, then enable it here.",
                );
              }
              setEditing(null);
              void refresh();
            }}
          />
        )}
      </Dialog>
    </section>
  );
}

function ProviderForm({
  provider,
  recordingOnly,
  onSaved,
}: {
  provider: LiveKitUsage | undefined;
  recordingOnly: boolean;
  onSaved: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [changeKeys, setChangeKeys] = useState(false);
  const [changeStorage, setChangeStorage] = useState(recordingOnly && !provider);
  const [enabled, setEnabled] = useState(provider?.enabled ?? false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const field = (name: string) => String(fields.get(name) ?? "").trim();
    const endpoint = field("endpoint");
    const common = {
      name: field("name"),
      capacity: recordingOnly ? 1 : Number(field("capacity")),
      room_limit: recordingOnly ? 1 : Number(field("room_limit")),
      ...(changeStorage && {
        storage: {
          bucket: field("bucket"),
          region: field("region"),
          ...(endpoint && { endpoint }),
          access_key: field("access_key"),
          secret: field("storage_secret"),
        },
      }),
    };
    const credentials = { api_key: field("api_key"), api_secret: field("api_secret") };
    setSaving(true);
    setError("");
    try {
      if (provider) {
        await api.updateLiveKitProvider(provider.id, {
          ...common,
          enabled,
          ...(recordingOnly && { recording_default: enabled && fields.has("recording_default") }),
          ...(changeKeys && credentials),
        });
      } else {
        await api.addLiveKitProvider({ ...common, ...credentials, url: field("url"), recording_only: recordingOnly });
      }
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the provider.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] overflow-y-auto rounded-xl">
      <DialogHeader>
        <DialogTitle>
          {recordingOnly ? (provider ? "Edit cloud recording profile" : "Add cloud recording profile")
            : (provider ? "Edit LiveKit provider" : "Add LiveKit provider")}
        </DialogTitle>
        <DialogDescription>
          {recordingOnly
            ? "Use a LiveKit Cloud project and private S3-compatible storage."
            : provider
            ? "Adjust capacity and availability for new rooms. Existing sessions keep this provider."
            : "Use the project URL and API credentials from your LiveKit dashboard."}
        </DialogDescription>
      </DialogHeader>
      <form className="space-y-4" onSubmit={submit}>
        <div className="space-y-2">
          <Label htmlFor="provider-name">Provider name</Label>
          <Input
            id="provider-name"
            name="name"
            defaultValue={provider?.name}
            maxLength={120}
            required
          />
        </div>
        {!provider && (
          <div className="space-y-2">
            <Label htmlFor="provider-url">Project URL</Label>
            <Input
              id="provider-url"
              name="url"
              type="url"
              placeholder="wss://your-project.livekit.cloud"
              required
            />
          </div>
        )}
        {provider && !provider.local && (
          <label className="flex items-center gap-2 text-sm">
            <input
              className="accent-primary"
              type="checkbox"
              checked={changeKeys}
              onChange={(event) => setChangeKeys(event.target.checked)}
            />
            Replace LiveKit API credentials
          </label>
        )}
        {(!provider || changeKeys) && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="provider-key">API key</Label>
              <Input id="provider-key" name="api_key" autoComplete="off" required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="provider-secret">API secret</Label>
              <PasswordInput
                id="provider-secret"
                name="api_secret"
                autoComplete="new-password"
                required
              />
            </div>
          </div>
        )}
        {!recordingOnly && <div className="grid grid-cols-1 gap-4 min-[400px]:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="provider-capacity">Total seats</Label>
            <Input
              id="provider-capacity"
              name="capacity"
              type="number"
              min={1}
              max={100000}
              defaultValue={provider?.capacity ?? 100}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="provider-room-limit">Seats per room</Label>
            <Input
              id="provider-room-limit"
              name="room_limit"
              type="number"
              min={1}
              max={10000}
              defaultValue={provider?.room_limit ?? 30}
              required
            />
          </div>
        </div>}
        {provider && (
          <label className="flex items-center gap-2 text-sm">
            <input
              className="accent-primary"
              type="checkbox"
              name="enabled"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
            />
            {recordingOnly ? "Accept new recording jobs" : "Accept new rooms"}
          </label>
        )}
        {recordingOnly && provider && enabled && (
          <label className="flex items-center gap-2 text-sm">
            <input className="accent-primary" type="checkbox" name="recording_default" defaultChecked={provider.recording_default} />
            Default for standalone meetings without an assigned profile
          </label>
        )}
        {!provider?.local && (!recordingOnly || provider) && (
          <label className="flex items-center gap-2 text-sm">
            <input
              className="accent-primary"
              type="checkbox"
              checked={changeStorage}
              onChange={(event) => setChangeStorage(event.target.checked)}
            />
            {provider?.recording_configured
              ? "Update S3 recording credentials"
              : "Configure S3 recording storage"}
          </label>
        )}
        {changeStorage && (
          <fieldset className="grid gap-4 rounded-lg border p-4 sm:grid-cols-2">
            <legend className="px-1 text-xs font-medium text-muted-foreground">
              Private recording storage
            </legend>
            {provider?.recording_configured && (
              <p className="text-xs text-muted-foreground sm:col-span-2">
                Use the existing bucket, region and endpoint to keep saved recordings accessible.
              </p>
            )}
            <div className="space-y-2">
              <Label htmlFor="provider-bucket">Bucket</Label>
              <Input id="provider-bucket" name="bucket" required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="provider-region">Region</Label>
              <Input id="provider-region" name="region" defaultValue="us-east-1" required />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="provider-endpoint">S3 endpoint (optional)</Label>
              <Input
                id="provider-endpoint"
                name="endpoint"
                type="url"
                placeholder="https://storage.example.com"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="provider-access-key">Access key</Label>
              <Input id="provider-access-key" name="access_key" autoComplete="off" required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="provider-storage-secret">Secret access key</Label>
              <PasswordInput
                id="provider-storage-secret"
                name="storage_secret"
                autoComplete="new-password"
                required
              />
            </div>
          </fieldset>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" disabled={saving}>
            {saving ? "Saving…" : "Save provider"}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

function RecordingAssignments({ providers }: { providers: LiveKitUsage[] }) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const assignments = useQuery({
    queryKey: ["recording-assignments"],
    queryFn: api.recordingAssignments,
    enabled: open,
  });
  const linkedClassrooms = new Set(
    assignments.data?.classrooms.filter((room) => room.provider_id).map((room) => room.id),
  );

  async function save(scope: "classroom" | "session", id: string, provider: string) {
    setSaving(true);
    setNotice("");
    setError("");
    try {
      await api.assignRecordingProvider(scope, id, provider || null);
      await assignments.refetch();
      setNotice("Recording profile saved for future recordings.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the assignment.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <details className="border-t p-4" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold">Assign cloud recording profiles</summary>
      {(assignments.isError || error) && <p role="alert" className="mt-3 text-sm text-destructive">{error || "Could not load assignments."}</p>}
      {notice && <p role="status" className="mt-3 text-sm">{notice}</p>}
      {assignments.data && (
        <div className="mt-4 grid gap-5 lg:grid-cols-2">
          <RecordingAssignmentForm
            label="Classroom"
            targets={assignments.data.classrooms}
            providers={providers}
            saving={saving}
            save={(id, profile) => void save("classroom", id, profile)}
          />
          <RecordingAssignmentForm
            label="Session or meeting"
            targets={assignments.data.sessions.map((row) => ({
              ...row,
              title: `${row.title} · ${formatWhen(row.start_at)}`,
              cloudAllowed: !row.classroom_id || linkedClassrooms.has(row.classroom_id),
              fallback: row.classroom_id ? "Use classroom recording settings" : "Use standalone recording defaults",
            }))}
            providers={providers}
            saving={saving}
            save={(id, profile) => void save("session", id, profile)}
          />
        </div>
      )}
    </details>
  );
}

function RecordingAssignmentForm({ label, targets, providers, saving, save }: {
  label: string;
  targets: (RecordingAssignment & { cloudAllowed?: boolean; fallback?: string })[];
  providers: LiveKitUsage[];
  saving: boolean;
  save: (id: string, profile: string) => void;
}) {
  const [id, setId] = useState("");
  const target = targets.find((item) => item.id === id);
  const selectClass = "h-10 w-full min-w-0 rounded-lg border bg-card px-3 text-sm";
  return (
    <form className="grid min-w-0 content-start gap-2" onSubmit={(event) => {
      event.preventDefault();
      if (target) save(target.id, String(new FormData(event.currentTarget).get("profile") ?? ""));
    }}>
      <label className="grid gap-1 text-sm font-medium">
        {label}
        <select className={selectClass} value={id} onChange={(event) => setId(event.target.value)}>
          <option value="">Choose {label.toLowerCase()}</option>
          {targets.map((item) => <option key={item.id} value={item.id}>{item.title} · {item.host}</option>)}
        </select>
      </label>
      {target && (
        target.cloudAllowed === false ? (
          <p className="text-sm text-muted-foreground">This session uses local LiveKit. Link a cloud profile to its classroom to enable overrides.</p>
        ) : (
          <label className="grid gap-1 text-sm font-medium">
            Recording profile
            <select key={`${id}-${target.provider_id}`} className={selectClass} name="profile" defaultValue={target.provider_id ?? ""}>
              <option value="">{target.fallback ?? "Use local LiveKit"}</option>
              {providers.filter((provider) => provider.enabled || provider.id === target.provider_id).map((provider) => (
                <option key={provider.id} value={provider.id} disabled={!provider.enabled}>{provider.name}{provider.enabled ? "" : " (paused)"}</option>
              ))}
            </select>
          </label>
        )
      )}
      <Button type="submit" variant="outline" disabled={!target || saving || (target.cloudAllowed === false && !target.provider_id)}>
        {target?.cloudAllowed === false && target.provider_id ? "Clear override" : "Save assignment"}
      </Button>
    </form>
  );
}
