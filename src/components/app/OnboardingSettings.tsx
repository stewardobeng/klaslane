import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { api, formatWhen } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";

export function OnboardingSettings() {
  const cache = useQueryClient();
  const codes = useQuery({ queryKey: ["instructor-codes"], queryFn: api.instructorCodes });
  const smtp = useQuery({ queryKey: ["smtp-settings"], queryFn: api.smtp });
  const [issued, setIssued] = useState<Awaited<ReturnType<typeof api.issueInstructorCode>> | null>(
    null,
  );
  const [issuing, setIssuing] = useState(false);
  const [mailBusy, setMailBusy] = useState(false);

  async function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (issuing) return;
    const form = new FormData(event.currentTarget);
    setIssuing(true);
    try {
      setIssued(await api.issueInstructorCode(String(form.get("email") ?? "").trim()));
      void cache.invalidateQueries({ queryKey: ["instructor-codes"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not issue an instructor code.");
    } finally {
      setIssuing(false);
    }
  }

  async function saveMail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mailBusy) return;
    const fields = new FormData(event.currentTarget);
    const value = (name: string) => String(fields.get(name) ?? "").trim();
    const password = String(fields.get("password") ?? "");
    setMailBusy(true);
    try {
      const saved = await api.saveSmtp({
        host: value("host"),
        port: Number(value("port")),
        security: value("security") === "tls" ? "tls" : "starttls",
        username: value("username"),
        from_email: value("from_email"),
        from_name: value("from_name"),
        ...(password ? { password } : {}),
      });
      const input = event.target as HTMLFormElement;
      const secret = input.elements.namedItem("password");
      if (secret instanceof HTMLInputElement) secret.value = "";
      cache.setQueryData(["smtp-settings"], saved);
      toast.success("SMTP settings saved");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save SMTP settings.");
    } finally {
      setMailBusy(false);
    }
  }

  async function testMail() {
    if (mailBusy) return;
    setMailBusy(true);
    try {
      await api.testSmtp();
      toast.success("Test email accepted by the SMTP server.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not send a test email.");
    } finally {
      setMailBusy(false);
    }
  }

  const mail = smtp.data;
  return (
    <div className="grid items-start gap-5 xl:grid-cols-2">
      <section className="space-y-4 rounded-xl border bg-card p-4 sm:p-5">
        <h2 className="text-lg font-bold">Instructor authorization</h2>
        <form onSubmit={(event) => void issue(event)} className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 space-y-2">
            <Label htmlFor="instructor-email">Instructor email</Label>
            <Input id="instructor-email" name="email" type="email" required />
          </div>
          <Button type="submit" disabled={issuing}>
            Generate code
          </Button>
        </form>
        {issued && (
          <div className="space-y-2 rounded-lg border p-3" role="status">
            <p className="text-sm">
              Single-use code for {issued.email}. Copy it now and share it with the instructor.
            </p>
            <code className="block wrap-anywhere">{issued.code}</code>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void navigator.clipboard
                  .writeText(issued.code)
                  .then(() => toast.success("Code copied"))
                  .catch(() => toast.error("Could not copy the code."))
              }
            >
              Copy code
            </Button>
          </div>
        )}
        {codes.error && (
          <p role="alert" className="text-sm text-destructive">
            Could not load instructor codes.
          </p>
        )}
        <ul className="max-h-64 divide-y overflow-auto text-sm">
          {codes.data?.map((row) => (
            <li key={row.email} className="flex flex-wrap justify-between gap-2 py-2">
              <span className="wrap-anywhere">{row.email}</span>
              <span className="text-muted-foreground">
                {row.used_at
                  ? "Used"
                  : Date.parse(row.expires_at) <= Date.now()
                    ? "Expired"
                    : `Expires ${formatWhen(row.expires_at)}`}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section className="space-y-4 rounded-xl border bg-card p-4 sm:p-5">
        <h2 className="text-lg font-bold">SMTP email settings</h2>
        {smtp.isPending && <p role="status">Loading SMTP settings…</p>}
        {smtp.error && (
          <p role="alert" className="text-sm text-destructive">
            Could not load SMTP settings.
          </p>
        )}
        {smtp.isSuccess && (
          <form onSubmit={(event) => void saveMail(event)} className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="smtp-host">SMTP host</Label>
              <Input id="smtp-host" name="host" defaultValue={mail?.host} required />
            </div>
            <div className="space-y-2">
              <Label htmlFor="smtp-port">Port</Label>
              <Input
                id="smtp-port"
                name="port"
                type="number"
                min={1}
                max={65535}
                defaultValue={mail?.port ?? 587}
                required
              />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="smtp-security">Encryption</Label>
              <select
                id="smtp-security"
                name="security"
                defaultValue={mail?.security ?? "starttls"}
                className="h-9 w-full rounded-md border bg-background px-3 text-sm"
              >
                <option value="starttls">STARTTLS</option>
                <option value="tls">TLS</option>
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="smtp-user">Username</Label>
              <Input
                id="smtp-user"
                name="username"
                defaultValue={mail?.username}
                autoComplete="off"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="smtp-password">Password</Label>
              <PasswordInput
                id="smtp-password"
                name="password"
                autoComplete="new-password"
                placeholder={mail?.has_password ? "Password saved" : undefined}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="smtp-email">From email</Label>
              <Input
                id="smtp-email"
                name="from_email"
                type="email"
                defaultValue={mail?.from_email}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="smtp-name">From name</Label>
              <Input
                id="smtp-name"
                name="from_name"
                defaultValue={mail?.from_name ?? "Klaslane"}
              />
            </div>
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              <Button type="submit" disabled={mailBusy}>
                Save SMTP settings
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!mail || mailBusy}
                onClick={() => void testMail()}
              >
                Send test email to me
              </Button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
