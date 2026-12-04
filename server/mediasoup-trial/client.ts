import { installClassTools } from './class-tools';
import { api, type ChatMessage, type Participant } from '@/lib/api';
import { RoomSocket } from '@/lib/realtime';
import { startPilotRecording, type PilotRecording } from './recording';
import { Device } from 'mediasoup-client';
import type { Consumer, Producer, Transport } from 'mediasoup-client/types';
import { openFilePresentation, presentationTypes, type FilePresentation, type PresentationKind } from '@/lib/presentation-file';
import { presentationResolution } from '@/lib/presentation-quality';

type Source = 'camera' | 'microphone' | 'presentation' | 'presentationAudio';
type Publication = { id: string; peer: string; name: string; source: Source };
type Item = { consumer?: Consumer; element: HTMLElement };

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = get('status');
const initialUrl = new URL(location.href);
const classId = initialUrl.searchParams.get('class');
const fragment = new URLSearchParams(initialUrl.hash.slice(1));
const sessionKey = classId ? 'chalkline.mediasoup.' + classId : '';
const participantToken = classId ? fragment.get('participant') ?? sessionStorage.getItem(sessionKey) : null;
const invite = classId ? participantToken ?? '' : fragment.get('key') ?? '';
if (classId && participantToken) {
  sessionStorage.setItem(sessionKey, participantToken);
  initialUrl.hash = '';
  history.replaceState(null, '', initialUrl);
  get<HTMLInputElement>('name').required = false;
  get('name').hidden = true;
  document.querySelector('label[for=name]')?.setAttribute('hidden', '');
  document.title = 'Live classroom — Chalkline';
  const join = get('join');
  const heading = join.querySelector('h1');
  const submit = join.querySelector('button[type=submit]');
  if (heading) heading.textContent = 'Join the live class';
  if (submit) submit.textContent = 'Join class';
}
const published = new Map<Source, Producer>();
const watchedTracks = new WeakSet<MediaStreamTrack>();
const remote = new Map<string, Item>();
const local = new Map<Source, Item>();
let device: Device;
let token = '';
let peerId = '';
let ownName = '';
let roleHost = !classId;
let canPresent = !classId;
let hasRequested = false;
let send: Transport;
let receive: Transport;
let timer: number;
let statsTimer: number;
let busy = false;
let polling = false;
let mediaInterrupted = false;
let rebuildTransports = false;
let closingRoom = false;
let selectedKind: PresentationKind = 'slides';
let current: FilePresentation | undefined;
let page = 1;
let recording: PilotRecording | undefined;
let roomArchives = false;
let archiveActive = false;
let primaryClass = false;
let classSocket: RoomSocket | undefined;
let classParticipantId: string | undefined;
let classTools: ReturnType<typeof installClassTools> | undefined;
let checkingWaiting = false;
let lastWaitingCheck = 0;
const chatMessages = new Map<string, ChatMessage>();

type JoinData = {
  token: string;
  peerId: string;
  name: string;
  isHost?: boolean;
  canPresent?: boolean;
  archiveEnabled?: boolean;
  primary?: boolean;
  rtpCapabilities: Parameters<Device["load"]>[0]["routerRtpCapabilities"];
  iceServers: RTCIceServer[];
};

declare global {
  interface Window {
    startArchiveRecorder: (join: JoinData) => Promise<void>;
    stopArchiveRecorder: () => Promise<void>;
    saveArchiveChunk: (chunk: string) => Promise<void>;
    archiveReachedLimit: () => Promise<void>;
  }
}
const url = (path: string) => new URL(path, location.href);

async function request(path: string, data: unknown = {}, authorization = token) {
  const response = await fetch(url(path), { method: 'POST', headers: { Authorization: 'Bearer ' + authorization }, body: JSON.stringify(data) });
  const body = await response.json();
  if (!response.ok) throw Object.assign(Error(body.error), { status: response.status });
  return body;
}

async function attempt(action: () => Promise<void>) {
  if (busy || (token && mediaInterrupted) || closingRoom) return;
  busy = true;
  status.textContent = '';
  try { await action(); }
  catch (error) { status.textContent = error instanceof Error ? error.message : 'Could not complete the request.'; }
  finally { busy = false; }
}

