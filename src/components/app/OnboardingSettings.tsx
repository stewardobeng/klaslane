import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";

export function OnboardingSettings() {
  const cache = useQueryClient();
  const smtp = useQuery({ queryKey: ["smtp-settings"], queryFn: api.smtp });
  const [mailBusy, setMailBusy] = useState(false);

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
      <section className="space-y-3 rounded-xl border bg-card p-4 sm:p-5">
        <h2 className="text-lg font-bold">Instructor authorization</h2>
        <p className="text-sm text-muted-foreground">Generate registration codes in the school that the instructor will join.</p>
        <Button asChild variant="outline">
          <Link to="/dashboard" search={{ view: "schools" }}>Open Schools</Link>
        </Button>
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
