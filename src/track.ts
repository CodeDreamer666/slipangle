// The circuits. The "Marrowdale Ring" is an original, fictional 4.5 km circuit built from a spline. The others follow
// the centre lines of real circuits (src/circuitData.ts, from MIT-licensed open data) and are named by country.
// All are built at real F1 scale: a 15 m wide road (FIA Grade 1 circuits are 12 to 15 m wide) on flat ground, with
// kerbs, gravel traps and barriers placed from the shape of each corner.
import {
  Scene, Mesh, Vector3, PBRMaterial, Texture, Color3, Color4, DynamicTexture, MeshBuilder, VertexData,
  StandardMaterial, Matrix, Quaternion, PhysicsAggregate, PhysicsShapeType, PhysicsBody, PhysicsMotionType,
  PhysicsShapeMesh, AbstractMesh,
} from '@babylonjs/core';
import { build } from './geom';
import { Quality } from './settings';
import { REAL_CIRCUITS } from './circuitData';
import { venueStyle, VenueStyle } from './venues';
import { trackDistance, beyondBarrier, buildWater, buildBuildings } from './scenery';

export const ROAD_HALF = 7.5;
export const KERB_W = 1.4;
/** Layout scale: the control points below were drawn for a 3.2 km lap; 1.4 makes it 4.5 km, a real F1 length. */
export const S = 1.4;
const C = (x: number, z: number) => [x * S, z * S] as [number, number];

export interface CircuitInfo { id: string; name: string; length: number }
/** Every circuit in the game, the made-up one first. */
export const CIRCUITS: CircuitInfo[] = [
  { id: 'marrowdale', name: 'Marrowdale Ring', length: 4510 },
  ...REAL_CIRCUITS.map(c => ({ id: c.id, name: c.name, length: c.length })),
];
export function circuitName(id: string) { return (CIRCUITS.find(c => c.id === id) || CIRCUITS[0]).name; }

const CTRL: [number, number][] = [
  [0, 0], [0, 250], [0, 500], [0, 680], [10, 760], [60, 800], [130, 790], [170, 740], [200, 660], [260, 610], [340, 600],
  [420, 640], [470, 720], [540, 760], [620, 740], [660, 680], [650, 600], [600, 520], [590, 430], [620, 340],
  [640, 250], [620, 150], [560, 90], [520, 40], [530, -40], [500, -110], [420, -150], [320, -170], [220, -200],
  [130, -230], [60, -200], [15, -130],
];

/** Width of the plain tarmac strip outside the white line, all round the lap. */
export const APRON = 1.0;
export type Surface = 'road' | 'kerb' | 'grass' | 'gravel' | 'runoff' | 'sand';

export interface Track {
  id: string; name: string;
  n: number;
  px: Float32Array; pz: Float32Array;   // centre line
  tx: Float32Array; tz: Float32Array;   // unit tangent
  dist: Float32Array; length: number;
  curv: Float32Array;                    // signed curvature (+ = left turn)
  kerbL: Uint8Array; kerbR: Uint8Array;  // kerb present on left / right
  gravelL: Float32Array; gravelR: Float32Array; // run-off width outside the kerb (painted tarmac, or gravel where trapL/R is set)
  /** What the run-off is made of: 0 painted tarmac, 1 a gravel trap, 2 grass (set per venue, see venues.ts). */
  trapL: Uint8Array; trapR: Uint8Array;
  /** The venue: ground, run-off, trees, buildings, water and hills around this circuit. */
  style: VenueStyle;
  barrierL: Float32Array; barrierR: Float32Array; // barrier lateral offset
  /** How far out to each side the ground belongs to this part of the track, before another part of the circuit is
   *  closer (capped at 120 m). Barriers, billboards and trees stay inside it. */
  freeL: Float32Array; freeR: Float32Array;
  /** The pit straight around the start line, as track distances (pitFrom is negative: before the line). */
  pitFrom: number; pitTo: number; pitSide: number;
  /** Where the crash test puts its wall: on the longest straight. */
  crashD: number;
  /** Middle and size of the venue. */
  cx: number; cz: number; radius: number;
  inPit(i: number): boolean;
  query(x: number, z: number, hint: number): { i: number; lat: number; surface: Surface; d: number };
  sample(d: number): { x: number; z: number; tx: number; tz: number; i: number };
  meshes: Mesh[];
  shadowCasters: Mesh[];
}

function catmull(P: [number, number][], per: number): [number, number][] {
  const out: [number, number][] = []; const N = P.length;
  for (let i = 0; i < N; i++) {
    const p0 = P[(i - 1 + N) % N], p1 = P[i], p2 = P[(i + 1) % N], p3 = P[(i + 2) % N];
    for (let s = 0; s < per; s++) {
      const t = s / per, t2 = t * t, t3 = t2 * t;
      const f = (k: number) => 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3);
      out.push([f(0), f(1)]);
    }
  }
  return out;
}

/** Resample to equal spacing. */
function resample(pts: [number, number][], step: number): [number, number][] {
  const out: [number, number][] = [];
  const N = pts.length; let acc = 0; out.push(pts[0]);
  let carry = 0;
  for (let i = 0; i < N; i++) {
    const a = pts[i], b = pts[(i + 1) % N];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let t = step - carry;
    while (t < L) { out.push([a[0] + (b[0] - a[0]) * t / L, a[1] + (b[1] - a[1]) * t / L]); t += step; }
    carry = L - (t - step); acc += L;
  }
  if (Math.hypot(out[out.length - 1][0] - out[0][0], out[out.length - 1][1] - out[0][1]) < step * 0.5) out.pop();
  return out;
}

/** Centre line of a real circuit: a centripetal Catmull-Rom spline through the surveyed points (they are 5 to 700 m
 *  apart, dense in the corners), so a long sweep drawn with few points turns evenly along each piece instead of
 *  kinking at the points. Then 2 m apart like the made-up circuit, with a light smoothing on top. */
function realLine(pts: number[]): [number, number][] {
  const P: [number, number][] = [];
  for (let k = 0; k < pts.length; k += 2) P.push([pts[k], pts[k + 1]]);
  const N = P.length, out: [number, number][] = [];
  for (let i = 0; i < N; i++) {
    const p0 = P[(i - 1 + N) % N], p1 = P[i], p2 = P[(i + 1) % N], p3 = P[(i + 2) % N];
    const tj = (a: [number, number], b: [number, number]) => Math.max(1e-3, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
    const t0 = 0, t1 = t0 + tj(p0, p1), t2 = t1 + tj(p1, p2), t3 = t2 + tj(p2, p3);
    const steps = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 0.5));
    for (let s = 0; s < steps; s++) {
      const t = t1 + (t2 - t1) * s / steps;
      const f = (k: number) => {
        const A1 = (t1 - t) / (t1 - t0) * p0[k] + (t - t0) / (t1 - t0) * p1[k];
        const A2 = (t2 - t) / (t2 - t1) * p1[k] + (t - t1) / (t2 - t1) * p2[k];
        const A3 = (t3 - t) / (t3 - t2) * p2[k] + (t - t2) / (t3 - t2) * p3[k];
        const B1 = (t2 - t) / (t2 - t0) * A1 + (t - t0) / (t2 - t0) * A2;
        const B2 = (t3 - t) / (t3 - t1) * A2 + (t - t1) / (t3 - t1) * A3;
        return (t2 - t) / (t2 - t1) * B1 + (t - t1) / (t2 - t1) * B2;
      };
      out.push([f(0), f(1)]);
    }
  }
  let L = resample(out, 1.0);
  const n = L.length;
  for (let pass = 0; pass < 2; pass++) {
    const sm: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      let x = 0, z = 0;
      for (let k = -3; k <= 3; k++) { const q = L[(i + k + n) % n]; x += q[0]; z += q[1]; }
      sm.push([x / 7, z / 7]);
    }
    L = sm;
  }
  return resample(L, 2.0);
}

const boxSmooth = (g: Float32Array, r: number) => {
  const n = g.length, t = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let k = -r; k <= r; k++) s += g[(i + k + n) % n]; t[i] = s / (2 * r + 1); }
  g.set(t);
};
const minFilter = (g: Float32Array, r: number) => {
  const n = g.length, t = new Float32Array(n);
  for (let i = 0; i < n; i++) { let m = Infinity; for (let k = -r; k <= r; k++) m = Math.min(m, g[(i + k + n) % n]); t[i] = m; }
  return t;
};