function attach(track: MediaStreamTrack, publication: Publication, own = false): Item {
  const stream = new MediaStream([track]);
  if (track.kind === 'audio') {
    const audio = document.createElement('audio');
    audio.autoplay = true;
    audio.muted = own;
    audio.srcObject = stream;
    get('room').append(audio);
    void audio.play().catch(() => { status.textContent = 'Click or tap the room to enable incoming audio.'; });
    return { element: audio };
  }
  const figure = document.createElement('figure');
  const video = document.createElement('video');
  video.autoplay = true;
  video.playsInline = true;
  video.muted = true;
  video.srcObject = stream;
  const caption = document.createElement('figcaption');
  const label = document.createElement('span');
  label.textContent = own ? publication.name + ' (you)' : publication.name;
  const resolution = document.createElement('span');
  resolution.dataset['resolution'] = '';
  caption.append(label, resolution);
  figure.append(video, caption);
  get(publication.source === 'presentation' ? 'presentation' : 'cameras').append(figure);
  void video.play().catch(() => undefined);
  return { element: figure };
}

function updatePresentationPermissions(list: {
  canPresent: boolean; requested: boolean; requests: { id: string; name: string; granted: boolean }[];
}) {
  if (canPresent && !list.canPresent && published.has('presentation')) void stopPresentation();
  canPresent = list.canPresent;
  hasRequested = list.requested;
  get('share').hidden = !canPresent;
  const requestButton = get('request-present');
  requestButton.hidden = canPresent || roleHost;
  requestButton.textContent = hasRequested ? 'Cancel presentation request' : 'Request to present';
  const requests = get('sharing-requests');
  requests.hidden = !roleHost || list.requests.length === 0;
  const signature = JSON.stringify(list.requests);
  if (requests.dataset['signature'] === signature) return;
  requests.dataset['signature'] = signature;
  requests.replaceChildren(...list.requests.map(item => {
    const row = document.createElement('p');
    const label = document.createElement('span');
    label.textContent = item.name + (item.granted ? ' can present ' : ' wants to present ');
    row.append(label);
    for (const allowed of item.granted ? [false] : [true, false]) {
      const button = document.createElement('button');
      button.textContent = allowed ? 'Allow' : item.granted ? 'Revoke' : 'Decline';
      button.addEventListener('click', () => void attempt(async () => {
        await request('presenter', { peerId: item.id, allowed });
        await poll();
      }));
      row.append(button);
    }
    return row;
  }));
}

function setConnection(text: string) {
  get('connection').textContent = text;
}

function requestStatus(error: unknown) {
  return error && typeof error === 'object' && 'status' in error ? Number(error.status) : undefined;
}

async function recoverClassMedia() {
  const joined: JoinData = await request('join', { classId, recovering: token }, invite);
  if (closingRoom) {
    await request('leave', {}, joined.token);
    return;
  }
  const tracks = Array.from(published, ([source, producer]) => ({ source, track: producer.track }));
  const nextDevice = new Device();
  let nextReceive: Transport | undefined;
  let nextSend: Transport | undefined;
  try {
    await nextDevice.load({ routerRtpCapabilities: joined.rtpCapabilities });
    nextReceive = await makeTransport('receive', nextDevice, joined);
    nextSend = await makeTransport('send', nextDevice, joined);
    if (closingRoom) {
      nextSend.close();
      nextReceive.close();
      await request('leave', {}, joined.token);
      return;
    }
  } catch (error) {
    nextSend?.close();
    nextReceive?.close();
    await request('leave', {}, joined.token).catch(() => undefined);
    throw error;
  }

  send.close();
  receive.close();
  for (const item of [...local.values(), ...remote.values()]) item.element.remove();
  local.clear();
  remote.clear();
  published.clear();
  device = nextDevice;
  receive = nextReceive;
  send = nextSend;
  token = joined.token;
  peerId = joined.peerId;
  ownName = joined.name;
  roleHost = Boolean(joined.isHost);
  roomArchives = Boolean(joined.archiveEnabled);
  get('record').hidden = !roleHost;
  get('archives').hidden = !roleHost || !roomArchives;
  canPresent = Boolean(joined.canPresent ?? roleHost);
  const failed: Source[] = [];
  for (const { source, track } of tracks) {
    const presentation = source === 'presentation' || source === 'presentationAudio';
    if (!closingRoom && track?.readyState === 'live' && (!presentation || (canPresent && !failed.includes('presentation')))) {
      try {
        await publish(source, track);
        continue;
      } catch {
        failed.push(source);
      }
    }
    track?.stop();
    if (source === 'camera' || source === 'microphone') {
      get(source === 'camera' ? 'camera' : 'mic').setAttribute('aria-pressed', 'false');
    }
  }
  if (!published.has('presentation')) await stopPresentation();
  else showControls();
  if (roleHost && roomArchives) void refreshArchives();
  status.textContent = failed.length ? 'Media reconnected. Turn on failed sources to share them again.' : '';
}

