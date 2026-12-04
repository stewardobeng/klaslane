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
import { loadSession, readSignInEmail, signIn, useSession, verifyPasskeySignIn, verifySignIn } from "@/lib/session";
import { publicEntryHeaders, redirectSignedIn } from "@/lib/public-entry";

export const Route = createFileRoute("/login")({
  beforeLoad: redirectSignedIn,
  headers: () => publicEntryHeaders,
  validateSearch: (search: Record<string, unknown>): { sso?: "verify" | "failed" | "unavailable" } =>
    search["sso"] === "verify" || search["sso"] === "failed" || search["sso"] === "unavailable"
      ? { sso: search["sso"] }
      : {},
  head: () => ({
    meta: [
      { title: "Sign in — Klaslane" },
      { name: "description", content: "Sign in to your Klaslane live classroom." },
    ],
  }),
  component: Login,
});

export function AuthShell({
  title,
  subtitle,
  children,
  allowSignedIn = false,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  allowSignedIn?: boolean;
}) {
  const nav = useNavigate();
  const { user } = useSession();
  useEffect(() => {
    void loadSession();
  }, []);
  useEffect(() => {
    if (user && !allowSignedIn) void nav({ to: "/dashboard", replace: true });
  }, [allowSignedIn, nav, user]);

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
  const { sso } = Route.useSearch();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [needsClassroom, setNeedsClassroom] = useState(false);
  const [challenge, setChallenge] = useState<SignInChallenge | null>(null);
  const [method, setMethod] = useState<VerificationMethod>("authenticator");
  const [whatsAppSent, setWhatsAppSent] = useState(false);
  const [cooldown, setCooldown] = useState(false);
  const methods = challenge?.methods ?? (challenge ? (["authenticator", "recovery"] as const) : []);
  const labels = {
    authenticator: "Authenticator",
    passkey: "Passkey",
    whatsapp: "WhatsApp",
    recovery: "Recovery code",
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setEmail((value) => value || readSignInEmail());
  }, []);

  useEffect(() => {
    if (sso === "unavailable") setError("School sign-in is unavailable for that code.");
    if (sso === "failed") setError("School sign-in could not be completed. Check that you linked your school account in Klaslane.");
    if (sso !== "verify") return;
    let active = true;
    setBusy(true);
    void api.schoolSsoFactor().then((result) => {
      if (!active) return;
      setChallenge(result);
      setMethod(result.methods?.[0] ?? "authenticator");
    }).catch(() => {
      if (active) setError("Start school sign-in again to verify your account.");
    }).finally(() => {
      if (active) setBusy(false);
    });
    return () => { active = false; };
  }, [sso]);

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
        if (method === "passkey") {
          await verifyPasskeySignIn(challenge.challenge);
        } else {
          await verifySignIn(challenge.challenge, String(form.get("code") ?? "").trim(), method);
        }
      } else {
        const result = await signIn(
          email.trim(),
          String(form.get("password") ?? ""),
          String(form.get("classroom_code") ?? "").trim(),
          name.trim(),
        );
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
      if (err instanceof Error && err.message.startsWith("Classroom approval required.")) {
        setNeedsClassroom(true);
      }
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
            {method === "passkey" && (
              <p className="text-sm text-muted-foreground">
                Confirm with your device’s passkey, screen lock, or security key.
              </p>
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
            {method !== "passkey" && (method !== "whatsapp" || whatsAppSent) && (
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
              <Label htmlFor="login-name">Name</Label>
              <Input
                id="login-name"
                name="name"
                autoComplete="name"
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
                aria-describedby="login-name-hint"
              />
              <p id="login-name-hint" className="text-xs text-muted-foreground">
                Required for accounts with a passkey.
              </p>
            </div>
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
            {needsClassroom && (
              <div className="space-y-2">
                <Label htmlFor="classroom_code">Classroom enrollment code</Label>
                <Input
                  id="classroom_code"
                  name="classroom_code"
                  maxLength={24}
                  autoComplete="off"
                />
              </div>
            )}
            <Link
              to="/reset-password"
              className="block text-sm font-medium text-primary hover:underline"
            >
              Forgot password?
            </Link>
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
                ? method === "passkey" ? "Verify with passkey" : "Verify and sign in"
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
        <details className="mt-4 rounded-lg border p-3 text-sm">
          <summary className="cursor-pointer font-semibold">Sign in through your school</summary>
          <form action="/api/v1/auth/sso/start" method="get" className="mt-3 grid gap-2">
            <Label htmlFor="school-sign-in-code">School sign-in code</Label>
            <Input id="school-sign-in-code" name="school" required maxLength={63} autoComplete="off" />
            <Button type="submit" variant="outline">Continue to school sign-in</Button>
          </form>
        </details>
      )}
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
