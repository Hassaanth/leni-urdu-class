/* Leni Urdu Class service worker (generated at build time from src/sw-template.js).
 * - App shell and built assets: precached, cache-first.
 * - Voice clips (content/audio/*.mp3): kept forever in their own cache ('leni-audio-v1') the first
 *   time they are played or warmed. File names are content hashes, so a cached clip never goes
 *   stale. Safari asks for media in byte ranges, so ranges are answered (206) from the cached file.
 * - Lesson content (content/*.json): stale-while-revalidate. The cached copy answers at once and a
 *   fresh copy is fetched in the background for next time.
 * - Pages: network first with a 3-second limit, then the cached app shell.
 * - Updates: a new version waits until the learner taps "update" (the page posts SKIP_WAITING),
 *   so a lesson is never reloaded halfway. Otherwise it takes over on the next cold start.
 * Speech recognition, online voices and the AI tutor are network services and are not cached.
 */
const CACHE = 'bolo-urdu-__CACHE_VERSION__';
const AUDIO_CACHE = 'leni-audio-v1';
const PRECACHE = __PRECACHE_LIST__;
const NAV_TIMEOUT_MS = 3000;

// ---------- Small pure helpers (tested in tests/platform.test.ts) ----------

/**
 * Parse a single "bytes=" Range header against a body of `size` bytes.
 * Returns {start, end} (inclusive), 'unsatisfiable', or null when there is no usable header
 * (missing or malformed: then the whole file is sent, as HTTP allows).
 */
function parseRange(header, size) {
  if (!header) return null;
  const m = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*(?:,.*)?$/i.exec(header);
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') {
    // Suffix range: the last N bytes.
    const n = Number(m[2]);
    if (n === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  if (m[2] !== '' && Number(m[2]) < start) return null; // malformed: ignore the header
  if (start >= size) return 'unsatisfiable';
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  return { start, end };
}

/** Answer a request for an mp3 from its full body: 206 for a range, 416 if unsatisfiable, else 200. */
function audioRangeResponse(buffer, rangeHeader, contentType) {
  const size = buffer.byteLength;
  const type = contentType || 'audio/mpeg';
  const range = parseRange(rangeHeader, size);
  if (range === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      statusText: 'Range Not Satisfiable',
      headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' },
    });
  }
  if (!range) {
    return new Response(buffer, {
      status: 200,
      headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' },
    });
  }
  const body = buffer.slice(range.start, range.end + 1);
  return new Response(body, {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': type,
      'Content-Length': String(body.byteLength),
      'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      'Accept-Ranges': 'bytes',
    },
  });
}

/** Cache key for a URL: no query string, no fragment. */
function cacheKey(url) {
  const u = new URL(url);
  return u.origin + u.pathname;
}

function isAudioPath(pathname) {
  return pathname.includes('/content/audio/') && pathname.endsWith('.mp3');
}

function isContentJsonPath(pathname) {
  return pathname.includes('/content/') && pathname.endsWith('.json');
}

// ---------- Lifecycle ----------

self.addEventListener('install', (event) => {
  // No skipWaiting here: an update waits for the learner (see the 'message' listener).
  event.waitUntil(
    caches
      .open(CACHE)
      // 'reload' skips the browser's HTTP cache, so a new version never precaches an old file.
      .then((cache) => cache.addAll(PRECACHE.map((p) => new Request(new URL(p, self.location.href).href, { cache: 'reload' })))),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      // Only old app caches go; the voice-clip cache ('leni-audio-v1') is kept across versions.
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('bolo-urdu-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (data === 'SKIP_WAITING' || (data && data.type === 'SKIP_WAITING')) self.skipWaiting();
});

// ---------- Strategies ----------

// Concurrent misses for the same clip (Safari asks for bytes=0-1, then the rest) share one download.
const audioInflight = new Map();

/** The full clip as a Response, from the voice cache or (once) from the network. */
function loadAudio(key) {
  let p = audioInflight.get(key);
  if (!p) {
    p = (async () => {
      const cache = await caches.open(AUDIO_CACHE);
      const hit = await cache.match(key);
      if (hit) return hit;
      // A plain request for the whole file: never forward the page's Range header.
      const res = await fetch(key, { credentials: 'same-origin' });
      if (res.status === 200) {
        try {
          await cache.put(key, res.clone());
        } catch (e) {
          /* storage full: still answer from the network copy */
        }
      }
      return res;
    })();
    audioInflight.set(key, p);
    p.then(
      () => audioInflight.delete(key),
      () => audioInflight.delete(key),
    );
  }
  return p.then((res) => res.clone());
}

async function audioResponse(request) {
  const res = await loadAudio(cacheKey(request.url));
  if (res.status !== 200) return res; // e.g. 404: pass it on
  const range = request.headers.get('range');
  if (!range) return res;
  const buffer = await res.arrayBuffer();
  return audioRangeResponse(buffer, range, 'audio/mpeg');
}

/** Stale-while-revalidate. Returns the answer and a promise for the background refresh. */
function staleWhileRevalidate(request) {
  const key = cacheKey(request.url);
  const cacheP = caches.open(CACHE);
  const network = fetch(request).then(async (res) => {
    if (res.ok) {
      const copy = res.clone();
      try {
        await (await cacheP).put(key, copy);
      } catch (e) {
        /* ignore */
      }
    }
    return res;
  });
  const response = cacheP
    .then((cache) => cache.match(key))
    .then((hit) => hit || network);
  const refresh = network.then(
    () => undefined,
    () => undefined,
  );
  return { response, refresh };
}

/** Network first, but never wait more than NAV_TIMEOUT_MS when a cached app shell exists. */
function navigationResponse(request) {
  const shell = new URL('./', self.registration.scope).href;
  const cacheP = caches.open(CACHE);
  const network = fetch(request).then(async (res) => {
    if (res.ok) {
      const copy = res.clone();
      try {
        await (await cacheP).put(shell, copy);
      } catch (e) {
        /* ignore */
      }
    }
    return res;
  });
  let timer;
  const timedOut = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), NAV_TIMEOUT_MS);
  });
  const fromCache = () => cacheP.then((cache) => cache.match(shell, { ignoreSearch: true }));
  const response = Promise.race([network, timedOut])
    .then(
      (res) => res || fromCache().then((hit) => hit || network),
      () => fromCache().then((hit) => hit || network),
    )
    .finally(() => clearTimeout(timer));
  const refresh = network.then(
    () => undefined,
    () => undefined,
  );
  return { response, refresh };
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.type === 'basic') cache.put(request, res.clone());
  return res;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (isAudioPath(url.pathname)) {
    event.respondWith(audioResponse(request));
    return;
  }
  if (request.mode === 'navigate') {
    const { response, refresh } = navigationResponse(request);
    event.respondWith(response);
    event.waitUntil(refresh);
    return;
  }
  if (isContentJsonPath(url.pathname)) {
    const { response, refresh } = staleWhileRevalidate(request);
    event.respondWith(response);
    event.waitUntil(refresh);
    return;
  }
  event.respondWith(cacheFirst(request));
});