async function poll() {
  if (polling || !token || closingRoom) return;
  polling = true;
  try {
    let list;
    try {
      list = await request('list');
    } catch (error) {
      if (requestStatus(error) !== 401 || !classId || !participantToken || !primaryClass) throw error;
      rebuildTransports = true;
    }
    if (rebuildTransports) {
      if (busy) return;
      mediaInterrupted = true;
      status.textContent = 'Reconnecting to the classroom media…';
      await recoverClassMedia();
      rebuildTransports = false;
      mediaInterrupted = false;
      return;
    }
    if (mediaInterrupted) status.textContent = '';
    mediaInterrupted = false;
    updatePresentationPermissions(list);
    if (primaryClass && roleHost) void updateWaitingRoom();
    get('recording-status').hidden = !list.recording;
    if (roleHost && roomArchives && archiveActive !== Boolean(list.recording)) {
      archiveActive = Boolean(list.recording);
      get('record').textContent = archiveActive ? 'Stop recording' : 'Record';
      get('record').setAttribute('aria-pressed', String(archiveActive));
      if (!archiveActive) void refreshArchives();
    }
    const incoming: Publication[] = list.producers.filter((item: Publication) => item.peer !== peerId);
    for (const [id, item] of remote) {
      if (incoming.some(publication => publication.id === id)) continue;
      item.consumer?.close();
      item.element.remove();
      remote.delete(id);
    }
    for (const publication of incoming) {
      if (remote.has(publication.id)) continue;
      try {
        const options = await request('consume', { id: receive.id, producerId: publication.id, rtpCapabilities: device.recvRtpCapabilities });
        const consumer = await receive.consume(options);
        remote.set(publication.id, { ...attach(consumer.track, publication), consumer });
        await request('resume', { id: consumer.id });
      } catch (error) {
        const item = remote.get(publication.id);
        item?.consumer?.close();
        item?.element.remove();
        remote.delete(publication.id);
      }
    }
    recording?.syncAudio(recordingTracks());
    setConnection((primaryClass ? 'Live class · ' : 'Mediasoup · ') + list.participants.length + ' connected' + (list.relayTransports ? ' · Relay' : ''));
  } catch (error) {
    const code = requestStatus(error);
    if (code === 403 || (code === 401 && !primaryClass)) {
      token = '';
      window.clearInterval(timer);
      window.clearInterval(statsTimer);
      current?.close();
      if (recording) await finishRecording();
      published.forEach(item => item.track?.stop());
      send?.close();
      receive?.close();
      classSocket?.close();
      classTools?.dispose();
      get('room').hidden = true;
      if (sessionKey) sessionStorage.removeItem(sessionKey);
      status.textContent = 'Your media session ended. Return to your classroom to rejoin.';
    } else if (token && !closingRoom) {
      mediaInterrupted = true;
      status.textContent = 'Lost media signaling. Retrying…';
    }
  } finally { polling = false; }
}

async function makeTransport(direction: 'send' | 'receive', device: Device, joined: JoinData) {
  const options = { ...await request('transport', {}, joined.token), iceServers: joined.iceServers };
  const transport = direction === 'send' ? device.createSendTransport(options) : device.createRecvTransport(options);
  let retries = 0;
  let retryTimer: number | undefined;
  transport.on('connect', ({ dtlsParameters }, done, fail) => {
    request('connect', { id: transport.id, dtlsParameters }, joined.token).then(done, fail);
  });
  const restartIce = async () => {
    if (transport.closed || transport.connectionState === 'connected' || joined.token !== token || closingRoom) return;
    if (retries >= 2) {
      if (primaryClass && classId && participantToken) {
        rebuildTransports = true;
        void poll();
      } else {
        status.textContent = 'The media connection failed. Reload to retry.';
      }
      return;
    }
    retries++;
    try {
      const { iceParameters } = await request('restart-ice', { id: transport.id }, joined.token);
      if (!transport.closed) await transport.restartIce({ iceParameters });
    } catch {
      // The next attempt can run once connectivity returns.
    }
    if (!transport.closed && String(transport.connectionState) !== 'connected') {
      window.clearTimeout(retryTimer);
      retryTimer = window.setTimeout(() => void restartIce(), 4000);
    }
  };
  transport.on('connectionstatechange', state => {
    if (state === 'connected') {
      window.clearTimeout(retryTimer);
      retries = 0;
    } else if (state === 'disconnected' || state === 'failed') {
      window.clearTimeout(retryTimer);
      retryTimer = window.setTimeout(() => void restartIce(), 1200);
    }
  });
  if (direction === 'send') {
    transport.on('produce', ({ kind, rtpParameters, appData }, done, fail) => {
      request('produce', { id: transport.id, kind, rtpParameters, source: appData['source'] }, joined.token).then(done, fail);
    });
  }
  return transport;
}

