import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useSchoolWorkspace } from "@/lib/school-workspace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, API_BASE, formatWhen, type School, type SchoolWorkspace, type User } from "@/lib/api";

const selectClass = "h-10 w-full min-w-0 rounded-lg border bg-card px-3 text-sm";
const text = (form: FormData, key: string) => String(form.get(key) ?? "").trim();

export function SchoolWorkspaces({ user, options }: {
  user: User;
  options: UseQueryResult<School[]>;
}) {
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const schoolWorkspace = useSchoolWorkspace();
  const instructor = user.role === "instructor";
  const active = instructor ? schoolWorkspace.activeSchool?.id ?? "" : selected || options.data?.[0]?.id || "";
  const workspace = useQuery({
    queryKey: ["school-workspace", user.id, active],
    queryFn: () => api.school(active),
    enabled: Boolean(active),
  });

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError("");
    setCreating(true);
    try {
      const school = await api.createSchool(text(form, "name"), text(form, "slug"));
      await options.refetch();
      setSelected(school.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the school");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="space-y-5">
      <h1 className="text-3xl font-bold tracking-tight">Schools</h1>
      {options.isError && <p role="alert">Could not load your schools.</p>}
      {options.isPending && <p role="status">Loading schools…</p>}
      {options.data?.length === 0 && <p className="text-sm text-muted-foreground">Your account has no school workspace yet.</p>}
      {user.role === "admin" && (
        <details className="rounded-2xl border bg-card p-4">
          <summary className="cursor-pointer font-semibold">Create a school</summary>
          <form className="mt-4 grid max-w-lg gap-3" onSubmit={(event) => void create(event)}>
            <Label htmlFor="school-name">School name</Label>
            <Input id="school-name" name="name" required minLength={2} maxLength={160} />
            <Label htmlFor="school-slug">School sign-in code (optional)</Label>
            <Input id="school-slug" name="slug" placeholder="Generated from the school name" pattern="[a-z0-9][a-z0-9\-]{1,61}[a-z0-9]" />
            <Button type="submit" disabled={creating}>Create school</Button>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          </form>
        </details>
      )}
      {Boolean(options.data?.length) && (
        <div className="grid max-w-md gap-2">
          <Label htmlFor="active-school">School workspace</Label>
          <select id="active-school" className={selectClass} value={active} onChange={(e) => instructor ? schoolWorkspace.selectSchool(e.target.value) : setSelected(e.target.value)}>
            {options.data?.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}
          </select>
        </div>
      )}
      {workspace.isError && <p role="alert">Could not open this school.</p>}
      {workspace.data && <SchoolDetails key={workspace.data.id} school={workspace.data} user={user} refresh={async () => {
        await workspace.refetch();
        await options.refetch();
      }} />}
    </div>
  );
}

function SchoolDetails({ school, user, refresh }: {
  school: SchoolWorkspace;
  user: User;
  refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [provider, setProvider] = useState<School["sso_provider"]>(school.sso_provider);
  const availableClassrooms = useQuery({
    queryKey: ["unassigned-classrooms", school.id],
    queryFn: () => api.schoolAvailableClassrooms(school.id),
    enabled: user.role === "admin",
  });

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      setNotice(await action());
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save school settings");
    } finally {
      setBusy(false);
    }
  }

  function submit(action: (form: FormData) => Promise<string>) {
    return (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      void run(() => action(form));
    };
  }

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-2xl border bg-card p-4">
        <h2 className="text-lg font-semibold wrap-anywhere">{school.name}</h2>
        <p className="text-sm text-muted-foreground wrap-anywhere">School sign-in code <strong>{school.slug}</strong></p>
        {school.can_link_sso && (
          <Button type="button" variant="outline" disabled={busy} onClick={() => void run(async () => {
            const result = await api.linkSchoolSso(school.id);
            window.location.assign(result.url);
            return "Opening your school provider…";
          })}>
            Link {school.sso_provider === "google" ? "Google" : "Microsoft"} sign-in
          </Button>
        )}
        <h3 className="font-semibold">Classrooms</h3>
        {school.classrooms.length ? (
          <ul className="divide-y text-sm">
            {school.classrooms.map((room) => (
              <li key={room.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0 wrap-anywhere">
                  {room.can_open ? <Link to="/classrooms/$id" params={{ id: room.id }} className="text-primary underline">{room.title}</Link> : room.title}
                </div>
                {user.role === "admin" && (
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void run(async () => {
                    await api.detachSchoolClassroom(school.id, room.id);
                    await availableClassrooms.refetch();
                    return `${room.title} removed from this school.`;
                  })}>Remove from school</Button>
                )}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">No classrooms in this school yet.</p>}
        {user.role === "admin" && (
          <form className="grid max-w-lg gap-2" onSubmit={submit(async (form) => {
            await api.attachSchoolClassroom(school.id, text(form, "existing_classroom"));
            await availableClassrooms.refetch();
            return "Classroom assigned to this school.";
          })}>
            <Label htmlFor="school-existing-classroom">Assign an existing classroom</Label>
            <select id="school-existing-classroom" name="existing_classroom" className={selectClass} required defaultValue="">
              <option value="">Choose an unassigned classroom</option>
              {availableClassrooms.data?.map((room) => <option key={room.id} value={room.id}>{room.title} · {room.host}</option>)}
            </select>
            {availableClassrooms.isError && <p role="alert" className="text-sm text-destructive">Could not load unassigned classrooms.</p>}
            <Button type="submit" variant="outline" disabled={busy || !availableClassrooms.data?.length}>Assign classroom</Button>
          </form>
        )}
      </section>
      {error && <p role="alert" className="rounded-lg border border-destructive p-3 text-sm text-destructive">{error}</p>}
      {notice && <p role="status" className="rounded-lg border p-3 text-sm wrap-anywhere">{notice}</p>}
      {school.manages && (
        <>
          <SchoolInstructorCodes schoolId={school.id} />
          <details className="rounded-2xl border bg-card p-4">
            <summary className="cursor-pointer font-semibold">Roster and school roles</summary>
            <form className="mt-4 grid max-w-lg gap-2" onSubmit={submit(async (form) => {
              const role = text(form, "school_role") === "admin" ? "admin" : "member";
              await api.addSchoolMember(school.id, text(form, "account_email"), role);
              return role === "admin" ? "School administrator assigned." : "School member added.";
            })}>
              <Label htmlFor="school-account-email">Existing Klaslane account email</Label>
              <Input id="school-account-email" name="account_email" type="email" required />
              <Label htmlFor="new-school-role">School role</Label>
              <select id="new-school-role" name="school_role" className={selectClass}>
                <option value="member">Member</option>
                <option value="admin">School administrator</option>
              </select>
              <Button type="submit" disabled={busy}>Add account</Button>
            </form>
            <p className="my-3 text-sm text-muted-foreground">Use a CSV with an email column for existing Klaslane accounts. You can approve those students for one classroom during import.</p>
            <form className="mb-4 grid max-w-lg gap-3" onSubmit={submit(async (form) => {
              const file = form.get("roster");
              if (!(file instanceof File) || file.size > 100_000) throw new Error("Choose a CSV under 100 KB.");
              const result = await api.importSchoolRoster(school.id, await file.text(), text(form, "classroom"));
              return `${result.linked} accounts added or already enrolled. ${result.skipped} missing or ineligible accounts skipped.`;
            })}>
              <Label htmlFor="school-roster">Roster CSV</Label>
              <Input id="school-roster" name="roster" type="file" accept=".csv,text/csv" required />
              <Label htmlFor="roster-classroom">Classroom enrollment</Label>
              <select id="roster-classroom" name="classroom" className={selectClass}>
                <option value="">School roster only</option>
                {school.classrooms.map((room) => <option key={room.id} value={room.id}>{room.title}</option>)}
              </select>
              <Button type="submit" disabled={busy}>Import roster</Button>
            </form>
            <ul className="divide-y text-sm">
              {school.members.map((member) => (
                <li key={member.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0 wrap-anywhere"><p className="font-medium">{member.name}</p><p className="text-muted-foreground">{member.email}</p></div>
                  <select className="rounded-md border bg-card px-2 py-1" aria-label={`School role for ${member.name}`}
                    value={member.role} disabled={busy || member.id === user.id}
                    onChange={(event) => {
                      const role = event.target.value === "admin" ? "admin" : "member";
                      void run(async () => {
                        await api.schoolRole(school.id, member.id, role);
                        return "School role updated.";
                      });
                    }}>
                    <option value="member">Member</option>
                    <option value="admin">School administrator</option>
                  </select>
                </li>
              ))}
            </ul>
          </details>
          <details className="rounded-2xl border bg-card p-4">
            <summary className="cursor-pointer font-semibold">School single sign-on</summary>
            <form className="mt-4 grid max-w-lg gap-3" onSubmit={submit(async (form) => {
              await api.configureSchoolSso(school.id, provider, text(form, "directory"), text(form, "client_id"), text(form, "secret"));
              return "School sign-in settings saved.";
            })}>
              <Label htmlFor="sso-provider">Provider</Label>
              <select id="sso-provider" value={provider ?? ""} className={selectClass} onChange={(event) => {
                const value = event.target.value;
                setProvider(value === "google" || value === "microsoft" ? value : null);
              }}>
                <option value="">Off</option><option value="google">Google Workspace</option><option value="microsoft">Microsoft Entra</option>
              </select>
              {provider && (
                <>
                  <Label htmlFor="sso-directory">{provider === "google" ? "Hosted domain" : "Tenant ID"}</Label>
                  <Input id="sso-directory" name="directory" required defaultValue={school.sso_directory ?? ""} />
                  <Label htmlFor="sso-client">Client ID</Label>
                  <Input id="sso-client" name="client_id" required defaultValue={school.sso_client_id ?? ""} />
                  <Label htmlFor="sso-secret">Client secret</Label>
                  <Input id="sso-secret" name="secret" type="password" autoComplete="new-password" />
                  <p className="text-xs text-muted-foreground">
                    Register <code className="wrap-anywhere">{typeof window === "undefined" ? "" : window.location.origin}{API_BASE}/auth/sso/callback</code> as the redirect URI. Members link their accounts here before using school sign-in.
                  </p>
                </>
              )}
              <Button type="submit" disabled={busy}>Save school sign-in</Button>
            </form>
          </details>
          <details className="rounded-2xl border bg-card p-4">
            <summary className="cursor-pointer font-semibold">Recording retention and audit</summary>
            <form className="my-4 grid max-w-lg gap-3" onSubmit={(event) => {
              event.preventDefault();
              const value = text(new FormData(event.currentTarget), "days");
              if (value && !window.confirm(`Automatically delete this school's recordings when they're older than ${value} days?`)) return;
              void run(async () => {
                await api.schoolRetention(school.id, value ? Number(value) : null);
                return "Recording retention saved.";
              });
            }}>
              <Label htmlFor="retention-days">Recording retention in days</Label>
              <Input id="retention-days" name="days" type="number" min={30} max={3650} defaultValue={school.recording_retention_days ?? ""} placeholder="Keep recordings until deleted" />
              <Button type="submit" disabled={busy}>Save retention policy</Button>
            </form>
            <a className="text-sm font-semibold text-primary underline" href={`${API_BASE}/schools/${school.id}/audit.csv`}>Download school audit CSV</a>
          </details>
        </>
      )}
    </div>
  );
}

function SchoolInstructorCodes({ schoolId }: { schoolId: string }) {
  const [open, setOpen] = useState(false);
  const [issued, setIssued] = useState<Awaited<ReturnType<typeof api.issueInstructorCode>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const codes = useQuery({
    queryKey: ["school-instructor-codes", schoolId],
    queryFn: () => api.instructorCodes(schoolId),
    enabled: open,
  });

  async function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setIssued(null);
    setCopied(false);
    setError("");
    try {
      setIssued(await api.issueInstructorCode(schoolId, text(form, "email")));
      void codes.refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not generate an instructor code.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="space-y-3 rounded-2xl border bg-card p-4" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold">Instructor authorization codes</summary>
      <p className="text-sm text-muted-foreground">A new instructor joins this school when they register with their code. To add an instructor who already has an account, use Roster and school roles.</p>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => void issue(event)}>
        <div className="min-w-0 flex-1 space-y-2">
          <Label htmlFor="school-instructor-email">New instructor email</Label>
          <Input id="school-instructor-email" name="email" type="email" required />
        </div>
        <Button type="submit" disabled={busy}>Generate code</Button>
      </form>
      {issued && (
        <div className="space-y-2 rounded-lg border p-3" role="status">
          <p className="text-sm">Single-use code for {issued.email}. Copy it now and share it privately.</p>
          <code className="block wrap-anywhere">{issued.code}</code>
          <Button size="sm" variant="outline" onClick={() => {
            void navigator.clipboard.writeText(issued.code).then(() => setCopied(true))
              .catch(() => setError("Could not copy the code. Select it to copy it manually."));
          }}>{copied ? "Copied" : "Copy code"}</Button>
        </div>
      )}
      {(error || codes.isError) && <p role="alert" className="text-sm text-destructive">{error || "Could not load instructor codes."}</p>}
      {Boolean(codes.data?.length) && (
        <ul className="max-h-64 divide-y overflow-auto text-sm">
          {codes.data?.map((row) => (
            <li key={row.email} className="flex flex-wrap justify-between gap-2 py-2">
              <span className="wrap-anywhere">{row.email}</span>
              <span className="text-muted-foreground">
                {row.used_at ? "Used" : Date.parse(row.expires_at) <= Date.now() ? "Expired" : `Expires ${formatWhen(row.expires_at)}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
