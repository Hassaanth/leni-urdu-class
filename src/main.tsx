import '@fontsource-variable/nunito/wght.css';
import '@fontsource/noto-nastaliq-urdu/arabic-400.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { registerServiceWorker, requestPersistentStorage } from './platform/update';
import { installViewportVars } from './platform/viewport';
import { GESTURE_EVENTS, audio } from './services/audio';
import { isStandalone } from './services/speech';
import './styles.css';

// Keep lesson screens sized to the visible area (the iPhone keyboard covers the rest).
installViewportVars();

// iPhone only lets audio play after a tap. The first taps start a silent clip on the shared audio
// element (or a clip that was blocked); once a play has succeeded, stop listening.
// Registered once, in the capture phase, so it runs before the tapped button's own handler.
const onGesture = () => {
  audio.unlock();
  if (audio.unlocked) GESTURE_EVENTS.forEach((t) => document.removeEventListener(t, onGesture, true));
};
GESTURE_EVENTS.forEach((t) => document.addEventListener(t, onGesture, { capture: true, passive: true }));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Service worker: production builds only (dev uses Vite's live reload). A new version waits for
// the learner to tap the update banner (see platform/update.ts); it never reloads by itself.
registerServiceWorker();
requestPersistentStorage(isStandalone());
