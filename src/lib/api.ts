/** Typed API client for the Gradroom backend. Cookie session plus CSRF header. */

export const API_BASE = "/api/v1";

export type Role = "admin" | "instructor" | "student";
export type ClassStatus = "scheduled" | "live" | "ended" | "cancelled";

export type User = {
  id: string;
  name: string;
  email: string;
  role: Role;
  created_at: string;
};

export type Klass = {
  id: string;
  title: string;
  subject: string;
  description: string;
  host_id: string;
  host_name: string | null;
  start_at: string;
  duration_min: number;
  join_code: string;
  status: ClassStatus;
  waiting_room: boolean;
  room_locked: boolean;
  recording_enabled: boolean;
  started_at: string | null;
  ended_at: string | null;
  created_at: string;
  participant_count: number;
  is_host: boolean;
};

export type Participant = {
  id: string;
  display_name: string;
  role: "host" | "instructor" | "student" | "guest";
  status: "waiting" | "admitted" | "denied" | "removed" | "left";
  can_draw: boolean;
  identity: string;
  joined_at: string | null;
};

export type JoinResult = {
  participant: Participant;
  class_id: string;
  status: string;
  participant_token: string | null;
  livekit_url: string | null;
  livekit_token: string | null;
  is_host: boolean;
  can_draw: boolean;
  waiting_room: boolean;
};

export type ChatMessage = {
  id: string;
  display_name: string;
  text: string;
  created_at: string;
  user_id: string | null;
};

export type Task = {
  id: string;
  kind: "poll" | "quiz" | "file";
  title: string;
  options: string[];
  correct_index: number | null;
  is_open: boolean;
  created_at: string;
};

export type Recording = {
  id: string;
  status: "starting" | "active" | "processing" | "completed" | "failed";
  file_name: string | null;
  size_bytes: number | null;
  duration_sec: number | null;
  started_at: string;
  ended_at: string | null;
  error: string | null;
};

export type Doc = {
  id: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  page_count: number;
  current_page: number;
  created_at: string;
};

export type WhiteboardPage = { page_index: number; strokes: Stroke[]; updated_at: string };
export type Stroke = {
  tool: "pen" | "highlighter" | "eraser" | "line" | "rect" | "ellipse" | "text";
  color: string;
  width: number;
  points: { x: number; y: number }[];
  text?: string;
};

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function csrfToken(): string {
  const match = document.cookie.match(/(?:^|;\s*)gr_csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method ?? "GET").toUpperCase();
  const headers = new Headers(options.headers);
  if (!(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) headers.set("X-CSRF-Token", csrfToken());

  const res = await fetch(`${API_BASE}${path}`, { ...options, headers, credentials: "include" });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const detail =
      (data && (data.detail || data.error)) ||
      (res.status === 401 ? "Please sign in again" : `Request failed (${res.status})`);
    throw new ApiError(res.status, typeof detail === "string" ? detail : JSON.stringify(detail));
  }
  return data as T;
}

