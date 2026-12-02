// Keeps --vvh and --vvtop on <html> equal to the visible part of the page (the visual viewport).
// On iPhone the on-screen keyboard shrinks only the visual viewport, so a lesson screen sized
// with these variables keeps its Check button just above the keyboard.

interface ViewportLike {
  height: number;
  offsetTop: number;
  scale: number;
  addEventListener(type: string, cb: () => void): void;
  removeEventListener(type: string, cb: () => void): void;
}

interface WindowLike {
  visualViewport?: ViewportLike | null;
  document: { documentElement: { style: { setProperty(n: string, v: string): void; removeProperty(n: string): void } } };
  addEventListener(type: string, cb: () => void): void;
  removeEventListener(type: string, cb: () => void): void;
  setTimeout(cb: () => void, ms: number): unknown;
}

/** Starts tracking; returns a function that stops it. Does nothing without visualViewport. */
export function installViewportVars(win: WindowLike = window as unknown as WindowLike): () => void {
  const vv = win.visualViewport;
  if (!vv) return () => undefined;
  const style = win.document.documentElement.style;
  let last = '';
  const apply = () => {
    // While the learner pinch-zooms, fall back to the CSS defaults so zooming still works.
    if (vv.scale > 1.01) {
      if (last !== 'zoomed') {
        style.removeProperty('--vvh');
        style.removeProperty('--vvtop');
        last = 'zoomed';
      }
      return;
    }
    const h = `${vv.height}px`;
    const top = `${Math.max(0, vv.offsetTop)}px`;
    const key = `${h}|${top}`;
    if (key === last) return;
    last = key;
    style.setProperty('--vvh', h);
    style.setProperty('--vvtop', top);
  };
  // iOS sometimes reports the final size only after the keyboard has finished closing.
  const settle = () => {
    win.setTimeout(apply, 350);
  };
  apply();
  vv.addEventListener('resize', apply);
  vv.addEventListener('scroll', apply);
  win.addEventListener('focusout', settle);
  win.addEventListener('orientationchange', settle);
  return () => {
    vv.removeEventListener('resize', apply);
    vv.removeEventListener('scroll', apply);
    win.removeEventListener('focusout', settle);
    win.removeEventListener('orientationchange', settle);
  };
}
