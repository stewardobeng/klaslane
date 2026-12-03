/* global LivekitClient */
const { Room, RoomEvent, Track, VideoQuality } = LivekitClient;
const parameters = new URLSearchParams(location.hash ? location.hash.slice(1) : location.search);
const url = parameters.get("url");
const token = parameters.get("token");
history.replaceState(null, "", location.pathname);

const stage = document.getElementById("stage");
const nameCard = document.getElementById("name-card");
const room = new Room({ adaptiveStream: false, singlePeerConnection: false });
const audioSources = new Map();
let selectedSpeaker;
let candidateSpeaker;
let speakerTimer;
let visibleVideo;
let pendingVideo;

// Level each microphone before mixing, then leave headroom for overlapping voices.
const audio = new AudioContext({ sampleRate: 48000 });
const limiter = audio.createDynamicsCompressor();
limiter.threshold.value = -10;
limiter.knee.value = 3;
limiter.ratio.value = 16;
limiter.attack.value = 0.001;
limiter.release.value = 0.22;
const output = audio.createGain();
output.gain.value = 0.65;
limiter.connect(output).connect(audio.destination);

function rememberAudio(track, microphone) {
  const id = track.mediaStreamTrack.id;
  if (audioSources.has(id)) return id;
  const element = document.createElement("audio");
  element.autoplay = true;
  // Keep a media element playing so Chromium activates the remote audio receiver.
  // The audio context handles the audible output.
  track.attach(element);
  element.muted = true;
  element.volume = 0;
  document.body.append(element);
  const source = audio.createMediaStreamSource(element.srcObject);
  const gain = audio.createGain();
  const meter = microphone ? audio.createAnalyser() : null;
  if (meter) {
    const highpass = audio.createBiquadFilter();
    highpass.type = "highpass";
    highpass.frequency.value = 75;
    highpass.Q.value = Math.SQRT1_2;
    meter.fftSize = 2048;
    source.connect(highpass).connect(meter).connect(gain);
  } else {
    source.connect(gain);
  }
  gain.connect(limiter);
  audioSources.set(id, {
    track,
    element,
    source,
    gain,
    meter,
    samples: meter ? new Float32Array(meter.fftSize) : null,
  });
  return id;
}

const leveling = setInterval(() => {
  for (const { gain, meter, samples } of audioSources.values()) {
    if (!meter) continue;
    meter.getFloatTimeDomainData(samples);
    const rms = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
    // Hold gain in pauses so the room noise doesn't swell between words.
    if (rms < 0.004) continue;
    const target = Math.min(1.5, Math.max(0.18, 0.085 / rms));
    gain.gain.setTargetAtTime(target, audio.currentTime, target < gain.gain.value ? 0.07 : 0.7);
  }
}, 100);

function removeVideo(entry) {
  if (!entry) return;
  entry.track.detach(entry.element);
  entry.element.remove();
}

function showVideo(publication, view, label) {
  if (visibleVideo && (
    !publication || visibleVideo.view !== view || visibleVideo.publication.isMuted ||
    visibleVideo.publication.track !== visibleVideo.track
  )) {
    removeVideo(visibleVideo);
    visibleVideo = undefined;
  }
  nameCard.textContent = label;
  nameCard.hidden = Boolean(visibleVideo) || !label;

  const track = publication?.track;
  if (track && pendingVideo?.track === track) return;
  removeVideo(pendingVideo);
  pendingVideo = undefined;
  if (!track || visibleVideo?.track === track) return;

  const element = document.createElement("video");
  element.autoplay = true;
  element.playsInline = true;
  element.muted = true;
  element.dataset.view = view;
  element.dataset.pending = "";
  const next = { element, publication, track, view };
  pendingVideo = next;
  element.addEventListener("loadeddata", () => {
    if (pendingVideo !== next) return;
    removeVideo(visibleVideo);
    visibleVideo = next;
    pendingVideo = undefined;
    delete element.dataset.pending;
    nameCard.hidden = true;
    render();
  }, { once: true });
  stage.append(element);
  track.attach(element);
}

function available(participant, source) {
  const publication = participant?.getTrackPublication(source);
  return publication?.isMuted ? undefined : publication;
}

function speakerCamera(participant) {
  if (available(participant, Track.Source.Microphone)) {
    return available(participant, Track.Source.Camera);
  }
}

function roleOf(participant) {
  try {
    return JSON.parse(participant.metadata ?? "{}").role;
  } catch {
    return undefined;
  }
}

function render() {
  const participants = [...room.remoteParticipants.values()];
  const share = participants.map((person) => available(person, Track.Source.ScreenShare)).find(Boolean);
  const speaker = participants.find((person) => person.identity === selectedSpeaker) ??
    participants.find((person) => ["host", "instructor"].includes(roleOf(person))) ??
    participants[0];
  const publication = share ?? speakerCamera(speaker);
  showVideo(publication, share ? "screen" : "camera", share ? "" : (speaker?.name || speaker?.identity || ""));
  // Keep the outgoing camera until the incoming one has a decoded frame.
  const warmCamera = share ? undefined : speakerCamera(
    participants.find((person) => person.identity === candidateSpeaker),
  );
  const tracks = new Set();
  for (const participant of participants) {
    for (const published of participant.trackPublications.values()) {
      const audioTrack = published.kind === Track.Kind.Audio;
      const wanted = audioTrack || published === publication ||
        published === visibleVideo?.publication || published === warmCamera;
      if (published.isDesired !== wanted) published.setSubscribed(wanted);
      if (audioTrack && published.track) {
        tracks.add(rememberAudio(published.track, published.source === Track.Source.Microphone));
      }
    }
  }
  for (const [id, nodes] of audioSources) {
    if (tracks.has(id)) continue;
    nodes.track.detach(nodes.element);
    nodes.element.remove();
    nodes.source.disconnect();
    nodes.meter?.disconnect();
    nodes.gain.disconnect();
    audioSources.delete(id);
  }
}

room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
  const next = speakers.find((person) => available(person, Track.Source.Microphone))?.identity;
  if (next === candidateSpeaker) return;
  candidateSpeaker = next;
  clearTimeout(speakerTimer);
  if (next && next !== selectedSpeaker) {
    speakerTimer = setTimeout(() => {
      selectedSpeaker = next;
      render();
    }, 650);
  }
  render();
});

room.on(RoomEvent.TrackSubscribed, (track, publication) => {
  if (track.kind === Track.Kind.Video) publication.setVideoQuality(VideoQuality.HIGH);
  render();
});

for (const event of [
  RoomEvent.ParticipantConnected,
  RoomEvent.ParticipantDisconnected,
  RoomEvent.TrackPublished,
  RoomEvent.TrackUnpublished,
  RoomEvent.TrackUnsubscribed,
  RoomEvent.TrackMuted,
  RoomEvent.TrackUnmuted,
  RoomEvent.ParticipantNameChanged,
  RoomEvent.Reconnected,
]) room.on(event, render);

room.on(RoomEvent.Disconnected, () => {
  clearInterval(leveling);
  clearTimeout(speakerTimer);
  void audio.close();
  console.log("END_RECORDING");
});

async function start() {
  if (!url || !token) return;
  await room.connect(url, token, { autoSubscribe: false });
  await audio.resume();
  render();
  // Give subscribed media a moment to reach the stage before starting the export.
  await new Promise((resolve) => setTimeout(resolve, 1200));
  console.log("START_RECORDING");
}

start().catch(() => console.error("The Chalkline recording view could not connect."));
