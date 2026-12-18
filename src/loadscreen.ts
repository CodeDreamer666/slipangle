// The game's side of the loading screen. The screen itself is plain HTML, CSS and a small script in index.html, so it
// shows at once while this code is still downloading. Here the game tells it the real progress, which circuit is
// loading, and when to go. It also saves the circuit's outline, so the next load can draw it straight away.
import { circuitOutline } from './look';
import { CIRCUITS, Track } from './track';

/** What the loading screen shows about the circuit. d is the outline as an SVG path in a 100 x 100 box. */
export interface LoadInfo { name: string; sub: string; d?: string; sx?: number; sy?: number; kick?: string }

interface LoadScreen {
  set(p: number, txt?: string, snap?: boolean): void;
  draw(o: LoadInfo | null): void;
  show(o: LoadInfo | null, txt?: string): void;
  done(cb?: () => void): void;
  fail(msg: string): void;
}

// without the screen (an old page from the cache, a test page) every call does nothing
export const LD: LoadScreen = (window as any).__ld ?? {
  set() { /* none */ }, draw() { /* none */ }, show() { /* none */ }, done(cb?: () => void) { cb?.(); }, fail() { /* none */ },
};

const OUTLINES = 'slipangle.outlines';
const NEXT = 'slipangle.ldnext';

/** The circuit's name, length and outline. For a made-up circuit the outline comes from its built track, if given,
 *  or from an earlier visit. */
export function loadInfo(id: string, T?: Track): LoadInfo {
  const c = CIRCUITS.find(x => x.id === id) ?? CIRCUITS[0];
  const out: LoadInfo = { name: c.name, sub: `${(c.length / 1000).toFixed(2)} km` };
  const o = circuitOutline(c.id);
  if (o) return { ...out, d: o.d, sx: o.sx, sy: o.sy };
  if (T && T.id === c.id) {
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (let i = 0; i < T.n; i++) { x0 = Math.min(x0, T.px[i]); x1 = Math.max(x1, T.px[i]); z0 = Math.min(z0, -T.pz[i]); z1 = Math.max(z1, -T.pz[i]); }
    const s = 92 / Math.max(x1 - x0, z1 - z0), ox = (100 - (x1 - x0) * s) / 2, oy = (100 - (z1 - z0) * s) / 2;
    const X = (i: number) => +((T.px[i] - x0) * s + ox).toFixed(1), Y = (i: number) => +((-T.pz[i] - z0) * s + oy).toFixed(1);
    const step = Math.max(1, Math.round(T.n / 240));
    let d = '';
    for (let i = 0; i < T.n; i += step) d += `${i ? 'L' : 'M'}${X(i)} ${Y(i)}`;
    return { ...out, d: d + 'Z', sx: X(0), sy: Y(0) };
  }
  const saved = readSaved()[c.id];
  return saved?.d ? { ...out, d: saved.d, sx: saved.sx, sy: saved.sy } : out;
}

function readSaved(): Record<string, LoadInfo> {
  try { return JSON.parse(localStorage.getItem(OUTLINES) || '{}'); } catch { return {}; }
}
/** Keep this circuit's screen for next time (index.html reads it before the game has loaded). */
export function saveLoadInfo(id: string, info: LoadInfo) {
  if (!info.d) return;
  try {
    const all = readSaved();
    all[id] = { name: info.name, sub: info.sub, d: info.d, sx: info.sx, sy: info.sy };
    localStorage.setItem(OUTLINES, JSON.stringify(all));
  } catch { /* storage full or blocked */ }
}

/** The line above the circuit name for the next load only, like "Grand Prix, round 6 of 20". */
export function setNextKick(id: string, kick: string) {
  try { sessionStorage.setItem(NEXT, JSON.stringify({ id, kick })); } catch { /* storage blocked */ }
}
export function takeNextKick(id: string): string | undefined {
  try {
    const n = JSON.parse(sessionStorage.getItem(NEXT) || 'null');
    sessionStorage.removeItem(NEXT);
    return n && n.id === id ? n.kick : undefined;
  } catch { return undefined; }
}

/** Show the loading screen for another circuit just before the page reloads, so there is no blank moment. */
export function showForReload(id: string, txt: string, kick?: string) {
  const info = loadInfo(id);
  saveLoadInfo(id, info);
  if (kick) setNextKick(id, kick);
  LD.show({ ...info, kick }, txt);
}

/** Let the page paint before a long step that blocks it, so the bar and the step's name are on screen. */
export function paint(): Promise<void> {
  return new Promise(res => {
    let fired = false; const go = () => { if (!fired) { fired = true; res(); } };
    requestAnimationFrame(() => setTimeout(go, 0));
    setTimeout(go, 80); // a hidden tab gets no animation frames
  });
}
