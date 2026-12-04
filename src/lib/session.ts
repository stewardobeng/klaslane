/** Session store: current user plus participant session for a live room. */
import { useSyncExternalStore } from "react";
import { api, ApiError, type JoinResult, type User, type CodeVerificationMethod } from "./api";
import { readCallPreferences, rememberCallPreferences } from "./call-preferences";

type State = {
  user: User | null;
  loading: boolean;
  error: string | null;
};

let state: State = { user: null, loading: true, error: null };
const listeners = new Set<() => void>();
const SIGN_OUT_KEY = "gradroom.signed-out";
const SIGN_IN_EMAIL = "gradroom.sign-in-email";
let sessionCheck: Promise<void> | undefined;
let sessionVersion = 0;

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

export function loadSession() {
  if (sessionCheck) return sessionCheck;
  const version = sessionVersion;
  if (!state.user) set({ loading: true, error: null });
  const pending = api
    .me()
    .then((user) => {
      if (version === sessionVersion) {
        rememberSignInEmail(user.email);
        set({ user, loading: false, error: null });
      }
    })
    .catch((error) => {
      if (version !== sessionVersion) return;
      if (error instanceof ApiError && error.status === 401) {
        if (state.user) clearRoomSession();
        set({ user: null, loading: false, error: null });
      } else {
        set({ loading: false, error: "Could not check your sign-in. Please try again." });
      }
    })
    .finally(() => {
      if (sessionCheck === pending) sessionCheck = undefined;
    });
  sessionCheck = pending;
  return pending;
}

function setSignedInUser(user: User | null) {
  sessionVersion += 1;
  sessionCheck = undefined;
  set({ user, loading: false, error: null });
}

export function watchBrowserSession(onSignOut: () => void) {
  const syncSignOut = (event: StorageEvent) => {
    if (event.key === SIGN_OUT_KEY) {
      setSignedInUser(null);
      clearRoomSession();
      onSignOut();
    }
  };
  const restore = (event: PageTransitionEvent) => {
    if (event.persisted) void loadSession();
  };
  window.addEventListener("storage", syncSignOut);
  window.addEventListener("pageshow", restore);
  return () => {
    window.removeEventListener("storage", syncSignOut);
    window.removeEventListener("pageshow", restore);
  };
}

export async function signIn(email: string, password: string, classroomCode?: string, name?: string) {
  set({ error: null });
  const result = await api.login({
    email,
    password,
    ...(name ? { name } : {}),
    ...(classroomCode ? { classroom_code: classroomCode } : {}),
  });
  if ("user" in result) completeSignIn(result.user);
  return result;
}

export async function verifySignIn(challenge: string, code: string, method?: CodeVerificationMethod) {
  const { user } = await api.verifyLogin(challenge, code, method);
  completeSignIn(user);
}

export async function verifyPasskeySignIn(challenge: string) {
  const { startAuthentication } = await import("@simplewebauthn/browser");
  const optionsJSON = await api.loginPasskeyOptions(challenge);
  const credential = await startAuthentication({ optionsJSON });
  const { user } = await api.verifyLoginPasskey(challenge, credential);
  completeSignIn(user);
}

function completeSignIn(user: User) {
  rememberSignInEmail(user.email);
  setSignedInUser(user);
}

export function updateSignedInProfile(user: User) {
  if (state.user?.id !== user.id) return;
  if (state.user.name !== user.name) {
    const preferredName = readCallPreferences(user.id).displayName;
    if (!preferredName || preferredName === state.user.name) {
      rememberCallPreferences(user.id, { displayName: user.name });
    }
  }
  setSignedInUser(user);
}

export async function signUp(input: {
  name: string;
  email: string;
  password: string;
  role: "student" | "instructor";
  classroom_code?: string;
  instructor_code?: string;
}) {
  set({ error: null });
  const { user } = await api.register(input);
  completeSignIn(user);
  return user;
}

export function readSignInEmail() {
  try {
    return localStorage.getItem(SIGN_IN_EMAIL) ?? "";
  } catch {
    return "";
  }
}

function rememberSignInEmail(email: string) {
  try {
    localStorage.setItem(SIGN_IN_EMAIL, email);
  } catch {
    // Sign-in works without browser storage.
  }
}

export async function signOut() {
  await api.logout();
  setSignedInUser(null);
  clearRoomSession();
  try {
    localStorage.setItem(SIGN_OUT_KEY, String(Date.now()));
  } catch {
    // Sign-out succeeds even when the browser restricts local storage.
  }
}

/* ---------- in-room participant session (persisted per tab) ---------- */
const ROOM_KEY = "gradroom.session";
const RESUME_TTL = 12 * 60 * 60 * 1000;

export type RoomMedia = {
  camera: boolean;
  microphone: boolean;
  cameraId?: string;
  microphoneId?: string;
  speakerId?: string;
};
export type RoomSession = JoinResult & { media?: RoomMedia; preferenceOwner?: string | null };

type RoomResume = {
  participantId: string;
  guest: boolean;
  media: RoomMedia;
  connectedAt: number;
};

export function roomPreferenceOwner(session: RoomSession | null) {
  if (session?.preferenceOwner !== undefined) return session.preferenceOwner;
  const identity = session?.participant.identity;
  return identity?.startsWith("u-") ? identity.slice(2) : null;
}

function resumeKey(owner: string | null) {
  return `gradroom.room-resume.${owner ?? "guest"}`;
}

function readRoomHistory(key: string): Record<string, RoomResume> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

export function readRoomResume(classId: string, owner: string | null): RoomResume | undefined {
  const room = readRoomHistory(resumeKey(owner))[classId];
  return room && Date.now() - room.connectedAt < RESUME_TTL ? room : undefined;
}

export function saveConnectedRoomMedia(classId: string, session: RoomSession, media: RoomMedia) {
  saveRoomSession(classId, { ...session, media });
  if (session.status !== "admitted") return;
  const key = resumeKey(roomPreferenceOwner(session));
  const now = Date.now();
  const history = readRoomHistory(key);
  delete history[classId];
  const recent = Object.entries(history)
    .filter(([, room]) => now - room.connectedAt < RESUME_TTL)
    .slice(-23);
  try {
    // Room credentials stay in tab storage. Only device choices and an identity marker persist.
    localStorage.setItem(
      key,
      JSON.stringify({
        ...Object.fromEntries(recent),
        [classId]: {
          participantId: session.participant.id,
          guest: session.participant.role === "guest",
          media,
          connectedAt: now,
        },
      }),
    );
  } catch {
    // Rejoining via the lobby still works when local storage is unavailable.
  }
}

export function saveRoomSession(classId: string, join: RoomSession, target: Window = window) {
  try {
    const storage = target.sessionStorage;
    const all = JSON.parse(storage.getItem(ROOM_KEY) ?? "{}");
    all[classId] = join;
    storage.setItem(ROOM_KEY, JSON.stringify(all));
  } catch {
    /* storage unavailable */
  }
}

export function loadRoomSession(classId: string): RoomSession | null {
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