export function buildTrackData(id = 'marrowdale'): Track {
  const real = REAL_CIRCUITS.find(c => c.id === id);
  if (!real) id = 'marrowdale';
  const name = circuitName(id);
  const pts = real ? realLine(real.pts) : resample(catmull(CTRL.map(([x, z]) => C(x, z)), 40), 2.0);
  const n = pts.length;
  const px = new Float32Array(n), pz = new Float32Array(n), tx = new Float32Array(n), tz = new Float32Array(n);
  const dist = new Float32Array(n), curv = new Float32Array(n);
  for (let i = 0; i < n; i++) { px[i] = pts[i][0]; pz[i] = pts[i][1]; }
  let d = 0;
  for (let i = 0; i < n; i++) {
    const a = (i - 1 + n) % n, b = (i + 1) % n;
    let dx = px[b] - px[a], dz = pz[b] - pz[a]; const l = Math.hypot(dx, dz); tx[i] = dx / l; tz[i] = dz / l;
    dist[i] = d; d += Math.hypot(px[b] - px[i], pz[b] - pz[i]);
  }
  const length = d;
  for (let i = 0; i < n; i++) {
    const a = (i - 3 + n) % n, b = (i + 3) % n;
    const ang = Math.atan2(tz[b], tx[b]) - Math.atan2(tz[a], tx[a]);
    const w = Math.atan2(Math.sin(ang), Math.cos(ang));
    curv[i] = w / 12.0; // over 6 samples * 2 m
  }
  // smooth curvature
  boxSmooth(curv, 6);

  // ---- the pit straight around the start line: as far as the road stays within 1.5 m of a straight line
  const wrapI = (k: number) => ((k % n) + n) % n;
  const straightFrom = (dir: number, maxSteps: number) => {
    let best = 10;
    for (let k = 10; k < maxSteps; k += 5) {
      const e = wrapI(dir * k);
      const ex = px[e] - px[0], ez = pz[e] - pz[0], el = Math.hypot(ex, ez);
      let dev = 0;
      for (let j = 1; j < k; j += 2) { const q = wrapI(dir * j); dev = Math.max(dev, Math.abs(((px[q] - px[0]) * ez - (pz[q] - pz[0]) * ex) / el)); }
      if (dev > 1.5) break;
      best = k;
    }
    return best * 2;
  };
  const fwd = straightFrom(1, Math.floor(1000 / 2)), back = straightFrom(-1, Math.floor(400 / 2));
  // the made-up circuit keeps its hand-placed pit straight
  const pitFrom = real ? -Math.min(back - 10, 300) : -120, pitTo = real ? Math.max(60, fwd - 40) : 640 * S;
  const inPit = (i: number) => { const dd = dist[i] > length / 2 ? dist[i] - length : dist[i]; return dd > pitFrom && dd < pitTo; };

  // ---- free room either side: how far out the ground is nearer to this part of the track than to any other part
  const CELL = 40; const grid = new Map<number, number[]>();
  const key = (gx: number, gz: number) => gx * 100003 + gz;
  for (let i = 0; i < n; i += 2) {
    const k = key(Math.floor(px[i] / CELL), Math.floor(pz[i] / CELL));
    let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(i);
  }
  const nearestOther = (x: number, z: number, i0: number, minSep: number) => {
    const gx = Math.floor(x / CELL), gz = Math.floor(z / CELL); let bd = Infinity;
    for (let ax = -3; ax <= 3; ax++) for (let az = -3; az <= 3; az++) {
      const a = grid.get(key(gx + ax, gz + az)); if (!a) continue;
      for (const j of a) {
        let sep = Math.abs(dist[j] - dist[i0]); sep = Math.min(sep, length - sep);
        if (sep < minSep) continue;
        const dd = (x - px[j]) ** 2 + (z - pz[j]) ** 2; if (dd < bd) bd = dd;
      }
    }
    return Math.sqrt(bd);
  };
  const freeL = new Float32Array(n), freeR = new Float32Array(n);
  for (let i = 0; i < n; i++) for (const side of [1, -1]) {
    let f = 120;
    for (let lat = 4; lat <= 120; lat += 2) {
      const x = px[i] - tz[i] * lat * side, z = pz[i] + tx[i] * lat * side;
      if (nearestOther(x, z, i, Math.max(150, lat * 4)) <= lat) { f = lat; break; }
    }
    (side > 0 ? freeL : freeR)[i] = f;
  }
  const capL = minFilter(freeL, 12), capR = minFilter(freeR, 12);

  const kerbL = new Uint8Array(n), kerbR = new Uint8Array(n);
  const style = venueStyle(id);
  const gravelL = new Float32Array(n), gravelR = new Float32Array(n);
  const trapL = new Uint8Array(n), trapR = new Uint8Array(n);
  {
    // corners: runs of samples tighter than about 280 m radius. Run-off goes on the outside, from the turn-in to well
    // past the exit. What it is made of is set per venue: the fastest corners get the gravel traps first.
    const thr = 1 / (200 * S);
    const groups: { a: number; b: number; peak: number; side: number; w: number; kind: number }[] = [];
    let s0 = 0; while (s0 < n && Math.abs(curv[s0]) > thr) s0++;
    let st = -1;
    for (let s2 = s0; s2 <= s0 + n; s2++) {
      const on = s2 < s0 + n && Math.abs(curv[s2 % n]) > thr;
      if (on && st < 0) st = s2;
      if (!on && st >= 0) {
        let peak = 0, sum = 0; for (let k = st; k < s2; k++) { peak = Math.max(peak, Math.abs(curv[k % n])); sum += curv[k % n]; }
        groups.push({ a: st, b: s2, peak, side: sum > 0 ? -1 : 1, w: 30 * (style.runoffScale ?? 1), kind: style.runoff === 'grass' ? 2 : 0 });
        st = -1;
      }
    }
    const order = groups.slice().sort((x, y) => x.peak - y.peak); // gentlest (fastest) first
    const nTrap = Math.round(style.traps * order.length);
    order.forEach((g, r) => { if (r < nTrap) g.kind = 1; });
    if (style.street) {
      // street circuits: walls by the road, with an escape road only at the three tightest corners
      order.forEach((g, r) => { g.w = r >= order.length - 3 ? 16 : 0; g.kind = 0; });
    }
    for (const g of groups) {
      if (g.w <= 0) continue;
      const gw = g.side > 0 ? gravelL : gravelR, tk = g.side > 0 ? trapL : trapR;
      for (let k = g.a - 14; k <= g.b + 56; k++) {
        const j = ((k % n) + n) % n;
        gw[j] = Math.max(gw[j], g.w);
        if (g.kind === 1 || tk[j] === 0) tk[j] = g.kind; // gravel wins where two corners' run-off meet
      }
    }
  }
  // kerbs only at corners, as on real circuits: one on the inside at the apex, one on the outside from the apex to
  // just past the exit. Each corner is a run of samples tighter than about 240 m radius; its apex is the tightest point.
  {
    const thr = 1 / (170 * S);
    let st = -1;
    // start the scan on a straight so no corner is cut in two
    let s0 = 0; while (s0 < n && Math.abs(curv[s0]) > thr) s0++;
    for (let s2 = s0; s2 <= s0 + n; s2++) {
      const i = s2 % n; const on = s2 < s0 + n && Math.abs(curv[i]) > thr;
      if (on && st < 0) st = s2;
      if (!on && st >= 0) {
        let apex = st, sum = 0;
        for (let k = st; k < s2; k++) { if (Math.abs(curv[k % n]) > Math.abs(curv[apex % n])) apex = k; sum += curv[k % n]; }
        const inside = sum > 0 ? kerbL : kerbR, outside = sum > 0 ? kerbR : kerbL;
        const half = Math.max(8, Math.min(16, Math.round((s2 - st) / 3)));
        for (let k = apex - half; k <= apex + half; k++) inside[((k % n) + n) % n] = 1;
        for (let k = apex + 2; k <= s2 + 10; k++) outside[((k % n) + n) % n] = 1;
        st = -1;
      }
    }
  }
  // keep the pit straight and grid area clean
  for (let i = 0; i < n; i++) if (inPit(i)) { gravelL[i] = gravelR[i] = 0; if (Math.abs(dist[i] > length / 2 ? dist[i] - length : dist[i]) > 20) kerbL[i] = kerbR[i] = 0; }
  // never let a gravel trap reach the next part of the circuit
  const SIDE_MIN = ROAD_HALF + KERB_W + 1.5;
  for (let i = 0; i < n; i++) {
    gravelL[i] = Math.min(gravelL[i], Math.max(0, capL[i] - 3 - SIDE_MIN - 6));
    gravelR[i] = Math.min(gravelR[i], Math.max(0, capR[i] - 3 - SIDE_MIN - 6));
  }
  // smooth gravel widths so traps have soft ends
  boxSmooth(gravelL, 8); boxSmooth(gravelR, 8);
  // pit buildings go on the side of the straight with more room
  let roomL = 0, roomR = 0;
  for (let i = 0; i < n; i++) if (inPit(i)) { roomL += Math.min(freeL[i], 90); roomR += Math.min(freeR[i], 90); }
  const pitSide = real ? (roomR >= roomL ? -1 : 1) : -1;
  const barrierL = new Float32Array(n), barrierR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const c = curv[i];
    // inside of a corner: limit by radius so the barrier line never folds over
    const inner = c !== 0 ? 1 / Math.abs(c) - 4 : 999;
    const margin = style.margin ?? (style.street ? 1.6 : 15);
    let L = ROAD_HALF + KERB_W + margin + gravelL[i];
    let R = ROAD_HALF + KERB_W + margin + gravelR[i];
    if (c > 0) L = Math.min(L, inner); else if (c < 0) R = Math.min(R, inner);
    // on the pit straight: close on the stands' side, behind the pit lane on the pits' side
    if (inPit(i)) { L = ROAD_HALF + (pitSide > 0 ? 19.5 : 9); R = ROAD_HALF + (pitSide > 0 ? 9 : 19.5); }
    barrierL[i] = L; barrierR[i] = R;
  }
  boxSmooth(barrierL, 10); boxSmooth(barrierR, 10);
  // halfway to the next part of the circuit at most, but never onto the road
  for (let i = 0; i < n; i++) {
    barrierL[i] = Math.max(SIDE_MIN, Math.min(barrierL[i], capL[i] - 2));
    barrierR[i] = Math.max(SIDE_MIN, Math.min(barrierR[i], capR[i] - 2));
  }

  // ---- crash test spot: the longest straight, with room to run up and room after the wall
  let crashD = 430 * 1;
  if (real) {
    let bestLen = 0, bestStart = 0, runStart = -1;
    for (let s2 = 0; s2 < 2 * n; s2++) {
      const i = s2 % n; const straight = Math.abs(curv[i]) < 1 / 1500;
      if (straight && runStart < 0) runStart = s2;
      if ((!straight || s2 === 2 * n - 1) && runStart >= 0) {
        const len = (s2 - runStart) * 2; if (len > bestLen && len < length) { bestLen = len; bestStart = runStart; }
        runStart = -1;
      }
    }
    crashD = (bestStart * 2 + Math.max(150, Math.min(430, bestLen - 220))) % length;
  }

  // ---- venue size
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < n; i++) { x0 = Math.min(x0, px[i]); x1 = Math.max(x1, px[i]); z0 = Math.min(z0, pz[i]); z1 = Math.max(z1, pz[i]); }
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, radius = Math.hypot(x1 - x0, z1 - z0) / 2;

  const track: Track = {
    id, name, n, px, pz, tx, tz, dist, length, curv, kerbL, kerbR, gravelL, gravelR, trapL, trapR, barrierL, barrierR, freeL, freeR,
    pitFrom, pitTo, pitSide, crashD, cx, cz, radius, inPit, style, meshes: [], shadowCasters: [],
    query(x, z, hint) {
      let best = hint, bd = Infinity;
      const scan = (a: number, b: number) => {
        for (let k = a; k <= b; k++) {
          const i = ((k % n) + n) % n; const dx = x - px[i], dz = z - pz[i]; const dd = dx * dx + dz * dz;
          if (dd < bd) { bd = dd; best = i; }
        }
      };
      scan(hint - 25, hint + 25);
      if (bd > 60 * 60) { bd = Infinity; scan(0, n - 1); }
      const i = best;
      // lateral offset: + = left of travel direction
      const lat = -(x - px[i]) * tz[i] + (z - pz[i]) * tx[i];
      const a = Math.abs(lat);
      let surface: Surface = style.ground === 'sand' ? 'sand' : 'grass';
      if (a <= ROAD_HALF) surface = 'road';
      else if (a <= ROAD_HALF + KERB_W && (lat > 0 ? kerbL[i] : kerbR[i])) surface = 'kerb';
      else {
        const gw = lat > 0 ? gravelL[i] : gravelR[i], trap = lat > 0 ? trapL[i] : trapR[i];
        const past = a > ROAD_HALF + KERB_W + 0.6;
        if (gw > 2 && a <= ROAD_HALF + KERB_W + 0.6 + gw) surface = trap === 1 && past ? 'gravel' : trap === 2 && past ? surface : 'runoff';
        else if (a <= ROAD_HALF + APRON) surface = 'runoff';   // a strip of tarmac beside the white line all round
        else if (style.street) surface = 'runoff';             // street circuits: tarmac right up to the walls
      }
      // tarmac run-off along the pit straight
      if (surface === 'grass' && inPit(i) && a < ROAD_HALF + 6) surface = 'road';
      return { i, lat, surface, d: dist[i] };
    },
    sample(dd) {
      dd = ((dd % length) + length) % length;
      let lo = 0, hi = n - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (dist[m] <= dd) lo = m; else hi = m - 1; }
      const i = lo, j = (i + 1) % n; const seg = (j === 0 ? length : dist[j]) - dist[i]; const t = seg > 0 ? (dd - dist[i]) / seg : 0;
      return { x: px[i] + (px[j] - px[i]) * t, z: pz[i] + (pz[j] - pz[i]) * t, tx: tx[i], tz: tz[i], i };
    },
  };
  return track;
}

