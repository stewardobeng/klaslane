/** Session store: current user plus participant session for a live room. */
import { useSyncExternalStore } from "react";
import { api, type JoinResult, type User } from "./api";

type State = {
  user: User | null;
  loading: boolean;
  error: string | null;
};

let state: State = { user: null, loading: true, error: null };
const listeners = new Set<() => void>();

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useSession() {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
}

export async function loadSession() {
  try {
    const user = await api.me();
    set({ user, loading: false, error: null });
  } catch {
    set({ user: null, loading: false });
  }
}

export async function signIn(email: string, password: string) {
  set({ error: null });
  const { user } = await api.login({ email, password });
  set({ user, loading: false });
  return user;
}

export async function signUp(input: {
  name: string;
  email: string;
  password: string;
  role: "student" | "instructor";
}) {
  set({ error: null });
  const { user } = await api.register(input);
  set({ user, loading: false });
  return user;
}

export async function signOut() {
  try {
    await api.logout();
  } finally {
    set({ user: null });
    clearRoomSession();
  }
}

/* ---------- in-room participant session (persisted per tab) ---------- */
const ROOM_KEY = "gradroom.session";

export function saveRoomSession(classId: string, join: JoinResult) {
  try {
    const all = JSON.parse(sessionStorage.getItem(ROOM_KEY) ?? "{}");
    all[classId] = join;
    sessionStorage.setItem(ROOM_KEY, JSON.stringify(all));
  } catch {
    /* storage unavailable */
  }
}

export function loadRoomSession(classId: string): JoinResult | null {
  try {
    const all = JSON.parse(sessionStorage.getItem(ROOM_KEY) ?? "{}");
    return all[classId] ?? null;
  } catch {
    return null;
  }
}

export function clearRoomSession(classId?: string) {
  try {
    if (!classId) {
      sessionStorage.removeItem(ROOM_KEY);
      return;
    }
    const all = JSON.parse(sessionStorage.getItem(ROOM_KEY) ?? "{}");
    delete all[classId];
    sessionStorage.setItem(ROOM_KEY, JSON.stringify(all));
  } catch {
    /* ignore */
  }
}
