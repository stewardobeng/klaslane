import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Search, Users, CalendarDays, Activity } from "lucide-react";
import { AppShell, RequireUser } from "@/components/app/AppShell";
import { Input } from "@/components/ui/input";
import { initials, useDemo, users } from "@/lib/demo";

export const Route = createFileRoute("/admin")({
  head: () => ({ meta: [{ title: "Admin — Chalkline" }, { name: "description", content: "Manage users, classes and activity." }, { property: "og:title", content: "Admin — Chalkline" }, { property: "og:description", content: "Manage users, classes and activity." }] }),
  component: () => <RequireUser><AppShell><Admin /></AppShell></RequireUser>,
});

const audit = [
  { a: "Dr. Kwame Asante ended “Calculus II — Series Convergence”", t: "3 days ago" },
  { a: "Kofi Boateng was admitted from the waiting room", t: "3 days ago" },
  { a: "Abena Darko registered as a student", t: "1 week ago" },
  { a: "Dr. Kwame Asante scheduled “Organic Chemistry”", t: "1 week ago" },
];

function Admin() {
  const { user, classes } = useDemo();
  const [q, setQ] = useState("");
  if (user?.role !== "admin") return <p className="py-20 text-center text-muted-foreground">Only admins can see this page.</p>;
  const rows = users.filter((u) => (u.name + u.email).toLowerCase().includes(q.toLowerCase()));
  const stats = [
    { i: Users, l: "Users", v: users.length },
    { i: CalendarDays, l: "Scheduled classes", v: classes.filter((c) => c.status === "scheduled").length },
    { i: Activity, l: "Completed classes", v: classes.filter((c) => c.status === "ended").length },
  ];
  return (
    <>
      <h1 className="text-3xl font-extrabold tracking-tight">Admin</h1>
      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        {stats.map(({ i: I, l, v }) => <div key={l} className="rounded-xl border bg-card p-5"><I className="size-5 text-primary" /><div className="mt-3 text-3xl font-extrabold">{v}</div><div className="text-sm text-muted-foreground">{l}</div></div>)}
      </div>
      <div className="mt-8 grid gap-6 lg:grid-cols-3">
        <section className="rounded-xl border bg-card lg:col-span-2">
          <div className="flex items-center justify-between gap-3 border-b p-4">
            <h2 className="font-bold">Users</h2>
            <div className="relative"><Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" /><Input aria-label="Search users" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} className="h-9 pl-8" /></div>
          </div>
          <ul>
            {rows.map((u) => (
              <li key={u.id} className="flex items-center gap-3 border-b p-4 last:border-0">
                <span className="grid size-9 place-items-center rounded-full bg-secondary text-sm font-bold">{initials(u.name)}</span>
                <div className="min-w-0 flex-1"><div className="truncate font-medium">{u.name}</div><div className="truncate text-sm text-muted-foreground">{u.email}</div></div>
                <span className="rounded-full bg-secondary px-2.5 py-0.5 text-xs capitalize">{u.role}</span>
              </li>
            ))}
            {rows.length === 0 && <li className="p-8 text-center text-sm text-muted-foreground">No users match “{q}”.</li>}
          </ul>
        </section>
        <section className="rounded-xl border bg-card">
          <h2 className="border-b p-4 font-bold">Recent activity</h2>
          <ul className="space-y-4 p-4">{audit.map((e) => <li key={e.a} className="text-sm"><p>{e.a}</p><p className="text-xs text-muted-foreground">{e.t}</p></li>)}</ul>
        </section>
      </div>
    </>
  );
}