// ---------------------------------------------------------------- visuals

export interface TrackTextures {
  asphaltA: Texture; asphaltN: Texture; asphaltORM: Texture;
  grassA: Texture; grassN: Texture; gravelA: Texture; gravelN: Texture;
  concreteA: Texture; concreteN: Texture; crowd: Texture; sandA: Texture;
  /** Tree cards: two broadleaf, one pine, one palm. */
  trees: Texture[];
}

function ribbon(name: string, scene: Scene, T: Track, offs: { lat: number | ((i: number) => number); y: number | ((i: number) => number) }[],
  uvU: number[] | null, vScale: number, mask?: (i: number) => boolean, colors?: (i: number, k: number) => [number, number, number]): Mesh {
  const pos: number[] = [], uv: number[] = [], idx: number[] = [], col: number[] = [];
  const cols = offs.length; const n = T.n;
  let row = 0;
  const rowStart: number[] = [];
  for (let s = 0; s <= n; s++) {
    const i = s % n;
    for (let k = 0; k < cols; k++) {
      const o = offs[k];
      const lat = typeof o.lat === 'function' ? o.lat(i) : o.lat;
      const y = typeof o.y === 'function' ? o.y(i) : o.y;
      // left normal = (-tz, tx)
      pos.push(T.px[i] - T.tz[i] * lat, y, T.pz[i] + T.tx[i] * lat);
      uv.push(uvU ? uvU[k] : lat / 6, (s === n ? T.length : T.dist[i]) / vScale);
      if (colors) { const c = colors(i, k); col.push(c[0], c[1], c[2], 1); }
    }
    rowStart.push(row); row++;
  }
  for (let s = 0; s < n; s++) {
    if (mask && !mask(s) ) continue;
    for (let k = 0; k < cols - 1; k++) {
      const a = s * cols + k, b = a + 1, c = a + cols, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const m = build(name, scene, pos, idx, uv);
  if (colors) { m.setVerticesData('color', col, false, 4); }
  return m;
}

function kerbTexture(scene: Scene): DynamicTexture {
  const dt = new DynamicTexture('kerbTex', { width: 64, height: 256 }, scene, true);
  const g = dt.getContext() as CanvasRenderingContext2D;
  g.fillStyle = '#c8191e'; g.fillRect(0, 0, 64, 128);
  g.fillStyle = '#efefe9'; g.fillRect(0, 128, 64, 128);
  for (let i = 0; i < 400; i++) { g.fillStyle = `rgba(40,30,25,${Math.random() * 0.12})`; g.fillRect(Math.random() * 64, Math.random() * 256, 3, 3); }
  dt.update(true); dt.wrapU = Texture.CLAMP_ADDRESSMODE;
  return dt;
}

/** Run-off paint: dark tarmac with red and white bands across it every few metres, as at modern circuits. The bands
 *  make the run-off clearly not the track, and the car on it only loses a little speed (see SURF_MU/SURF_DRAG). */
function runoffTexture(scene: Scene, paint: VenueStyle['paint']): DynamicTexture {
  const dt = new DynamicTexture('runoffTex', { width: 256, height: 256 }, scene, true);
  const g = dt.getContext() as CanvasRenderingContext2D;
  // plain grey tarmac; a muted green strip (Silverstone, Spa); or grey with thin muted red and white bands
  g.fillStyle = paint === 'green' ? '#46684a' : '#3d3f42'; g.fillRect(0, 0, 256, 256);
  if (paint === 'stripes') {
    // u = across (256 px = 24 m), v = along (256 px = 24 m): angled bands about 1 m wide, red then white
    g.save(); g.translate(128, 128); g.rotate(-0.5); g.translate(-256, -256);
    for (let y = -64; y < 768; y += 64) { g.fillStyle = '#7e3033'; g.fillRect(0, y, 512, 11); g.fillStyle = '#b4b4ae'; g.fillRect(0, y + 11, 512, 5); }
    g.restore();
  }
  for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(20,20,22,${Math.random() * 0.16})`; g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2); }
  dt.update(true);
  return dt;
}

/** Street circuit walls: concrete with a painted band along the top, in long sections (u = height, v = along). */
function streetWallTexture(scene: Scene): DynamicTexture {
  const dt = new DynamicTexture('streetWallTex', { width: 64, height: 256 }, scene, true);
  const g = dt.getContext() as CanvasRenderingContext2D;
  g.fillStyle = '#b9b9b3'; g.fillRect(0, 0, 64, 256);
  g.fillStyle = '#1d3c78'; g.fillRect(40, 0, 18, 256);   // painted band near the top of the face
  g.fillStyle = '#8d8d88'; g.fillRect(0, 0, 64, 3);       // joint between wall blocks
  for (let i = 0; i < 300; i++) { g.fillStyle = `rgba(40,40,40,${Math.random() * 0.1})`; g.fillRect(Math.random() * 64, Math.random() * 256, 2, 2); }
  dt.update(true); dt.wrapU = Texture.CLAMP_ADDRESSMODE;
  return dt;
}

/** Tyre walls stand in front of the barrier where the gravel trap is at least 10 m deep. */
const TYRE_DEPTH = 1.25;
function tyreMask(T: Track, side: number) {
  const gw = side > 0 ? T.gravelL : T.gravelR;
  return (i: number) => gw[i] >= 10 && gw[(i + 1) % T.n] >= 10;
}

/** Invisible walls the cars hit: the barriers all round, and the front face of the tyre walls. Without the tyre one
 *  a car drove 1.2 m into the tyres before it met the barrier behind them, and everything of the car below the tyre
 *  tops vanished under them. */
export function addWallColliders(scene: Scene, T: Track) {
  for (const side of [1, -1]) {
    const B = side > 0 ? T.barrierL : T.barrierR;
    const wall = (name: string, lat: (i: number) => number, mat: { friction: number; restitution: number }, mask?: (i: number) => boolean) => {
      const lo = { lat, y: -0.5 }, hi = { lat, y: 1.6 };
      const col = ribbon(name, scene, T, side > 0 ? [lo, hi] : [hi, lo], [0, 1], 10, mask);
      col.isVisible = false; col.isPickable = false;
      const body = new PhysicsBody(col, PhysicsMotionType.STATIC, false, scene);
      const shape = new PhysicsShapeMesh(col, scene);
      shape.material = mat;
      shape.filterMembershipMask = 4; body.shape = shape;
    };
    // the car crashes into the barrier and stays there, or slides along it: it barely bounces back off
    wall('barrierCol', i => side * (B[i] + 0.05), { friction: 0.25, restitution: 0.04 });
    // tyres soak up more of a hit than the steel rail
    wall('tyreCol', i => side * (B[i] - TYRE_DEPTH), { friction: 0.5, restitution: 0.02 }, tyreMask(T, side));
  }
}

/** Where the scenery goes. The made-up circuit keeps its hand-tuned numbers; real circuits scale with their size. */
function venue(T: Track) {
  if (T.id === 'marrowdale') return {
    cx: 320 * S, cz: 280 * S, G: 2600 * S, clump: [-900 * S, 1500 * S, -800 * S, 1500 * S], near: 700 * S,
    belt: [980 * S, 1360 * S], hills: [1500 * S, 1750 * S, 2050 * S],
  };
  const R = T.radius;
  // a far city skyline needs more ground under it, with the hills further out
  const far = T.style.skyline ? 700 : 0;
  return {
    cx: T.cx, cz: T.cz, G: 2 * (R + 1100 + far), clump: [T.cx - R - 350, T.cx + R + 350, T.cz - R - 350, T.cz + R + 350], near: R * 0.8,
    belt: [R + 480, R + 860], hills: [R + 1100 + far, R + 1350 + far, R + 1650 + far],
  };
}

/** Puts a mesh beside the track at distance d, lat metres to the left (negative: right), turned with the road. */
function placeBeside(m: Mesh, T: Track, d: number, lat: number, y = 0, turn = 0) {
  const p = T.sample(d);
  m.position.set(p.x - p.tz * lat, y, p.z + p.tx * lat);
  m.rotation.y = Math.atan2(p.tx, p.tz) + turn;
}

export function buildTrackVisuals(scene: Scene, T: Track, tex: TrackTextures, q: Quality): void {
  const V = venue(T);
  const meshes: Mesh[] = [];
  const casters: Mesh[] = [];
  // --------------- road ---------------
  const road = new PBRMaterial('asphalt', scene);
  road.albedoTexture = tex.asphaltA; road.bumpTexture = tex.asphaltN; road.metallicTexture = tex.asphaltORM;
  road.useRoughnessFromMetallicTextureGreen = true; road.useMetallnessFromMetallicTextureBlue = true; road.useAmbientOcclusionFromMetallicTextureRed = true;
  road.metallic = 1; road.roughness = 1;
  // ground seen at a low angle mirrors the pale sky; full strength washed the far track out to a grey haze
  road.metallicF0Factor = 0.55;
  road.bumpTexture.level = 0.8;
  const lanes = [-ROAD_HALF, -6, -4.5, -2.5, -1, 0, 1, 2.5, 4.5, 6, ROAD_HALF];
  const roadMesh = ribbon("road", scene, T, lanes.map(l => ({ lat: l, y: 0.0 })), lanes.map(l => l / 3.5), 3.5, undefined, (i, k) => {
    // rubbered racing line: darker band shifted toward the inside of corners
    const lat = lanes[k];
    const line = Math.max(-4.6, Math.min(4.6, T.curv[i] * 1260));
    const r = Math.exp(-((lat - line) ** 2) / 5);
    const edge = Math.abs(lat) > ROAD_HALF - 1.5 ? 1.06 : 1;
    const v = (1 - 0.22 * r) * edge;
    return [v, v, v];
  });
  roadMesh.useVertexColors = true;
  roadMesh.material = road; roadMesh.receiveShadows = true; meshes.push(roadMesh);

  // tarmac run-off beside main straight
  const runoffMask = (s: number) => T.inPit(s) && T.inPit((s + 1) % T.n) && Math.abs(T.dist[s] > T.length / 2 ? T.dist[s] - T.length : T.dist[s]) > 20;
  for (const side of [1, -1]) {
    const m = ribbon('runoff', scene, T, [{ lat: side * (ROAD_HALF), y: -0.005 }, { lat: side * (ROAD_HALF + 6), y: -0.005 }], null, 6, runoffMask);
    if (side < 0) m.flipFaces();
    m.material = road; m.receiveShadows = true; meshes.push(m);
  }

  // a plain tarmac strip beside the road all round (under the kerbs and the painted run-off)
  for (const side of [1, -1]) {
    const m = ribbon('apron', scene, T, [{ lat: side * (ROAD_HALF - 0.05), y: -0.006 }, { lat: side * (ROAD_HALF + APRON), y: -0.006 }], null, 6);
    if (side < 0) m.flipFaces();
    m.material = road; m.receiveShadows = true; meshes.push(m);
  }

  // street circuits: tarmac from the road edge right up to the walls
  if (T.style.street) for (const side of [1, -1]) {
    const B = side > 0 ? T.barrierL : T.barrierR;
    const offs = [{ lat: side * (ROAD_HALF + APRON - 0.05), y: -0.007 }, { lat: (i: number) => side * (B[i] + 0.3), y: -0.007 }];
    const m = ribbon('streetVerge', scene, T, side > 0 ? offs : offs.reverse(), null, 6);
    const uv = m.getVerticesData('uv')!; const p = m.getVerticesData('position')!;
    for (let k = 0; k < uv.length / 2; k++) { uv[2 * k] = p[3 * k] / 6; uv[2 * k + 1] = p[3 * k + 2] / 6; }
    m.setVerticesData('uv', uv);
    m.material = road; m.receiveShadows = true; meshes.push(m);
  }

  // --------------- painted lines ---------------
  const paint = new PBRMaterial('linePaint', scene);
  paint.albedoColor = new Color3(0.85, 0.85, 0.82); paint.metallic = 0; paint.roughness = 0.55; paint.metallicF0Factor = 0.6;
  for (const side of [1, -1]) {
    const a = side * (ROAD_HALF - 0.12), b = side * (ROAD_HALF - 0.38);
    const m = ribbon('line', scene, T, [{ lat: side > 0 ? b : a, y: 0.006 }, { lat: side > 0 ? a : b, y: 0.006 }], [0, 1], 4);
    m.material = paint; m.receiveShadows = true; meshes.push(m);
  }
  // start / finish line and grid slots
  const sf = MeshBuilder.CreateGround('sfLine', { width: ROAD_HALF * 2, height: 1.2 }, scene);
  const sfMat = new PBRMaterial('sfMat', scene);
  const sfTex = new DynamicTexture('sfTex', { width: 512, height: 64 }, scene, true);
  { const g = sfTex.getContext() as CanvasRenderingContext2D; for (let x = 0; x < 32; x++) for (let y = 0; y < 4; y++) { g.fillStyle = (x + y) % 2 ? '#111' : '#eee'; g.fillRect(x * 16, y * 16, 16, 16); } sfTex.update(true); }
  sfMat.albedoTexture = sfTex; sfMat.metallic = 0; sfMat.roughness = 0.6;
  sf.material = sfMat; sf.position.set(T.px[0], 0.008, T.pz[0]); sf.rotation.y = Math.atan2(T.tx[0], T.tz[0]); sf.receiveShadows = true; meshes.push(sf);
  for (let k = 1; k <= 6; k++) {
    const p = T.sample(T.length - 8 - k * 8);
    const lat = k % 2 ? 2.5 : -2.5;
    const slot = MeshBuilder.CreateGround('gridSlot', { width: 2.2, height: 0.18 }, scene);
    slot.material = paint; slot.position.set(p.x - p.tz * lat, 0.007, p.z + p.tx * lat); slot.rotation.y = Math.atan2(p.tx, p.tz); slot.receiveShadows = true;
    meshes.push(slot);
  }

  // --------------- kerbs ---------------
  const kerbMat = new PBRMaterial('kerb', scene);
  kerbMat.albedoTexture = kerbTexture(scene); kerbMat.metallic = 0; kerbMat.roughness = 0.5; kerbMat.metallicF0Factor = 0.6;
  kerbMat.bumpTexture = tex.concreteN;
  for (const side of [1, -1]) {
    const flags = side > 0 ? T.kerbL : T.kerbR;
    const L = [ROAD_HALF, ROAD_HALF + 0.35, ROAD_HALF + 0.9, ROAD_HALF + KERB_W];
    const Y = [0.0, 0.035, 0.05, 0.02];
    const offs = (side > 0 ? [0, 1, 2, 3] : [3, 2, 1, 0]).map(k => ({ lat: side * L[k], y: Y[k] }));
    const m = ribbon('kerb', scene, T, offs, (side > 0 ? [0, 0.3, 0.7, 1] : [1, 0.7, 0.3, 0]), 2.0, (s) => flags[s] === 1 && flags[(s + 1) % T.n] === 1);
    m.material = kerbMat; m.receiveShadows = true; meshes.push(m);
  }

  // --------------- gravel traps ---------------
  const gravel = new PBRMaterial('gravel', scene);
  gravel.albedoTexture = tex.gravelA; gravel.bumpTexture = tex.gravelN; gravel.metallic = 0; gravel.roughness = 0.95; gravel.metallicF0Factor = 0.4;
  if (T.style.sandTraps) gravel.albedoColor = new Color3(1.45, 1.22, 0.86); // pale sand traps (dunes, desert)
  for (const side of [1, -1]) {
    const gw = side > 0 ? T.gravelL : T.gravelR;
    const start = (i: number) => side * (ROAD_HALF + KERB_W + 0.6);
    const end = (i: number) => side * (ROAD_HALF + KERB_W + 0.6 + Math.max(0, gw[i]));
    const offs = side > 0 ? [{ lat: start, y: 0.012 }, { lat: end, y: 0.012 }] : [{ lat: end, y: 0.012 }, { lat: start, y: 0.012 }];
    const tr = side > 0 ? T.trapL : T.trapR;
    const m = ribbon('gravel', scene, T, offs, null, 5, (s) => gw[s] > 1.5 && tr[s] === 1 && tr[(s + 1) % T.n] === 1);
    // use world-space-like UVs for gravel
    const p = m.getVerticesData('position')!; const uv = m.getVerticesData('uv')!;
    for (let k = 0; k < uv.length / 2; k++) { uv[2 * k] = p[3 * k] / 5; uv[2 * k + 1] = p[3 * k + 2] / 5; }
    m.setVerticesData('uv', uv);
    m.material = gravel; m.receiveShadows = true; meshes.push(m);
  }

  // --------------- painted tarmac run-off (everywhere else there is run-off) ---------------
  const ro = new PBRMaterial('runoffPaint', scene);
  ro.albedoTexture = runoffTexture(scene, T.style.paint); ro.metallic = 0; ro.roughness = 0.82; ro.metallicF0Factor = 0.5;
  for (const side of [1, -1]) {
    const gw = side > 0 ? T.gravelL : T.gravelR; const tr = side > 0 ? T.trapL : T.trapR;
    const start = () => side * (ROAD_HALF + 0.02);
    const end = (i: number) => side * (ROAD_HALF + KERB_W + 0.6 + (tr[i] ? 0 : Math.max(0, gw[i])));
    const offs = side > 0 ? [{ lat: start, y: -0.004 }, { lat: end, y: -0.004 }] : [{ lat: end, y: -0.004 }, { lat: start, y: -0.004 }];
    const m = ribbon('runoffPaint', scene, T, offs, side > 0 ? [0, 1] : [1, 0], 24, (s) => gw[s] > 1.5 && gw[(s + 1) % T.n] > 1.5 && !T.inPit(s));
    // across: 1 = 24 m of stripe pattern, so the stripes keep their size whatever the run-off width
    const uv = m.getVerticesData('uv')!;
    for (let k = 0; k < uv.length / 2; k++) { const i = Math.floor(k / 2) % T.n; const w = ROAD_HALF + KERB_W + 0.6 + (tr[i] ? 0 : Math.max(0, gw[i])) - ROAD_HALF; uv[2 * k] *= w / 24; }
    m.setVerticesData('uv', uv);
    m.material = ro; m.receiveShadows = true; meshes.push(m);
  }

  // --------------- ground (grass) with macro variation baked into a large overlay ---------------
  const G = V.G;
  const ground = MeshBuilder.CreateGround('ground', { width: G, height: G, subdivisions: 2 }, scene);
  ground.position.set(V.cx, -0.02, V.cz);
  const gm = new PBRMaterial('grass', scene);
  const ground0 = T.style.ground;
  // the ground: mown grass, dry summer grass, desert sand, or city paving
  if (ground0 === 'sand') { gm.albedoTexture = tex.sandA; (gm.albedoTexture as Texture).uScale = (gm.albedoTexture as Texture).vScale = G / 9; }
  else if (ground0 === 'urban') {
    gm.albedoTexture = tex.concreteA; gm.bumpTexture = tex.concreteN;
    (gm.albedoTexture as Texture).uScale = (gm.albedoTexture as Texture).vScale = G / 10;
    (gm.bumpTexture as Texture).uScale = (gm.bumpTexture as Texture).vScale = G / 10;
    gm.albedoColor = new Color3(0.78, 0.77, 0.74);
  } else {
    gm.albedoTexture = tex.grassA; gm.bumpTexture = tex.grassN;
    (gm.albedoTexture as Texture).uScale = (gm.albedoTexture as Texture).vScale = G / 7;
    (gm.bumpTexture as Texture).uScale = (gm.bumpTexture as Texture).vScale = G / 7;
    // tone the green down a little, as it looks on race footage; dry venues get a straw-coloured cast
    gm.albedoColor = ground0 === 'dry' ? new Color3(1.18, 1.0, 0.62) : new Color3(0.95, 0.86, 0.84);
  }
  gm.metallic = 0; gm.roughness = 0.92; gm.environmentIntensity = 0.8; gm.metallicF0Factor = 0.4;
  // macro overlay: mowing stripes + large scale colour variation (as a lightmap on UV2)
  const MT = 1024;
  const macro = new DynamicTexture('grassMacro', { width: MT, height: MT }, scene, true);
  {
    const g = macro.getContext() as CanvasRenderingContext2D;
    g.fillStyle = 'rgb(200,200,200)'; g.fillRect(0, 0, MT, MT);
    // large blotches
    for (let i = 0; i < 900; i++) {
      const x = Math.random() * MT, y = Math.random() * MT, r = 10 + Math.random() * 60, v = 150 + Math.random() * 100;
      const grd = g.createRadialGradient(x, y, 0, x, y, r); grd.addColorStop(0, `rgba(${v},${v + 8},${v - 10},0.25)`); grd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grd; g.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    // mowing stripes inside the circuit area (grass venues only)
    const toTex = (wx: number, wz: number): [number, number] => [((wx - (V.cx - G / 2)) / G) * MT, (1 - (wz - (V.cz - G / 2)) / G) * MT];
    const mown = ground0 === 'grass' || ground0 === 'dry';
    g.save();
    if (mown)
    for (let k = -80; k < 80; k++) {
      const [x0] = toTex(k * 12, 0);
      g.fillStyle = k % 2 ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.10)';
      g.fillRect(x0, 0, (12 / G) * MT, MT);
    }
    g.restore();
    // darker worn grass right beside the circuit
    if (mown) g.strokeStyle = 'rgba(110,100,70,0.25)'; else g.strokeStyle = 'rgba(0,0,0,0)';
    g.lineWidth = (24 / G) * MT; g.beginPath();
    for (let i = 0; i <= T.n; i += 4) { const [x, y] = toTex(T.px[i % T.n], T.pz[i % T.n]); if (i === 0) g.moveTo(x, y); else g.lineTo(x, y); }
    g.stroke();
    macro.update(true);
  }
  macro.coordinatesIndex = 1;
  gm.lightmapTexture = macro; gm.useLightmapAsShadowmap = true;
  const uv = ground.getVerticesData('uv')!; ground.setVerticesData('uv2', uv.slice());
  ground.material = gm; ground.receiveShadows = true; meshes.push(ground);

  // --------------- barriers ---------------
  const armco = new PBRMaterial('armco', scene);
  armco.albedoColor = new Color3(0.62, 0.64, 0.66); armco.metallic = 0.9; armco.roughness = 0.38;
  const wallMat = new PBRMaterial('wall', scene);
  wallMat.albedoTexture = tex.concreteA; wallMat.bumpTexture = tex.concreteN; wallMat.metallic = 0; wallMat.roughness = 0.85; wallMat.metallicF0Factor = 0.5;
  const postMat = new PBRMaterial('post', scene); postMat.albedoColor = new Color3(0.3, 0.3, 0.32); postMat.metallic = 0.8; postMat.roughness = 0.5;
  const streetWall = new PBRMaterial('streetWall', scene);
  streetWall.albedoTexture = streetWallTexture(scene); streetWall.metallic = 0; streetWall.roughness = 0.8; streetWall.backFaceCulling = false;
  for (const side of [1, -1]) {
    const B = side > 0 ? T.barrierL : T.barrierR;
    // W-profile double rail (front face only, plus top lip), 0.35..0.95 m
    const prof: [number, number][] = [[0, 0.30], [0.05, 0.42], [0.0, 0.53], [0.05, 0.64], [0.0, 0.70], [0.05, 0.82], [0.0, 0.93], [0.05, 1.0], [0.18, 1.0]];
    const offs = prof.map(([o, y]) => ({ lat: (i: number) => side * (B[i] + o), y }));
    if (side < 0) offs.reverse();
    if (T.style.street) {
      // street circuits: a concrete wall, its face painted in sections, instead of a steel rail
      const wo = [{ lat: (i: number) => side * B[i], y: 0 }, { lat: (i: number) => side * B[i], y: 1.1 }, { lat: (i: number) => side * (B[i] + 0.5), y: 1.1 }];
      if (side < 0) wo.reverse();
      const w = ribbon('streetWall', scene, T, wo, side > 0 ? [0, 0.7, 1] : [1, 0.7, 0], 3);
      w.material = streetWall; w.receiveShadows = true; meshes.push(w); casters.push(w);
      continue;
    }
    const rail = ribbon('armco', scene, T, offs, prof.map((_, k) => k / prof.length), 4);
    rail.material = armco; rail.receiveShadows = true; meshes.push(rail); casters.push(rail);
    // concrete base wall behind the rail
    const wallOffs = [{ lat: (i: number) => side * (B[i] + 0.2), y: 0 }, { lat: (i: number) => side * (B[i] + 0.2), y: 0.32 }, { lat: (i: number) => side * (B[i] + 0.55), y: 0.32 }];
    if (side < 0) wallOffs.reverse();
    const wall = ribbon('wallBase', scene, T, wallOffs, [0, 0.5, 1], 3);
    wall.material = wallMat; wall.receiveShadows = true; meshes.push(wall);
    // posts every 4 m (thin instances)
    const post = MeshBuilder.CreateBox('post', { width: 0.12, height: 1.05, depth: 0.08 }, scene);
    post.material = postMat;
    const mats: Matrix[] = [];
    for (let i = 0; i < T.n; i += 2) {
      const lat = side * (B[i] + 0.12);
      mats.push(Matrix.Compose(new Vector3(1, 1, 1), Quaternion.FromEulerAngles(0, Math.atan2(T.tx[i], T.tz[i]), 0), new Vector3(T.px[i] - T.tz[i] * lat, 0.52, T.pz[i] + T.tx[i] * lat)));
    }
    post.thinInstanceAdd(mats); post.receiveShadows = true; meshes.push(post);
  }
  addWallColliders(scene, T);

  // --------------- tyre walls in front of the barriers at gravel corners ---------------
  // drawn as a textured wall (front + top) so hundreds of metres of tyres cost a few hundred triangles
  const twMat = new PBRMaterial('tyreWall', scene);
  twMat.albedoTexture = tyreWallTexture(scene); twMat.metallic = 0; twMat.roughness = 0.88; twMat.backFaceCulling = false;
  const topMat = new PBRMaterial('tyreTop', scene); topMat.albedoColor = new Color3(0.035, 0.035, 0.038); topMat.metallic = 0; topMat.roughness = 0.9; topMat.backFaceCulling = false;
  for (const side of [1, -1]) {
    const B = side > 0 ? T.barrierL : T.barrierR;
    const mask = tyreMask(T, side);
    const front = (i: number) => side * (B[i] - TYRE_DEPTH);
    const fr = ribbon('tyreWall', scene, T, [{ lat: front, y: 0 }, { lat: front, y: 0.92 }], [0, 1], 2.56, mask);
    fr.material = twMat; fr.receiveShadows = true; meshes.push(fr); casters.push(fr);
    const top = ribbon('tyreTop', scene, T, [{ lat: front, y: 0.92 }, { lat: (i: number) => side * (B[i] - 0.05), y: 0.92 }], [0, 1], 2.56, mask);
    top.material = topMat; top.receiveShadows = true; meshes.push(top);
  }

  // --------------- grandstands along the main straight ---------------
  const standMat = new PBRMaterial('stand', scene);
  standMat.albedoTexture = tex.crowd; standMat.metallic = 0; standMat.roughness = 0.9;
  (standMat.albedoTexture as Texture).uScale = 6;
  const steelMat = new PBRMaterial('steel', scene); steelMat.albedoColor = new Color3(0.55, 0.57, 0.6); steelMat.metallic = 0.9; steelMat.roughness = 0.4;
  const roofMat = new PBRMaterial('roof', scene); roofMat.albedoColor = new Color3(0.82, 0.84, 0.86); roofMat.metallic = 0.6; roofMat.roughness = 0.35;
  // the stands face the pit straight from the side away from the pits
  const PS = T.pitSide;
  const standDefs: { d0: number; d1: number; side: number }[] = [];
  if (T.id === 'marrowdale') {
    for (const [z0, z1, side] of [[120, 230, 1], [260, 380, 1], [410, 520, 1], [150, 330, -1]]) standDefs.push({ d0: z0 * S, d1: z1 * S, side });
  } else {
    for (let d0 = T.pitFrom + 30; d0 + 100 <= T.pitTo - 10; d0 += 190) standDefs.push({ d0, d1: Math.min(d0 + 150, T.pitTo - 10), side: -PS });
  }
  for (const s of standDefs) {
    const st = buildGrandstand(scene, s.d1 - s.d0, standMat, steelMat, roofMat);
    placeBeside(st, T, (s.d0 + s.d1) / 2, s.side * (ROAD_HALF + 20), 0, s.side > 0 ? Math.PI : 0); // seats rise towards local +x
    for (const c of st.getChildMeshes() as Mesh[]) { c.receiveShadows = true; casters.push(c); }
    meshes.push(st);
  }
  // pit lane, pit wall and pit building beside the straight
  const pitLen = T.id === 'marrowdale' ? 560 : Math.max(120, Math.min(560, T.pitTo - T.pitFrom - 60));
  const pitMid = T.id === 'marrowdale' ? 330 * S : (T.pitFrom + T.pitTo) / 2;
  const pit = buildPitBuilding(scene, Math.min(300, pitLen - 40), wallMat, roofMat);
  placeBeside(pit, T, pitMid, PS * (ROAD_HALF + 26), 0, PS > 0 ? Math.PI : 0);
  for (const c of pit.getChildMeshes() as Mesh[]) { c.receiveShadows = true; casters.push(c); }
  meshes.push(pit);
  // pit wall (concrete) separating pit lane
  const pw = MeshBuilder.CreateBox('pitWall', { width: 0.5, height: 1.1, depth: pitLen }, scene);
  placeBeside(pw, T, pitMid, PS * (ROAD_HALF + 6.5), 0.55); pw.material = wallMat; pw.receiveShadows = true; casters.push(pw); meshes.push(pw);
  const pitLane = MeshBuilder.CreateGround('pitLane', { width: 12, height: pitLen }, scene);
  placeBeside(pitLane, T, pitMid, PS * (ROAD_HALF + 13), -0.004); pitLane.material = road; pitLane.receiveShadows = true; meshes.push(pitLane);
  pw.computeWorldMatrix(true);
  {
    const b = new PhysicsBody(pw, PhysicsMotionType.STATIC, false, scene);
    const sh = new PhysicsShapeMesh(pw, scene); sh.filterMembershipMask = 4; b.shape = sh;
  }

  // --------------- start / finish gantry ---------------
  const gantry = buildGantry(scene, steelMat);
  gantry.position.set(T.px[0], 0, T.pz[0] + 0.0); gantry.rotation.y = Math.atan2(T.tx[0], T.tz[0]);
  for (const c of gantry.getChildMeshes() as Mesh[]) { c.receiveShadows = true; casters.push(c); }
  meshes.push(gantry);

  // --------------- billboards with fictional brands ---------------
  const boards = ['KESTREL', 'VANTA LABS', 'NORTHWIND', 'HALCYON OIL', 'ORBITAL', 'SLIPANGLE'];
  for (let k = 0; k < 18; k++) {
    const i = Math.floor((k / 18) * T.n + 30) % T.n;
    const side = k % 2 ? 1 : -1;
    const B = side > 0 ? T.barrierL[i] : T.barrierR[i];
    if ((side > 0 ? T.freeL[i] : T.freeR[i]) < B + 9) continue; // no room before the next part of the circuit
    const lat = side * (B + 3.5);
    const bb = buildBillboard(scene, boards[k % boards.length], k, steelMat);
    bb.position.set(T.px[i] - T.tz[i] * lat, 0, T.pz[i] + T.tx[i] * lat);
    bb.rotation.y = Math.atan2(T.tx[i], T.tz[i]) + (side > 0 ? Math.PI / 2 : -Math.PI / 2);
    for (const c of bb.getChildMeshes() as Mesh[]) { c.receiveShadows = true; casters.push(c); }
    meshes.push(bb);
  }

  // --------------- water and buildings, from the venue ---------------
  const st = T.style;
  const dist = trackDistance(T); const beyond = beyondBarrier(T, dist);
  const water = buildWater(scene, T, dist);
  for (const m of water.meshes) { m.receiveShadows = false; meshes.push(m); }
  const city = buildBuildings(scene, T, q, water, beyond);
  for (const m of city.meshes) meshes.push(m);

  // --------------- trees (crossed alpha cards): the venue's mix of broadleaf, pine and palm ---------------
  const tw = st.trees; const wsum = tw.broad + tw.pine + tw.palm || 1;
  const pickKind = (r: number) => { const a = r * wsum; return a < tw.broad * 0.5 ? 0 : a < tw.broad ? 2 : a < tw.broad + tw.pine ? 1 : 3; };
  const treeSize = (kind: number, s: number) => kind === 3 ? [7 * s, 15 * s] : kind === 1 ? [8 * s, 16 * s] : [6.5 * s, 13 * s];
  const treeCount = Math.round((q === 'low' ? 900 : q === 'medium' ? 1500 : 2200) * Math.min(2, tw.density));
  const treeMats: Matrix[][] = [[], [], [], []];
  let placed = 0, tries = 0, cx = 0, cz = 0;
  const rnd = mulberry(42);
  const minClear = st.street ? 5 : 10;
  while (placed < treeCount && tries < treeCount * 20) {
    tries++;
    // clumps: every 6th try picks a new clump centre, others scatter around the last centre
    if (tries % 6 === 1) { cx = V.clump[0] + rnd() * (V.clump[1] - V.clump[0]); cz = V.clump[2] + rnd() * (V.clump[3] - V.clump[2]); }
    const x = cx + (rnd() - 0.5) * 70, z = cz + (rnd() - 0.5) * 70;
    const qy = T.query(x, z, nearestIdx(T, x, z));
    const i = qy.i; const B = qy.lat > 0 ? T.barrierL[i] : T.barrierR[i];
    const clearance = Math.abs(qy.lat) - B;
    if (clearance < minClear) continue;
    if (T.inPit(i) && Math.abs(qy.lat) < 90) continue; // keep grandstand/pit zone clear
    if (water.inWater(x, z) || city.occupied(x, z, 3)) continue;
    // denser woods further out, sparse groups near the circuit
    const far = Math.hypot(x - V.cx, z - V.cz);
    if (far < V.near && rnd() < 0.35) continue;
    const kind = pickKind(rnd()); const [w, h] = treeSize(kind, 0.8 + rnd() * 0.7);
    treeMats[kind].push(Matrix.Compose(new Vector3(w, h, w), Quaternion.FromEulerAngles(0, rnd() * Math.PI, 0), new Vector3(x, 0, z)));
    placed++;
  }
  // a belt of trees round the whole venue so the horizon is never bare (thinner where the venue has few trees)
  const belt = Math.round((q === 'low' ? 1100 : q === 'medium' ? 1700 : 2400) * Math.min(1, tw.density));
  for (let b = 0; b < belt; b++) {
    const a = rnd() * Math.PI * 2, r = V.belt[0] + rnd() * (V.belt[1] - V.belt[0]);
    const x = V.cx + Math.cos(a) * r * 1.1, z = V.cz + Math.sin(a) * r;
    if (water.inWater(x, z) || city.occupied(x, z, 3)) continue;
    const kind = tw.pine > 0 && rnd() < 0.45 * tw.pine / wsum * 2 ? 1 : pickKind(rnd()); const [w, h] = treeSize(kind, 1.1 + rnd() * 0.8);
    treeMats[kind].push(Matrix.Compose(new Vector3(w * 1.1, h, w * 1.1), Quaternion.FromEulerAngles(0, rnd() * Math.PI, 0), new Vector3(x, 0, z)));
  }
  for (let k = 0; k < 4; k++) {
    if (!treeMats[k].length) continue;
    const tm = new PBRMaterial('tree' + k, scene);
    tm.albedoTexture = tex.trees[k]; tm.albedoTexture.hasAlpha = true; tm.useAlphaFromAlbedoTexture = true;
    tm.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST; tm.alphaCutOff = 0.5;
    tm.metallic = 0; tm.roughness = 0.95; tm.backFaceCulling = false; tm.environmentIntensity = 0.7;
    tm.forceIrradianceInFragment = true;
    const card = treeCard(scene); card.material = tm;
    card.thinInstanceAdd(treeMats[k]); card.receiveShadows = false;
    meshes.push(card);
  }
  // --------------- hills or mountains round the venue (none over the sea or in front of a city skyline) ---------------
  if (st.hills > 0.05) {
    const cuts: [number, number][] = [];
    if (water.seaDir) cuts.push(water.seaDir);
    if (st.skyline) { const sb = st.skyline.bearing * Math.PI / 180; cuts.push([Math.sin(sb), Math.cos(sb)]); }
    const col = st.ground === 'sand' ? new Color3(0.5, 0.41, 0.29) : st.ground === 'dry' ? new Color3(0.26, 0.25, 0.15)
      : st.hills >= 2.5 ? new Color3(0.17, 0.2, 0.15) : new Color3(0.16, 0.22, 0.12);
    const hills = hillRing(scene, V.cx, V.cz, V.hills, st.hills, col, (dx, dz) => {
      let f = 1; for (const [cx2, cz2] of cuts) f = Math.min(f, Math.max(0, Math.min(1, (0.55 - (dx * cx2 + dz * cz2)) / 0.35))); return f;
    });
    meshes.push(hills);
  }

  // static ground collider
  const groundCol = MeshBuilder.CreateBox('groundCol', { width: 8000, height: 2, depth: 8000 }, scene);
  groundCol.position.set(V.cx, -1, V.cz); groundCol.isVisible = false;
  const gAgg = new PhysicsAggregate(groundCol, PhysicsShapeType.BOX, { mass: 0, friction: 0.6, restitution: 0.1 }, scene);
  gAgg.shape.filterMembershipMask = 16;

  for (const m of meshes) { m.freezeWorldMatrix(); m.doNotSyncBoundingInfo = true; }
  T.meshes = meshes; T.shadowCasters = casters;
}

/** Index of the centre-line point nearest to (x, z), searched over the whole circuit. */
function nearestIdx(T: Track, x: number, z: number) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < T.n; i += 8) { const dd = (x - T.px[i]) ** 2 + (z - T.pz[i]) ** 2; if (dd < bd) { bd = dd; best = i; } }
  return best;
}

function mulberry(seed: number) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

function treeCard(scene: Scene): Mesh {
  // two crossed vertical quads, 1 unit tall, base at y=0
  const pos: number[] = [], idx: number[] = [], uv: number[] = [];
  for (const a of [0, Math.PI / 2]) {
    const c = Math.cos(a) * 0.5, s = Math.sin(a) * 0.5; const b = pos.length / 3;
    pos.push(-c, 0, -s, c, 0, s, c, 1, s, -c, 1, -s);
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const m = build('treeCard', scene, pos, idx, uv);
  // point normals upward-ish for soft foliage lighting
  const nrm = m.getVerticesData('normal')!; for (let i = 0; i < nrm.length; i += 3) { nrm[i] *= 0.4; nrm[i + 1] = 0.8; nrm[i + 2] *= 0.4; }
  m.setVerticesData('normal', nrm);
  return m;
}

function hillRing(scene: Scene, cx: number, cz: number, rads: number[], scale: number, col: Color3, keep: (dx: number, dz: number) => number): Mesh {
  const pos: number[] = [], idx: number[] = [], uv: number[] = [];
  const segs = 128, rows = 3;
  const r = mulberry(7);
  const h: number[] = []; for (let i = 0; i < segs; i++) h.push(25 + r() * 70);
  for (let k = 0; k < 4; k++) for (let i = 0; i < segs; i++) h[i] = (h[(i - 1 + segs) % segs] + h[i] * 2 + h[(i + 1) % segs]) / 4;
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2; const dx = Math.cos(a), dz = Math.sin(a);
    const hh = h[i % segs] * scale * keep(dx, dz);
    // where the hills are cut away (over the sea) the ring drops below the ground and the water
    const ys = hh < 1 ? [-3, -3, -3] : [-1, hh * 0.55, hh];
    for (let k = 0; k < rows; k++) { pos.push(cx + dx * rads[k], ys[k], cz + dz * rads[k]); uv.push(i / 8, k); }
  }
  for (let i = 0; i < segs; i++) for (let k = 0; k < rows - 1; k++) { const a = i * rows + k, b = a + 1, c = a + rows, d = c + 1; idx.push(a, b, c, b, d, c); }
  const m = build('hills', scene, pos, idx, uv);
  const mat = new PBRMaterial('hillMat', scene); mat.albedoColor = col; mat.metallic = 0; mat.roughness = 1; mat.backFaceCulling = false;
  m.material = mat;
  return m;
}

function tyreWallTexture(scene: Scene): DynamicTexture {
  // u = height (4 tyres, one painted white), v = along the wall (4 stacks of 0.64 m)
  const W = 256, H = 256; const t = new DynamicTexture('tyreWallTex', { width: W, height: H }, scene, true);
  const g = t.getContext() as CanvasRenderingContext2D;
  g.fillStyle = '#050505'; g.fillRect(0, 0, W, H);
  for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) {
    const x = row * 64, y = col * 64; // x = height axis, y = along wall
    const white = row === 2 && col % 2 === 0;
    const gr = g.createLinearGradient(0, y + 2, 0, y + 62);
    const base = white ? [200, 200, 196] : [26, 26, 28];
    const dk = white ? [120, 120, 118] : [8, 8, 9];
    gr.addColorStop(0, `rgb(${dk})`); gr.addColorStop(0.25, `rgb(${base})`); gr.addColorStop(0.55, `rgb(${base.map(v => Math.min(255, v + 18))})`); gr.addColorStop(1, `rgb(${dk})`);
    g.fillStyle = gr;
    g.beginPath(); (g as any).roundRect(x + 2, y + 1, 60, 62, 16); g.fill();
    // tread lines
    g.strokeStyle = white ? 'rgba(90,90,90,0.5)' : 'rgba(0,0,0,0.5)'; g.lineWidth = 1;
    for (let k = 10; k < 56; k += 7) { g.beginPath(); g.moveTo(x + k, y + 6); g.lineTo(x + k, y + 58); g.stroke(); }
  }
  t.update(); return t;
}

function makeTyreStackMesh(scene: Scene): Mesh {
  // 5 stacked tyres with a coloured band, built as one lathe-like mesh
  const parts: Mesh[] = [];
  const rub = new PBRMaterial('barrierTyre', scene); rub.albedoColor = new Color3(0.03, 0.03, 0.03); rub.roughness = 0.9; rub.metallic = 0;
  const band = new PBRMaterial('barrierBand', scene); band.albedoColor = new Color3(0.85, 0.85, 0.85); band.roughness = 0.6; band.metallic = 0;
  for (let k = 0; k < 4; k++) {
    const t = MeshBuilder.CreateTorus('t', { diameter: 0.44, thickness: 0.2, tessellation: 18 }, scene);
    t.scaling.y = 1.15; t.position.y = 0.12 + k * 0.23; t.material = k === 2 ? band : rub;
    parts.push(t);
  }
  const m = Mesh.MergeMeshes(parts, true, true, undefined, false, true)!; m.name = 'tyreStack';
  return m;
}

export function buildGrandstand(scene: Scene, length: number, standMat: PBRMaterial, steelMat: PBRMaterial, roofMat: PBRMaterial): Mesh {
  const root = new Mesh('grandstand', scene);
  // stepped seating profile in local (x across, y up), extruded along z
  const rows = 14, stepD = 0.85, stepH = 0.5;
  const pos: number[] = [], idx: number[] = [], uv: number[] = [];
  const prof: [number, number][] = [];
  for (let r = 0; r < rows; r++) { prof.push([r * stepD, 1.2 + r * stepH]); prof.push([(r + 1) * stepD, 1.2 + r * stepH]); }
  const L = length / 2;
  prof.forEach(([x, y], k) => { pos.push(x, y, -L, x, y, L); uv.push(-L / 8, k / prof.length * 16 / 2, L / 8, k / prof.length * 16 / 2); });
  for (let k = 0; k < prof.length - 1; k++) { const a = k * 2, b = a + 1, c = a + 2, d = a + 3; idx.push(a, c, b, b, c, d); }
  const seats = build('seats', scene, pos, idx, uv); seats.material = standMat; seats.parent = root;
  // front wall and back wall
  const front = MeshBuilder.CreateBox('standFront', { width: 0.3, height: 1.2, depth: length }, scene); front.position.set(0, 0.6, 0); front.material = roofMat; front.parent = root;
  const back = MeshBuilder.CreateBox('standBack', { width: 0.4, height: 1.2 + rows * stepH + 1.5, depth: length }, scene);
  back.position.set(rows * stepD + 0.2, (1.2 + rows * stepH + 1.5) / 2, 0); back.material = roofMat; back.parent = root;
  // roof canopy with columns
  const roofY = 1.2 + rows * stepH + 4.5;
  const roof = MeshBuilder.CreateBox('roof', { width: rows * stepD + 4, height: 0.25, depth: length + 2 }, scene);
  roof.position.set(rows * stepD / 2 - 1.2, roofY, 0); roof.rotation.z = -0.06; roof.material = roofMat; roof.parent = root;
  for (let z = -L; z <= L + 0.1; z += 18) {
    const col = MeshBuilder.CreateCylinder('col', { diameter: 0.35, height: roofY, tessellation: 10 }, scene);
    col.position.set(rows * stepD + 0.2, roofY / 2, z); col.material = steelMat; col.parent = root;
    const beam = MeshBuilder.CreateBox('beam', { width: rows * stepD + 3, height: 0.5, depth: 0.25 }, scene);
    beam.position.set(rows * stepD / 2 - 0.8, roofY - 0.35, z); beam.rotation.z = -0.06; beam.material = steelMat; beam.parent = root;
  }
  return root;
}

function buildPitBuilding(scene: Scene, length: number, wallMat: PBRMaterial, roofMat: PBRMaterial): Mesh {
  const root = new Mesh('pits', scene);
  const glass = new PBRMaterial('glass', scene); glass.albedoColor = new Color3(0.05, 0.08, 0.1); glass.metallic = 0.9; glass.roughness = 0.05;
  // facade: one 16 m garage bay per texture repeat, light panels with seams and a dark plinth
  const bayTex = new DynamicTexture('pitBay', { width: 512, height: 256 }, scene, true);
  { const c = bayTex.getContext() as CanvasRenderingContext2D;
    c.fillStyle = '#c9ccd0'; c.fillRect(0, 0, 512, 256);
    for (let i = 0; i < 8; i++) { c.fillStyle = i % 2 ? '#c2c5ca' : '#cfd2d6'; c.fillRect(i * 64, 0, 64, 200); c.fillStyle = '#9ea3aa'; c.fillRect(i * 64, 0, 2, 200); }
    c.fillStyle = '#2a2f36'; c.fillRect(0, 200, 512, 56);
    c.fillStyle = '#19d3e8'; c.fillRect(0, 196, 512, 4);
    bayTex.update(); }
  bayTex.uScale = length / 16; bayTex.wrapU = 1;
  const pitMat = new PBRMaterial('pitWall', scene); pitMat.albedoTexture = bayTex; pitMat.metallic = 0.1; pitMat.roughness = 0.55;
  void wallMat;
  const body = MeshBuilder.CreateBox('pitBody', { width: 14, height: 5, depth: length }, scene); body.position.set(7, 2.5, 0); body.material = pitMat; body.parent = root;
  // team name boards above the garages (fictional teams)
  const names = ['KESTREL', 'HALVORSEN', 'ORBITA', 'MERIDIAN', 'VANTA LABS', 'NORTHWIND', 'CASCADE', 'TALVIK', 'AURELIO', 'RHONE'];
  const signTex = new DynamicTexture('pitSigns', { width: 4096, height: 128 }, scene, true);
  { const c = signTex.getContext() as CanvasRenderingContext2D;
    c.fillStyle = '#0e1624'; c.fillRect(0, 0, 4096, 128);
    c.font = 'italic 800 64px Inter, Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    const n = Math.round(length / 16); const w = 4096 / n;
    for (let i = 0; i < n; i++) { c.fillStyle = i % 3 === 0 ? '#ff7a1a' : '#eef4ff'; c.fillText(names[i % names.length], (i + 0.5) * w, 66); c.fillStyle = '#19d3e8'; c.fillRect(i * w + 6, 112, w - 12, 5); }
    signTex.update(); }
  const signMat = new PBRMaterial('pitSignMat', scene); signMat.albedoTexture = signTex; signMat.emissiveTexture = signTex; signMat.emissiveColor = new Color3(0.35, 0.35, 0.35); signMat.metallic = 0; signMat.roughness = 0.6;
  const sign = MeshBuilder.CreatePlane('pitSign', { width: length - 4, height: 1.1 }, scene);
  sign.material = signMat; sign.position.set(-0.08, 4.35, 0); sign.rotation.y = Math.PI / 2; sign.parent = root;
  const upper = MeshBuilder.CreateBox('pitUpper', { width: 12, height: 3.5, depth: length }, scene); upper.position.set(8, 6.75, 0); upper.material = roofMat; upper.parent = root;
  const win = MeshBuilder.CreateBox('pitGlass', { width: 0.2, height: 2.4, depth: length - 2 }, scene); win.position.set(1.95, 6.8, 0); win.material = glass; win.parent = root;
  const doorMat = new PBRMaterial('garage', scene); doorMat.albedoColor = new Color3(0.08, 0.09, 0.11); doorMat.metallic = 0.3; doorMat.roughness = 0.6;
  for (let z = -length / 2 + 10; z < length / 2 - 5; z += 16) {
    const d = MeshBuilder.CreateBox('door', { width: 0.1, height: 3.8, depth: 11 }, scene); d.position.set(-0.03, 1.9, z); d.material = doorMat; d.parent = root;
  }
  return root;
}

function buildGantry(scene: Scene, _steel: PBRMaterial): Mesh {
  const root = new Mesh('gantry', scene);
  const steel = new PBRMaterial('gantrySteel', scene); steel.albedoColor = new Color3(0.07, 0.085, 0.11); steel.metallic = 0.4; steel.roughness = 0.45;
  const span = ROAD_HALF * 2 + 6, h = 7.5;
  // I-beam profile extruded vertically and horizontally
  const ibeam = (len: number, horizontal: boolean) => {
    const parts: Mesh[] = [];
    const fl1 = MeshBuilder.CreateBox('f', { width: 0.45, height: len, depth: 0.04 }, scene); fl1.position.z = 0.2;
    const fl2 = MeshBuilder.CreateBox('f', { width: 0.45, height: len, depth: 0.04 }, scene); fl2.position.z = -0.2;
    const web = MeshBuilder.CreateBox('w', { width: 0.04, height: len, depth: 0.4 }, scene);
    parts.push(fl1, fl2, web);
    const m = Mesh.MergeMeshes(parts, true)!; m.material = steel;
    if (horizontal) m.rotation.z = Math.PI / 2;
    return m;
  };
  for (const sx of [-1, 1]) { const p = ibeam(h, false); p.position.set(sx * span / 2, h / 2, 0); p.parent = root; }
  for (const y of [h - 0.3, h - 1.6]) { const b = ibeam(span + 0.5, true); b.position.set(0, y, 0); b.parent = root; }
  // diagonal truss members
  for (let k = 0; k < 10; k++) {
    const x = -span / 2 + (k + 0.5) * span / 10;
    const d = MeshBuilder.CreateBox('truss', { width: 0.08, height: 1.6, depth: 0.08 }, scene);
    d.position.set(x, h - 0.95, 0); d.rotation.z = (k % 2 ? 1 : -1) * 0.7; d.material = steel; d.parent = root;
  }
  // banner with the game name
  const tex = new DynamicTexture('gantryTex', { width: 1024, height: 128 }, scene, true);
  const g = tex.getContext() as CanvasRenderingContext2D;
  const grd = g.createLinearGradient(0, 0, 1024, 0); grd.addColorStop(0, '#0b1630'); grd.addColorStop(1, '#14325a');
  g.fillStyle = grd; g.fillRect(0, 0, 1024, 128);
  g.fillStyle = '#19d3e8'; g.fillRect(0, 118, 1024, 10);
  g.font = 'italic 900 78px Arial, sans-serif'; g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('SLIPANGLE  ·  MARROWDALE RING', 512, 62); tex.update(true);
  const bm = new PBRMaterial('banner', scene); bm.albedoTexture = tex; bm.metallic = 0; bm.roughness = 0.5; bm.emissiveTexture = tex; bm.emissiveColor = new Color3(0.12, 0.12, 0.12);
  for (const z of [0.23, -0.23]) {
    const b = MeshBuilder.CreatePlane('banner', { width: span - 0.6, height: 1.2 }, scene);
    b.position.set(0, h - 0.95, z); if (z > 0) b.rotation.y = Math.PI; b.material = bm; b.parent = root;
  }
  // start lights housing
  const lights = MeshBuilder.CreateBox('lights', { width: 3.0, height: 0.7, depth: 0.5 }, scene);
  lights.position.set(0, h + 0.4, 0); lights.material = steel; lights.parent = root;
  const lampMat = new PBRMaterial('lamp', scene); lampMat.albedoColor = new Color3(0.05, 0.05, 0.05); lampMat.emissiveColor = new Color3(0.0, 0.0, 0.0);
  for (let k = 0; k < 5; k++) {
    const l = MeshBuilder.CreateSphere('lamp', { diameter: 0.32, segments: 8 }, scene);
    l.position.set(-1.2 + k * 0.6, h + 0.4, -0.26); l.material = lampMat; l.parent = root;
  }
  return root;
}

function buildBillboard(scene: Scene, text: string, k: number, steel: PBRMaterial): Mesh {
  const root = new Mesh('billboard', scene);
  const tex = new DynamicTexture('bbTex' + k, { width: 512, height: 128 }, scene, true);
  const g = tex.getContext() as CanvasRenderingContext2D;
  const palettes = [['#0b1630', '#19d3e8'], ['#f4f4f0', '#c8191e'], ['#1d1d1f', '#ffb21a'], ['#0e3b2c', '#e9f2d0'], ['#2a1450', '#ff7ad9'], ['#101010', '#ffffff']];
  const [bg, fg] = palettes[k % palettes.length];
  g.fillStyle = bg; g.fillRect(0, 0, 512, 128);
  g.font = 'italic 900 64px Arial, sans-serif'; g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 256, 66);
  tex.update(true);
  const m = new PBRMaterial('bbMat', scene); m.albedoTexture = tex; m.metallic = 0; m.roughness = 0.6;
  const panel = MeshBuilder.CreatePlane('bb', { width: 10, height: 2.5, sideOrientation: Mesh.DOUBLESIDE }, scene);
  panel.position.y = 3.4; panel.material = m; panel.parent = root;
  const backing = MeshBuilder.CreateBox('bbBack', { width: 10.2, height: 2.7, depth: 0.15 }, scene);
  backing.position.set(0, 3.4, 0.09); backing.material = steel; backing.parent = root;
  for (const x of [-4, 4]) { const leg = MeshBuilder.CreateCylinder('leg', { diameter: 0.18, height: 3.4, tessellation: 8 }, scene); leg.position.set(x, 1.7, 0.1); leg.material = steel; leg.parent = root; }
  return root;
}

export { Color4, VertexData, StandardMaterial, AbstractMesh };
