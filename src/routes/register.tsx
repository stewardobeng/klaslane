import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AuthCard } from "./login";
import { demo, type Role } from "@/lib/demo";

export const Route = createFileRoute("/register")({
  head: () => ({ meta: [{ title: "Create account — Chalkline" }, { name: "description", content: "Create a Chalkline account to teach or attend live classes." }, { property: "og:title", content: "Create account — Chalkline" }, { property: "og:description", content: "Create a Chalkline account to teach or attend live classes." }] }),
  component: Register,
});

function Register() {
  const nav = useNavigate();
  const [f, setF] = useState({ name: "", email: "", pw: "", role: "student" as Role });
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const errs = {
    name: f.name.trim().length < 2 ? "Enter your full name." : "",
    email: /^\S+@\S+\.\S+$/.test(f.email) ? "" : "Enter a valid email address.",
    pw: f.pw.length >= 10 && /\d/.test(f.pw) ? "" : "At least 10 characters, including a number.",
  };
  const [formErr, setFormErr] = useState("");
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTouched({ name: true, email: true, pw: true });
    if (Object.values(errs).some(Boolean)) return;
    const r = demo.register(f.name.trim(), f.email.trim(), f.role);
    if (typeof r === "string") return setFormErr(r);
    toast.success("Account created");
    nav({ to: "/dashboard" });
  };
  const field = (k: "name" | "email" | "pw", label: string, type = "text") => (
    <div className="space-y-1.5">
      <Label htmlFor={k}>{label}</Label>
      <Input id={k} type={type} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} onBlur={() => setTouched({ ...touched, [k]: true })} aria-invalid={!!(touched[k] && errs[k])} aria-describedby={`${k}-e`} />
      {touched[k] && errs[k] && <p id={`${k}-e`} className="text-xs text-destructive">{errs[k]}</p>}
    </div>
  );
  return (
    <AuthCard title="Create your account">
      <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
        {field("name", "Full name")}
        {field("email", "Email", "email")}
        {field("pw", "Password", "password")}
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium">I am a…</legend>
          <div className="grid grid-cols-2 gap-2">
            {(["student", "instructor"] as Role[]).map((r) => (
              <label key={r} className={`cursor-pointer rounded-lg border p-3 text-sm capitalize ${f.role === r ? "border-primary bg-secondary" : ""}`}>
                <input type="radio" name="role" className="sr-only" checked={f.role === r} onChange={() => setF({ ...f, role: r })} />{r}
              </label>
            ))}
          </div>
        </fieldset>
        {formErr && <p role="alert" className="text-sm text-destructive">{formErr}</p>}
        <Button type="submit" className="w-full">Create account</Button>
      </form>
      <p className="mt-6 text-center text-sm text-muted-foreground">Already have an account? <Link to="/login" className="font-semibold text-primary">Sign in</Link></p>
    </AuthCard>
  );
}