async function openRoom(joined: JoinData, receiveOnly = false) {
  ownName = joined.name;
  roleHost = Boolean(joined.isHost);
  primaryClass = Boolean(joined.primary);
  canPresent = roleHost;
  roomArchives = Boolean(joined.archiveEnabled);
  get('share').hidden = !canPresent;
  token = joined.token;
  peerId = joined.peerId;
  try {
    device = new Device();
    await device.load({ routerRtpCapabilities: joined.rtpCapabilities });
    receive = await makeTransport('receive', device, joined);
    if (!receiveOnly) send = await makeTransport('send', device, joined);
  } catch (error) {
    receive?.close();
    send?.close();
    await request('leave').catch(() => undefined);
    token = '';
    throw error;
  }
  get('join').hidden = true;
  get('room').hidden = false;
  get('record').hidden = !roleHost;
  get('archives').hidden = !roleHost || !roomArchives;
  if (roleHost && roomArchives) void refreshArchives();
  if (primaryClass && classId && participantToken) connectClassControls(classId, participantToken);
  timer = window.setInterval(() => void poll(), 750);
  statsTimer = window.setInterval(() => {
    for (const item of [...remote.values(), ...local.values()]) {
      const video = item.element.querySelector('video');
      const resolution = item.element.querySelector('[data-resolution]');
      if (video?.videoWidth && resolution) resolution.textContent = `${video.videoWidth} × ${video.videoHeight}`;
    }
  }, 600);
  void poll();
}

get<HTMLFormElement>('join').addEventListener('submit', event => {
  event.preventDefault();
  void attempt(async () => {
    const name = get<HTMLInputElement>('name').value.trim();
    const joined = await request('join', { name, ...(classId ? { classId } : {}) }, invite);
    await openRoom(joined);
  });
});

async function stop(source: Source) {
  const producer = published.get(source);
  if (!producer) return;
  published.delete(source);
  producer.track?.stop();
  producer.close();
  local.get(source)?.element.remove();
  local.delete(source);
  await request('close-producer', { id: producer.id }).catch(() => undefined);
}

async function publish(source: Source, track: MediaStreamTrack) {
  const old = published.get(source);
  if (old) {
    const previous = old.track;
    await old.replaceTrack({ track });
    previous?.stop();
    local.get(source)?.element.remove();
  } else {
    const isPresentation = source === 'presentation';
    const encodings = track.kind !== 'video' ? undefined : isPresentation
      ? [{ scaleResolutionDownBy: 1, maxBitrate: 10_000_000, maxFramerate: 30 }]
      : [{ scaleResolutionDownBy: 2, maxBitrate: 550_000 }, { scaleResolutionDownBy: 1, maxBitrate: 2_500_000, maxFramerate: 30 }];
    const codec = encodings && device.rtpCapabilities.codecs?.find(codec => codec.mimeType.toLowerCase() === 'video/vp8');
    const producer = await send.produce({
      track, stopTracks: false, appData: { source },
      ...(encodings ? { encodings } : {}),
      ...(codec ? { codec } : {}),
      ...(source === 'presentationAudio' ? { codecOptions: { opusStereo: true, opusDtx: false } } : {}),
    });
    published.set(source, producer);
  }
  if (source === 'presentation') {
    const sender = published.get(source)?.rtpSender;
    if (sender) {
      const settings = sender.getParameters();
      settings.degradationPreference = 'maintain-resolution';
      await sender.setParameters(settings).catch(() => undefined);
    }
  }
  if (track.kind === 'video') local.set(source, attach(track, { id: '', peer: peerId, name: ownName, source }, true));
  if (watchedTracks.has(track)) return;
  watchedTracks.add(track);
  track.addEventListener('ended', () => {
    if (published.get(source)?.track !== track) return;
    if (source === 'presentation') void stopPresentation();
    else {
      void stop(source);
      if (source === 'camera' || source === 'microphone') {
        get(source === 'camera' ? 'camera' : 'mic').setAttribute('aria-pressed', 'false');
      }
    }
  });
}

