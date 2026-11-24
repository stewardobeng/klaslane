import { useEffect, useRef, useState } from "react";

export function useTouchRoom() {
  const [touchRoom, setTouchRoom] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(pointer: coarse) and (hover: none) and (max-width: 1023px)");
    const update = () => setTouchRoom(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return touchRoom;
}

export function usePresentationOrientation(active: boolean) {
  const enter = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    if (!active) return;
    const orientation = window.screen.orientation as (ScreenOrientation & {
      lock?: (mode: "landscape") => Promise<void>;
    }) | undefined;
    let disposed = false;
    let locked = false;
    let ownsFullscreen = false;
    async function lockLandscape() {
      try {
        if (!orientation?.lock) return;
        await orientation.lock("landscape");
        if (disposed) orientation.unlock?.();
        else locked = true;
      } catch {
        // A browser that declines the lock can still show the rotated presentation.
      }
    }
    void lockLandscape();
    enter.current = async () => {
      try {
        if (!document.fullscreenElement && document.fullscreenEnabled) {
          await document.documentElement.requestFullscreen();
          if (disposed) {
            if (document.fullscreenElement) await document.exitFullscreen();
            return;
          }
          ownsFullscreen = true;
        }
        await lockLandscape();
      } catch {
        // The in-page presentation fills the viewport when fullscreen is unavailable.
      }
    };
    return () => {
      disposed = true;
      enter.current = null;
      if (locked) orientation?.unlock?.();
      if (ownsFullscreen && document.fullscreenElement === document.documentElement) {
        void document.exitFullscreen().catch(() => undefined);
      }
    };
  }, [active]);
  return () => { void enter.current?.(); };
}
