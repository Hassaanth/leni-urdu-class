// App updates without reloading mid-lesson.
//
// A newly published version installs in the background and then WAITS. The app shows a small
// "New lessons are ready" banner on quiet screens (never inside a lesson, test or practice), and
// only a tap on it activates the new version and reloads once. If the learner never taps, the
// browser switches to the new version on the next cold start.
import { useSyncExternalStore } from 'react';

let waiting: ServiceWorker | null = null;
const listeners = new Set<() => void>();

function setWaiting(w: ServiceWorker | null) {
  if (waiting === w) return;
  waiting = w;
  listeners.forEach((l) => l());
}

export function updateReady(): boolean {
  return waiting !== null;
}

export function subscribeUpdate(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** True when a new version is installed and waiting for the learner's tap. */
export function useUpdateReady(): boolean {
  return useSyncExternalStore(subscribeUpdate, updateReady, () => false);
}

/**
 * Screens where reloading loses nothing: the tab hubs, progress, settings and guidebooks.
 * Lessons, practice sessions, tests, speaking screens, conversations, the tutor and onboarding
 * are never interrupted.
 */
export function isQuietRoute(path: string): boolean {
  const [a = 'learn', b] = path.split('?')[0].split('/').filter(Boolean);
  switch (a) {
    case 'learn':
    case 'words':
    case 'progress':
    case 'settings':
    case 'guide':
      return true;
    case 'practice':
    case 'speak':
    case 'talk':
      return !b; // the hub only
    default:
      return false;
  }
}

let applying = false;

/** Activate the waiting version (only ever called from the learner's tap) and reload once. */
export function applyUpdate(): void {
  const w = waiting;
  if (!w || applying || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  applying = true;
  let reloaded = false;
  const reload = () => {
    if (reloaded) return;
    reloaded = true;
    window.location.reload();
  };
  navigator.serviceWorker.addEventListener('controllerchange', reload);
  // If the switch is not reported (the waiting worker vanished), reload anyway: the learner asked.
  setTimeout(reload, 4000);
  w.postMessage('SKIP_WAITING');
}

function track(reg: ServiceWorkerRegistration) {
  // Only an update counts: on the very first install there is no controller yet.
  if (reg.waiting && navigator.serviceWorker.controller) setWaiting(reg.waiting);
  reg.addEventListener('updatefound', () => {
    const w = reg.installing;
    if (!w) return;
    w.addEventListener('statechange', () => {
      if (w.state === 'installed' && navigator.serviceWorker.controller) setWaiting(w);
      else if (w.state === 'redundant' && waiting === w) setWaiting(null);
    });
  });
}

/** Register the service worker (production only) and watch for updates. */
export function registerServiceWorker(): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || !import.meta.env.PROD) return;
  const start = () => {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        track(reg);
        // A hash-routed app never navigates, so look for a new version when the learner comes
        // back to the app or moves between screens (at most every 10 minutes).
        let lastCheck = Date.now();
        const check = () => {
          if (Date.now() - lastCheck < 10 * 60_000) return;
          lastCheck = Date.now();
          reg.update().catch(() => undefined);
        };
        document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
        window.addEventListener('hashchange', check);
        return reg.update();
      })
      .catch((e) => console.warn('Service worker registration failed', e));
  };
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
}

/** Ask the browser to keep this app's storage (progress and offline voice clips). Home-screen app only. */
export function requestPersistentStorage(standalone: boolean): void {
  if (!standalone || typeof navigator === 'undefined') return;
  const storage = navigator.storage;
  if (!storage?.persist) return;
  Promise.resolve(storage.persisted?.() ?? false)
    .then((already) => already || storage.persist())
    .catch(() => undefined);
}
