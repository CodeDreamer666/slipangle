// Small geometry toolkit used to sculpt smooth, curved meshes (lofts, lathes, airfoil wings).
import { Mesh, VertexData, Scene, Vector3, Material } from '@babylonjs/core';

export interface Section {
  z: number;      // position along length (car forward axis)
  w: number;      // half width
  h: number;      // half height
  y: number;      // centre height
  n?: number;     // superellipse exponent (2 = ellipse, higher = boxier)
  bot?: number;   // flatten factor for the lower half (0..1, 1 = flat bottom)
  x?: number;     // lateral offset
}

function lerp(a: number, b: number, t: number) { return a + (b - a) * t; }

/** Catmull-Rom interpolation of sections to get a smooth loft. */
function sampleSections(secs: Section[], steps: number): Section[] {
  const out: Section[] = [];
  const get = (i: number) => secs[Math.max(0, Math.min(secs.length - 1, i))];
  for (let i = 0; i < secs.length - 1; i++) {
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
      const cr = (k: keyof Section, def: number) => {
        const a = (p0[k] as number) ?? def, b = (p1[k] as number) ?? def, c = (p2[k] as number) ?? def, d = (p3[k] as number) ?? def;
        const t2 = t * t, t3 = t2 * t;
        return 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      };
      out.push({ z: cr('z', 0), w: Math.max(0.001, cr('w', 0)), h: Math.max(0.001, cr('h', 0)), y: cr('y', 0), n: cr('n', 2.5), bot: cr('bot', 0), x: cr('x', 0) });
    }
  }
  out.push({ ...secs[secs.length - 1], n: secs[secs.length - 1].n ?? 2.5, bot: secs[secs.length - 1].bot ?? 0, x: secs[secs.length - 1].x ?? 0 });
  return out;
}

export interface LoftOpts {
  around?: number; steps?: number; capStart?: boolean; capEnd?: boolean;
  zMin?: number; zMax?: number;       // for global v mapping (livery)
  arcFrom?: number; arcTo?: number;   // partial loft (0..1 around), for open shapes
}

/** Loft superellipse cross sections along Z. u = around (0 bottom, .25 right, .5 top, .75 left), v = z mapped. */
export function loft(name: string, scene: Scene, secs: Section[], o: LoftOpts = {}): Mesh {
  const around = o.around ?? 40, steps = o.steps ?? 6;
  const S = sampleSections(secs, steps);
  const zMin = o.zMin ?? -3, zMax = o.zMax ?? 3;
  const a0 = o.arcFrom ?? 0, a1 = o.arcTo ?? 1;
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  const ring = around + 1;
  for (const s of S) {
    const n = s.n ?? 2.5;
    for (let j = 0; j <= around; j++) {
      const u = lerp(a0, a1, j / around);
      const th = u * Math.PI * 2 - Math.PI / 2; // start at bottom
      const c = Math.cos(th), sn = Math.sin(th);
      let x = Math.sign(c) * Math.pow(Math.abs(c), 2 / n) * s.w;
      let y = Math.sign(sn) * Math.pow(Math.abs(sn), 2 / n) * s.h;
      if (y < 0) y *= 1 - (s.bot ?? 0) * 0.85;
      pos.push(x + (s.x ?? 0), y + s.y, s.z);
      uv.push(u, (s.z - zMin) / (zMax - zMin));
    }
  }
  for (let i = 0; i < S.length - 1; i++) {
    for (let j = 0; j < around; j++) {
      const a = i * ring + j, b = a + 1, c = a + ring, d = c + 1;
      // winding chosen so normals point outward for sections ordered front(+z) -> back(-z)
      idx.push(a, b, c, b, d, c);
    }
  }
  const capAt = (si: number, flip: boolean) => {
    const s = S[si];
    const centre = pos.length / 3;
    pos.push(s.x ?? 0, s.y, s.z); uv.push(0.5, (s.z - zMin) / (zMax - zMin));
    for (let j = 0; j < around; j++) {
      const a = si * ring + j, b = a + 1;
      if (flip) idx.push(centre, b, a); else idx.push(centre, a, b);
    }
  };
  if (o.capStart) capAt(0, false);
  if (o.capEnd) capAt(S.length - 1, true);
  return build(name, scene, pos, idx, uv);
}