for (const [id, source] of [['mic', 'microphone'], ['camera', 'camera']] as const) {
  get(id).addEventListener('click', () => void attempt(async () => {
    if (published.has(source)) {
      await stop(source);
      get(id).setAttribute('aria-pressed', 'false');
      return;
    }
    const stream = await navigator.mediaDevices.getUserMedia(source === 'camera' ? {
      video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
    } : { audio: true });
    const [track] = stream.getTracks();
    if (!track) throw Error('No device track is available.');
    try {
      await publish(source, track);
      get(id).setAttribute('aria-pressed', 'true');
    } catch (error) { track.stop(); throw error; }
  }));
}

function showControls() {
  get('pages').hidden = !current || !('render' in current);
  get('playback').hidden = !current || !('media' in current);
  get('stop-share').hidden = !published.has('presentation');
  if (current && 'render' in current) {
    get('page-label').textContent = `${page} / ${current.pageCount}`;
    get<HTMLButtonElement>('previous').disabled = page === 1;
    get<HTMLButtonElement>('next').disabled = page === current.pageCount;
  }
  get('play').textContent = current && 'media' in current && !current.media.paused ? 'Pause' : 'Play';
}

async function setPresentation(track: MediaStreamTrack, audio: MediaStreamTrack | undefined, next?: FilePresentation) {
  get<HTMLDetailsElement>('share').open = false;
  await publish('presentation', track);
  current?.close();
  current = next;
  page = 1;
  if (audio) await publish('presentationAudio', audio);
  else await stop('presentationAudio');
  showControls();
}

async function stopPresentation() {
  current?.close();
  current = undefined;
  await stop('presentationAudio');
  await stop('presentation');
  showControls();
}

get('request-present').addEventListener('click', () => void attempt(async () => {
  await request('request-present', { request: !hasRequested });
  await poll();
}));
get('screen').addEventListener('click', () => void attempt(async () => {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { width: { ideal: presentationResolution.width, max: presentationResolution.width },
      height: { ideal: presentationResolution.height, max: presentationResolution.height }, frameRate: { ideal: 30, max: 30 } },
    audio: true,
  });
  const [track] = stream.getVideoTracks();
  if (!track) {
    stream.getTracks().forEach(item => item.stop());
    throw Error('No screen was selected.');
  }
  try {
    track.contentHint = 'detail';
    await setPresentation(track, stream.getAudioTracks()[0]);
  } catch (error) {
    if (published.get('presentation')?.track === track) await stopPresentation();
    stream.getTracks().forEach(item => item.stop());
    throw error;
  }
}));

const input = get<HTMLInputElement>('file');
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-file]')) {
  button.addEventListener('click', () => {
    if (busy) return;
    selectedKind = button.dataset['file'] as PresentationKind;
    input.accept = presentationTypes[selectedKind].accept;
    input.value = '';
    input.click();
  });
}
input.addEventListener('change', () => void attempt(async () => {
  const file = input.files?.[0];
  if (!file) return;
  const signal = new AbortController().signal;
  const next = await openFilePresentation(file, selectedKind, '', '', signal, async deck => {
    const suffix = deck.name.split('.').at(-1)?.toLowerCase();
    const response = await fetch(url('convert/' + suffix), {
      method: 'POST', body: deck, headers: { Authorization: 'Bearer ' + token }, signal,
    });
    if (!response.ok) throw Error((await response.json()).error);
    return response.arrayBuffer();
  });
  try {
    await setPresentation(next.track, 'audioTrack' in next ? next.audioTrack : undefined, next);
    if ('media' in next) next.media.addEventListener('ended', showControls);
  } catch (error) {
    if (published.get('presentation')?.track === next.track) await stopPresentation();
    next.close();
    throw error;
  }
}));

