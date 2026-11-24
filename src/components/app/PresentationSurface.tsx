import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { Info, Minus, Plus } from "lucide-react";
import { RemoteVideoTrack, type VideoTrack } from "livekit-client";
import { Button } from "@/components/ui/button";
import { presentationResolution } from "@/lib/call-video";

type Size = { width: number; height: number };
type Zoom = "fit" | "actual" | number;

type VideoRtpStats = RTCStats & {
  kind: string;
  codecId?: string;
  frameWidth?: number;
  frameHeight?: number;
  bytesSent?: number;
  bytesReceived?: number;
  framesEncoded?: number;
  framesDecoded?: number;
  packetsLost?: number;
  active?: boolean;
};

function PresentationStats({ track, frame }: { track: VideoTrack; frame: Size }) {
  const remote = track instanceof RemoteVideoTrack;
  const capture = remote ? undefined : track.mediaStreamTrack.getSettings();
  const [stats, setStats] = useState<{
    resolution: string;
    fps: number | undefined;
    bitrate: string | undefined;
    codec: string | undefined;
    lost: number | undefined;
  }>();

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let previous: VideoRtpStats | undefined;
    async function sample() {
      try {
        const report = await track.getRTCStatsReport();
        if (stopped) return;
        let current: VideoRtpStats | undefined;
        report?.forEach((entry: VideoRtpStats) => {
          if (entry.kind !== "video" || entry.type !== (remote ? "inbound-rtp" : "outbound-rtp"))
            return;
          if (!entry.frameWidth || (current?.frameWidth ?? 0) > entry.frameWidth) return;
          if (!remote && (entry.active === false || !entry.framesEncoded)) return;
          current = entry;
        });
        if (current) {
          const codec = current.codecId ? report?.get(current.codecId)?.mimeType : undefined;
          const seconds =
            previous?.id === current.id ? (current.timestamp - previous.timestamp) / 1000 : 0;
          const fps =
            seconds > 0 && previous
              ? Math.round(
                  ((current.framesDecoded ?? current.framesEncoded ?? 0) -
                    (previous.framesDecoded ?? previous.framesEncoded ?? 0)) /
                    seconds,
                )
              : undefined;
          const kbps =
            seconds > 0 && previous
              ? (((current.bytesReceived ?? current.bytesSent ?? 0) -
                  (previous.bytesReceived ?? previous.bytesSent ?? 0)) *
                  8) /
                seconds /
                1000
              : undefined;
          setStats({
            resolution: `${current.frameWidth} × ${current.frameHeight}`,
            fps: fps !== undefined && fps >= 0 ? fps : undefined,
            bitrate:
              kbps !== undefined && kbps >= 0
                ? kbps >= 1000
                  ? `${(kbps / 1000).toFixed(2)} Mbps`
                  : `${Math.round(kbps)} kbps`
                : undefined,
            codec: typeof codec === "string" ? codec.split("/")[1]?.toUpperCase() : undefined,
            lost: current.packetsLost,
          });
          previous = current;
        } else {
          setStats(undefined);
          previous = undefined;
        }
      } catch {
        if (!stopped) setStats(undefined);
      }
      if (!stopped) timer = setTimeout(() => void sample(), 1000);
    }
    void sample();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [remote, track]);

  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs tabular-nums">
      {capture?.width && capture.height ? (
        <>
          <dt>Capture</dt>
          <dd>
            {capture.width} × {capture.height}
          </dd>
        </>
      ) : null}
      <dt>{remote ? "Received" : "Sent"}</dt>
      <dd>
        {stats?.resolution ??
          (remote && frame.width > 0 ? `${frame.width} × ${frame.height}` : "Measuring…")}
      </dd>
      <dt>Frame rate</dt>
      <dd>{stats?.fps === undefined ? "—" : `${stats.fps} fps`}</dd>
      <dt>Bitrate</dt>
      <dd>{stats?.bitrate ?? "—"}</dd>
      <dt>Codec</dt>
      <dd>{stats?.codec ?? "—"}</dd>
      {stats?.lost !== undefined && (
        <>
          <dt>Packets lost</dt>
          <dd>{Math.max(0, stats.lost)}</dd>
        </>
      )}
    </dl>
  );
}

