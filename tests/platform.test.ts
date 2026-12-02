import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { precacheAssets } from '../src/platform/precache';
import { silentWavBytes, silentWavDataUri } from '../src/platform/silence';
import { isQuietRoute } from '../src/platform/update';
import { installViewportVars } from '../src/platform/viewport';

// ---------- A tiny fake service-worker environment ----------

const ORIGIN = 'https://app.test';
const SCOPE = `${ORIGIN}/leni/`;

type Handler = (event: unknown) => void;

interface Stored {
  body: ArrayBuffer;
  status: number;
  headers: [string, string][];
}

function urlOf(req: unknown): string {
  return typeof req === 'string' ? new URL(req, SCOPE).href : (req as { url: string }).url;
}

class FakeCache {
  entries = new Map<string, Stored>();
  private key(req: unknown, opts?: { ignoreSearch?: boolean }) {
    const u = new URL(urlOf(req));
    if (opts?.ignoreSearch) u.search = '';
    return u.href;
  }
  async match(req: unknown, opts?: { ignoreSearch?: boolean }) {
    const k = this.key(req, opts);
    let hit = this.entries.get(k);
    if (!hit && opts?.ignoreSearch) {
      for (const [key, v] of this.entries) if (key.split('?')[0] === k) hit = v;
    }
    return hit ? new Response(hit.body.slice(0), { status: hit.status, headers: hit.headers }) : undefined;
  }
  async put(req: unknown, res: Response) {
    const body = await res.arrayBuffer();
    this.entries.set(this.key(req), { body, status: res.status, headers: [...res.headers.entries()] });
  }
  async addAll(reqs: unknown[]) {
    for (const r of reqs) this.entries.set(urlOf(r), { body: new ArrayBuffer(1), status: 200, headers: [] });
  }
}

class FakeCacheStorage {
  stores = new Map<string, FakeCache>();
  async open(name: string) {
    if (!this.stores.has(name)) this.stores.set(name, new FakeCache());
    return this.stores.get(name)!;
  }
  async keys() {
    return [...this.stores.keys()];
  }
  async delete(name: string) {
    return this.stores.delete(name);
  }
}

function loadWorker() {
  const handlers = new Map<string, Handler[]>();
  const caches = new FakeCacheStorage();
  const fetchMock = vi.fn<(req: unknown, init?: unknown) => Promise<Response>>();
  const self = {
    location: new URL(`${SCOPE}sw.js`),
    registration: { scope: SCOPE },
    skipWaiting: vi.fn(async () => undefined),
    clients: { claim: vi.fn(async () => undefined) },
    addEventListener(type: string, h: Handler) {
      handlers.set(type, [...(handlers.get(type) ?? []), h]);
    },
  };
  const source = readFileSync(join(__dirname, '..', 'src', 'sw-template.js'), 'utf8')
    .replace('__PRECACHE_LIST__', JSON.stringify(['./', './assets/app.js', './content/course.json']))
    .replace('__CACHE_VERSION__', 'test');
  const sandbox: Record<string, unknown> = {
    self,
    caches,
    fetch: (req: unknown, init?: unknown) => fetchMock(req, init),
    Response,
    Request,
    Headers,
    URL,
    Map,
    console,
    // Looked up at call time so vi.useFakeTimers() applies.
    setTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms),
    clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);

  const dispatch = (type: string, init: Record<string, unknown> = {}) => {
    const waits: Promise<unknown>[] = [];
    let response: Promise<Response> | undefined;
    const event = {
      ...init,
      waitUntil: (p: Promise<unknown>) => waits.push(p),
      respondWith: (p: Promise<Response>) => (response = p),
    };
    for (const h of handlers.get(type) ?? []) h(event);
    return { response, waits };
  };
  const get = (path: string, headers: Record<string, string> = {}, mode = 'no-cors') =>
    dispatch('fetch', { request: { url: ORIGIN + path, method: 'GET', mode, headers: new Headers(headers) } });

  return { self, caches, fetchMock, dispatch, get, sandbox };
}

