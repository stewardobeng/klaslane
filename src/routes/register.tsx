import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { AuthShell } from "./login";
import { signUp } from "@/lib/session";

export const Route = createFileRoute("/register")({
  head: () => ({
    meta: [
      { title: "Create account — Klaslane" },
      { name: "description", content: "Create your Klaslane account." },
    ],
  }),
  component: Register,
});

function Register() {
  const nav = useNavigate();
  const [form, setForm] = useState({
    name: "",
    email: "",
    password: "",
    code: "",
    role: "student" as "student" | "instructor",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (form.password.length < 8) {
      setError("Use at least 8 characters for your password.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { code, ...account } = form;
      await signUp({
        ...account,
        email: form.email.trim(),
        name: form.name.trim(),
        ...(form.role === "instructor"
          ? { instructor_code: code.trim() }
          : { classroom_code: code.trim() }),
      });
      if (form.role === "student") {
        toast.success("Enrollment requested. Your instructor can now approve it.");
        void nav({ to: "/dashboard", search: { view: "classrooms" } });
      } else {
        toast.success("Account created");
        void nav({ to: "/dashboard" });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the account");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell title="Create your account" subtitle="Teach live or join classes from any browser.">
      <form method="post" onSubmit={submit} className="mt-6 space-y-4">
        <div className="space-y-2">
          <Label htmlFor="name">Full name</Label>
          <Input
            id="name"
            required
            value={form.name}
            onChange={(e) => set("name", e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            name="email"
            type="email"
            required
            autoComplete="username"
            value={form.email}
            onChange={(e) => set("email", e.target.value)}
            placeholder="you@school.edu"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="password">Password</Label>
          <PasswordInput
            id="password"
            name="password"
            required
            autoComplete="new-password"
            value={form.password}
            onChange={(e) => set("password", e.target.value)}
            placeholder="At least 8 characters"
          />
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">I am joining as</legend>
          <div className="grid grid-cols-2 gap-2">
            {(["student", "instructor"] as const).map((role) => (
              <button
                key={role}
                type="button"
                onClick={() =>
                  setForm((current) =>
                    current.role === role ? current : { ...current, role, code: "" },
                  )
                }
                aria-pressed={form.role === role}
                className={`min-h-10 rounded-lg border px-3 py-2 text-sm font-semibold capitalize transition-colors ${
                  form.role === role
                    ? "border-primary bg-primary text-primary-foreground hover:bg-primary-hover"
                    : "border-input bg-card text-foreground hover:bg-muted"
                }`}
              >
                {role}
              </button>
            ))}
          </div>
        </fieldset>
        <div className="space-y-2">
          <Label htmlFor="registration-code">
            {form.role === "instructor"
              ? "Instructor authorization code"
              : "Classroom enrollment code"}
          </Label>
          <Input
            id="registration-code"
            required
            value={form.code}
            onChange={(event) => set("code", event.target.value)}
            maxLength={form.role === "instructor" ? 128 : 24}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
          <p className="text-xs text-muted-foreground">
            {form.role === "instructor"
              ? "Ask your school administrator for a code issued to this email. You’ll join that school when you register."
              : "Ask your instructor for the classroom code. They’ll review your enrollment request."}
          </p>
        </div>
        {error && (
          <p
            role="alert"
            className="rounded-md bg-destructive px-3 py-2 text-sm font-medium text-destructive-foreground"
          >
            {error}
          </p>
        )}
        <Button type="submit" className="h-11 w-full" disabled={busy}>
          {busy ? "Creating…" : "Create account"}
        </Button>
      </form>
      <p className="mt-6 text-center text-sm text-muted-foreground">
        Already registered?{" "}
        <Link to="/login" className="font-semibold text-foreground underline underline-offset-4">
          Sign in
        </Link>
      </p>
    </AuthShell>
  );
}
