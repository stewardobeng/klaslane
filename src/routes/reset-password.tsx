import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { AuthShell } from "./login";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";

export const Route = createFileRoute("/reset-password")({
  head: () => ({ meta: [{ title: "Reset password — Klaslane" }] }),
  component: PasswordReset,
});

function PasswordReset() {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    function readToken() {
      const next = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
      setToken(next);
      setDone(false);
      setError("");
    }
    readToken();
    window.addEventListener("hashchange", readToken);
    return () => window.removeEventListener("hashchange", readToken);
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setError("");
    setBusy(true);
    try {
      if (token) {
        const password = String(form.get("password") ?? "");
        if (password !== form.get("confirm")) throw new Error("The passwords must match.");
        await api.resetPassword(token, password);
        window.history.replaceState(null, "", "/reset-password");
      } else {
        await api.forgotPassword(String(form.get("email") ?? "").trim());
      }
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reset your password.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell
      title="Reset your password"
      subtitle={token ? "Choose a new password." : "Request a reset link by email."}
      allowSignedIn
    >
      {done ? (
        <p role="status" className="mt-6 text-sm">
          {token
            ? "Your password has been changed."
            : "If an account uses that email, you’ll receive a reset link."}
        </p>
      ) : (
        <form onSubmit={(event) => void submit(event)} className="mt-6 space-y-4">
          {token ? (
            <>
              <div className="space-y-2">
                <Label htmlFor="new-password">New password</Label>
                <PasswordInput
                  id="new-password"
                  name="password"
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={200}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirm-password">Confirm password</Label>
                <PasswordInput
                  id="confirm-password"
                  name="confirm"
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={200}
                  required
                />
              </div>
            </>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="reset-email">Email</Label>
              <Input id="reset-email" name="email" type="email" autoComplete="email" required />
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? "Working…" : token ? "Set new password" : "Send reset link"}
          </Button>
        </form>
      )}
      <a
        href="/login"
        className="mt-6 block text-center text-sm font-medium text-primary hover:underline"
      >
        Back to sign in
      </a>
      {token && error && (
        <Link
          to="/reset-password"
          hash=""
          reloadDocument
          className="mt-3 block text-center text-sm font-medium text-primary"
        >
          Request a new link
        </Link>
      )}
    </AuthShell>
  );
}
