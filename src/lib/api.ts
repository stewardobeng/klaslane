import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/browser";

/** Typed API client for the Klaslane backend. Cookie session plus CSRF header. */

export const API_BASE = "/api/v1";

export type Role = "admin" | "instructor" | "student";
export function accountRoleLabel(role: Role, schoolAdmin: boolean) {
  if (role === "admin") return "Admin";
  if (schoolAdmin) return "School administrator";
  return role === "instructor" ? "Instructor" : "Student";
}

export type ClassStatus = "scheduled" | "live" | "ended" | "cancelled";
export type CallHealthEvent =
  | "connected" | "connect_failed" | "poor_connection" | "reconnected" | "microphone_failed";
export type CallHealthReport = {
  counts: Partial<Record<CallHealthEvent | "capacity_rejected" | "recording_start_failed", number>>;
  recordings_ready: number;
  recordings_failed: number;
  recent: { event: string; class_title: string; at: string; duration_ms: number | null }[];
  providers: {
    id: string; name: string; capacity: number; room_limit: number;
    reserved: number; connected: number; reachable: boolean;
  }[];
};
export type School = {
  id: string; name: string; slug: string; manages: boolean;
  recording_retention_days: number | null;
  sso_provider: "google" | "microsoft" | null;
  sso_directory: string | null;
  sso_client_id: string | null;
};
export type SchoolWorkspace = School & {
  classrooms: { id: string; title: string; can_open: boolean }[];
  members: { id: string; name: string; email: string; role: "admin" | "member" }[];
  can_link_sso: boolean;
};

export type User = {
  id: string;
  name: string;
  email: string;
  role: Role;
  created_at: string;
  avatar_url: string | null;
  two_factor_enabled: boolean;
  authenticator_enabled?: boolean;
  passkey_enabled?: boolean;
  whatsapp_phone_hint?: string | null;
};

export type CodeVerificationMethod = "authenticator" | "whatsapp" | "recovery";
export type VerificationMethod = CodeVerificationMethod | "passkey";
export type SignInChallenge = {
  two_factor_required: true;
  challenge: string;
  methods?: VerificationMethod[];
  whatsapp_phone_hint?: string | null;
};
export type SignInResult = { user: User } | SignInChallenge;
export type AuthenticatorSetup = { secret: string; qr_image: string; expires_at: string };
export type RecoveryCodes = { user: User; recovery_codes: string[] };