export function PresentationSurface({
  track,
  preferDetail,
  showTools,
  topControls = false,
  hideToolbar = false,
}: {
  track: VideoTrack;
  preferDetail?: boolean;
  showTools?: boolean;
  topControls?: boolean;
  hideToolbar?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<Size>({ width: 0, height: 0 });
  const [viewport, setViewport] = useState<Size & { density: number }>({
    width: 0,
    height: 0,
    density: 1,
  });
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [details, setDetails] = useState(false);
  const previousSize = useRef<Size | null>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const aspect = frame.width && frame.height ? frame.width / frame.height : 16 / 9;
  const fitWidth = Math.min(viewport.width, viewport.height * aspect);
  const factor =
    zoom === "fit"
      ? 1
      : zoom === "actual"
        ? frame.width / viewport.density / (fitWidth || 1)
        : zoom;
  const width = Math.floor(fitWidth * (showTools ? factor : 1));
  const height = Math.floor(width / aspect);
  const canPan = width > viewport.width || height > viewport.height;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    track.attach(video);
    return () => {
      track.detach(video);
    };
  }, [track]);

  useEffect(() => {
    const area = viewportRef.current;
    const view = area?.ownerDocument.defaultView;
    if (!area || !view) return;
    function measure() {
      if (area && view) {
        setViewport({
          width: area.clientWidth,
          height: area.clientHeight,
          density: view.devicePixelRatio,
        });
      }
    }
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    view.addEventListener("resize", measure);
    measure();
    return () => {
      observer.disconnect();
      view.removeEventListener("resize", measure);
    };
  }, []);

  useEffect(() => {
    if (!preferDetail || !(track instanceof RemoteVideoTrack) || !track.isAdaptiveStream) return;
    const maxEdge = presentationResolution.width;
    // The main presentation and zoomed views can benefit from full detail in either orientation.
    const presentationSize = {
      element: {},
      width: () => maxEdge,
      height: () => maxEdge,
      visible: false,
      pictureInPicture: false,
      visibilityChangedAt: undefined,
      observe() {},
      stopObserving() {},
    };
    track.observeElementInfo(presentationSize);
    return () => track.stopObservingElementInfo(presentationSize);
  }, [preferDetail, track]);

  useLayoutEffect(() => {
    const area = viewportRef.current;
    if (!area || !width || !height) return;
    const previous = previousSize.current;
    const x =
      previous && previous.width > area.clientWidth
        ? (area.scrollLeft + area.clientWidth / 2) / previous.width
        : 0.5;
    const y =
      previous && previous.height > area.clientHeight
        ? (area.scrollTop + area.clientHeight / 2) / previous.height
        : 0.5;
    area.scrollLeft = x * width - area.clientWidth / 2;
    area.scrollTop = y * height - area.clientHeight / 2;
    previousSize.current = { width, height };
  }, [width, height]);

  function startPan(event: PointerEvent<HTMLDivElement>) {
    if (!canPan || event.pointerType !== "mouse" || event.button !== 0) return;
    const area = event.currentTarget;
    if (
      event.clientX >= area.getBoundingClientRect().left + area.clientWidth ||
      event.clientY >= area.getBoundingClientRect().top + area.clientHeight
    )
      return;
    area.focus();
    area.setPointerCapture(event.pointerId);
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      left: area.scrollLeft,
      top: area.scrollTop,
    };
  }

  function pan(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    event.currentTarget.scrollLeft = drag.current.left + drag.current.x - event.clientX;
    event.currentTarget.scrollTop = drag.current.top + drag.current.y - event.clientY;
  }

  function zoomBy(multiplier: number) {
    setZoom(Math.max(1, Math.min(12, factor * multiplier)));
  }

  return (
    <>
      <div
        ref={viewportRef}
        role={showTools ? "region" : undefined}
        aria-label={showTools ? "Shared screen" : undefined}
        tabIndex={showTools ? 0 : undefined}
        className={`absolute inset-0 overscroll-contain bg-tile focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${canPan ? "cursor-grab overflow-auto active:cursor-grabbing" : "overflow-hidden"}`}
        onPointerDown={startPan}
        onPointerMove={pan}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        <div className="grid min-h-full min-w-full place-items-center" style={{ width, height }}>
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            draggable={false}
            className="select-none object-contain"
            style={{ width, height }}
            onLoadedMetadata={(event) =>
              setFrame({
                width: event.currentTarget.videoWidth,
                height: event.currentTarget.videoHeight,
              })
            }
            onResize={(event) =>
              setFrame({
                width: event.currentTarget.videoWidth,
                height: event.currentTarget.videoHeight,
              })
            }
          />
        </div>
      </div>
      {showTools && !hideToolbar && (
        <div className={`absolute left-1/2 z-10 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 flex-col items-center gap-2 ${topControls ? "top-2 flex-col-reverse" : "bottom-3"}`}>
          {details && (
            <div className="self-end rounded-lg border bg-card p-3 shadow-md">
              <PresentationStats track={track} frame={frame} />
            </div>
          )}
          <div
            className="flex items-center rounded-xl border bg-card p-1 shadow-md"
            role="group"
            aria-label="Presentation view controls"
          >
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Zoom out"
              title="Zoom out"
              disabled={factor <= 1}
              onClick={() => zoomBy(0.8)}
            >
              <Minus />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Zoom in"
              title="Zoom in"
              disabled={factor >= 12}
              onClick={() => zoomBy(1.25)}
            >
              <Plus />
            </Button>
            <Button
              type="button"
              variant={zoom === "fit" ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={zoom === "fit"}
              onClick={() => setZoom("fit")}
            >
              Fit
            </Button>
            <Button
              type="button"
              variant={zoom === "actual" ? "secondary" : "ghost"}
              size="sm"
              aria-pressed={zoom === "actual"}
              disabled={!frame.width}
              onClick={() => setZoom("actual")}
            >
              Actual size
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Presentation quality"
              title="Presentation quality"
              aria-expanded={details}
              onClick={() => setDetails(!details)}
            >
              <Info />
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
