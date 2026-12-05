import { useEffect, useState } from "react";

type CallPreferences = {
  displayName?: string;
  cameraId?: string;
  cameraBackground?: string;
  microphoneId?: string;
  microphoneMode?: string;
  speakerId?: string;
  screenShareMode?: string;
};

const fields = [
  "displayName",
  "cameraId",
  "cameraBackground",
  "microphoneId",
  "microphoneMode",
  "speakerId",
  "screenShareMode",
] as const;

function preferenceKey(owner: string | null, field: (typeof fields)[number]) {
  return `gradroom.call-preferences.${owner ?? "guest"}.${field}`;
}

export function readCallPreferences(owner: string | null): CallPreferences {
  const saved: CallPreferences = {};
  try {
    for (const field of fields) {
      const value = localStorage.getItem(preferenceKey(owner, field));
      if (value !== null) saved[field] = value;
    }
  } catch {
    // The browser can restrict access to local storage.
  }
  return saved;
}

export function rememberCallPreferences(owner: string | null, update: CallPreferences) {
  try {
    for (const field of fields) {
      const value = update[field];
      if (value !== undefined) localStorage.setItem(preferenceKey(owner, field), value);
    }
  } catch {
    // These choices can still be used for the current call.
  }
}

export function useCallDisplayName(owner: string | null | undefined, roomName?: string) {
  const [name, setName] = useState("");
  useEffect(() => {
    setName(owner === undefined ? "" : (roomName ?? readCallPreferences(owner).displayName ?? ""));
  }, [owner, roomName]);
  return [name, setName] as const;
}
