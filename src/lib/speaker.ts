import { useCallback, useEffect, useRef, useState } from "react";
import type { Room } from "livekit-client";

export function supportsSpeakerSelection() {
  return (
    typeof HTMLMediaElement !== "undefined" &&
    typeof HTMLMediaElement.prototype.setSinkId === "function"
  );
}

export async function checkSpeaker(deviceId: string) {
  if (deviceId) await new Audio().setSinkId(deviceId);
}

export async function switchSpeaker(room: Room, deviceId: string) {
  await checkSpeaker(deviceId);
  await room.switchActiveDevice("audiooutput", deviceId);
}

function speakerTestSound() {
  const rate = 16000;
  const duration = 0.66;
  const samples = Math.floor(rate * duration);
  const wave = new DataView(new ArrayBuffer(44 + 2 * samples));
  const writeTag = (tag: string, offset: number) => {
    for (let i = 0; i < tag.length; i++) wave.setUint8(offset + i, tag.charCodeAt(i));
  };
  writeTag("RIFF", 0);
  wave.setUint32(4, wave.byteLength - 8, true);
  writeTag("WAVEfmt ", 8);
  wave.setUint32(16, 16, true);
  wave.setUint16(20, 1, true);
  wave.setUint16(22, 1, true);
  wave.setUint32(24, rate, true);
  wave.setUint32(28, 2 * rate, true);
  wave.setUint16(32, 2, true);
  wave.setUint16(34, 16, true);
  writeTag("data", 36);
  wave.setUint32(40, 2 * samples, true);
  for (let i = 0; i < samples; i++) {
    const t = i / rate;
    const start = t < 0.3 ? 0 : 0.3;
    const age = t - start;
    const frequency = t < 0.3 ? 440 : 660;
    const envelope = Math.min(1, age / 0.02) * Math.max(0, 1 - age / 0.28);
    wave.setInt16(44 + 2 * i, 6500 * envelope * Math.sin(2 * Math.PI * frequency * age), true);
  }
  return new Blob([wave.buffer], { type: "audio/wav" });
}

export function useSpeakerTest() {
  const active = useRef<{ audio: HTMLAudioElement; url: string } | null>(null);
  const [testing, setTesting] = useState(false);

  const clear = useCallback(() => {
    const current = active.current;
    if (current) {
      active.current = null;
      current.audio.pause();
      URL.revokeObjectURL(current.url);
    }
  }, []);

  const stop = useCallback(() => {
    clear();
    setTesting(false);
  }, [clear]);
  useEffect(() => clear, [clear]);

  async function play(deviceId: string) {
    clear();
    const url = URL.createObjectURL(speakerTestSound());
    const audio = new Audio(url);
    active.current = { audio, url };
    setTesting(true);
    try {
      if (deviceId) await audio.setSinkId(deviceId);
      if (active.current?.audio !== audio) return;
      audio.onended = stop;
      await audio.play();
    } catch (error) {
      if (active.current?.audio === audio) {
        stop();
        throw error;
      }
    }
  }

  return { testing, play, stop };
}
