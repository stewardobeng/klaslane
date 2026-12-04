import { createServer } from 'node:http';
import { createReadStream, readFileSync } from 'node:fs';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { archiveEnabled, archiveFile, listArchives, reconcileArchives, startArchiveJob } from './archive.mjs';
import { createWorker } from 'mediasoup';

const key = process.env.TRIAL_KEY ?? readFileSync(process.env.TRIAL_KEY_FILE, 'utf8').trim();
const address = process.env.TRIAL_ANNOUNCED_ADDRESS ?? '127.0.0.1';
const port = Number(process.env.TRIAL_HTTP_PORT ?? 17990);
const mediaPort = Number(process.env.TRIAL_ICE_PORT ?? 3478);
const converter = process.env.TRIAL_CONVERTER_URL;
if (key.length < 32) throw Error('TRIAL_KEY must be at least 32 characters');

const worker = await createWorker();
worker.on('died', () => process.exit(1));
const webRtcServer = await worker.createWebRtcServer({
  listenInfos: ['udp', 'tcp'].map(protocol => ({
    protocol, ip: address === '127.0.0.1' ? '127.0.0.1' : '0.0.0.0',
    announcedAddress: address, port: mediaPort,
  })),
});
const mediaCodecs = [
  { kind: 'audio', mimeType: 'audio/opus', clockRate: 48000, channels: 2 },
  { kind: 'video', mimeType: 'video/VP8', clockRate: 90000 },
];
const rooms = new Map();
const accessOrigin = process.env.CLASS_ACCESS_ORIGIN ?? 'http://127.0.0.1:8000';
const turnUrls = process.env.TRIAL_TURN_URLS?.split(',').filter(Boolean);
const turnSecret = process.env.TRIAL_TURN_SECRET_FILE
  ? readFileSync(process.env.TRIAL_TURN_SECRET_FILE, 'utf8').trim()
  : undefined;

function roomFor(id) {
  if (!rooms.has(id)) {
    if (rooms.size >= 12) throw error(503, 'All pilot rooms are in use');
    const room = { id, last: Date.now(), router: worker.createRouter({ mediaCodecs }) };
    rooms.set(id, room);
    void room.router.catch(() => rooms.delete(id));
  }
  const room = rooms.get(id);
  room.last = Date.now();
  return room;
}

function iceServers(peer) {
  if (!turnUrls?.length || !turnSecret) return [];
  const username = `${Math.floor(Date.now() / 1000) + 3600}:${peer.id}`;
  return [{ urls: turnUrls, username, credential: createHmac('sha1', turnSecret).update(username).digest('base64') }];
}

async function verifyClass(classId, credential) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(classId) || !credential || credential.length > 4096) {
    throw error(403, 'Open the pilot from your admitted classroom session');
  }
  const response = await fetch(`${accessOrigin}/api/v1/classes/${classId}/mediasoup/access`, {
    headers: { 'X-Participant-Token': credential }, signal: AbortSignal.timeout(5000),
  });
  if (response.status >= 500) throw error(503, 'Classroom authentication is temporarily unavailable');
  if (!response.ok) throw error(403, 'Your classroom session does not allow access');
  return response.json();
}

const peers = new Map();
const archiveTickets = new Map();
let activeArchive;
let converting = false;
const sourceKinds = { camera: 'video', microphone: 'audio', presentation: 'video', presentationAudio: 'audio' };
const files = {
  '/': ['index.html', 'text/html'],
  '/client.js': ['public/client.js', 'text/javascript'],
  '/pdf.worker.min.mjs': ['public/pdf.worker.min.mjs', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};
const error = (status, message) => Object.assign(new Error(message), { status });

function roomPeers(room) {
  return [...peers.values()].filter(peer => peer.room === room);
}

function canPresent(peer) {
  return peer.isHost || peer.granted;
}

function closePresentation(peer) {
  for (const [id, producer] of peer.producers) {
    if (!['presentation', 'presentationAudio'].includes(producer.appData.source)) continue;
    producer.close();
    peer.producers.delete(id);
  }
}

function closePeer(peer) {
  if (peer.room.recorder === peer.id) peer.room.recorder = undefined;
  peers.delete(peer.token);
  peer.transports.forEach(item => item.close());
}

const timer = setInterval(() => {
  for (const peer of peers.values()) {
    if (Date.now() - peer.last < 45_000) continue;
    closePeer(peer);
  }
  for (const [id, ticket] of archiveTickets) {
    if (Date.now() > ticket.expires) archiveTickets.delete(id);
  }
  for (const [id, room] of rooms) {
    const members = roomPeers(room).filter(peer => !peer.recorder);
    if (room.archive && !members.length && Date.now() - room.lastHuman > 20000) {
      void room.archive.stop().catch(error => console.error('Archive finalization failed:', error.message));
    }
    if (Date.now() - room.last < 60_000 || roomPeers(room).length || room.archive) continue;
    rooms.delete(id);
    void room.router.then(router => router.close()).catch(() => undefined);
  }
}, 5000);
timer.unref();
const archiveRetry = setInterval(() => void reconcileArchives().catch(error => console.warn(error.message)), 60000);
archiveRetry.unref();

const sameKey = candidate => {
  if (typeof candidate !== 'string') return false;
  const actual = Buffer.from(candidate);
  const expected = Buffer.from(key);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
};

async function readBody(request, limit) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > limit) throw error(413, 'Request is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function producerList(room) {
  return roomPeers(room).flatMap(peer => [...peer.producers.values()].map(track => ({
    id: track.id, peer: peer.id, name: peer.name, source: track.appData.source,
  })));
}