const mp3 = new Uint8Array(1000).map((_, i) => i % 251);
const mp3Response = () => new Response(mp3.slice(0), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
const bytes = async (r: Response) => new Uint8Array(await r.arrayBuffer());

afterEach(() => {
  vi.useRealTimers();
});

describe('service worker: voice clips (mp3)', () => {
  const path = '/leni/content/audio/abc123.mp3';

  it('answers a range request with 206 from the full file, fetched once without a Range header', async () => {
    const sw = loadWorker();
    sw.fetchMock.mockImplementation(async () => mp3Response());

    const r = await sw.get(path, { Range: 'bytes=0-1' }).response!;
    expect(r.status).toBe(206);
    expect(r.headers.get('Content-Range')).toBe('bytes 0-1/1000');
    expect(r.headers.get('Content-Length')).toBe('2');
    expect(r.headers.get('Accept-Ranges')).toBe('bytes');
    expect(r.headers.get('Content-Type')).toBe('audio/mpeg');
    expect([...(await bytes(r))]).toEqual([0, 1]);

    expect(sw.fetchMock).toHaveBeenCalledTimes(1);
    const [req, init] = sw.fetchMock.mock.calls[0];
    expect(typeof req).toBe('string'); // a fresh request, not the page's ranged one
    expect(req).toBe(ORIGIN + path);
    expect(JSON.stringify(init ?? {})).not.toMatch(/range/i);
    expect((await sw.caches.open('leni-audio-v1')).entries.has(ORIGIN + path)).toBe(true);
  });

  it('serves later requests from the cache: open-ended, suffix, unsatisfiable and whole-file', async () => {
    const sw = loadWorker();
    sw.fetchMock.mockImplementation(async () => mp3Response());
    await sw.get(path, { Range: 'bytes=0-1' }).response!;
    sw.fetchMock.mockClear();

    const open = await sw.get(path, { Range: 'bytes=100-' }).response!;
    expect(open.status).toBe(206);
    expect(open.headers.get('Content-Range')).toBe('bytes 100-999/1000');
    expect(open.headers.get('Content-Length')).toBe('900');
    const ob = await bytes(open);
    expect(ob.length).toBe(900);
    expect(ob[0]).toBe(mp3[100]);

    const suffix = await sw.get(path, { Range: 'bytes=-50' }).response!;
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get('Content-Range')).toBe('bytes 950-999/1000');
    expect((await bytes(suffix)).length).toBe(50);

    const past = await sw.get(path, { Range: 'bytes=1000-' }).response!;
    expect(past.status).toBe(416);
    expect(past.headers.get('Content-Range')).toBe('bytes */1000');

    const clamped = await sw.get(path, { Range: 'bytes=990-5000' }).response!;
    expect(clamped.status).toBe(206);
    expect(clamped.headers.get('Content-Range')).toBe('bytes 990-999/1000');

    const whole = await sw.get(path).response!;
    expect(whole.status).toBe(200);
    expect((await bytes(whole)).length).toBe(1000);

    expect(sw.fetchMock).not.toHaveBeenCalled();
  });

  it('shares one download between concurrent first requests', async () => {
    const sw = loadWorker();
    sw.fetchMock.mockImplementation(async () => mp3Response());
    const [a, b] = await Promise.all([sw.get(path, { Range: 'bytes=0-1' }).response!, sw.get(path, { Range: 'bytes=0-' }).response!]);
    expect(a.status).toBe(206);
    expect(b.status).toBe(206);
    expect((await bytes(b)).length).toBe(1000);
    expect(sw.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not cache a failed download', async () => {
    const sw = loadWorker();
    sw.fetchMock.mockImplementation(async () => new Response('nope', { status: 404 }));
    const r = await sw.get(path, { Range: 'bytes=0-1' }).response!;
    expect(r.status).toBe(404);
    expect((await sw.caches.open('leni-audio-v1')).entries.size).toBe(0);
  });

  it('parseRange handles the edge cases', () => {
    const { sandbox } = loadWorker();
    const parse = sandbox.parseRange as (h: string | null, size: number) => unknown;
    expect(parse(null, 10)).toBeNull();
    expect(parse('bytes=0-1', 10)).toEqual({ start: 0, end: 1 });
    expect(parse('bytes=5-', 10)).toEqual({ start: 5, end: 9 });
    expect(parse('bytes=-3', 10)).toEqual({ start: 7, end: 9 });
    expect(parse('bytes=-30', 10)).toEqual({ start: 0, end: 9 });
    expect(parse('bytes=10-', 10)).toBe('unsatisfiable');
    expect(parse('bytes=-0', 10)).toBe('unsatisfiable');
    expect(parse('bytes=5-2', 10)).toBeNull(); // malformed: whole file
    expect(parse('items=0-1', 10)).toBeNull();
  });
});

describe('service worker: lesson content (stale-while-revalidate)', () => {
  it('answers from the cache at once and refreshes it in the background', async () => {
    const sw = loadWorker();
    const cache = await sw.caches.open('bolo-urdu-test');
    await cache.put(`${SCOPE}content/course.json`, new Response('{"v":1}'));

    let release!: (r: Response) => void;
    sw.fetchMock.mockImplementation(() => new Promise<Response>((r) => (release = r)));

    const { response, waits } = sw.get('/leni/content/course.json', {}, 'cors');
    const r = await response!; // resolves although the network has not answered
    expect(await r.text()).toBe('{"v":1}');
    expect(sw.fetchMock).toHaveBeenCalledTimes(1);
    expect(waits.length).toBeGreaterThan(0);

    release(new Response('{"v":2}', { status: 200 }));
    await Promise.all(waits);
    const fresh = await cache.match(`${SCOPE}content/course.json`);
    expect(await fresh!.text()).toBe('{"v":2}');
  });

  it('waits for the network when nothing is cached', async () => {
    const sw = loadWorker();
    sw.fetchMock.mockImplementation(async () => new Response('{"v":3}', { status: 200 }));
    const r = await sw.get('/leni/content/audio/index.json', {}, 'cors').response!;
    expect(await r.text()).toBe('{"v":3}');
    const cache = await sw.caches.open('bolo-urdu-test');
    expect(cache.entries.has(`${SCOPE}content/audio/index.json`)).toBe(true);
  });
});

describe('service worker: navigations', () => {
  it('falls back to the cached app shell when the network hangs past 3 seconds', async () => {
    vi.useFakeTimers();
    const sw = loadWorker();
    const cache = await sw.caches.open('bolo-urdu-test');
    await cache.put(SCOPE, new Response('<html>shell</html>'));
    sw.fetchMock.mockImplementation(() => new Promise<Response>(() => undefined)); // never answers

    const { response } = sw.get('/leni/', {}, 'navigate');
    let done = false;
    void response!.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(2500);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    const r = await response!;
    expect(await r.text()).toBe('<html>shell</html>');
  });

  it('uses the network answer when it comes in time', async () => {
    const sw = loadWorker();
    const cache = await sw.caches.open('bolo-urdu-test');
    await cache.put(SCOPE, new Response('old'));
    sw.fetchMock.mockImplementation(async () => new Response('new', { status: 200 }));
    const r = await sw.get('/leni/', {}, 'navigate').response!;
    expect(await r.text()).toBe('new');
  });

  it('falls back to the shell when offline', async () => {
    const sw = loadWorker();
    const cache = await sw.caches.open('bolo-urdu-test');
    await cache.put(SCOPE, new Response('shell'));
    sw.fetchMock.mockImplementation(async () => {
      throw new TypeError('offline');
    });
    const r = await sw.get('/leni/', {}, 'navigate').response!;
    expect(await r.text()).toBe('shell');
  });
});

describe('service worker: updates', () => {
  it('does not skip waiting on install; precaches without the HTTP cache', async () => {
    const sw = loadWorker();
    const { waits } = sw.dispatch('install');
    await Promise.all(waits);
    expect(sw.self.skipWaiting).not.toHaveBeenCalled();
    const cache = await sw.caches.open('bolo-urdu-test');
    expect(cache.entries.has(SCOPE)).toBe(true);
    expect(cache.entries.has(`${SCOPE}content/course.json`)).toBe(true);
  });

  it('skips waiting only when the page asks', () => {
    const sw = loadWorker();
    sw.dispatch('message', { data: 'hello' });
    expect(sw.self.skipWaiting).not.toHaveBeenCalled();
    sw.dispatch('message', { data: 'SKIP_WAITING' });
    expect(sw.self.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it('activate removes old app caches but keeps the voice-clip cache', async () => {
    const sw = loadWorker();
    await sw.caches.open('bolo-urdu-old');
    await sw.caches.open('bolo-urdu-test');
    await sw.caches.open('leni-audio-v1');
    const { waits } = sw.dispatch('activate');
    await Promise.all(waits);
    expect(await sw.caches.keys()).toEqual(['bolo-urdu-test', 'leni-audio-v1']);
    expect(sw.self.clients.claim).toHaveBeenCalled();
  });
});

// ---------- The audio service with a fake <audio> element ----------

class FakeAudio extends EventTarget {
  static instances: FakeAudio[] = [];
  static refuse = false; // next play() rejects with NotAllowedError (iPhone before a tap)
  preload = '';
  paused = true;
  ended = false;
  error: unknown = null;
  readyState = 0;
  currentTime = 0;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  preservesPitch = false;
  plays: string[] = [];
  private _src = '';
  constructor() {
    super();
    FakeAudio.instances.push(this);
  }
  get src() {
    return this._src;
  }
  set src(v: string) {
    this._src = new URL(v, 'https://app.test/leni/').href;
    this.readyState = 0;
    this.error = null;
    this.ended = false;
    this.paused = true;
    this.playbackRate = this.defaultPlaybackRate;
  }
  play() {
    this.plays.push(this._src);
    if (FakeAudio.refuse) return Promise.reject(Object.assign(new Error('not allowed'), { name: 'NotAllowedError' }));
    this.paused = false;
    this.readyState = 4;
    return Promise.resolve();
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    queueMicrotask(() => this.dispatchEvent(new Event('pause')));
  }
  finish() {
    this.paused = true;
    this.ended = true;
    this.dispatchEvent(new Event('pause'));
    this.dispatchEvent(new Event('ended'));
  }
}

describe('audio service (one shared element)', () => {
  const docListeners = new Map<string, Set<() => void>>();
  const flush = () => new Promise((r) => setTimeout(r, 0));

  async function load() {
    vi.stubGlobal('Audio', FakeAudio);
    vi.stubGlobal('document', {
      baseURI: 'https://app.test/leni/',
      addEventListener: (t: string, cb: () => void) => docListeners.set(t, (docListeners.get(t) ?? new Set()).add(cb)),
      removeEventListener: (t: string, cb: () => void) => docListeners.get(t)?.delete(cb),
    });
    return (await import('../src/services/audio')).audio;
  }

  afterEach(() => {
    FakeAudio.refuse = false;
  });

  it('plays every clip through a single element, at the right speed, keeping pitch', async () => {
    const audio = await load();
    const p = audio.play({ urdu: 'x', audio: 'a.mp3' }, { slow: true });
    await flush();
    expect(FakeAudio.instances).toHaveLength(1);
    const el = FakeAudio.instances[0];
    expect(el.src).toBe('https://app.test/leni/content/audio/a.mp3');
    expect(el.playbackRate).toBe(0.75);
    expect(el.preservesPitch).toBe(true);
    expect(audio.speaking).toBe(true);
    el.finish();
    expect(await p).toBe('played');
    expect(audio.speaking).toBe(false);
    expect(audio.unlocked).toBe(true);

    const q = audio.playUrl('blob:https://app.test/mine');
    await flush();
    expect(FakeAudio.instances).toHaveLength(1);
    expect(el.src).toBe('blob:https://app.test/mine');
    expect(el.playbackRate).toBe(1);
    el.finish();
    expect(await q).toBe('played');
  });

  it("a newer clip interrupts the older one, and the older clip's late events are ignored", async () => {
    const audio = await load();
    const el = FakeAudio.instances[0];
    const first = audio.play({ urdu: 'x', audio: 'a.mp3' });
    await flush();
    const second = audio.play({ urdu: 'y', audio: 'b.mp3' });
    expect(await first).toBe('interrupted');
    await flush();
    let settled = false;
    void second.then(() => (settled = true));
    el.dispatchEvent(new Event('ended')); // stale: b.mp3 has not ended
    el.dispatchEvent(new Event('error')); // stale: no error on b.mp3
    await flush();
    expect(settled).toBe(false);
    el.finish();
    expect(await second).toBe('played');
  });

  it("reports 'blocked' without falling back, then plays the clip on the next tap", async () => {
    const audio = await load();
    const el = FakeAudio.instances[0];
    FakeAudio.refuse = true;
    expect(await audio.play({ urdu: 'z', audio: 'c.mp3' })).toBe('blocked');
    expect(audio.speaking).toBe(false);
    expect(docListeners.get('pointerup')?.size).toBeGreaterThan(0); // armed for the next tap

    FakeAudio.refuse = false;
    const before = el.plays.length;
    [...(docListeners.get('pointerup') ?? [])].forEach((cb) => cb()); // the learner taps "Tap to hear"
    expect(el.plays.length).toBe(before + 1);
    expect(el.src).toBe('https://app.test/leni/content/audio/c.mp3');
    // ...and that tap's own click joins the replay instead of restarting it
    const joined = audio.play({ urdu: 'z', audio: 'c.mp3' });
    expect(el.plays.length).toBe(before + 1);
    await flush();
    el.finish();
    expect(await joined).toBe('played');
  });

  it('stop() pauses the shared element and forgets a blocked clip', async () => {
    const audio = await load();
    const el = FakeAudio.instances[0];
    const p = audio.play({ urdu: 'x', audio: 'a.mp3' });
    await flush();
    audio.stop();
    expect(await p).toBe('interrupted');
    expect(el.paused).toBe(true);

    FakeAudio.refuse = true;
    expect(await audio.play({ urdu: 'z', audio: 'c.mp3' })).toBe('blocked');
    audio.stop();
    FakeAudio.refuse = false;
    const before = el.plays.length;
    audio.unlock(); // nothing pending any more, already unlocked: nothing plays
    expect(el.plays.length).toBe(before);
  });
});

describe('platform helpers', () => {
  it('builds a valid silent WAV', () => {
    const b = silentWavBytes(400, 8000);
    const text = (o: number) => String.fromCharCode(...b.slice(o, o + 4));
    const view = new DataView(b.buffer);
    expect(b.length).toBe(44 + 800);
    expect(text(0)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(b.length - 8);
    expect(text(8)).toBe('WAVE');
    expect(text(12)).toBe('fmt ');
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(34, true)).toBe(16);
    expect(text(36)).toBe('data');
    expect(view.getUint32(40, true)).toBe(800);
    expect(b.slice(44).every((x) => x === 0)).toBe(true);
    expect(silentWavDataUri()).toMatch(/^data:audio\/wav;base64,UklGR/);
  });

  it('shows the update banner only on quiet screens', () => {
    for (const p of ['/learn', '/', '', '/practice', '/speak', '/talk', '/words', '/progress', '/settings', '/guide/u1']) expect(isQuietRoute(p), p).toBe(true);
    for (const p of ['/lesson/w1', '/practice/review', '/test/unit/wu1', '/test/placement', '/speak/repeat/l1', '/speak/game/daily', '/talk/c-first-meeting', '/talk/tutor', '/start'])
      expect(isQuietRoute(p), p).toBe(false);
  });

  it('precaches only the fonts the app needs', () => {
    const files = [
      'assets/index-abc.js',
      'assets/nunito-latin-wght-normal-BaTF6Vo7.woff2',
      'assets/nunito-latin-ext-wght-normal-DcJfvmGA.woff2',
      'assets/nunito-cyrillic-wght-normal-C3IBG1kp.woff2',
      'assets/nunito-cyrillic-ext-wght-normal-BWI5zH9R.woff2',
      'assets/nunito-vietnamese-wght-normal-B55YuedR.woff2',
      'assets/nunito-greek-wght-normal-Ab_d-fgh.woff2',
      'assets/noto-nastaliq-urdu-arabic-400-normal-Cc9vMttM.woff2',
      'assets/noto-nastaliq-urdu-arabic-400-normal-CL74E2ac.woff',
      'assets/only-woff-x1234567.woff',
    ];
    expect(precacheAssets(files)).toEqual([
      'assets/index-abc.js',
      'assets/nunito-latin-wght-normal-BaTF6Vo7.woff2',
      'assets/nunito-latin-ext-wght-normal-DcJfvmGA.woff2',
      'assets/noto-nastaliq-urdu-arabic-400-normal-Cc9vMttM.woff2',
      'assets/only-woff-x1234567.woff',
    ]);
  });

  it('keeps --vvh and --vvtop in step with the visual viewport', () => {
    const props = new Map<string, string>();
    const vvHandlers = new Map<string, () => void>();
    const vv = {
      height: 800,
      offsetTop: 0,
      scale: 1,
      addEventListener: (t: string, cb: () => void) => vvHandlers.set(t, cb),
      removeEventListener: (t: string) => vvHandlers.delete(t),
    };
    const win = {
      visualViewport: vv,
      document: { documentElement: { style: { setProperty: (n: string, v: string) => props.set(n, v), removeProperty: (n: string) => props.delete(n) } } },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      setTimeout: () => 0,
    };
    const stop = installViewportVars(win);
    expect(props.get('--vvh')).toBe('800px');
    expect(props.get('--vvtop')).toBe('0px');
    vv.height = 420; // keyboard opens
    vv.offsetTop = 120;
    vvHandlers.get('resize')!();
    expect(props.get('--vvh')).toBe('420px');
    expect(props.get('--vvtop')).toBe('120px');
    vv.scale = 2; // pinch zoom: fall back to the CSS defaults
    vvHandlers.get('scroll')!();
    expect(props.has('--vvh')).toBe(false);
    stop();
    expect(vvHandlers.size).toBe(0);
    expect(installViewportVars({ ...win, visualViewport: null })).toBeTypeOf('function');
  });
});
