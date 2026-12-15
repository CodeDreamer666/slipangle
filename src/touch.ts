// On-screen controls for phones and tablets: steer with the left thumb, gas and brake with the right.
// Each button acts like holding a key, so the car drives exactly as it does on the keyboard.
import type { Input } from './input';

/** True on a phone or tablet (a finger is the main pointer). */
export function isTouchDevice(): boolean {
  return matchMedia('(pointer: coarse)').matches || (navigator.maxTouchPoints > 0 && !matchMedia('(pointer: fine)').matches);
}

/** A button that holds a key while any finger is on it. */
function hold(el: HTMLElement, input: Input, code: string) {
  const fingers = new Set<number>();
  const down = (e: PointerEvent) => {
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch { /* finger already gone */ }
    fingers.add(e.pointerId); el.classList.add('on'); input.touch(code, true);
  };
  const up = (e: PointerEvent) => {
    if (!fingers.delete(e.pointerId)) return;
    if (fingers.size === 0) { el.classList.remove('on'); input.touch(code, false); }
  };
  el.addEventListener('pointerdown', down);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('lostpointercapture', up);
}

/** The steering pad: the left half steers left, the right half steers right, and the thumb can slide between them. */
function steerPad(el: HTMLElement, input: Input) {
  const fingers = new Map<number, number>();   // finger -> -1, 0 or 1
  const apply = () => {
    let l = false, r = false;
    for (const d of fingers.values()) { if (d < 0) l = true; if (d > 0) r = true; }
    input.touch('ArrowLeft', l); input.touch('ArrowRight', r);
    el.classList.toggle('left', l); el.classList.toggle('right', r);
  };
  const side = (e: PointerEvent) => {
    const b = el.getBoundingClientRect();
    const f = (e.clientX - b.left) / b.width;
    return f < 0.44 ? -1 : f > 0.56 ? 1 : 0;   // a small dead strip in the middle lets the thumb rest
  };
  el.addEventListener('pointerdown', e => {
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch { /* finger already gone */ }
    fingers.set(e.pointerId, side(e)); apply();
  });
  el.addEventListener('pointermove', e => { if (fingers.has(e.pointerId)) { fingers.set(e.pointerId, side(e)); apply(); } });
  const end = (e: PointerEvent) => { if (fingers.delete(e.pointerId)) apply(); };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('lostpointercapture', end);
}

/** A button that fires once per tap, like pressing a key. */
function tap(el: HTMLElement, input: Input, code: string) {
  el.addEventListener('pointerdown', e => { e.preventDefault(); input.onPress?.(code); });
}

/** iPhone or iPod: Safari there has no full-screen or rotation lock for web pages. */
export const isIPhone = /iphone|ipod/i.test(navigator.userAgent);
/** Opened from the home screen as an app: already full screen, with the manifest's landscape setting. */
const standalone = matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches || (navigator as any).standalone === true;

function lockLandscape() {
  const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
  try { o?.lock?.('landscape')?.catch(() => { /* not allowed here */ }); } catch { /* not supported */ }
}

/** Go full screen and lock to landscape where the browser allows it. Android browsers and iPad Safari allow full
 *  screen; Android also allows the landscape lock. Both need a tap, so this runs on the player's taps. */
export function goFullscreen() {
  if (standalone) { lockLandscape(); return; }
  const d = document as Document & { webkitFullscreenElement?: Element };
  if (d.fullscreenElement || d.webkitFullscreenElement) { lockLandscape(); return; }
  const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
  try {
    if (el.requestFullscreen) el.requestFullscreen({ navigationUI: 'hide' }).then(lockLandscape, () => { /* refused */ });
    else if (el.webkitRequestFullscreen) { el.webkitRequestFullscreen(); setTimeout(lockLandscape, 300); }
  } catch { /* not supported */ }
}

export function setupTouch(input: Input) {
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  if (isTouchDevice()) document.body.classList.add('touch');
  // a touch anywhere also switches the on-screen buttons on (e.g. a laptop with a touch screen)
  addEventListener('pointerdown', e => { if (e.pointerType === 'touch') document.body.classList.add('touch'); }, { capture: true });
  addEventListener('keydown', () => { if (!matchMedia('(pointer: coarse)').matches) document.body.classList.remove('touch'); });
  steerPad($('tSteer'), input);
  hold($('tGas'), input, 'ArrowUp');
  hold($('tBrake'), input, 'ArrowDown');
  hold($('tBoost'), input, 'KeyE');
  hold($('tBack'), input, 'KeyB');
  tap($('tCam'), input, 'KeyC');
  tap($('tReset'), input, 'KeyR');
  tap($('tPause'), input, 'Escape');
  // every tap on a phone or tablet asks for full screen and landscape again, so leaving full screen by accident
  // comes back on the next tap (browsers only allow this from a tap, never on their own)
  addEventListener('pointerup', e => { if (e.pointerType !== 'mouse' && document.body.classList.contains('touch')) goFullscreen(); }, { capture: true });
  if (isIPhone && !standalone) document.getElementById('iosTip')?.classList.remove('hidden');
  // no long-press menus or text selection on the buttons
  $('touch').addEventListener('contextmenu', e => e.preventDefault());
}