for (const [id, shift] of [['previous', -1], ['next', 1]] as const) {
  get(id).addEventListener('click', () => void attempt(async () => {
    if (!current || !('render' in current)) return;
    const target = page + shift;
    if (target < 1 || target > current.pageCount) return;
    await current.render(target);
    page = target;
    showControls();
  }));
}
get('play').addEventListener('click', () => void attempt(async () => {
  if (!current || !('media' in current)) return;
  if (current.media.paused) await current.play();
  else current.media.pause();
  showControls();
}));
get('stop-playback').addEventListener('click', () => {
  if (!current || !('media' in current)) return;
  current.media.pause();
  current.media.currentTime = 0;
  showControls();
});
get('stop-share').addEventListener('click', () => void attempt(stopPresentation));
function recordingTracks() {
  return [
    ...[...published.values()].flatMap(item => item.track?.kind === 'audio' ? [item.track] : []),
    ...[...remote.values()].flatMap(item => item.consumer?.track.kind === 'audio' ? [item.consumer.track] : []),
  ];
}

async function finishRecording() {
  const active = recording;
  if (!active) return;
  recording = undefined;
  if (token) void request('recording', { active: false }).catch(() => undefined);
  get('recording-status').hidden = true;
  const button = get('record');
  button.setAttribute('aria-pressed', 'false');
  button.textContent = 'Record';
  try {
    const file = await active.stop();
    if (!file.size) throw Error('The recording did not contain any media.');
    const link = document.createElement('a');
    const fileUrl = URL.createObjectURL(file);
    link.href = fileUrl;
    link.download = `chalkline-pilot-${new Date().toISOString().replaceAll(':', '-')}${file.type.includes('mp4') ? '.mp4' : '.webm'}`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(fileUrl), 30000);
    status.textContent = 'Recording saved to this device.';
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'Could not save the recording.';
  }
}

async function updateWaitingRoom(force = false) {
  if (!classId || checkingWaiting || (!force && Date.now() - lastWaitingCheck < 3500)) return;
  checkingWaiting = true;
  lastWaitingCheck = Date.now();
  try {
    const people = await api.participants(classId);
    const waiting = people.filter(person => person.status === 'waiting');
    const admitted = people.filter(person => person.status === 'admitted' && person.id !== classParticipantId);
    const admittedList = get('class-admitted');
    const admittedSignature = JSON.stringify(admitted.map(({ id, display_name, can_draw }) => [id, display_name, can_draw]));
    if (admittedList.dataset['signature'] !== admittedSignature) {
      admittedList.dataset['signature'] = admittedSignature;
      admittedList.replaceChildren(...admitted.map(person => {
        const row = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = person.can_draw ? 'Revoke drawing' : 'Allow drawing';
        button.onclick = () => void attempt(async () => {
          await api.moderate(classId, person.id, 'draw');
          await updateWaitingRoom(true);
        });
        row.append(document.createTextNode(person.display_name + ' '), button);
        return row;
      }));
    }
    get('waiting-empty').hidden = waiting.length !== 0;
    const list = get('class-waiting');
    const signature = JSON.stringify(waiting.map(({ id, display_name }) => [id, display_name]));
    if (list.dataset['signature'] === signature) return;
    list.dataset['signature'] = signature;
    list.replaceChildren(...waiting.map((person: Participant) => {
      const row = document.createElement('li');
      row.append(document.createTextNode(person.display_name + ' '));
      for (const [action, text] of [['admit', 'Admit'], ['deny', 'Deny']] as const) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = text;
        button.addEventListener('click', () => void attempt(async () => {
          await api.moderate(classId, person.id, action);
          await updateWaitingRoom(true);
        }));
        row.append(button);
      }
      return row;
    }));
  } catch {
    status.textContent = 'Could not refresh the waiting room.';
  } finally {
    checkingWaiting = false;
  }
}

function renderClassMessages() {
  const list = get('class-messages');
  list.replaceChildren(...[...chatMessages.values()].sort((a, b) => a.created_at.localeCompare(b.created_at)).slice(-150).map(message => {
    const item = document.createElement('li');
    const sender = document.createElement('strong');
    sender.textContent = message.display_name + ': ';
    item.append(sender, document.createTextNode(message.text));
    return item;
  }));
}

