import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Logo } from "@/components/app/AppShell";
import { demo, users } from "@/lib/demo";

export const Route = createFileRoute("/login")({
  head: () => ({ meta: [{ title: "Sign in — Chalkline" }, { name: "description", content: "Sign in to your Chalkline classroom." }, { property: "og:title", content: "Sign in — Chalkline" }, { property: "og:description", content: "Sign in to your Chalkline classroom." }] }),
  component: Login,
});

export function AuthCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="grid min-h-screen place-items-center chalk-grid p-4">
      <div className="w-full max-w-md rounded-2xl border bg-card p-8 shadow-2xl">
        <Logo />
        <h1 className="mt-6 text-2xl font-bold">{title}</h1>
        {children}
      </div>
    </div>
  );
}

function Login() {
  const nav = useNavigate();
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !pw) return setErr("Enter your email and password.");
    setBusy(true);
    setTimeout(() => {
      const r = demo.login(email, pw);
      setBusy(false);
      if (typeof r === "string") return setErr(r);
      toast.success(`Welcome back, ${r.name.replace("Dr. ", "").split(" ")[0]}`);
      nav({ to: r.role === "admin" ? "/admin" : "/dashboard" });
    }, 400);
  };
  return (
    <AuthCard title="Sign in">
      <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
        <div className="space-y-1.5"><Label htmlFor="email">Email</Label><Input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        <div className="space-y-1.5"><Label htmlFor="pw">Password</Label><Input id="pw" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
        {err && <p role="alert" className="text-sm text-destructive">{err}</p>}
        <Button type="submit" className="w-full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</Button>
      </form>
      <div className="mt-6 rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
        <p className="mb-2 font-semibold text-foreground">Demo accounts (password: Password123!)</p>
        <div className="flex flex-wrap gap-1.5">
          {users.slice(0, 3).map((u) => (
            <button key={u.id} type="button" className="rounded-md bg-secondary px-2 py-1 capitalize text-secondary-foreground hover:bg-muted" onClick={() => { setEmail(u.email); setPw("Password123!"); setErr(""); }}>{u.role}</button>
          ))}
        </div>
      </div>
      <p className="mt-6 text-center text-sm text-muted-foreground">New here? <Link to="/register" className="font-semibold text-primary">Create an account</Link></p>
    </AuthCard>
  );
}
