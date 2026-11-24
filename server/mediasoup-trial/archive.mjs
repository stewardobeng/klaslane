import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, stat, statfs, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const root = process.env.TRIAL_RECORDING_ROOT;
const executablePath = process.env.TRIAL_CHROMIUM_EXECUTABLE;
const classVideoDirectory = process.env.TRIAL_RECORDING_VIDEO_DIR;
const registrationEndpoint = process.env.TRIAL_ARCHIVE_REGISTRATION_URL;
const registrationSecret = process.env.TRIAL_ARCHIVE_SECRET_FILE
  ? (await readFile(process.env.TRIAL_ARCHIVE_SECRET_FILE, 'utf8')).trim()
  : undefined;
const megabyte = 1024 ** 2;
const minFree = 2 * 1024 ** 3;
const maxBytes = 2_000_000_000;

export const archiveEnabled = Boolean(root && executablePath);

function validRoom(room) {
  return room === 'trial' || /^[0-9a-f-]{36}$/.test(room);
}

function location(room, id) {
  if (!validRoom(room) || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid recording identifier');
  return join(root, room, id);
}

function videoPath(room, id, stem = location(room, id)) {
  return room !== 'trial' && classVideoDirectory
    ? join(classVideoDirectory, `mediasoup-${room}-${id}.webm`)
    : stem + '.webm';
}

export async function listArchives(room) {
  if (!archiveEnabled || !validRoom(room)) return [];
  const folder = join(root, room);
  const files = await readdir(folder).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const metadata = await Promise.all(files.filter(name => /^[0-9a-f-]{36}\.json$/.test(name)).map(async name => {
    const item = JSON.parse(await readFile(join(folder, name), 'utf8'));
    const info = await stat(videoPath(room, item.id)).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    return info ? item : null;
  }));
  return metadata.filter(Boolean).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export async function archiveFile(room, id) {
  const stem = location(room, id);
  const metadata = JSON.parse(await readFile(stem + '.json', 'utf8'));
  const path = videoPath(room, id, stem);
  const info = await stat(path);
  return { path, size: info.size, name: `chalkline-${metadata.startedAt.replaceAll(':', '-')}.webm` };
}

async function registerArchive(room, metadata) {
  if (room === 'trial' || !registrationEndpoint || !registrationSecret || !classVideoDirectory) return;
  const marker = location(room, metadata.id) + '.registered';
  if (await stat(marker).catch(() => null)) return;
  const response = await fetch(registrationEndpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${registrationSecret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: metadata.id,
      class_id: room,
      started_at: metadata.startedAt,
      ended_at: metadata.endedAt,
    }),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw Error(`Archive registration returned HTTP ${response.status}`);
  await writeFile(marker, '', { mode: 0o600 });
}

let reconciling = false;
export async function reconcileArchives() {
  if (!registrationEndpoint || !registrationSecret || !root || reconciling) return;
  reconciling = true;
  try {
    for (const room of await readdir(root).catch(() => [])) {
      if (!validRoom(room) || room === 'trial') continue;
      for (const item of await listArchives(room)) {
        await registerArchive(room, item).catch(error => console.warn(error.message));
      }
    }
  } finally {
    reconciling = false;
  }
}

export function startArchiveJob({ room, origin, joined, release, onEnd }) {
  if (!archiveEnabled) throw new Error('Server recording is unavailable');
  const id = randomUUID();
  const startedAt = new Date().toISOString();
  const stem = location(room, id);
  const destination = videoPath(room, id, stem);
  const spool = destination + ".partial";
  let browser, page, writer, deadline;
  let bytes = 0;
  let finishing;
  let closed = false;

  const ready = (async () => {
    await mkdir(join(root, room), { recursive: true, mode: 0o700 });
    if (classVideoDirectory && room !== 'trial') await mkdir(classVideoDirectory, { recursive: true });
    const capacity = await statfs(root);
    if (capacity.bavail * capacity.bsize < minFree) throw new Error('Recording storage is full');
    writer = await open(spool, 'wx', 0o600);
    browser = await chromium.launch({
      executablePath,
      env: { ...process.env, LD_LIBRARY_PATH: process.env.TRIAL_CHROMIUM_LIBRARIES ?? '' },
      args: ['--autoplay-policy=no-user-gesture-required', '--disable-dev-shm-usage'],
      timeout: 15000,
    });
    page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await page.exposeFunction('saveArchiveChunk', async value => {
      if (typeof value !== 'string' || value.length > 16 * megabyte) throw Error('Invalid recording chunk');
      const data = Buffer.from(value, 'base64');
      if (bytes + data.length > maxBytes) throw Error('Recording size limit reached');
      await writer.writeFile(data);
      bytes += data.length;
    });
    await page.exposeFunction('archiveReachedLimit', () => {
      setImmediate(() => { void stop().catch(() => undefined); });
    });
    await page.goto(origin, { timeout: 15000 });
    await page.waitForFunction(() => typeof window.startArchiveRecorder === 'function', { timeout: 15000 });
    await page.evaluate(value => window.startArchiveRecorder(value), joined);
    browser.on('disconnected', () => { if (!closed) void stop().catch(() => undefined); });
    deadline = setTimeout(() => { void stop().catch(() => undefined); }, 2 * 60 * 60 * 1000);
  })();

  function stop() {
    finishing ??= (async () => {
      let metadata;
      try {
        await ready;
        if (page && !page.isClosed()) {
          let timer;
          try {
            await Promise.race([
              page.evaluate(() => window.stopArchiveRecorder()),
              new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Recorder flush timed out')), 10000); }),
            ]);
          } finally { clearTimeout(timer); }
        }
        if (bytes < 2048) throw Error('Recording did not contain enough media to save');
        await writer.sync();
        await writer.close();
        writer = undefined;
        metadata = { id, startedAt, endedAt: new Date().toISOString(), bytes };
        await writeFile(stem + '.metadata', JSON.stringify(metadata), { mode: 0o600, flag: 'wx' });
        await rename(spool, destination);
        await rename(stem + '.metadata', stem + '.json');
        await registerArchive(room, metadata).catch(error => console.warn(error.message));
        return metadata;
      } finally {
        closed = true;
        clearTimeout(deadline);
        await browser?.close().catch(() => undefined);
        await writer?.close().catch(() => undefined);
        release();
        onEnd();
      }
    })();
    return finishing;
  }

  void ready.catch(error => {
    console.error('Mediasoup recorder failed to start:', error.message);
    void stop().catch(() => undefined);
  });
  return { id, ready, stop };
}
