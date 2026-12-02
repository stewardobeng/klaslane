import { useEffect, useRef } from "react";

function setMeterLevel(meter: HTMLDivElement | null, level: number) {
  const percent = Math.round(level);
  meter?.style.setProperty("--mic-level", `${percent}%`);
  meter?.setAttribute("aria-valuenow", String(percent));
}

function microphoneLevel(analyser: AnalyserNode, samples: Float32Array<ArrayBuffer>) {
  analyser.getFloatTimeDomainData(samples);
  const power = samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length;
  const decibels = 10 * Math.log10(power);
  return Math.max(0, Math.min(100, ((decibels + 54) / 54) * 100));
}

export function MicrophoneLevel({ track }: { track: MediaStreamTrack | null }) {
  const leftMeter = useRef<HTMLDivElement>(null);
  const rightMeter = useRef<HTMLDivElement>(null);
  const channelCount = track?.getSettings().channelCount ?? 1;

  useEffect(() => {
    const leftElement = leftMeter.current;
    const rightElement = rightMeter.current;
    setMeterLevel(leftElement, 0);
    setMeterLevel(rightElement, 0);
    if (!track || !window.AudioContext || track.readyState !== "live") return;

    const context = new AudioContext();
    const source = context.createMediaStreamSource(new MediaStream([track]));
    const splitter = context.createChannelSplitter(2);
    const left = context.createAnalyser();
    const right = channelCount > 1 ? context.createAnalyser() : left;
    left.fftSize = right.fftSize = 1024;
    source.connect(splitter);
    splitter.connect(left, 0);
    if (right !== left) splitter.connect(right, 1);

    const samples = new Float32Array(left.fftSize);
    let leftLevel = 0;
    let rightLevel = 0;
    const timer = window.setInterval(() => {
      const liveLeft = microphoneLevel(left, samples);
      const liveRight = right === left ? liveLeft : microphoneLevel(right, samples);
      leftLevel = Math.max(liveLeft, leftLevel - 9);
      rightLevel = Math.max(liveRight, rightLevel - 9);
      setMeterLevel(leftElement, leftLevel);
      setMeterLevel(rightElement, rightLevel);
    }, 70);

    const resume = () => {
      if (context.state === "suspended") void context.resume().catch(() => undefined);
    };
    resume();
    window.addEventListener("pointerdown", resume);
    window.addEventListener("keydown", resume);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pointerdown", resume);
      window.removeEventListener("keydown", resume);
      source.disconnect();
      splitter.disconnect();
      void context.close().catch(() => undefined);
    };
  }, [track, channelCount]);

  const mode = track
    ? channelCount === 1
      ? "Mono"
      : channelCount === 2
        ? "Stereo"
        : `${channelCount} channels`
    : "Mic off";

  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
        <span className="font-medium">Mic level</span>
        <span className="text-muted-foreground">{mode}</span>
      </div>
      <div className="grid grid-cols-[0.8rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5">
        {(
          [
            ["L", "Left microphone input level", leftMeter],
            ["R", "Right microphone input level", rightMeter],
          ] as const
        ).map(([label, name, ref]) => (
          <div key={label} className="contents">
            <span
              aria-hidden="true"
              className="font-mono text-[10px] leading-none text-muted-foreground"
            >
              {label}
            </span>
            <div
              ref={ref}
              role="meter"
              aria-label={name}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={0}
              className="mic-level-track h-2.5 min-w-0"
            >
              <span className="mic-level-fill" aria-hidden="true">
                {Array.from({ length: 24 }, (_, index) => (
                  <span key={index} />
                ))}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
