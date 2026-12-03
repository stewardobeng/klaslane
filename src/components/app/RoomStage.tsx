import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Focus,
  Maximize,
  MicOff,
  Minimize,
  MonitorUp,
  Pin,
  PinOff,
} from "lucide-react";
import type { Track, VideoTrack } from "livekit-client";
import { toast } from "sonner";
import { PresentationSurface } from "@/components/app/PresentationSurface";
import { Button } from "@/components/ui/button";
import { useTheme } from "@/lib/theme";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

export type RoomTile = {
  identity: string;
  participantId: string | null;
  avatarVersion: string | null;
  name: string;
  isLocal: boolean;
  video: VideoTrack | undefined;
  audioTracks: Track[];
  screen: VideoTrack | undefined;
  micEnabled: boolean;
  camEnabled: boolean;
  speaking: boolean;
};

type StageTile = {
  key: string;
  participant: RoomTile;
  presentation: boolean;
};

export const roomLayouts = {
  auto: "Auto",
  grid: "Grid",
  spotlight: "Spotlight",
  sidebar: "Sidebar",
} as const;

export type RoomLayout = keyof typeof roomLayouts;

const avatarColors = [
  "bg-primary text-primary-foreground",
  "bg-status-neutral text-white",
  "bg-info text-white",
  "bg-chart-5 text-white",
];

export function ParticipantAvatar({ name, className }: { name: string; className: string }) {
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join("");
  const palette = Array.from(name).reduce((sum, letter) => sum + (letter.codePointAt(0) ?? 0), 0);
  return (
    <span
      aria-hidden="true"
      className={`grid shrink-0 place-items-center rounded-full font-bold uppercase ${avatarColors[palette % avatarColors.length]} ${className}`}
    >
      {initials || "?"}
    </span>
  );
}

function fitGrid(count: number, width: number, height: number, gap: number, minAspect: number) {
  let best = { width: 0, height: 0 };

  for (let cols = 1; cols <= count; cols += 1) {
    const rows = Math.ceil(count / cols);
    const availableWidth = (width - gap * (cols - 1)) / cols;
    const availableHeight = (height - gap * (rows - 1)) / rows;
    if (availableWidth <= 0 || availableHeight <= 0) continue;
    const tileWidth = Math.min(availableWidth, availableHeight * (16 / 9));
    const tileHeight = Math.min(availableHeight, tileWidth / minAspect);
    if (tileWidth * tileHeight > best.width * best.height) {
      best = { width: tileWidth, height: tileHeight };
    }
  }
  return { width: Math.floor(best.width), height: Math.floor(best.height) };
}

export function VideoSurface({
  track,
  mirror = false,
}: {
  track: VideoTrack;
  mirror?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    track.attach(element);
    return () => {
      track.detach(element);
    };
  }, [track]);
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted
      className={`absolute inset-0 h-full w-full bg-tile object-cover ${mirror ? "-scale-x-100" : ""}`}
    />
  );
}

export function RoomAudio({ track }: { track: Track }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    track.attach(element);
    return () => {
      track.detach(element);
    };
  }, [track]);
  return <audio ref={ref} autoPlay playsInline />;
}

