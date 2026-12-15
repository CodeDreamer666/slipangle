// The land around each circuit, from its venue style (venues.ts): sea or lake, city buildings, and helpers that keep
// trees and buildings off the water and away from the track. Everything is a few large meshes or thin instances,
// so a full city costs a handful of draw calls on a weak device.
import { Scene, Mesh, MeshBuilder, PBRMaterial, Color3, DynamicTexture, Matrix, Quaternion, Vector3, VertexData } from '@babylonjs/core';
import type { Track } from './track';
import type { Quality } from './settings';

function mulberry(seed: number) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

/** Distance from any point to the nearest centre-line point, with a coarse grid so it stays quick. */
export function trackDistance(T: Track) {
  const CELL = 50; const grid = new Map<number, number[]>();
  const key = (gx: number, gz: number) => gx * 100003 + gz;
  for (let i = 0; i < T.n; i += 2) {
    const k = key(Math.floor(T.px[i] / CELL), Math.floor(T.pz[i] / CELL));
    let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(i);
  }
  /** Distance to the centre line (capped at about 250 m) and the nearest sample. */
  return (x: number, z: number): { d: number; i: number } => {
    const gx = Math.floor(x / CELL), gz = Math.floor(z / CELL);
    let bd = Infinity, bi = 0;
    for (let r = 0; r <= 5; r++) {
      for (let ax = -r; ax <= r; ax++) for (let az = -r; az <= r; az++) {
        if (Math.max(Math.abs(ax), Math.abs(az)) !== r) continue;
        const a = grid.get(key(gx + ax, gz + az)); if (!a) continue;
        for (const j of a) { const dd = (x - T.px[j]) ** 2 + (z - T.pz[j]) ** 2; if (dd < bd) { bd = dd; bi = j; } }
      }
      if (bd < (r * CELL) ** 2) break;
    }
    return { d: Math.sqrt(bd), i: bi };
  };
}

/** Metres beyond the barrier at the nearest part of the track (negative: between the barriers). */
export function beyondBarrier(T: Track, dist: ReturnType<typeof trackDistance>) {
  return (x: number, z: number) => {
    const n = dist(x, z); if (n.d > 240) return n.d;
    const q = T.query(x, z, n.i);
    return Math.abs(q.lat) - (q.lat > 0 ? T.barrierL[q.i] : T.barrierR[q.i]);
  };
}

export interface Water { inWater(x: number, z: number): boolean; seaDir: [number, number] | null; shore: number; meshes: Mesh[] }

function waterMat(scene: Scene) {
  const m = new PBRMaterial('water', scene);
  m.albedoColor = new Color3(0.04, 0.13, 0.17); m.metallic = 0; m.roughness = 0.12; m.environmentIntensity = 0.9;
  return m;
}