function connectClassControls(id: string, credential: string) {
  get('class-chat').hidden = false;
  get('hand').hidden = false;
  get('reactions').hidden = false;
  get('class-people').hidden = !roleHost;
  get('end-class').hidden = !roleHost;
  if (roleHost) void updateWaitingRoom(true);
  void api.chat(id).then(messages => {
    for (const message of messages) chatMessages.set(message.id, message);
    renderClassMessages();
  }).catch(() => undefined);
  classSocket = new RoomSocket(id, credential, {
    onStatus: state => { get<HTMLButtonElement>('hand').disabled = state !== 'open'; },
    onEvent: event => {
      classTools?.event(event);
      if (event.type === 'reaction') {
        const feedback = document.createElement('span');
        feedback.textContent = event.emoji + ' ' + event.display_name;
        const reactions = get('reaction-feedback');
        reactions.append(feedback);
        if (reactions.children.length > 8) reactions.firstElementChild?.remove();
        window.setTimeout(() => feedback.remove(), 3500);
      } else if (event.type === 'hello') {
        classParticipantId = event.participant_id;
      } else if (event.type === 'chat') {
        chatMessages.set(event.message.id, event.message);
        renderClassMessages();
      } else if (event.type === 'chat_deleted') {
        chatMessages.delete(event.message_id);
        renderClassMessages();
      } else if (event.type === 'presence' && roleHost) {
        void updateWaitingRoom(true);
      } else if (event.type === 'hands' || event.type === 'state') {
        const raised = event.hands.some(hand => hand.participant_id === classParticipantId);
        get('hand').setAttribute('aria-pressed', String(raised));
        get('hand').textContent = raised ? 'Lower hand' : 'Raise hand';
      } else if (event.type === 'media_turned_off' || event.type === 'mute_all') {
        const source = event.type === 'mute_all' ? 'microphone' : event.device;
        void stop(source);
        get(source === 'camera' ? 'camera' : 'mic').setAttribute('aria-pressed', 'false');
      } else if (event.type === 'ended' || (event.type === 'removed' && event.participant_id === classParticipantId)) {
        location.assign('/classes/' + encodeURIComponent(id));
      }
    },
  });
  classTools = installClassTools({
    classId: id, token: credential, host: roleHost, socket: classSocket,
    error: message => { status.textContent = message; },
  });
  classSocket.connect();
}

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-reaction]')) {
  button.addEventListener('click', () => {
    if (button.dataset['reaction']) classSocket?.reaction(button.dataset['reaction']);
  });
}

const pickers = ['share', 'layout', 'reactions'].map(id => get<HTMLDetailsElement>(id));
let pickerTimer: number;
const mouseOpened = new WeakSet<HTMLDetailsElement>();
function openPicker(picker: HTMLDetailsElement) {
  for (const other of pickers) other.open = other === picker;
}
for (const picker of pickers) {
  picker.addEventListener('pointerenter', event => {
    if (event.pointerType !== 'mouse') return;
    window.clearTimeout(pickerTimer);
    if (!picker.open) mouseOpened.add(picker);
    openPicker(picker);
  });
  picker.querySelector('summary')?.addEventListener('click', event => {
    if (picker.open && mouseOpened.delete(picker)) event.preventDefault();
  });
  picker.addEventListener('pointerleave', event => {
    if (event.pointerType !== 'mouse') return;
    pickerTimer = window.setTimeout(() => { picker.open = false; }, 250);
  });
  picker.addEventListener('toggle', () => {
    if (picker.open) openPicker(picker);
    else mouseOpened.delete(picker);
  });
}
get('room').querySelector('footer')?.addEventListener('pointerover', event => {
  if (event.pointerType !== 'mouse' || !(event.target instanceof Element)) return;
  const target = event.target.closest('button');
  if (target && !target.closest('details')) for (const picker of pickers) picker.open = false;
});
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-layout-choice]')) {
  button.addEventListener('click', () => {
    get('room').dataset['layout'] = button.dataset['layoutChoice'];
    for (const item of document.querySelectorAll('[data-layout-choice]')) {
      item.setAttribute('aria-pressed', String(item === button));
    }
    get<HTMLDetailsElement>('layout').open = false;
  });
}

