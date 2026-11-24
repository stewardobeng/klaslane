/** Realtime room socket: chat, whiteboard strokes, hands, reactions, moderation. */
export type RealtimeEvent =
  | { type: "hello"; participant_id: string; role: string; can_draw: boolean; status: string }
  | { type: "presence"; event: string; roster?: RosterEntry[] }
  | { type: "state"; roster: RosterEntry[]; hands: HandEntry[] }
  | {
      type: "chat";
      message: {
        id: string;
        display_name: string;
        text: string;
        created_at: string;
        user_id: string | null;
      };
    }
  | { type: "chat_deleted"; message_id: string }
  | { type: "wb_stroke"; page_index: number; stroke: unknown; by: string }
  | { type: "wb_clear"; page_index: number }
  | { type: "wb_page"; page_index: number }
  | { type: "hands"; hands: HandEntry[] }
  | { type: "reaction"; emoji: string; display_name: string }
  | { type: "waiting"; message: string }
  | { type: "admit"; class_id: string }
  | { type: "deny" }
  | { type: "removed"; participant_id: string }
  | { type: "permission"; can_draw: boolean }
  | { type: "task"; task: unknown }
  | { type: "task_closed"; task_id: string }
  | { type: "task_results"; task_id: string; counts: number[]; total: number }
  | { type: "document"; document: unknown }
  | { type: "document_page"; document_id: string; page: number }
  | {
      type: "recording";
      event: string;
      recording?: unknown;
      recording_id?: string;
      file_name?: string;
    }
  | { type: "room_lock"; locked: boolean }
  | { type: "mute_all" }
  | { type: "media_turned_off"; device: "microphone" | "camera" }
  | { type: "screen_share_changed"; outcome?: "approve" | "deny" | "revoke" | null }
  | { type: "ended" }
  | { type: "error"; code: string };

export type RosterEntry = {
  participant_id: string;
  display_name: string;
  role: string;
  can_draw: boolean;
};
export type HandEntry = { participant_id: string; display_name: string };

type Handlers = {
  onEvent: (e: RealtimeEvent) => void;
  onStatus: (s: "connecting" | "open" | "closed") => void;
};

export class RoomSocket {
  private ws: WebSocket | null = null;
  private timer: number | null = null;
  private closedByUser = false;

  constructor(
    private classId: string,
    private token: string,
    private handlers: Handlers,
  ) {}

  connect() {
    this.closedByUser = false;
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const url = `${proto}://${window.location.host}/api/v1/ws/classes/${this.classId}?pt=${encodeURIComponent(this.token)}`;
    this.handlers.onStatus("connecting");
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => this.handlers.onStatus("open");
    ws.onclose = () => {
      this.handlers.onStatus("closed");
      if (!this.closedByUser) this.scheduleReconnect();
    };
    ws.onerror = () => ws.close();
    ws.onmessage = (msg) => {
      try {
        this.handlers.onEvent(JSON.parse(msg.data) as RealtimeEvent);
      } catch {
        /* ignore malformed */
      }
    };
  }

  private scheduleReconnect() {
    if (this.timer) return;
    this.timer = window.setTimeout(() => {
      this.timer = null;
      if (!this.closedByUser) this.connect();
    }, 2500);
  }

  send(payload: Record<string, unknown>) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(payload));
    return true;
  }

  chat(text: string) {
    return this.send({ type: "chat", text });
  }
  stroke(page: number, stroke: unknown) {
    this.send({ type: "wb_stroke", page_index: page, stroke });
  }
  whiteboardPage(page: number) {
    this.send({ type: "wb_page", page_index: page });
  }
  clearPage(page: number) {
    this.send({ type: "wb_clear", page_index: page });
  }
  reaction(emoji: string) {
    this.send({ type: "reaction", emoji });
  }
  raiseHand() {
    this.send({ type: "raise_hand" });
  }
  lowerHand() {
    this.send({ type: "lower_hand" });
  }
  lowerHandFor(participantId: string) {
    this.send({ type: "lower_hand_for", participant_id: participantId });
  }

  close() {
    this.closedByUser = true;
    if (this.timer) window.clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
  }
}