export function build(name: string, scene: Scene, pos: number[], idx: number[], uv?: number[], flipFaces = false): Mesh {
  const m = new Mesh(name, scene);
  const vd = new VertexData();
  if (flipFaces) for (let i = 0; i < idx.length; i += 3) { const t = idx[i]; idx[i] = idx[i + 2]; idx[i + 2] = t; }
  vd.positions = pos; vd.indices = idx; if (uv) vd.uvs = uv;
  const nrm: number[] = [];
  VertexData.ComputeNormals(pos, idx, nrm);
  vd.normals = nrm;
  vd.applyToMesh(m);
  return m;
}

/** Lathe: revolve a profile (r, x along axle) around the X axis. u = around, v = profile index. */
export function lathe(name: string, scene: Scene, prof: [number, number][], segs: number, uvAlongProfile?: number[]): Mesh {
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  const ring = segs + 1;
  prof.forEach(([r, x], i) => {
    for (let j = 0; j <= segs; j++) {
      const th = (j / segs) * Math.PI * 2;
      pos.push(x, Math.cos(th) * r, Math.sin(th) * r);
      uv.push(j / segs, uvAlongProfile ? uvAlongProfile[i] : i / (prof.length - 1));
    }
  });
  for (let i = 0; i < prof.length - 1; i++) for (let j = 0; j < segs; j++) {
    const a = i * ring + j, b = a + 1, c = a + ring, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  return build(name, scene, pos, idx, uv);
}

/** Airfoil profile points (unit chord), closed loop, leading edge at x=0. */
export function airfoil(thick = 0.12, camber = 0.06, n = 14): [number, number][] {
  const up: [number, number][] = [], lo: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const x = (1 - Math.cos((i / n) * Math.PI)) / 2;
    const yt = 5 * thick * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
    const yc = camber * 4 * x * (1 - x);
    up.push([x, yc + yt]); lo.push([x, yc - yt]);
  }
  return [...up.reverse(), ...lo.slice(1)];
}

export interface WingStation { x: number; y: number; z: number; chord: number; pitch: number; }

/** Extrude a closed 2D profile (in Z-Y plane: px along chord -> -Z, py -> Y) through spanwise stations along X. */
export function wing(name: string, scene: Scene, prof: [number, number][], st: WingStation[], caps = true): Mesh {
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  const P = prof.length;
  st.forEach((s, i) => {
    const c = Math.cos(s.pitch), sn = Math.sin(s.pitch);
    prof.forEach(([px, py], j) => {
      const lx = px * s.chord, ly = py * s.chord;
      // chord runs backwards (-Z); positive pitch raises trailing edge (inverted wing makes downforce)
      const zz = -lx * c - ly * sn, yy = ly * c - lx * sn;
      pos.push(s.x, s.y + yy, s.z + zz);
      uv.push(j / (P - 1) , i / (st.length - 1));
    });
  });
  for (let i = 0; i < st.length - 1; i++) for (let j = 0; j < P - 1; j++) {
    const a = i * P + j, b = a + 1, c = a + P, d = c + 1;
    idx.push(a, b, c, b, d, c);
  }
  if (caps) {
    for (const [si, flip] of [[0, true], [st.length - 1, false]] as [number, boolean][]) {
      const base = si * P;
      for (let j = 1; j < P / 2 - 1; j++) {
        // fan between upper and lower surfaces
        const a = base + j, b = base + j + 1, c = base + P - 1 - j, d = base + P - 2 - j;
        if (flip) idx.push(a, c, b, b, c, d); else idx.push(a, b, c, b, d, c);
      }
    }
  }
  const m = build(name, scene, pos, idx, uv);
  return m;
}