export type Klass = {
  id: string;
  title: string;
  subject: string;
  description: string;
  host_id: string;
  host_name: string | null;
  classroom_id: string | null;
  school_id?: string | null;
  is_meeting: boolean;
  allow_guests: boolean;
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

export type AttendanceRules = {
  mode: "all" | "any";
  minimum_minutes: number;
  join_before_last: number;
  stay_until_last: number;
};

export type Attendance = {
  tracked: boolean;
  rules: AttendanceRules;
  snapshot_at: string | null;
  rows: {
    id: string;
    name: string;
    minutes: number;
    first_join: string | null;
    last_seen: string | null;
    automatic: boolean | null;
    snapshot: boolean | null;
    override: boolean | null;
    present: boolean | null;
  }[];
};

export type AssignmentAttachment = { id: string; name: string; size_bytes: number };
export type AssignmentSubmission = {
  id: string;
  student_name: string;
  answer: string;
  link: string | null;
  submitted_at: string;
  score: number | null;
  feedback: string | null;
  graded_at: string | null;
  late: boolean;
  files: AssignmentAttachment[];
};
export type ClassroomAssignment = {
  id: string;
  title: string;
  instructions: string;
  due_at: string | null;
  points: number;
  allow_text: boolean;
  allow_link: boolean;
  allow_files: boolean;
  pending: number;
  files: AssignmentAttachment[];
  submission: AssignmentSubmission | null;
};
export type AssignmentNotice = {
  id: string;
  kind: "assigned" | "submitted" | "graded";
  actor_name: string;
  title: string;
  classroom_id: string;
  assignment_id: string;
  created_at: string;
  read: boolean;
};

export type Classroom = {
  id: string;
  title: string;
  subject: string;
  description: string;
  teacher: string;
  school_id?: string | null;
  membership: "host" | "pending" | "approved" | "declined";
  enrollment_code: string | null;
  has_live_session: boolean;
  can_edit?: boolean;
  requires_school?: boolean;
};

export type ClassroomMember = {
  user_id: string;
  name: string;
  email: string;
  status: "pending" | "approved" | "declined";
  requested_at: string;
};

export type ClassroomResource = {
  id: string;
  title: string;
  url: string | null;
  file_name: string | null;
  size_bytes: number | null;
  has_text?: boolean;
  created_at: string;
};

export type ClassroomLinkPreview = {
  title: string | null;
  description: string | null;
  site_name: string | null;
  has_image: boolean;
};

export type ClassroomFilePreview = {
  kind: "image" | "pdf" | "audio" | "video" | "text" | "unavailable";
  text: string | null;
};

export type ClassroomDetail = {
  classroom: Classroom;
  sessions: Klass[];
  resources: ClassroomResource[];
  members: ClassroomMember[];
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

export type MediaLockDevice = "mic" | "camera";
export type MediaLocks = {
  mic_locked: boolean;
  camera_locked: boolean;
  participants: Record<string, { mic_locked: boolean; camera_locked: boolean }>;
};

export type ShareStatus = "idle" | "requested" | "approved";
export type ShareDecision = "approve" | "deny" | "revoke";
export type ScreenShareState = {
  status: ShareStatus;
  is_owner: boolean;
  queue: { id: string; identity: string; name: string; status: Exclude<ShareStatus, "idle"> }[];
};

export type JoinResult = {
  participant: Participant;
  display_name_locked?: boolean;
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
  participant_id?: string | null;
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
  answered?: boolean;
  is_open: boolean;
  created_at: string;
};

export type FirefliesKey = {
  id: string;
  label: string;
  enabled: boolean;
  available_at: string;
  last_used_at: string | null;
};

export type RecordingTranscript = {
  state: "idle" | "queued" | "uploading" | "confirming" | "processing" | "completed" | "failed";
  error: string | null;
  result: {
    sentences: { speaker_name: string | null; text: string; start_time: number }[];
    summary: { overview: string | null; action_items: string | null } | null;
  } | null;
};

export type Recording = {
  id: string;
  status: "starting" | "active" | "processing" | "completed" | "failed";
  file_name: string | null;
  size_bytes: number | null;
  duration_sec: number | null;
  started_at: string;
  paused_at?: string | null;
  elapsed_before_sec?: number;
  continuation_of?: string | null;
  ended_at: string | null;
  error: string | null;
};

export function hasRecordingMedia(recording: Recording): recording is Recording & { file_name: string } {
  return Boolean(recording.file_name && (recording.status === "processing" || recording.status === "completed"));
}

export type AdminRecording = Recording & { class_id: string; class_title: string };

type ResourceUsage = { used_bytes: number; total_bytes: number };

export type SystemUsage = {
  cpu_percent: number;
  memory: ResourceUsage;
  storage: ResourceUsage;
  recording_bytes: number;
};

export type RecordingDeletionResult = { deleted: number; skipped: number; failed: number };

export type LiveKitProvider = {
  id: string;
  name: string;
  url: string | null;
  local: boolean;
  capacity: number;
  room_limit: number;
  enabled: boolean;
  recording_only: boolean;
  recording_default: boolean;
  recording_configured: boolean;
  webhook_path: string | null;
};

export type LiveKitUsage = LiveKitProvider & {
  healthy: boolean;
  connected: number;
  reserved: number;
  rooms: number;
};

type LiveKitConfiguration = {
  name: string;
  capacity: number;
  room_limit: number;
  storage?: {
    bucket: string;
    region: string;
    endpoint?: string;
    access_key: string;
    secret: string;
  };
};

export type RecordingAssignment = {
  id: string;
  title: string;
  host: string;
  provider_id: string | null;
};

type RecordingAssignments = {
  classrooms: RecordingAssignment[];
  sessions: (RecordingAssignment & { classroom_id: string | null; start_at: string })[];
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
  if (typeof document === "undefined") return "";
  const match = document.cookie.match(/(?:^|;\s*)gr_csrf=([^;]+)/);
  return match?.[1] ? decodeURIComponent(match[1]) : "";
}

async function sendRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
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

let refreshInFlight: Promise<unknown> | undefined;

function renewSession() {
  refreshInFlight ??= sendRequest("/auth/refresh", { method: "POST" }).finally(() => {
    refreshInFlight = undefined;
  });
  return refreshInFlight;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  try {
    return await sendRequest<T>(path, options);
  } catch (error) {
    const canRenew =
      !path.startsWith("/auth/") || path === "/auth/me" || path.startsWith("/auth/me/");
    if (!(error instanceof ApiError) || error.status !== 401 || !canRenew || !csrfToken()) {
      throw error;
    }
    try {
      await renewSession();
    } catch (refreshError) {
      if (refreshError instanceof ApiError && refreshError.status === 403) {
        throw new ApiError(401, "Sign in again to continue.");
      }
      throw refreshError;
    }
    return sendRequest<T>(path, options);
  }
}

export type SmtpConfiguration = {
  host: string;
  port: number;
  security: "tls" | "starttls";
  username: string;
  from_email: string;
  from_name: string;
  has_password: boolean;
};
export type InstructorAuthorization = { email: string; expires_at: string; used_at: string | null };

export const api = {
  // auth
  register: (body: {
    name: string;
    email: string;
    password: string;
    role: "student" | "instructor";
    classroom_code?: string;
    instructor_code?: string;
  }) => request<{ user: User }>("/auth/register", { method: "POST", body: JSON.stringify(body) }),
  login: (body: { email: string; password: string; classroom_code?: string }) =>
    request<SignInResult>("/auth/login", { method: "POST", body: JSON.stringify(body) }),
  forgotPassword: (email: string) =>
    request<void>("/auth/forgot-password", { method: "POST", body: JSON.stringify({ email }) }),
  resetPassword: (token: string, password: string) =>
    request<void>("/auth/reset-password", {
      method: "POST",
      body: JSON.stringify({ token, password }),
    }),
  instructorCodes: (schoolId: string) => request<InstructorAuthorization[]>(`/schools/${schoolId}/instructor-codes`),
  issueInstructorCode: (schoolId: string, email: string) =>
    request<{ email: string; code: string; expires_at: string }>(`/schools/${schoolId}/instructor-codes`, {
      method: "POST",
      body: JSON.stringify({ email }),
    }),
  smtp: () => request<SmtpConfiguration | null>("/admin/smtp"),
  saveSmtp: (body: Omit<SmtpConfiguration, "has_password"> & { password?: string }) =>
    request<SmtpConfiguration>("/admin/smtp", { method: "PUT", body: JSON.stringify(body) }),
  testSmtp: () => request<void>("/admin/smtp/test", { method: "POST" }),
  verifyLogin: (challenge: string, code: string, method?: CodeVerificationMethod) =>
    request<{ user: User }>("/auth/login/verify", {
      method: "POST",
      body: JSON.stringify({ challenge, code, method }),
    }),
  loginPasskeyOptions: (challenge: string) =>
    request<PublicKeyCredentialRequestOptionsJSON>("/auth/login/passkey/options", {
      method: "POST",
      body: JSON.stringify({ challenge }),
    }),
  verifyLoginPasskey: (challenge: string, credential: AuthenticationResponseJSON) =>
    request<{ user: User }>("/auth/login/passkey/verify", {
      method: "POST",
      body: JSON.stringify({ challenge, credential }),
    }),
  sendLoginWhatsApp: (challenge: string) =>
    request<{ expires_in: number }>("/auth/login/whatsapp/send", {
      method: "POST",
      body: JSON.stringify({ challenge }),
    }),
  sendWhatsAppSetup: (body: { phone: string; current_password: string; code?: string }) =>
    request<{ expires_in: number }>("/auth/me/two-factor/whatsapp/send", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  enableWhatsApp: (phone: string, code: string) =>
    request<RecoveryCodes>("/auth/me/two-factor/whatsapp/enable", {
      method: "POST",
      body: JSON.stringify({ phone, code }),
    }),
  disableWhatsApp: (current_password: string, code: string) =>
    request<User>("/auth/me/two-factor/whatsapp/disable", {
      method: "POST",
      body: JSON.stringify({ current_password, code }),
    }),
  logout: () => request<void>("/auth/logout", { method: "POST" }),
  me: () => request<User>("/auth/me"),
  updateProfile: (name: string) =>
    request<User>("/auth/me", { method: "PATCH", body: JSON.stringify({ name }) }),
  uploadAvatar: (photo: File) => {
    const form = new FormData();
    form.set("photo", photo);
    return request<User>("/auth/me/avatar", { method: "POST", body: form });
  },
  removeAvatar: () => request<User>("/auth/me/avatar", { method: "DELETE" }),
  changePassword: (body: { current_password: string; new_password: string; code?: string }) =>
    request<void>("/auth/me/password", { method: "POST", body: JSON.stringify(body) }),
  setupAuthenticator: (current_password: string, code?: string) =>
    request<AuthenticatorSetup>("/auth/me/two-factor/setup", {
      method: "POST",
      body: JSON.stringify({ current_password, code }),
    }),
  enableAuthenticator: (code: string) =>
    request<RecoveryCodes>("/auth/me/two-factor/enable", {
      method: "POST",
      body: JSON.stringify({ code }),
    }),
  disableAuthenticator: (current_password: string, code: string) =>
    request<User>("/auth/me/two-factor/disable", {
      method: "POST",
      body: JSON.stringify({ current_password, code }),
    }),
  setupPasskey: (current_password: string, code?: string) =>
    request<PublicKeyCredentialCreationOptionsJSON>("/auth/me/two-factor/passkey/options", {
      method: "POST",
      body: JSON.stringify({ current_password, code }),
    }),
  enablePasskey: (credential: RegistrationResponseJSON) =>
    request<RecoveryCodes>("/auth/me/two-factor/passkey/enable", {
      method: "POST",
      body: JSON.stringify({ credential }),
    }),
  disablePasskey: (current_password: string, code: string) =>
    request<User>("/auth/me/two-factor/passkey/disable", {
      method: "POST",
      body: JSON.stringify({ current_password, code }),
    }),
  replaceRecoveryCodes: (current_password: string, code: string) =>
    request<RecoveryCodes>("/auth/me/two-factor/recovery-codes", {
      method: "POST",
      body: JSON.stringify({ current_password, code }),
    }),

  // classrooms
  assignments: (room: string) =>
    request<{ manages: boolean; items: ClassroomAssignment[] }>(`/classrooms/${room}/assignments`),
  publishAssignment: (room: string, body: FormData) =>
    request<{ id: string }>(`/classrooms/${room}/assignments`, { method: "POST", body }),
  submitAssignment: (room: string, assignment: string, body: FormData) =>
    request<{ id: string }>(`/classrooms/${room}/assignments/${assignment}/submission`, {
      method: "PUT",
      body,
    }),
  assignmentSubmissions: (room: string, assignment: string) =>
    request<AssignmentSubmission[]>(`/classrooms/${room}/assignments/${assignment}/submissions`),
  gradeAssignment: (
    room: string,
    assignment: string,
    submission: string,
    score: number,
    feedback: string,
  ) =>
    request<{ id: string }>(
      `/classrooms/${room}/assignments/${assignment}/submissions/${submission}/grade`,
      {
        method: "PUT",
        body: JSON.stringify({ score, feedback }),
      },
    ),
  assignmentNotices: (schoolId?: string) =>
    request<{ unread: number; items: AssignmentNotice[] }>(
      schoolId ? `/assignment-notifications?school_id=${encodeURIComponent(schoolId)}` : "/assignment-notifications",
    ),
  readAssignmentNotice: (id: string) =>
    request<void>(`/assignment-notifications/${id}/read`, { method: "POST" }),
  classrooms: (schoolId?: string) =>
    request<Classroom[]>(schoolId ? `/classrooms?school_id=${encodeURIComponent(schoolId)}` : "/classrooms"),
  classroom: (id: string) => request<ClassroomDetail>(`/classrooms/${id}`),
  createClassroom: (body: { title: string; subject: string; description: string; school_id?: string }) =>
    request<Classroom>("/classrooms", { method: "POST", body: JSON.stringify(body) }),
  updateClassroom: (id: string, body: Pick<Classroom, "title" | "subject" | "description">) =>
    request<Classroom>(`/classrooms/${id}`, { method: "PUT", body: JSON.stringify(body) }),
  enroll: (code: string) =>
    request<Classroom>("/classrooms/enroll", { method: "POST", body: JSON.stringify({ code }) }),
  decideEnrollment: (id: string, memberId: string, status: "approved" | "declined") =>
    request<ClassroomMember>(`/classrooms/${id}/members/${memberId}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),
  createSession: (
    id: string,
    body: { title?: string; start_at?: string; duration_min: number; allow_guests: boolean },
  ) => request<Klass>(`/classrooms/${id}/sessions`, { method: "POST", body: JSON.stringify(body) }),
  shareResource: (id: string, form: FormData) =>
    request<ClassroomResource>(`/classrooms/${id}/resources`, { method: "POST", body: form }),
  resourceText: (room: string, resource: string) =>
    request<{ text: string }>(`/classrooms/${room}/resources/${resource}/text`),
  resourceLinkPreview: (room: string, resource: string) =>
    request<ClassroomLinkPreview>(`/classrooms/${room}/resources/${resource}/link-preview`),
  resourceFilePreview: (room: string, resource: string) =>
    request<ClassroomFilePreview>(`/classrooms/${room}/resources/${resource}/file-preview`),
  restartSession: (id: string) => request<Klass>(`/classes/${id}/restart`, { method: "POST" }),
  classroomAttendanceGrid: (id: string) =>
    request<{
      students: { id: string; name: string; enrolled: boolean }[];
      sessions: (Attendance & { id: string; title: string; start_at: string })[];
    }>(`/classrooms/${id}/attendance/grid`),
  setAttendanceOverride: (classId: string, studentId: string, present: boolean | null) =>
    request<void>(`/classes/${classId}/attendance/students/${studentId}`, {
      method: "PUT",
      body: JSON.stringify({ present }),
    }),
  sessionAttendance: (id: string) => request<Attendance>(`/classes/${id}/attendance`),
  classroomAttendanceRules: (id: string) =>
    request<AttendanceRules>(`/classrooms/${id}/attendance/rules`),
  setClassroomAttendanceRules: (id: string, rules: AttendanceRules) =>
    request<AttendanceRules>(`/classrooms/${id}/attendance/rules`, {
      method: "PUT",
      body: JSON.stringify(rules),
    }),
  snapshotAttendance: (id: string) =>
    request<Attendance>(`/classes/${id}/attendance/snapshot`, { method: "POST" }),
  createMeeting: (title: string) =>
    request<Klass>("/classes/meetings", { method: "POST", body: JSON.stringify({ title }) }),

  // session details
  classes: (scope: "mine" | "upcoming" | "past" | "joined" | "all" = "mine", schoolId?: string) =>
    request<Klass[]>(`/classes?scope=${scope}${schoolId ? `&school_id=${encodeURIComponent(schoolId)}` : ""}`),
  klass: (id: string, invite?: string, participantToken?: string) =>
    request<Klass>(`/classes/${id}${invite ? `?invite=${encodeURIComponent(invite)}` : ""}`, {
      ...(participantToken ? { headers: { "X-Participant-Token": participantToken } } : {}),
    }),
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

  board: (id: string) => request<{ scene: string }>(`/classes/${id}/board`),
  saveBoard: (id: string, scene: string) => {
    const body = JSON.stringify({ scene });
    return request<void>(`/classes/${id}/board`, {
      method: "PUT",
      body,
      keepalive: new Blob([body]).size < 60000,
    });
  },
  myNotes: (scope: "classes" | "classrooms", id: string) =>
    request<{ body: string }>(`/${scope}/${id}/my-notes`),
  saveMyNotes: (scope: "classes" | "classrooms", id: string, body: string) =>
    request<{ body: string }>(`/${scope}/${id}/my-notes`, {
      method: "PUT",
      body: JSON.stringify({ body }),
      keepalive: new Blob([JSON.stringify({ body })]).size < 60000,
    }),
  mediaLocks: (id: string) => request<MediaLocks>(`/classes/${id}/media-locks`),
  setMediaLock: (id: string, device: MediaLockDevice, locked: boolean, participantId?: string) => {
    const params = new URLSearchParams({ locked: String(locked) });
    if (participantId) params.set("participant_id", participantId);
    return request<MediaLocks>(`/classes/${id}/media-locks/${device}?${params}`, { method: "PUT" });
  },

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
  resumeRoom: (id: string, guest: boolean) =>
    request<JoinResult | null>(`/classes/${id}/resume?guest=${guest}`),
  changeDisplayName: (id: string, ptoken: string, display_name: string) =>
    request<Participant>(`/classes/${id}/me`, {
      method: "PATCH",
      headers: { "X-Participant-Token": ptoken },
      body: JSON.stringify({ display_name }),
    }),
  participants: (id: string) => request<Participant[]>(`/classes/${id}/participants`),
  participantAvatar: async (
    id: string,
    participantId: string,
    version: string,
    ptoken: string,
    signal: AbortSignal,
  ) => {
    const path = `/classes/${id}/participants/${encodeURIComponent(participantId)}/avatar/${encodeURIComponent(version)}`;
    const response = await fetch(`${API_BASE}${path}`, {
      headers: { "X-Participant-Token": ptoken },
      signal,
    });
    return response.ok ? response.blob() : null;
  },
  moderate: (
    id: string,
    participantId: string,
    action: "admit" | "deny" | "remove" | "draw" | "mute" | "camera-off",
  ) =>
    request<unknown>(`/classes/${id}/participants/${participantId}/${action}`, { method: "POST" }),
  screenShareState: (id: string, ptoken: string) =>
    request<ScreenShareState>(`/classes/${id}/screen-share`, {
      headers: { "X-Participant-Token": ptoken },
    }),
  changeOwnShare: (id: string, ptoken: string, action: "request" | "release", trackSid?: string) =>
    request<{ status: ShareStatus }>(
      `/classes/${id}/screen-share/${action}${trackSid ? `?track_sid=${encodeURIComponent(trackSid)}` : ""}`,
      {
        method: "POST",
        headers: { "X-Participant-Token": ptoken },
      },
    ),
  decideShare: (id: string, participantId: string, decision: ShareDecision) =>
    request<{ status: ShareStatus }>(
      `/classes/${id}/participants/${participantId}/screen-share/${decision}`,
      { method: "POST" },
    ),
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
  appendWhiteboardStroke: (
    id: string,
    ptoken: string,
    page: number,
    stroke: Stroke & { id: string },
  ) =>
    request<WhiteboardPage>(`/classes/${id}/whiteboard/${page}/strokes`, {
      method: "POST",
      headers: { "X-Participant-Token": ptoken },
      body: JSON.stringify(stroke),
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
  closeTask: (id: string, taskId: string) =>
    request<Task>(`/classes/${id}/tasks/${taskId}/close`, { method: "POST" }),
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
  currentRecording: (id: string, ptoken: string) =>
    request<Recording | null>(`/classes/${id}/recordings/current`, {
      headers: { "X-Participant-Token": ptoken },
    }),
  pauseRecording: (id: string) =>
    request<Recording>(`/classes/${id}/recordings/pause`, { method: "POST" }),
  resumeRecording: (id: string) =>
    request<Recording>(`/classes/${id}/recordings/resume`, { method: "POST" }),
  startRecording: (id: string) =>
    request<Recording>(`/classes/${id}/recordings/start`, { method: "POST" }),
  stopRecording: (id: string) =>
    request<Recording>(`/classes/${id}/recordings/stop`, { method: "POST" }),

  deleteRecording: (id: string) => request<void>(`/recordings/${id}`, { method: "DELETE" }),

  recordingTranscript: (id: string) => request<RecordingTranscript>(`/recordings/${id}/transcript`),
  transcribeRecording: (id: string) =>
    request<RecordingTranscript>(`/recordings/${id}/transcript`, { method: "POST" }),
  firefliesKeys: () => request<FirefliesKey[]>("/admin/fireflies/keys"),
  addFirefliesKey: (label: string, key: string) =>
    request<FirefliesKey>("/admin/fireflies/keys", {
      method: "POST",
      body: JSON.stringify({ label, key }),
    }),
  setFirefliesKey: (id: string, enabled: boolean) =>
    request<FirefliesKey>(`/admin/fireflies/keys/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    }),
  deleteFirefliesKey: (id: string) =>
    request<void>(`/admin/fireflies/keys/${id}`, { method: "DELETE" }),

  // admin
  adminRecordings: () => request<AdminRecording[]>("/admin/recordings"),
  deleteAllRecordings: () =>
    request<RecordingDeletionResult>("/admin/recordings", { method: "DELETE" }),
  systemUsage: () => request<SystemUsage>("/admin/system-usage"),
  schools: () => request<School[]>("/schools"),
  school: (id: string) => request<SchoolWorkspace>(`/schools/${id}`),
  createSchool: (name: string, slug: string) => request<School>("/schools", {
    method: "POST", body: JSON.stringify({ name, slug: slug || null }),
  }),
  schoolRetention: (id: string, days: number | null) => request<School>(`/schools/${id}/retention`, {
    method: "PATCH", body: JSON.stringify({ recording_retention_days: days }),
  }),
  importSchoolRoster: (id: string, csv: string, classroomId?: string) =>
    request<{ linked: number; skipped: number }>(`/schools/${id}/roster`, {
      method: "POST", body: JSON.stringify({ csv, classroom_id: classroomId || null }),
    }),
  schoolRole: (id: string, userId: string, role: "admin" | "member") =>
    request<void>(`/schools/${id}/members/${userId}`, { method: "PATCH", body: JSON.stringify({ role }) }),
  addSchoolMember: (id: string, email: string, role: "admin" | "member") =>
    request<{ id: string; email: string }>(`/schools/${id}/members`, { method: "POST", body: JSON.stringify({ email, role }) }),
  schoolAvailableClassrooms: (id: string) =>
    request<{ id: string; title: string; host: string }[]>(`/schools/${id}/available-classrooms`),
  attachSchoolClassroom: (id: string, classroomId: string) =>
    request<void>(`/schools/${id}/classrooms`, { method: "POST", body: JSON.stringify({ classroom_id: classroomId }) }),
  detachSchoolClassroom: (id: string, classroomId: string) =>
    request<void>(`/schools/${id}/classrooms/${classroomId}`, { method: "DELETE" }),
  configureSchoolSso: (id: string, provider: School["sso_provider"], directory: string, clientId: string, secret: string) =>
    request<School>(`/schools/${id}/sso`, {
      method: "PUT", body: JSON.stringify({ provider, directory, client_id: clientId, client_secret: secret || null }),
    }),
  linkSchoolSso: (id: string) => request<{ url: string }>(`/schools/${id}/sso/link`, { method: "POST" }),
  schoolSsoFactor: () => request<SignInChallenge>("/auth/sso/factor"),
  callHealth: () => request<CallHealthReport>("/admin/call-health"),
  reportCallHealth: (id: string, token: string, event: CallHealthEvent, elapsed?: number) =>
    request<void>(`/classes/${id}/call-health`, {
      method: "POST",
      headers: { "X-Participant-Token": token },
      body: JSON.stringify({ event, duration_ms: elapsed }),
      keepalive: true,
    }),
  overview: () =>
    request<{ users: number; classes: number; live_classes: number }>("/admin/overview"),
  adminUsers: () => request<(User & { school_admin: boolean })[]>("/admin/users"),
  adminClasses: () => request<Klass[]>("/admin/classes"),
  livekitProviders: () => request<LiveKitUsage[]>("/admin/livekit/providers"),
  addLiveKitProvider: (
    body: LiveKitConfiguration & { url: string; api_key: string; api_secret: string; recording_only?: boolean },
  ) =>
    request<LiveKitProvider>("/admin/livekit/providers", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateLiveKitProvider: (
    id: string,
    body: LiveKitConfiguration & { enabled: boolean; api_key?: string; api_secret?: string; recording_default?: boolean },
  ) =>
    request<LiveKitProvider>(`/admin/livekit/providers/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  recordingAssignments: () => request<RecordingAssignments>("/admin/livekit/recording-assignments"),
  assignRecordingProvider: (scope: "classroom" | "session", id: string, provider_id: string | null) =>
    request<void>(`/admin/livekit/recording-assignments/${scope}/${id}`, {
      method: "PUT",
      body: JSON.stringify({ provider_id }),
    }),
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
