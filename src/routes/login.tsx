import { api, type SignInChallenge, type VerificationMethod } from "@/lib/api";
import { ThemeToggle } from "@/components/app/ThemeToggle";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { AuthenticatorCode } from "@/components/app/AuthenticatorCode";
import { Logo } from "@/components/app/AppShell";
import { loadSession, readSignInEmail, signIn, useSession, verifySignIn } from "@/lib/session";

export const Route = createFileRoute("/login")({
  head: () => ({
    meta: [
      { title: "Sign in — Chalkline" },
      { name: "description", content: "Sign in to your Chalkline live classroom." },
    ],
  }),
  component: Login,
});

export function AuthShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  const nav = useNavigate();
  const { user } = useSession();
  useEffect(() => {
    void loadSession();
  }, []);
  useEffect(() => {
    if (user) void nav({ to: "/dashboard", replace: true });
  }, [nav, user]);

  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <div className="relative w-full max-w-md rounded-xl border bg-card p-5 sm:p-8">
        <ThemeToggle className="absolute top-3 right-3 size-9" />
        <header className="text-center">
          <div className="flex justify-center">
            <Logo />
          </div>
          <h1 className="mt-6 text-3xl leading-tight font-bold tracking-[-0.045em] wrap-anywhere sm:text-4xl">
            {title}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">{subtitle}</p>
        </header>
        {children}
      </div>
    </main>
  );
}

function Login() {
  const [email, setEmail] = useState("");
  const [challenge, setChallenge] = useState<SignInChallenge | null>(null);
  const [method, setMethod] = useState<VerificationMethod>("authenticator");
  const [whatsAppSent, setWhatsAppSent] = useState(false);
  const [cooldown, setCooldown] = useState(false);
  const methods = challenge?.methods ?? (challenge ? (["authenticator", "recovery"] as const) : []);
  const labels = {
    authenticator: "Authenticator",
    whatsapp: "WhatsApp",
    recovery: "Recovery code",
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setEmail((value) => value || readSignInEmail());
  }, []);

  useEffect(() => {
    if (!cooldown) return;
    const timeout = window.setTimeout(() => setCooldown(false), 60000);
    return () => window.clearTimeout(timeout);
  }, [cooldown]);

  async function sendWhatsApp() {
    if (!challenge || busy || cooldown) return;
    setBusy(true);
    setError(null);
    try {
      await api.sendLoginWhatsApp(challenge.challenge);
      setWhatsAppSent(true);
      setCooldown(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send a WhatsApp code.");
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      if (challenge) {
        await verifySignIn(challenge.challenge, String(form.get("code") ?? "").trim(), method);
      } else {
        const result = await signIn(email.trim(), String(form.get("password") ?? ""));
        if ("challenge" in result) {
          setChallenge(result);
          setMethod(result.methods?.[0] ?? "authenticator");
          setWhatsAppSent(false);
          setCooldown(false);
          return;
        }
      }
      toast.success("Welcome back");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign in");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell
      title={challenge ? "Verify your sign-in" : "Welcome back"}
      subtitle={
        challenge
          ? "Choose a verification method to finish signing in."
          : "Sign in to host or join your classes."
      }
    >
      <form
        key={challenge ? method : "password"}
        method="post"
        onSubmit={submit}
        className="mt-6 space-y-4"
      >
        {challenge ? (
          <>
            {methods.length > 1 && (
              <div role="group" aria-label="Verification method" className="flex flex-wrap gap-2">
                {methods.map((item) => (
                  <Button
                    key={item}
                    type="button"
                    size="sm"
                    variant={method === item ? "secondary" : "outline"}
                    aria-pressed={method === item}
                    disabled={busy}
                    onClick={() => {
                      setMethod(item);
                      setError(null);
                    }}
                  >
                    {labels[item]}
                  </Button>
                ))}
              </div>
            )}
            {method === "whatsapp" && (
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground" role="status">
                  {whatsAppSent ? "Code sent to" : "Send a code to"} {challenge.whatsapp_phone_hint}{" "}
                  on WhatsApp.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy || cooldown}
                  onClick={() => void sendWhatsApp()}
                >
                  {busy && !whatsAppSent
                    ? "Sending…"
                    : whatsAppSent
                      ? "Resend code"
                      : "Send WhatsApp code"}
                </Button>
              </div>
            )}
            {(method !== "whatsapp" || whatsAppSent) && (
              <AuthenticatorCode
                id="sign-in-code"
                recovery={method === "recovery"}
                label={
                  method === "whatsapp"
                    ? "WhatsApp code"
                    : method === "recovery"
                      ? "Recovery code"
                      : "Authenticator code"
                }
              />
            )}
          </>
        ) : (
          <>
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                name="email"
                type="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="username"
                placeholder="you@school.edu"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <PasswordInput
                id="password"
                name="password"
                required
                autoComplete="current-password"
                placeholder="••••••••"
              />
            </div>
          </>
        )}
        {error && (
          <p
            role="alert"
            className="rounded-md bg-destructive px-3 py-2 text-sm font-medium text-destructive-foreground"
          >
            {error}
          </p>
        )}
        {(!challenge || method !== "whatsapp" || whatsAppSent) && (
          <Button type="submit" className="h-11 w-full" disabled={busy}>
            {busy
              ? challenge
                ? "Verifying…"
                : "Signing in…"
              : challenge
                ? "Verify and sign in"
                : "Sign in"}
          </Button>
        )}
        {challenge && (
          <Button
            type="button"
            variant="outline"
            className="w-full"
            disabled={busy}
            onClick={() => {
              setChallenge(null);
              setError(null);
            }}
          >
            Back to sign in
          </Button>
        )}
      </form>
      {!challenge && (
        <p className="mt-6 text-center text-sm text-muted-foreground">
          New here?{" "}
          <Link
            to="/register"
            className="font-semibold text-foreground underline underline-offset-4"
          >
            Create an account
          </Link>
        </p>
      )}
    </AuthShell>
  );
}