/** Sea or river on one side (beyond the whole circuit) and a lake filling the infield, as the venue has them. */
export function buildWater(scene: Scene, T: Track, dist: ReturnType<typeof trackDistance>): Water {
  const st = T.style; const meshes: Mesh[] = [];
  let seaDir: [number, number] | null = null, shore = 0, seaFar = Infinity;
  const mat = waterMat(scene);
  if (st.sea !== undefined) {
    const b = st.sea * Math.PI / 180; seaDir = [Math.sin(b), Math.cos(b)];
    let mx = -Infinity;
    for (let i = 0; i < T.n; i += 4) mx = Math.max(mx, (T.px[i] - T.cx) * seaDir[0] + (T.pz[i] - T.cz) * seaDir[1]);
    shore = mx + 130; // past the barriers, grandstands and pit building of the nearest part of the track
    // a river (Montreal) is narrow, with land and the city beyond it; a sea runs to the horizon
    const width = st.skyline && Math.abs(((st.skyline.bearing - st.sea + 540) % 360) - 180) < 60 ? 650 : 6000;
    seaFar = shore + width;
    const sea = MeshBuilder.CreateGround('sea', { width: 9000, height: width }, scene);
    const mid = shore + width / 2;
    sea.position.set(T.cx + seaDir[0] * mid, -0.004, T.cz + seaDir[1] * mid);
    sea.rotation.y = Math.atan2(seaDir[0], seaDir[1]);
    sea.material = mat; meshes.push(sea);
    // a strip of shore: a sandy beach, or a stone quay in a city
    const beach = MeshBuilder.CreateGround('shore', { width: 9000, height: 30 }, scene);
    beach.position.set(T.cx + seaDir[0] * (shore - 15), -0.008, T.cz + seaDir[1] * (shore - 15));
    beach.rotation.y = sea.rotation.y;
    const bm = new PBRMaterial('shoreMat', scene); bm.metallic = 0; bm.roughness = 0.95;
    bm.albedoColor = st.ground === 'urban' ? new Color3(0.55, 0.54, 0.5) : new Color3(0.78, 0.68, 0.5);
    beach.material = bm; meshes.push(beach);
  }
  // infield lake: from the most open point inside the circuit, reach out in every direction until near the track
  let lake: { cx: number; cz: number; r: number[] } | null = null;
  if (st.lake) {
    const poly: [number, number][] = []; for (let i = 0; i < T.n; i += 4) poly.push([T.px[i], T.pz[i]]);
    const inside = (x: number, z: number) => {
      let c = false;
      for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
        const [xa, za] = poly[a], [xb, zb] = poly[b];
        if ((za > z) !== (zb > z) && x < (xb - xa) * (z - za) / (zb - za) + xa) c = !c;
      }
      return c;
    };
    const keep = (x: number, z: number) => { const n = dist(x, z); return n.d - (T.inPit(n.i) ? 160 : 90); };
    let best = { x: 0, z: 0, c: -Infinity };
    const R = T.radius;
    for (let x = T.cx - R; x <= T.cx + R; x += 20) for (let z = T.cz - R; z <= T.cz + R; z += 20) {
      if (!inside(x, z)) continue;
      const c = keep(x, z); if (c > best.c) best = { x, z, c };
    }
    if (best.c > 25) {
      const K = 72, r: number[] = [];
      for (let k = 0; k < K; k++) {
        const a = k / K * Math.PI * 2; let rr = 0;
        for (let s = 10; s < 900; s += 8) { if (keep(best.x + Math.cos(a) * s, best.z + Math.sin(a) * s) < 0) break; rr = s; }
        r.push(rr);
      }
      // soften the outline
      for (let p = 0; p < 2; p++) { const c = r.slice(); for (let k = 0; k < K; k++) r[k] = Math.min(c[k], (c[(k + K - 1) % K] + c[k] * 2 + c[(k + 1) % K]) / 4); }
      lake = { cx: best.x, cz: best.z, r };
      const pos: number[] = [best.x, -0.004, best.z], idx: number[] = [], nrm: number[] = [0, 1, 0], uv: number[] = [0.5, 0.5];
      for (let k = 0; k < K; k++) {
        const a = k / K * Math.PI * 2; pos.push(best.x + Math.cos(a) * r[k], -0.004, best.z + Math.sin(a) * r[k]); nrm.push(0, 1, 0); uv.push(0, 0);
        idx.push(0, 1 + (k + 1) % K, 1 + k);
      }
      const m = new Mesh('lake', scene); const vd = new VertexData(); vd.positions = pos; vd.indices = idx; vd.normals = nrm; vd.uvs = uv; vd.applyToMesh(m);
      m.material = mat; meshes.push(m);
    }
  }
  const inWater = (x: number, z: number) => {
    if (seaDir) { const p = (x - T.cx) * seaDir[0] + (z - T.cz) * seaDir[1]; if (p > shore - 32 && p < seaFar) return true; }
    if (lake) {
      const dx = x - lake.cx, dz = z - lake.cz; const K = lake.r.length;
      let a = Math.atan2(dz, dx); if (a < 0) a += Math.PI * 2;
      const f = a / (Math.PI * 2) * K; const k0 = Math.floor(f) % K, k1 = (k0 + 1) % K, t = f - Math.floor(f);
      if (Math.hypot(dx, dz) < lake.r[k0] * (1 - t) + lake.r[k1] * t + 6) return true;
    }
    return false;
  };
  return { inWater, seaDir, shore, meshes };
}

/** Facade texture: a wall colour with rows of windows. */
function facade(scene: Scene, name: string, floors: number, cols: number, wall: string, glass: string, lit: string) {
  const W = 128, H = 256; const t = new DynamicTexture(name, { width: W, height: H }, scene, true);
  const g = t.getContext() as CanvasRenderingContext2D;
  g.fillStyle = wall; g.fillRect(0, 0, W, H);
  const r = mulberry(floors * 7 + cols);
  const fh = H / floors, cw = W / cols;
  for (let f = 0; f < floors; f++) for (let c = 0; c < cols; c++) {
    g.fillStyle = r() < 0.12 ? lit : glass;
    g.fillRect(c * cw + cw * 0.18, f * fh + fh * 0.22, cw * 0.64, fh * 0.56);
  }
  t.update(true);
  return t;
}

