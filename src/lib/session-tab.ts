import { saveRoomSession, type RoomSession } from "@/lib/session";

export function openSessionTab() {
  const tab = window.open("about:blank", "_blank");
  if (!tab) throw new Error("Allow pop-ups for Chalkline, then try again.");
  tab.opener = null;
  tab.document.title = "Opening lobby — Chalkline";
  tab.document.body.textContent = "Opening lobby…";
  return tab;
}

export function openLobbyInTab(tab: Window, id: string, session?: RoomSession) {
  if (tab.closed) throw new Error("The lobby tab was closed. Open the session again to join.");
  if (session) saveRoomSession(id, session, tab);
  tab.location.replace(`/lobby/${encodeURIComponent(id)}`);
}