function ParticipantCard({
  tile,
  pinned,
  primary,
  compact = false,
  immersive = false,
  immersiveControls = false,
  drawerOpen = false,
  presenterControls,
  onPin,
  onPopOut,
  onFocus,
}: {
  tile: StageTile;
  pinned: boolean;
  primary: boolean;
  compact?: boolean;
  immersive?: boolean;
  immersiveControls?: boolean;
  drawerOpen?: boolean;
  presenterControls?: ReactNode;
  onPin: () => void;
  onPopOut: () => void;
  onFocus: (button: HTMLButtonElement) => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const { participant, presentation } = tile;
  const track = presentation
    ? participant.screen
    : participant.camEnabled
      ? participant.video
      : undefined;
  const label = presentation
    ? participant.isLocal
      ? "You are presenting"
      : `${participant.name} is presenting`
    : `${participant.name}${participant.isLocal ? " (you)" : ""}`;
  const PinIcon = pinned ? PinOff : Pin;

  useEffect(() => {
    if (!presentation) return;
    const changed = () => setFullscreen(document.fullscreenElement === card.current);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, [presentation]);

  useEffect(() => {
    if (!expanded) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [expanded]);

  function toggleFullscreen() {
    if (expanded) {
      setExpanded(false);
    } else if (fullscreen) {
      void document.exitFullscreen().catch(() => undefined);
    } else if (card.current?.requestFullscreen) {
      void card.current.requestFullscreen().catch(() => setExpanded(true));
    } else {
      setExpanded(true);
    }
  }

  return (
    <div
      ref={card}
      role={presentation ? "group" : undefined}
      aria-label={presentation ? label : undefined}
      className={`group @container isolate h-full w-full overflow-hidden bg-tile fullscreen:rounded-none ${immersive ? "" : "border"} ${expanded ? "fixed inset-0 z-[70]" : immersive ? "relative" : compact ? "relative rounded-md" : "relative rounded-xl"} ${participant.speaking && !presentation ? "border-success ring-1 ring-success" : "border-border"}`}
    >
      {track ? (
        presentation ? (
          <PresentationSurface
            track={track}
            preferDetail={!compact || fullscreen || expanded}
            showTools={fullscreen || expanded || immersiveControls}
            topControls={immersive}
            hideToolbar={drawerOpen}
          />
        ) : (
          <VideoSurface track={track} mirror={participant.isLocal} />
        )
      ) : (
        <div className={`absolute inset-0 grid place-items-center ${compact ? "bottom-4" : ""}`}>
          <ParticipantAvatar
            name={participant.name}
            className={
              compact
                ? "size-[18px] text-[9px]"
                : "aspect-square w-[clamp(36px,14%,108px)] text-[clamp(.68rem,5cqw,2rem)]"
            }
          />
        </div>
      )}
      {presenterControls && (
        <div className="pointer-events-none absolute inset-x-2 top-2 z-30 flex justify-center">
          <div className="pointer-events-auto min-w-0">{presenterControls}</div>
        </div>
      )}
      {!immersive && <>
      <div
        title={compact ? label : undefined}
        className={`absolute flex items-center bg-status-neutral text-white ${compact ? "inset-x-0 bottom-0 gap-0.5 px-[3px] py-px text-[9px] leading-3" : "bottom-2 left-2 max-w-[calc(100%-1rem)] gap-2 rounded-md px-2.5 py-1.5 text-xs"}`}
      >
        {presentation && (
          <MonitorUp className={`${compact ? "size-3" : "size-4"} shrink-0`} aria-hidden="true" />
        )}
        <span className="truncate font-semibold">{label}</span>
        {!participant.micEnabled && !presentation && (
          <MicOff
            className={`ml-auto ${compact ? "size-2.5" : "size-4"} shrink-0`}
            role="img"
            aria-label="Microphone muted"
          />
        )}
      </div>
      <div className={`absolute flex gap-1.5 ${compact ? "top-0.5 right-0.5" : presenterControls ? "right-2.5 bottom-2.5" : "top-2.5 right-2.5"}`}>
        {presentation && !compact && (
          <>
            <Button
              variant="outline"
              type="button"
              size="sm"
              title="Focus presentation"
              aria-label="Focus presentation"
              className="h-8 rounded-lg bg-card px-2"
              onClick={(event) => onFocus(event.currentTarget)}
            >
              <Focus />
              {primary && <span className="hidden min-[420px]:inline">Focus</span>}
            </Button>
            <Button
              size="icon"
              variant="outline"
              type="button"
              title={fullscreen || expanded ? "Exit fullscreen" : "Fullscreen presentation"}
              aria-label={fullscreen || expanded ? "Exit fullscreen" : "Fullscreen presentation"}
              className="size-8 rounded-lg bg-card"
              onClick={toggleFullscreen}
            >
              {fullscreen || expanded ? <Minimize /> : <Maximize />}
            </Button>
            <Button
              size="icon"
              variant="outline"
              type="button"
              title="Pop out presentation"
              aria-label="Pop out presentation"
              className="size-8 rounded-lg bg-card"
              onClick={onPopOut}
            >
              <ExternalLink />
            </Button>
          </>
        )}
        <button
          type="button"
          onClick={onPin}
          aria-label={`${pinned ? "Unpin" : "Pin"} ${presentation ? `${participant.name}'s screen` : participant.name}`}
          title={pinned ? "Unpin from your view" : "Pin to your view"}
          className={`grid place-items-center border border-input bg-card text-foreground hover:bg-muted ${compact ? "size-5 rounded" : "size-8 rounded-lg"} ${pinned || presentation ? "opacity-100" : "[@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}
        >
          <PinIcon className={compact ? "size-3" : "size-3.5"} />
        </button>
      </div>
      </>}
    </div>
  );
}

function PresentationThumbnailRow({
  tiles,
  hidden,
  render,
}: {
  tiles: StageTile[];
  hidden: boolean;
  render: (tile: StageTile) => ReactNode;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [page, setPage] = useState(0);
  const gap = 4;
  const minimumTileWidth = 50;
  const arrowWidth = 28;
  const fit = (availableWidth: number) =>
    Math.max(1, Math.min(10, Math.floor((availableWidth + gap) / (minimumTileWidth + gap))));
  const paged = tiles.length > fit(width);
  const availableWidth = width - (paged ? 2 * (arrowWidth + gap) : 0);
  const perPage = fit(availableWidth);
  const lastPage = Math.max(0, Math.ceil(tiles.length / perPage) - 1);
  const currentPage = Math.min(page, lastPage);
  const start = currentPage * perPage;
  const visible = tiles.slice(start, start + perPage);
  const tileWidth = Math.max(
    1,
    Math.min(64, Math.floor((availableWidth + gap) / Math.min(tiles.length, perPage)) - gap),
  );

  useEffect(() => {
    const element = row.current;
    if (!element) return;
    const measure = () => {
      if (element.clientWidth) setWidth(element.clientWidth);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (page > lastPage) setPage(lastPage);
  }, [page, lastPage]);

  function step(direction: -1 | 1) {
    setPage(Math.max(0, Math.min(lastPage, currentPage + direction)));
  }

  return (
    <div
      ref={row}
      role="region"
      aria-label="Participant videos"
      hidden={hidden}
      className="w-full min-w-0 rounded-md"
      onKeyDown={(event) => {
        if (
          !paged ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
        ) return;
        event.preventDefault();
        step(event.key === "ArrowLeft" ? -1 : 1);
      }}
      tabIndex={paged ? 0 : undefined}
    >
      <div className={paged ? "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1" : ""}>
        {paged && (
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="size-7 aria-disabled:opacity-40"
            aria-label="Previous participant videos"
            aria-disabled={currentPage === 0}
            onClick={() => step(-1)}
          >
            <ChevronLeft />
          </Button>
        )}
        <ul className="flex min-w-0 items-center justify-center gap-1">
          {width > 0 && visible.map((tile) => (
            <li key={tile.key} className="h-9 shrink-0" style={{ width: tileWidth }}>
              {render(tile)}
            </li>
          ))}
        </ul>
        {paged && (
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="size-7 aria-disabled:opacity-40"
            aria-label="Next participant videos"
            aria-disabled={currentPage === lastPage}
            onClick={() => step(1)}
          >
            <ChevronRight />
          </Button>
        )}
      </div>
      {paged && (
        <span className="sr-only" role="status">
          Videos {start + 1} to {start + visible.length} of {tiles.length}
        </span>
      )}
    </div>
  );
}

export function RoomStage({
  participants,
  layout,
  pinned,
  onPin,
  presentationHeader,
  presenterControls,
  immersiveTrack,
  immersiveControls = false,
  drawerOpen = false,
}: {
  participants: RoomTile[];
  layout: RoomLayout;
  pinned: string | null;
  onPin: (key: string) => void;
  presentationHeader: HTMLDivElement | null;
  presenterControls?: ReactNode;
  immersiveTrack?: VideoTrack;
  immersiveControls?: boolean;
  drawerOpen?: boolean;
}) {
  const theme = useTheme();
  const gridRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [popout, setPopout] = useState<{ target: Window; identity: string } | null>(null);
  const [focusedTrack, setFocusedTrack] = useState<VideoTrack>();
  const focusButton = useRef<HTMLButtonElement>(null);
  const cameras = participants.map((participant) => ({
    key: `camera:${participant.identity}`,
    participant,
    presentation: false,
  }));
  const presentations = participants.flatMap((participant) =>
    participant.screen
      ? [{ key: `screen:${participant.identity}`, participant, presentation: true }]
      : [],
  );
  const tiles = [...presentations, ...cameras];
  const featured = layout === "sidebar" || layout === "spotlight";
  const featuredCamera = featured
    ? (cameras.find(({ participant }) => participant.speaking && !participant.isLocal) ??
      cameras.find(({ participant }) => !participant.isLocal) ??
      cameras[0])
    : undefined;
  const focus = immersiveTrack
    ? presentations.find(({ participant }) => participant.screen === immersiveTrack)
    : (tiles.find((tile) => tile.key === pinned) ??
      (layout === "grid" ? undefined : presentations[0]) ??
      featuredCamera);
  const thumbnails = focus ? tiles.filter((tile) => tile.key !== focus.key) : [];
  const poppedOut = popout
    ? participants.find((participant) => participant.identity === popout.identity)
    : undefined;
  const popoutWindow = popout?.target;
  const focusedPresenter = focusedTrack && participants.find(({ screen }) => screen === focusedTrack);

  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const measure = () => setSize({ width: grid.clientWidth, height: grid.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    measure();
    return () => observer.disconnect();
  }, [focus?.key]);

  useEffect(() => {
    if (popoutWindow && !popoutWindow.closed) {
      popoutWindow.document.documentElement.classList.toggle("dark", theme === "dark");
    }
  }, [popoutWindow, theme]);

  useEffect(() => {
    if (!popoutWindow) return;
    const clearPopout = () => setPopout(null);
    popoutWindow.addEventListener("pagehide", clearPopout);
    return () => {
      popoutWindow.removeEventListener("pagehide", clearPopout);
      popoutWindow.close();
    };
  }, [popoutWindow]);

  function openPopout(participant: RoomTile) {
    if (popoutWindow && !popoutWindow.closed) {
      setPopout({ target: popoutWindow, identity: participant.identity });
      popoutWindow.focus();
      return;
    }
    const target = window.open("about:blank", "_blank");
    if (!target) {
      toast.error("Allow pop-ups for Klaslane to open the presentation in a new tab.");
      return;
    }
    target.opener = null;
    target.document.title = "Presentation — Klaslane";
    target.document.documentElement.lang = "en";
    for (const stylesheet of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
      const link = target.document.createElement("link");
      link.rel = "stylesheet";
      link.href = stylesheet.href;
      target.document.head.append(link);
    }
    setPopout({ target, identity: participant.identity });
  }

  const presentationWindow =
    popoutWindow &&
    !popoutWindow.closed &&
    createPortal(
      <main className="flex h-dvh flex-col bg-background text-foreground">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3">
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold">
              {poppedOut?.screen ? `${poppedOut.name} is presenting` : "The presentation ended"}
            </h1>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Call audio plays in the meeting tab.
            </p>
          </div>
          <Button type="button" size="sm" variant="outline" onClick={() => setPopout(null)}>
            Close
          </Button>
        </header>
        {poppedOut?.isLocal && presenterControls && (
          <div className="flex justify-center border-b p-2">{presenterControls}</div>
        )}
        <div className="relative isolate flex min-h-0 flex-1 items-center justify-center bg-tile">
          {poppedOut?.screen ? (
            <PresentationSurface track={poppedOut.screen} preferDetail showTools />
          ) : (
            <p className="text-sm text-muted-foreground">
              The live session is still open in your meeting tab.
            </p>
          )}
        </div>
      </main>,
      popoutWindow.document.body,
    );

  const focusView = (
    <Dialog open={Boolean(focusedPresenter)} onOpenChange={(open) => {
      if (!open) setFocusedTrack(undefined);
    }}>
      <DialogContent
        className="left-0 top-0 flex h-dvh max-h-none w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-0 p-0 sm:p-0"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          focusButton.current?.focus();
        }}
      >
        <header className="shrink-0 border-b px-4 py-4 pr-14">
          <DialogTitle className="truncate text-base">
            {focusedPresenter?.isLocal ? "Your presentation" : `${focusedPresenter?.name ?? ""}’s presentation`}
          </DialogTitle>
          <DialogDescription className="sr-only">
            Zoom in to read details. Drag or scroll the shared screen to move around.
          </DialogDescription>
        </header>
        {focusedPresenter?.isLocal && presenterControls && (
          <div className="flex justify-center border-b p-2">{presenterControls}</div>
        )}
        <div className="relative min-h-0 flex-1">
          {focusedPresenter?.screen && (
            <PresentationSurface track={focusedPresenter.screen} preferDetail showTools />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );

  function renderTile(tile: StageTile, primary = false, compact = false) {
    return (
      <ParticipantCard
        tile={tile}
        pinned={tile.key === pinned}
        primary={primary}
        compact={compact}
        immersive={primary && Boolean(immersiveTrack)}
        immersiveControls={primary && immersiveControls}
        drawerOpen={primary && drawerOpen}
        presenterControls={tile.presentation && tile.participant.isLocal && !compact ? presenterControls : null}
        onPin={() => onPin(tile.key)}
        onPopOut={() => openPopout(tile.participant)}
        onFocus={(button) => {
          focusButton.current = button;
          setFocusedTrack(tile.participant.screen);
        }}
      />
    );
  }

  if (focus) {
    const headerThumbnails = layout === "auto" && presentations.length > 0 && !immersiveTrack;
    const sideThumbnails = !immersiveTrack && !headerThumbnails && layout !== "spotlight";
    return (
      <div className={`relative flex h-full min-h-0 flex-col ${sideThumbnails ? "gap-2.5 sm:flex-row" : ""}`}>
        {presentationWindow}
        {focusView}
        {presenterControls && !(focus.presentation && focus.participant.isLocal) && (
          <div className="pointer-events-none absolute inset-x-2 top-2 z-30 flex justify-center">
            <div className="pointer-events-auto min-w-0">{presenterControls}</div>
          </div>
        )}
        {headerThumbnails && presentationHeader && thumbnails.length > 0 &&
          createPortal(
            <PresentationThumbnailRow
              tiles={thumbnails}
              hidden={Boolean(focusedPresenter)}
              render={(tile) => renderTile(tile, false, true)}
            />,
            presentationHeader,
          )}
        <div key={focus.key} className="min-h-0 min-w-0 flex-1" hidden={Boolean(focusedPresenter)}>
          {renderTile(focus, true)}
        </div>
        {sideThumbnails && thumbnails.length > 0 && (
          <div
            aria-label="Other videos"
            hidden={Boolean(focusedPresenter)}
            className="flex shrink-0 gap-2 overflow-auto p-px sm:w-[clamp(120px,23%,260px)] sm:flex-col sm:justify-center-safe"
          >
            {thumbnails.map((tile) => (
              <div
                key={tile.key}
                className="aspect-video w-28 shrink-0 sm:w-full"
              >
                {renderTile(tile)}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  const gap = 10;
  const minAspect = layout === "auto" && tiles.length > 1 ? 1 : 16 / 9;
  const tileSize = fitGrid(tiles.length, size.width, size.height, gap, minAspect);
  return (
    <div
      ref={gridRef}
      className="flex h-full w-full flex-wrap content-center justify-center"
      style={{ gap }}
    >
      {presentationWindow}
      {focusView}
      {tileSize.width > 0 &&
        tiles.map((tile) => (
          <div key={tile.key} style={tileSize}>
            {renderTile(tile)}
          </div>
        ))}
    </div>
  );
}