/** Extrude a closed 2D outline (x,z plane) to a thin plate with given thickness (top at y). */
export function plate(name: string, scene: Scene, outline: [number, number][], y: number, thick: number, bevel = 0.01): Mesh {
  const pos: number[] = [], idx: number[] = [], uv: number[] = [];
  const n = outline.length;
  let cx = 0, cz = 0; outline.forEach(([x, z]) => { cx += x; cz += z; }); cx /= n; cz /= n;
  const layers: [number, number][] = [[y, 0], [y - bevel * 0.3, bevel], [y - thick + bevel * 0.3, bevel], [y - thick, 0]];
  layers.forEach(([ly, inset]) => {
    outline.forEach(([x, z]) => {
      const dx = cx - x, dz = cz - z, l = Math.hypot(dx, dz) || 1;
      pos.push(x + dx / l * inset * 0, ly, z + dz / l * inset * 0);
      uv.push(x * 0.5, z * 0.5);
    });
  });
  // sides
  for (let L = 0; L < 3; L++) for (let i = 0; i < n; i++) {
    const a = L * n + i, b = L * n + (i + 1) % n, c = a + n, d = b + n;
    idx.push(a, c, b, b, c, d);
  }
  // caps (fan from centroid)
  const top = pos.length / 3; pos.push(cx, y, cz); uv.push(cx * 0.5, cz * 0.5);
  const bot = pos.length / 3; pos.push(cx, y - thick, cz); uv.push(cx * 0.5, cz * 0.5);
  for (let i = 0; i < n; i++) {
    idx.push(top, (i + 1) % n, i);
    idx.push(bot, 3 * n + i, 3 * n + (i + 1) % n);
  }
  return build(name, scene, pos, idx, uv);
}

/** Tube with elliptical cross section along a polyline path (suspension arms, mirror stalks). */
export function ellTube(name: string, scene: Scene, path: Vector3[], rw: number, rh: number, segs = 12, upHint = new Vector3(0, 1, 0)): Mesh {
  const pos: number[] = [], idx: number[] = [], uv: number[] = [];
  const ring = segs + 1;
  path.forEach((p, i) => {
    const t = (i < path.length - 1 ? path[i + 1].subtract(p) : p.subtract(path[i - 1])).normalize();
    let side = Vector3.Cross(upHint, t); if (side.lengthSquared() < 1e-6) side = Vector3.Cross(new Vector3(1, 0, 0), t);
    side.normalize();
    const up = Vector3.Cross(t, side).normalize();
    for (let j = 0; j <= segs; j++) {
      const th = (j / segs) * Math.PI * 2;
      const q = p.add(side.scale(Math.cos(th) * rw)).add(up.scale(Math.sin(th) * rh));
      pos.push(q.x, q.y, q.z); uv.push(j / segs, i / (path.length - 1));
    }
  });
  for (let i = 0; i < path.length - 1; i++) for (let j = 0; j < segs; j++) {
    const a = i * ring + j, b = a + 1, c = a + ring, d = c + 1;
    idx.push(a, b, c, b, d, c);
  }
  return build(name, scene, pos, idx, uv);
}

export function mirrorX(src: Mesh, name: string): Mesh {
  const m = src.clone(name);
  m.makeGeometryUnique();
  const p = m.getVerticesData('position')!;
  for (let i = 0; i < p.length; i += 3) p[i] = -p[i];
  const ind = m.getIndices()!.slice();
  for (let i = 0; i < ind.length; i += 3) { const t = ind[i]; ind[i] = ind[i + 2]; ind[i + 2] = t; }
  m.setVerticesData('position', p);
  m.setIndices(ind);
  const nrm: number[] = [];
  VertexData.ComputeNormals(p, ind, nrm);
  m.setVerticesData('normal', nrm);
  return m;
}

export function withMat<T extends Mesh>(m: T, mat: Material): T { m.material = mat; return m; }