get('hand').addEventListener('click', () => {
  if (get('hand').getAttribute('aria-pressed') === 'true') classSocket?.lowerHand();
  else classSocket?.raiseHand();
});
get<HTMLFormElement>('send-chat').addEventListener('submit', event => {
  event.preventDefault();
  const input = get<HTMLInputElement>('chat-message');
  if (!input.value.trim()) return;
  if (classSocket?.chat(input.value.trim())) input.value = '';
  else status.textContent = 'Chat is reconnecting.';
});
get('end-class').addEventListener('click', () => void attempt(async () => {
  if (!classId || !roleHost || !window.confirm('End the class for everyone?')) return;
  if (archiveActive) await request('archive/stop');
  await api.end(classId);
  location.assign('/classes/' + encodeURIComponent(classId));
}));

async function refreshArchives() {
  const list = get('archive-list');
  if (classId) {
    const row = document.createElement('li');
    const link = document.createElement('a');
    link.href = '/classes/' + encodeURIComponent(classId);
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'Open class recording history';
    row.append(link);
    list.replaceChildren(row);
    get('archive-empty').hidden = true;
    return;
  }
  try {
    const archives: { id: string; startedAt: string; bytes: number }[] = await request('archive/list');
    list.replaceChildren(...archives.map(item => {
      const row = document.createElement('li');
      const button = document.createElement('button');
      button.textContent = 'Download';
      button.addEventListener('click', () => void attempt(async () => {
        const ticket = await request('archive/download', { id: item.id });
        const link = document.createElement('a');
        link.href = url(ticket.url).href;
        link.click();
      }));
      row.append(document.createTextNode(new Date(item.startedAt).toLocaleString() + ' '), button);
      return row;
    }));
    get('archive-empty').hidden = archives.length > 0;
  } catch {
    status.textContent = 'Could not load server recordings.';
  }
}

function recordingVideo() {
  return get('presentation').querySelector('video') ?? get('cameras').querySelector('video');
}

window.startArchiveRecorder = async joined => {
  await openRoom(joined, true);
  const deadline = Date.now() + 12000;
  while (!recordingVideo()?.videoWidth && !recordingTracks().length) {
    if (Date.now() > deadline) throw Error('Recorder did not receive media');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  recording = await startPilotRecording(recordingVideo, recordingTracks(), () => {
    void window.archiveReachedLimit();
  }, async chunk => {
    const buffer = new Uint8Array(await chunk.arrayBuffer());
    const pieces: string[] = [];
    for (let offset = 0; offset < buffer.length; offset += 16384) {
      pieces.push(String.fromCharCode(...buffer.subarray(offset, offset + 16384)));
    }
    await window.saveArchiveChunk(btoa(pieces.join('')));
  });
};

window.stopArchiveRecorder = async () => {
  await recording?.stop();
  recording = undefined;
};

get('record').addEventListener('click', () => void attempt(async () => {
  if (!roleHost) return;
  if (roomArchives) {
    if (archiveActive) {
      status.textContent = 'Saving the server recording…';
      await request('archive/stop');
      status.textContent = 'Server recording saved.';
      await refreshArchives();
    } else {
      status.textContent = 'Starting the server recorder…';
      await request('archive/start');
      status.textContent = 'Recording on the server.';
    }
    await poll();
    return;
  }
  if (recording) {
    await finishRecording();
    return;
  }
  if (!recordingVideo()?.videoWidth) throw Error('Start your camera or a presentation before recording.');
  const active = await startPilotRecording(recordingVideo, recordingTracks(), () => void finishRecording());
  try {
    await request('recording', { active: true });
  } catch (error) {
    active.dispose();
    throw error;
  }
  recording = active;
  get('recording-status').hidden = false;
  get('record').setAttribute('aria-pressed', 'true');
  get('record').textContent = 'Stop and save recording';
  status.textContent = 'Recording to this browser. Keep this tab open until you save.';
}));

get('leave').addEventListener('click', () => {
  closingRoom = true;
  void finishRecording().then(() => request('leave')).catch(() => undefined).finally(() => {
    token = '';
    location.reload();
  });
});
document.addEventListener('click', () => {
  for (const audio of document.querySelectorAll<HTMLAudioElement>('audio:not([muted])')) {
    if (!audio.muted && audio.paused) void audio.play().catch(() => undefined);
  }
});
window.addEventListener('pagehide', () => {
  closingRoom = true;
  window.clearInterval(timer);
  window.clearInterval(statsTimer);
  recording?.dispose();
  classSocket?.close();
  classTools?.dispose();
  current?.close();
  published.forEach(item => item.track?.stop());
  send?.close();
  receive?.close();
  if (token) void fetch(url('leave'), { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: '{}', keepalive: true }).catch(() => undefined);
});