function owned(items, id) {
  const item = items.get(id);
  if (!item || item.closed) throw error(404, 'Media resource unavailable');
  return item;
}

const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; style-src 'self'; connect-src 'self' wss://gradroom.steprotech.com; img-src 'self' blob: data:");
  const path = new URL(request.url, 'http://localhost').pathname;
  const reply = (data, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  try {
    if (request.method === 'GET' && files[path]) {
      const [file, type] = files[path];
      response.writeHead(200, { 'Content-Type': type });
      createReadStream(new URL(file, import.meta.url)).pipe(response);
      return;
    }
    if (request.method === 'GET' && path.startsWith('/download/')) {
      const ticket = archiveTickets.get(path.split('/').at(-1));
      if (!ticket || ticket.roomId !== 'trial' || Date.now() > ticket.expires || !peers.has(ticket.peerToken)) {
        throw error(404, 'Recording link expired');
      }
      const file = await archiveFile(ticket.roomId, ticket.recordingId);
      response.writeHead(200, {
        'Content-Type': 'video/webm',
        'Content-Length': file.size,
        'Content-Disposition': `attachment; filename="${file.name}"`,
      });
      createReadStream(file.path).pipe(response);
      return;
    }
    if (request.method !== 'POST') throw error(404, 'Not found');
    const authorization = request.headers.authorization?.replace(/^Bearer /, '');
    if (path === '/join') {
      const { name, classId, recovering } = JSON.parse(await readBody(request, 1024));
      let actor;
      if (classId !== undefined) {
        if (typeof classId !== 'string') throw error(400, 'Invalid classroom');
        actor = await verifyClass(classId, authorization);
      } else {
        if (!sameKey(authorization)) throw error(403, 'Open the private trial invitation to join');
        if (typeof name !== 'string' || !name.trim()) throw error(400, 'Enter a display name');
        actor = { display_name: name.trim().slice(0, 60), is_host: true };
      }
      const room = roomFor(classId?.toLowerCase() ?? 'trial');
      const router = await room.router;
      const members = roomPeers(room).filter(peer => !peer.recorder);
      const previous = actor.participant_id && members.find(peer => peer.participantId === actor.participant_id);
      if (!previous && members.length >= (classId ? 25 : 8)) throw error(409, 'This media room is full');
      if (previous && typeof recovering === 'string' && recovering !== previous.token) {
        throw error(403, 'This participant is already connected in another tab');
      }
      if (previous) closePeer(previous);
      const token = randomBytes(32).toString('hex');
      const peer = {
        token, id: randomBytes(8).toString('hex'), name: actor.display_name, room,
        isHost: actor.is_host, participantId: actor.participant_id,
        credential: classId ? authorization : undefined, lastVerified: Date.now(),
        granted: previous?.granted ?? false, requested: false,
        last: Date.now(), transports: new Map(), producers: new Map(), consumers: new Map(),
      };
      peers.set(token, peer);
      room.lastHuman = Date.now();
      reply({ archiveEnabled, primary: Boolean(actor.primary), token, peerId: peer.id, name: peer.name, isHost: peer.isHost, canPresent: canPresent(peer),
        rtpCapabilities: router.rtpCapabilities, iceServers: iceServers(peer) });
      return;
    }
    const peer = peers.get(authorization);
    if (!peer) throw error(401, 'Rejoin the trial room');
    peer.last = Date.now();
    if (!peer.recorder) peer.room.lastHuman = peer.last;
    if (peer.credential && Date.now() - peer.lastVerified > 12_000) {
      peer.verifying ??= verifyClass(peer.room.id, peer.credential).then(actor => {
        peer.name = actor.display_name;
        peer.isHost = actor.is_host;
        peer.lastVerified = Date.now();
      }).catch(failure => {
        if (failure.status === 403) closePeer(peer);
        throw failure;
      }).finally(() => { peer.verifying = undefined; });
      await peer.verifying;
    }
    if (!peers.has(peer.token)) throw error(401, 'Rejoin the media room');
    const router = await peer.room.router;
    if (peer.recorder && !['/transport','/connect','/list','/consume','/resume','/restart-ice','/leave'].includes(path)) {
      throw error(403, 'Read-only recorder');
    }
    if (path.startsWith('/convert/')) {
      if (!canPresent(peer)) throw error(403, 'Ask the host for presentation access');
      const extension = path.split('/').at(-1);
      if (!converter) throw error(503, 'Deck conversion unavailable. Choose a PDF export.');
      if (!['ppt', 'pptx', 'odp'].includes(extension)) throw error(415, 'Choose a supported slide deck');
      if (converting) throw error(409, 'Another deck is being converted');
      converting = true;
      try {
        const body = await readBody(request, 25 * 1024 * 1024);
        const pdf = await fetch(converter + '/convert/' + extension, { method: 'POST', body, signal: AbortSignal.timeout(45000) });
        if (!pdf.ok) throw error(422, 'Could not convert the deck. You can share a PDF export.');
        response.writeHead(200, { 'Content-Type': 'application/pdf' }).end(Buffer.from(await pdf.arrayBuffer()));
        return;
      } finally {
        converting = false;
      }
    }
    const data = JSON.parse(await readBody(request, 65536));
    switch (path) {
      case '/transport': {
        if (peer.transports.size >= 2) throw error(409, 'Rejoin to create new media transports');
        const transport = await router.createWebRtcTransport({
          webRtcServer, enableUdp: true, enableTcp: true, preferUdp: true,
          initialAvailableOutgoingBitrate: 12_000_000,
        });
        peer.transports.set(transport.id, transport);
        transport.on('dtlsstatechange', state => {
          if (state === 'closed' && peers.has(peer.token)) closePeer(peer);
        });
        const { id, iceParameters, iceCandidates, dtlsParameters } = transport;
        reply({ id, iceParameters, iceCandidates, dtlsParameters });
        break;
      }
      case '/connect':
        await owned(peer.transports, data.id).connect({ dtlsParameters: data.dtlsParameters });
        reply({});
        break;
      case '/produce': {
        const { source, kind, rtpParameters } = data;
        if (!Object.hasOwn(sourceKinds, source) || sourceKinds[source] !== kind) throw error(400, 'Invalid media source');
        if ([...peer.producers.values()].some(item => item.appData.source === source)) throw error(409, 'This media source is already sharing');
        if (source.startsWith('presentation') && !canPresent(peer)) throw error(403, 'Ask the host for presentation access');
        if (source === 'presentation' && producerList(peer.room).some(item => item.source === source)) throw error(409, 'Someone else is already presenting');
        if (source === 'presentationAudio' && ![...peer.producers.values()].some(item => item.appData.source === 'presentation')) throw error(409, 'Start presenting first');
        const pending = peer.pending ??= new Set();
        if (pending.has(source) || source === 'presentation' && roomPeers(peer.room).some(item => item.pending?.has(source))) throw error(409, 'Media source is busy');
        pending.add(source);
        try {
          const producer = await owned(peer.transports, data.id).produce({ kind, rtpParameters, appData: { source } });
          peer.producers.set(producer.id, producer);
          reply({ id: producer.id });
        } finally {
          pending.delete(source);
        }
        break;
      }
      case '/list':
        reply({
          producers: producerList(peer.room), canPresent: canPresent(peer), requested: peer.requested,
          recording: Boolean(peer.room.recorder || peer.room.archive),
          participants: roomPeers(peer.room).filter(item => !item.recorder).map(({ id, name }) => ({ id, name })),
          relayTransports: [...peer.transports.values()].filter(transport => {
            const port = transport.iceSelectedTuple?.remotePort;
            return port >= 49160 && port <= 49219;
          }).length,
          requests: peer.isHost ? roomPeers(peer.room).filter(item => !item.isHost && (item.requested || item.granted))
            .map(({ id, name, granted }) => ({ id, name, granted })) : [],
        });
        break;
      case '/archive/start': {
        if (!peer.isHost) throw error(403, 'Host permission required');
        if (!archiveEnabled) throw error(503, 'Server recording is unavailable');
        if (activeArchive || peer.room.archive || peer.room.recorder) throw error(409, 'The recording worker is busy');
        if (!producerList(peer.room).length) throw error(409, 'Start a camera, microphone, or presentation first');
        const room = peer.room;
        const token = randomBytes(32).toString('hex');
        const recorder = {
          token, id: randomBytes(8).toString('hex'), name: 'Recording service', room,
          recorder: true, last: Date.now(), transports: new Map(), producers: new Map(), consumers: new Map(),
        };
        peers.set(token, recorder);
        const job = startArchiveJob({
          room: room.id,
          origin: `http://127.0.0.1:${port}/`,
          joined: { token, peerId: recorder.id, name: recorder.name, rtpCapabilities: router.rtpCapabilities, iceServers: iceServers(recorder) },
          release: () => closePeer(recorder),
          onEnd: () => { activeArchive = undefined; room.archive = undefined; },
        });
        room.archive = activeArchive = job;
        try { await job.ready; }
        catch { throw error(503, 'The recording service could not start'); }
        reply({ id: job.id }, 201);
        break;
      }
      case '/archive/stop': {
        if (!peer.isHost) throw error(403, 'Host permission required');
        if (!peer.room.archive) throw error(409, 'This room is not recording');
        reply(await peer.room.archive.stop());
        break;
      }
      case '/archive/list':
        if (!peer.isHost) throw error(403, 'Host permission required');
        if (peer.room.id !== 'trial') throw error(409, 'Open class history for saved recordings');
        reply(await listArchives(peer.room.id));
        break;
      case '/archive/download': {
        if (!peer.isHost) throw error(403, 'Host permission required');
        if (peer.room.id !== 'trial') throw error(409, 'Open class history for saved recordings');
        try { await archiveFile(peer.room.id, data.id); }
        catch { throw error(404, 'Recording unavailable'); }
        for (const [id, item] of archiveTickets) {
          if (item.peerToken === peer.token && item.recordingId === data.id) archiveTickets.delete(id);
        }
        const id = randomBytes(24).toString('hex');
        archiveTickets.set(id, { roomId: peer.room.id, peerToken: peer.token, recordingId: data.id, expires: Date.now() + 60000 });
        reply({ url: 'download/' + id });
        break;
      }
      case '/recording':
        if (!peer.isHost || typeof data.active !== 'boolean') throw error(403, 'Host permission required');
        if (data.active) {
          if (peer.room.archive || peer.room.recorder && peer.room.recorder !== peer.id) throw error(409, 'This room already has a recorder');
          peer.room.recorder = peer.id;
        } else if (peer.room.recorder === peer.id) {
          peer.room.recorder = undefined;
        }
        reply({});
        break;
      case '/restart-ice':
        reply({ iceParameters: await owned(peer.transports, data.id).restartIce() });
        break;
      case '/request-present':
        peer.requested = data.request !== false && !canPresent(peer);
        reply({});
        break;
      case '/presenter': {
        if (!peer.isHost || typeof data.allowed !== 'boolean') throw error(403, 'Host permission required');
        const target = roomPeers(peer.room).find(item => item.id === data.peerId && !item.isHost);
        if (!target) throw error(404, 'Participant unavailable');
        target.granted = data.allowed;
        target.requested = false;
        if (!data.allowed) closePresentation(target);
        reply({});
        break;
      }
      case '/consume': {
        if (peer.consumers.size > 32) throw error(409, 'Too many media subscriptions');
        const publication = producerList(peer.room).find(item => item.id === data.producerId);
        if (!publication) throw error(404, 'Published source unavailable');
        const consumer = await owned(peer.transports, data.id).consume({
          producerId: publication.id, rtpCapabilities: data.rtpCapabilities, paused: true,
          appData: { source: publication.source },
        });
        peer.consumers.set(consumer.id, consumer);
        consumer.on('producerclose', () => peer.consumers.delete(consumer.id));
        const { id, producerId, kind, rtpParameters } = consumer;
        reply({ id, producerId, kind, rtpParameters });
        break;
      }
      case '/resume': {
        const consumer = owned(peer.consumers, data.id);
        if (consumer.appData.source === 'presentation') await consumer.setPriority(10);
        if (consumer.type === 'simulcast') {
          await consumer.setPreferredLayers({
            spatialLayer: consumer.appData.source === 'presentation' ? 2 : 1,
            temporalLayer: 2,
          });
        }
        await consumer.resume();
        reply({});
        break;
      }
      case '/close-producer': {
        const producer = owned(peer.producers, data.id);
        const dependent = producer.appData.source === 'presentation'
          ? [...peer.producers.values()].filter(item => item.appData.source === 'presentationAudio')
          : [];
        for (const item of [producer, ...dependent]) {
          item.close();
          peer.producers.delete(item.id);
        }
        reply({});
        break;
      }
      case '/leave':
        closePeer(peer);
        reply({});
        break;
      default: throw error(404, 'Not found');
    }
  } catch (failure) {
    if (!response.headersSent) reply({ error: failure.status ? failure.message : 'Trial media operation failed' }, failure.status ?? 500);
    if (!failure.status) console.error(failure.message);
  }
});
server.listen(port, '127.0.0.1', () => console.log(`Chalkline mediasoup trial listening on ${port}`));

process.once('SIGTERM', async () => {
  clearInterval(timer);
  await activeArchive?.stop().catch(() => undefined);
  for (const peer of peers.values()) closePeer(peer);
  worker.close();
  server.closeAllConnections();
  server.close(() => process.exit(0));
});
