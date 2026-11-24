export type PilotRecording = {
  syncAudio: (tracks: MediaStreamTrack[]) => void;
  stop: () => Promise<Blob>;
  dispose: () => void;
};

const mimeTypes = [
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9,opus',
  'video/mp4',
];

export async function startPilotRecording(
  getVideo: () => HTMLVideoElement | null,
  tracks: MediaStreamTrack[],
  onLimit: () => void,
  sink?: (chunk: Blob) => Promise<void>,
): Promise<PilotRecording> {
  const mimeType = mimeTypes.find(type => window.MediaRecorder?.isTypeSupported(type));
  if (!mimeType || !window.AudioContext) throw Error('This browser does not support pilot recording.');
  const canvas = Object.assign(document.createElement('canvas'), { width: 2560, height: 1440 });
  const context = canvas.getContext('2d', { alpha: false });
  if (!context || !canvas.captureStream) throw Error('This browser does not support video recording.');
  const audio = new AudioContext();
  const destination = audio.createMediaStreamDestination();
  const limiter = audio.createDynamicsCompressor();
  const headroom = audio.createGain();
  limiter.threshold.value = -12;
  limiter.knee.value = 8;
  limiter.ratio.value = 12;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.15;
  headroom.gain.value = 0.8;
  limiter.connect(headroom).connect(destination);
  const nodes = new Map<MediaStreamTrack, MediaStreamAudioSourceNode>();
  let stream: MediaStream | undefined;
  let timer: number | undefined;
  let recorder: MediaRecorder | undefined;
  let disposeRequested = false;

  function syncAudio(current: MediaStreamTrack[]) {
    const active = new Set(current.filter(track => track.readyState === 'live'));
    for (const [track, node] of nodes) {
      if (active.has(track)) continue;
      node.disconnect();
      nodes.delete(track);
    }
    for (const track of active) {
      if (nodes.has(track)) continue;
      const node = audio.createMediaStreamSource(new MediaStream([track]));
      node.connect(limiter);
      nodes.set(track, node);
    }
  }

  function cleanup() {
    window.clearInterval(timer);
    for (const node of nodes.values()) node.disconnect();
    nodes.clear();
    stream?.getTracks().forEach(track => track.stop());
    void audio.close().catch(() => undefined);
  }

  try {
    await audio.resume();
    syncAudio(tracks);
    const draw = () => {
      const video = getVideo();
      context.fillStyle = '#121815';
      context.fillRect(0, 0, canvas.width, canvas.height);
      if (!video || video.readyState < 2 || !video.videoWidth) return;
      const ratio = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
      const width = video.videoWidth * ratio, height = video.videoHeight * ratio;
      context.drawImage(video, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
    };
    draw();
    stream = canvas.captureStream(24);
    for (const track of destination.stream.getAudioTracks()) stream.addTrack(track);
    const instance = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 160_000 });
    recorder = instance;
    const chunks: Blob[] = [];
    let size = 0;
    let limited = false;
    let pendingWrites = Promise.resolve();
    let buffered = 0;
    let writeFailure: unknown;
    const result = new Promise<Blob>((resolve, reject) => {
      instance.addEventListener('dataavailable', event => {
        if (event.data.size && !disposeRequested) {
          const chunk = event.data;
          if (sink) {
            buffered += chunk.size;
            pendingWrites = pendingWrites.then(async () => {
              if (!writeFailure) await sink(chunk);
            }).catch(error => {
              writeFailure = error;
              if (!limited) {
                limited = true;
                queueMicrotask(onLimit);
              }
            }).finally(() => { buffered -= chunk.size; });
          } else chunks.push(chunk);
          size += chunk.size;
          if (size >= (sink ? 2_000_000_000 : 512 * 1024 * 1024) || buffered > 32 * 1024 * 1024) {
            if (instance.state === 'inactive' || limited) return;
            limited = true;
            queueMicrotask(onLimit);
          }
        }
      });
      instance.addEventListener('error', () => {
        cleanup();
        reject(Error('The browser could not write the recording.'));
      }, { once: true });
      instance.addEventListener('stop', () => {
        cleanup();
        void pendingWrites.then(() => {
          if (writeFailure) reject(writeFailure);
          else resolve(new Blob(chunks, { type: instance.mimeType }));
        });
      }, { once: true });
    });
    void result.catch(() => undefined);
    timer = window.setInterval(draw, 1000 / 24);
    instance.start(1000);
    return {
      syncAudio,
      stop: () => {
        if (instance.state !== 'inactive') instance.stop();
        return result;
      },
      dispose: () => {
        disposeRequested = true;
        if (instance.state !== 'inactive') instance.stop();
      },
    };
  } catch (error) {
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    cleanup();
    throw error;
  }
}
