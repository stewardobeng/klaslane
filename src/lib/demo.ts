import { useSyncExternalStore } from "react";

export type Role = "admin" | "instructor" | "student";
export type User = { id: string; name: string; email: string; role: Role };
export type ChatMsg = { id: string; userId: string; name: string; text: string; at: number };
export type Task = {
  id: string; kind: "poll" | "quiz" | "file"; title: string; options: string[];
  votes: number[]; correct?: number | undefined; open: boolean; submissions?: { name: string; file: string; at: number }[] | undefined;
};
export type ClassItem = {
  id: string; title: string; subject: string; description: string; start: string; durationMin: number;
  code: string; status: "scheduled" | "ended"; hostId: string;
  chat: ChatMsg[]; files: { name: string; size: string }[]; tasks: Task[]; attendees: string[];
};

export const users: User[] = [
  { id: "u1", name: "Ama Mensah", email: "admin@chalkline.app", role: "admin" },
  { id: "u2", name: "Dr. Kwame Asante", email: "instructor@chalkline.app", role: "instructor" },
  { id: "u3", name: "Efua Owusu", email: "efua@chalkline.app", role: "student" },
  { id: "u4", name: "Kofi Boateng", email: "kofi@chalkline.app", role: "student" },
  { id: "u5", name: "Abena Darko", email: "abena@chalkline.app", role: "student" },
  { id: "u6", name: "Yaw Ofori", email: "yaw@chalkline.app", role: "student" },
];

const day = 86400000;
const iso = (offsetDays: number, h: number) => {
  const d = new Date(Date.now() + offsetDays * day); d.setHours(h, 0, 0, 0); return d.toISOString();
};
const id = () => Math.random().toString(36).slice(2, 9);
const code = () => Array.from({ length: 3 }, () => Math.random().toString(36).slice(2, 5)).join("-");

let state = {
  user: null as User | null,
  classes: [
    { id: "c1", title: "Linear Algebra — Eigenvectors", subject: "Mathematics", description: "Geometric intuition for eigenvalues with worked examples.", start: iso(0, new Date().getHours() + 1), durationMin: 60, code: "lin-alg-101", status: "scheduled", hostId: "u2", chat: [], files: [], tasks: [], attendees: [] },
    { id: "c2", title: "Organic Chemistry: Reaction Mechanisms", subject: "Chemistry", description: "SN1 vs SN2, nucleophiles and leaving groups.", start: iso(2, 10), durationMin: 90, code: "org-chm-204", status: "scheduled", hostId: "u2", chat: [], files: [], tasks: [], attendees: [] },
    { id: "c3", title: "Intro to Thermodynamics", subject: "Physics", description: "First law, enthalpy and heat engines.", start: iso(5, 14), durationMin: 60, code: "thr-dyn-110", status: "scheduled", hostId: "u2", chat: [], files: [], tasks: [], attendees: [] },
    { id: "c4", title: "Calculus II — Series Convergence", subject: "Mathematics", description: "Ratio, root and comparison tests.", start: iso(-3, 9), durationMin: 75, code: "cal-two-150", status: "ended", hostId: "u2",
      chat: [
        { id: "m1", userId: "u2", name: "Dr. Kwame Asante", text: "Welcome everyone! We'll start with the ratio test.", at: Date.now() - 3 * day },
        { id: "m2", userId: "u3", name: "Efua Owusu", text: "Does the ratio test work when the limit equals 1?", at: Date.now() - 3 * day + 600000 },
        { id: "m3", userId: "u2", name: "Dr. Kwame Asante", text: "Great question — no, it's inconclusive. 👍", at: Date.now() - 3 * day + 660000 },
        { id: "m4", userId: "u4", name: "Kofi Boateng", text: "Thanks, that cleared it up!", at: Date.now() - 3 * day + 900000 },
      ],
      files: [{ name: "series-cheatsheet.pdf", size: "412 KB" }, { name: "worked-examples.png", size: "1.1 MB" }],
      tasks: [
        { id: "t1", kind: "quiz", title: "Which test is best for Σ n!/nⁿ?", options: ["Ratio test", "Integral test", "p-series", "Alternating series"], votes: [9, 1, 2, 0], correct: 0, open: false },
        { id: "t2", kind: "poll", title: "How confident do you feel about series?", options: ["Very", "Somewhat", "Not yet"], votes: [4, 6, 2], open: false },
        { id: "t3", kind: "file", title: "Upload your homework set 4", options: [], votes: [], open: false, submissions: [{ name: "Efua Owusu", file: "hw4-efua.pdf", at: Date.now() - 3 * day }, { name: "Abena Darko", file: "hw4-abena.jpg", at: Date.now() - 3 * day }] },
      ],
      attendees: ["Efua Owusu", "Kofi Boateng", "Abena Darko", "Yaw Ofori"] },
    { id: "c5", title: "Cell Biology: Mitosis", subject: "Biology", description: "Phases of mitosis and checkpoints.", start: iso(-8, 11), durationMin: 60, code: "cel-bio-120", status: "ended", hostId: "u2",
      chat: [{ id: "m5", userId: "u5", name: "Abena Darko", text: "Can you share the diagram?", at: Date.now() - 8 * day }],
      files: [{ name: "mitosis-diagram.png", size: "860 KB" }],
      tasks: [{ id: "t4", kind: "poll", title: "Which phase is hardest?", options: ["Prophase", "Metaphase", "Anaphase", "Telophase"], votes: [3, 2, 5, 1], open: false }],
      attendees: ["Efua Owusu", "Abena Darko", "Yaw Ofori"] },
  ] as ClassItem[],
};

const subs = new Set<() => void>();
const emit = () => { state = { ...state }; subs.forEach((f) => f()); };
export const useDemo = () => useSyncExternalStore((f) => (subs.add(f), () => subs.delete(f)), () => state, () => state);

export const demo = {
  login(email: string, password: string): User | string {
    const u = users.find((x) => x.email.toLowerCase() === email.toLowerCase().trim());
    if (!u || password !== "Password123!") return "Email or password is incorrect.";
    state.user = u; emit(); return u;
  },
  register(name: string, email: string, role: Role): User | string {
    if (users.some((u) => u.email === email)) return "An account with that email already exists.";
    const u = { id: id(), name, email, role }; users.push(u); state.user = u; emit(); return u;
  },
  logout() { state.user = null; emit(); },
  saveClass(c: Partial<ClassItem> & { title: string; subject: string; description: string; start: string; durationMin: number }) {
    if (c.id) state.classes = state.classes.map((x) => (x.id === c.id ? { ...x, ...c } : x));
    else state.classes = [...state.classes, { id: id(), code: code(), status: "scheduled", hostId: state.user?.id ?? "u2", chat: [], files: [], tasks: [], attendees: [], ...c } as ClassItem];
    emit();
  },
  deleteClass(cid: string) { state.classes = state.classes.filter((c) => c.id !== cid); emit(); },
  endClass(cid: string, extra: Partial<ClassItem>) { state.classes = state.classes.map((c) => (c.id === cid ? { ...c, ...extra, status: "ended" } : c)); emit(); },
};

export const initials = (n: string) => n.replace(/^Dr\.\s*/, "").split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
export const fmtDate = (s: string) => new Date(s).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
export const fmtTime = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
export const newId = id;

export const session = { name: "", cam: true, mic: true, camId: "", micId: "", stream: null as MediaStream | null };