export const api = {
  // auth
  register: (body: {
    name: string;
    email: string;
    password: string;
    role: "student" | "instructor";
  }) => request<{ user: User }>("/auth/register", { method: "POST", body: JSON.stringify(body) }),
  login: (body: { email: string; password: string }) =>
    request<{ user: User }>("/auth/login", { method: "POST", body: JSON.stringify(body) }),
  logout: () => request<void>("/auth/logout", { method: "POST" }),
  me: () => request<User>("/auth/me"),

  // classes
  classes: (scope: "mine" | "upcoming" | "past" | "joined" | "all" = "mine") =>
    request<Klass[]>(`/classes?scope=${scope}`),
  klass: (id: string, invite?: string) =>
    request<Klass>(`/classes/${id}${invite ? `?invite=${encodeURIComponent(invite)}` : ""}`),
  createClass: (body: Partial<Klass> & { title: string; start_at: string }) =>
    request<Klass>("/classes", { method: "POST", body: JSON.stringify(body) }),
  updateClass: (id: string, body: Record<string, unknown>) =>
    request<Klass>(`/classes/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteClass: (id: string) => request<void>(`/classes/${id}`, { method: "DELETE" }),
  invite: (id: string, email?: string) =>
    request<{ token: string; join_url: string }>(
      `/classes/${id}/invitations${email ? `?email=${encodeURIComponent(email)}` : ""}`,
      { method: "POST" },
    ),

  // room lifecycle
  join: (id: string, display_name: string, invite_token?: string) =>
    request<JoinResult>(`/classes/${id}/join`, {
      method: "POST",
      body: JSON.stringify({ display_name, invite_token }),
    }),
  guestJoin: (code: string, display_name: string) =>
    request<JoinResult>("/classes/join-guest", {
      method: "POST",
      body: JSON.stringify({ code, display_name }),
    }),
  guestInviteJoin: (invite_token: string, display_name: string) =>
    request<JoinResult>("/classes/join-invite", {
      method: "POST",
      body: JSON.stringify({ invite_token, display_name }),
    }),
  myState: (id: string, ptoken: string) =>
    request<JoinResult>(`/classes/${id}/me`, { headers: { "X-Participant-Token": ptoken } }),
  participants: (id: string) => request<Participant[]>(`/classes/${id}/participants`),
  moderate: (id: string, participantId: string, action: "admit" | "deny" | "remove" | "draw") =>
    request<unknown>(`/classes/${id}/participants/${participantId}/${action}`, { method: "POST" }),
  lock: (id: string, locked: boolean) =>
    request<unknown>(`/classes/${id}/lock?locked=${locked}`, { method: "POST" }),
  muteAll: (id: string) => request<unknown>(`/classes/${id}/mute-all`, { method: "POST" }),
  end: (id: string) => request<unknown>(`/classes/${id}/end`, { method: "POST" }),

  // chat / whiteboard / tasks / docs
  chat: (id: string) => request<ChatMessage[]>(`/classes/${id}/chat`),
  sendChat: (id: string, ptoken: string, text: string) =>
    request<ChatMessage>(`/classes/${id}/chat`, {
      method: "POST",
      headers: { "X-Participant-Token": ptoken },
      body: JSON.stringify({ text }),
    }),
  whiteboard: (id: string, ptoken: string) =>
    request<WhiteboardPage[]>(`/classes/${id}/whiteboard`, {
      headers: { "X-Participant-Token": ptoken },
    }),
  saveWhiteboard: (id: string, ptoken: string, page_index: number, strokes: Stroke[]) =>
    request<WhiteboardPage>(`/classes/${id}/whiteboard`, {
      method: "PUT",
      headers: { "X-Participant-Token": ptoken },
      body: JSON.stringify({ page_index, strokes }),
    }),
  tasks: (id: string, ptoken: string) =>
    request<Task[]>(`/classes/${id}/tasks`, { headers: { "X-Participant-Token": ptoken } }),
  createTask: (
    id: string,
    body: { kind: string; title: string; options: string[]; correct_index?: number | null },
  ) => request<Task>(`/classes/${id}/tasks`, { method: "POST", body: JSON.stringify(body) }),
  respond: (
    id: string,
    taskId: string,
    ptoken: string,
    body: { answer_index?: number; text?: string },
  ) =>
    request<unknown>(`/classes/${id}/tasks/${taskId}/respond`, {
      method: "POST",
      headers: { "X-Participant-Token": ptoken },
      body: JSON.stringify(body),
    }),
  results: (id: string, taskId: string) =>
    request<{ task: Task; counts: number[]; responses: Record<string, unknown>[] }>(
      `/classes/${id}/tasks/${taskId}/results`,
    ),
  docs: (id: string, ptoken: string) =>
    request<Doc[]>(`/classes/${id}/documents`, { headers: { "X-Participant-Token": ptoken } }),
  uploadDoc: (id: string, ptoken: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<Doc>(`/classes/${id}/documents`, {
      method: "POST",
      headers: { "X-Participant-Token": ptoken },
      body: form,
    });
  },

  // recordings
  recordings: (id: string) => request<Recording[]>(`/classes/${id}/recordings`),
  startRecording: (id: string) =>
    request<Recording>(`/classes/${id}/recordings/start`, { method: "POST" }),
  stopRecording: (id: string) =>
    request<Recording>(`/classes/${id}/recordings/stop`, { method: "POST" }),

  // admin
  overview: () => request<Record<string, number>>("/admin/overview"),
  adminUsers: () => request<User[]>("/admin/users"),
  adminClasses: () => request<Klass[]>("/admin/classes"),
  adminRooms: () => request<{ name: string; participants: number }[]>("/admin/livekit/rooms"),
};

export function formatWhen(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function relativeTime(iso: string): string {
  const diff = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(diff);
  const mins = Math.round(abs / 60000);
  if (mins < 1) return "now";
  if (mins < 60) return diff > 0 ? `in ${mins} min` : `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return diff > 0 ? `in ${hours} h` : `${hours} h ago`;
  const days = Math.round(hours / 24);
  return diff > 0 ? `in ${days} d` : `${days} d ago`;
}

export function formatBytes(n: number | null | undefined): string {
  if (!n) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}