/** City buildings: along the walls of a street circuit, scattered round a city circuit, and a far skyline. */
export function buildBuildings(scene: Scene, T: Track, q: Quality, water: Water, beyond: (x: number, z: number) => number):
  { meshes: Mesh[]; occupied: (x: number, z: number, r: number) => boolean } {
  const st = T.style; const out: Mesh[] = [];
  const rnd = mulberry(91);
  const classes = [
    { name: 'bLow', floors: 5, cols: 4, wall: '#d9cdb6', glass: '#3b4a57', lit: '#b9c7d2', mats: [] as Matrix[] },
    { name: 'bMid', floors: 14, cols: 6, wall: '#b8bcc0', glass: '#2c3a46', lit: '#9fb3c2', mats: [] as Matrix[] },
    { name: 'bTall', floors: 34, cols: 8, wall: '#6f8597', glass: '#22323f', lit: '#8fb0c8', mats: [] as Matrix[] },
  ];
  const placed: [number, number, number][] = [];
  const free = (x: number, z: number, r: number) => { for (const [px, pz, pr] of placed) if ((x - px) ** 2 + (z - pz) ** 2 < (r + pr) ** 2) return false; return true; };
  const occupied = (x: number, z: number, r: number) => !free(x, z, r);
  if (st.city <= 0 && !st.skyline) return { meshes: out, occupied };
  const tryPlace = (x: number, z: number, w: number, d: number, h: number, yaw: number, minClear: number) => {
    const r = Math.hypot(w, d) / 2;
    if (!free(x, z, r * 0.8)) return false;
    const ca = Math.cos(yaw), sa = Math.sin(yaw);
    for (const [u, v] of [[0, 0], [1, 1], [1, -1], [-1, 1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const lx = u * w / 2, lz = v * d / 2;
      const wx = x + lx * ca + lz * sa, wz = z - lx * sa + lz * ca;
      if (beyond(wx, wz) < minClear || water.inWater(wx, wz)) return false;
    }
    placed.push([x, z, r * 0.8]);
    const cls = h < 22 ? 0 : h < 65 ? 1 : 2;
    classes[cls].mats.push(Matrix.Compose(new Vector3(w, h, d), Quaternion.FromEulerAngles(0, yaw, 0), new Vector3(x, h / 2, z)));
    return true;
  };
  const cap = q === 'low' ? 160 : q === 'medium' ? 320 : 520;
  const count = () => classes.reduce((s, c) => s + c.mats.length, 0);
  const height = (lo: number) => Math.max(8, st.tall * (lo + (1 - lo) * rnd() ** 1.6));
  // street circuits: a row of buildings behind the walls on both sides, with a pavement in between
  if (st.street && st.city > 0) {
    for (const side of [1, -1]) {
      let i = 0;
      while (i < T.n && count() < cap * 0.6) {
        const w = 16 + rnd() * 26, d = 14 + rnd() * 16;
        const B = side > 0 ? T.barrierL[i] : T.barrierR[i];
        const lat = side * (B + 7 + d / 2);
        const x = T.px[i] - T.tz[i] * lat, z = T.pz[i] + T.tx[i] * lat;
        const yaw = Math.atan2(T.tx[i], T.tz[i]);
        if (!(T.inPit(i) && Math.abs(lat) < 140) && rnd() < 0.55 + st.city * 0.4) tryPlace(x, z, d, w, height(0.25), yaw, 5);
        i += Math.max(2, Math.round((w + 4 + rnd() * 8) / 2));
      }
    }
  }
  // the city around the circuit: denser close in for a city venue
  const R = T.radius; const want = Math.round(cap * st.city);
  for (let k = 0; k < want * 8 && count() < Math.min(cap, want + (st.street ? cap * 0.6 : 0)); k++) {
    const a = rnd() * Math.PI * 2, rr = Math.sqrt(rnd()) * (R + 700);
    const x = T.cx + Math.cos(a) * rr, z = T.cz + Math.sin(a) * rr;
    const w = 18 + rnd() * 30, d = 16 + rnd() * 26;
    tryPlace(x, z, w, d, height(0.15), rnd() * Math.PI, st.street ? 8 : 40);
  }
  // a skyline cluster in one direction, far off
  if (st.skyline) {
    const b = st.skyline.bearing * Math.PI / 180; const dx = Math.sin(b), dz = Math.cos(b);
    let d0 = R + 700;
    if (water.seaDir && dx * water.seaDir[0] + dz * water.seaDir[1] > 0.5) d0 = Math.max(d0, water.shore + 720);
    const n = q === 'low' ? 30 : 55;
    for (let k = 0, tries = 0; k < n && tries < n * 10; tries++) {
      const off = (rnd() - 0.5) * 2 * (R * 0.6 + 300), along = d0 + rnd() * 600;
      const x = T.cx + dx * along - dz * off, z = T.cz + dz * along + dx * off;
      const h = st.skyline.tall * (0.3 + 0.7 * rnd() ** 1.3);
      if (tryPlace(x, z, 24 + rnd() * 26, 24 + rnd() * 26, h, rnd() * Math.PI, 60)) k++;
    }
  }
  for (const c of classes) {
    if (!c.mats.length) continue;
    const box = MeshBuilder.CreateBox(c.name, { size: 1 }, scene);
    const m = new PBRMaterial(c.name + 'Mat', scene);
    m.albedoTexture = facade(scene, c.name + 'Tex', c.floors, c.cols, c.wall, c.glass, c.lit);
    m.metallic = 0.1; m.roughness = 0.6; m.environmentIntensity = 0.8;
    box.material = m; box.thinInstanceAdd(c.mats); box.receiveShadows = false;
    out.push(box);
  }
  return { meshes: out, occupied };
}
