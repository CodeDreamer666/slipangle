// The car body crumples where it is hit: vertices near the contact are pushed in, a little more with every hit,
// so the bodywork shows each crash. Only the player's car (it has its own meshes; the AI cars are instances).
import { Mesh, Vector3, VertexBuffer, VertexData } from '@babylonjs/core';

interface Target { mesh: Mesh; base: Float32Array; baseN: Float32Array | null; pos: Float32Array; idx: Uint32Array | number[]; dirty: boolean }

/** How far any point of the body can be pushed in, in metres. */
const MAX_DENT = 0.24;

export class BodyDents {
  private targets: Target[] = [];
  private lastNormals = 0;

  constructor(meshes: Mesh[]) {
    for (const mesh of meshes) {
      const p = mesh.getVerticesData(VertexBuffer.PositionKind);
      const idx = mesh.getIndices();
      if (!p || !idx) continue;
      mesh.markVerticesDataAsUpdatable(VertexBuffer.PositionKind, true);
      mesh.markVerticesDataAsUpdatable(VertexBuffer.NormalKind, true);
      const n = mesh.getVerticesData(VertexBuffer.NormalKind);
      this.targets.push({ mesh, base: Float32Array.from(p), baseN: n ? Float32Array.from(n) : null, pos: Float32Array.from(p), idx: idx as Uint32Array, dirty: false });
    }
  }

  /** Push the body in around a world-space point. `inward` is a world direction into the car; depth in metres. */
  dent(point: Vector3, inward: Vector3, depth: number, radius: number) {
    if (depth <= 0.002) return;
    for (const t of this.targets) {
      if (!t.mesh.isEnabled()) continue;
      const inv = t.mesh.computeWorldMatrix(true).clone().invert();
      const lp = Vector3.TransformCoordinates(point, inv);
      const ld = Vector3.TransformNormal(inward, inv).normalize();
      const p = t.pos, b = t.base, r2 = radius * radius;
      let hit = false;
      for (let i = 0; i < p.length; i += 3) {
        const dx = p[i] - lp.x, dy = p[i + 1] - lp.y, dz = p[i + 2] - lp.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > r2) continue;
        const f = 1 - Math.sqrt(d2) / radius;
        const k = depth * f * f;
        let nx = p[i] + ld.x * k, ny = p[i + 1] + ld.y * k, nz = p[i + 2] + ld.z * k;
        // a crumple ripples a little: neighbouring points don't all move the same way
        const w = 0.25 * k * Math.sin(b[i] * 37 + b[i + 2] * 23);
        ny += w;
        // never further from the original shape than MAX_DENT
        const ox = nx - b[i], oy = ny - b[i + 1], oz = nz - b[i + 2];
        const ol = Math.hypot(ox, oy, oz);
        if (ol > MAX_DENT) { const s = MAX_DENT / ol; nx = b[i] + ox * s; ny = b[i + 1] + oy * s; nz = b[i + 2] + oz * s; }
        p[i] = nx; p[i + 1] = ny; p[i + 2] = nz; hit = true;
      }
      if (hit) { t.mesh.updateVerticesData(VertexBuffer.PositionKind, p, false, false); t.dirty = true; }
    }
  }

  /** Shading follows the dents; recomputed at most a few times a second, since it costs more than moving points. */
  update(time: number) {
    if (time - this.lastNormals < 0.15) return;
    let any = false;
    for (const t of this.targets) {
      if (!t.dirty) continue;
      const n = new Float32Array(t.pos.length);
      VertexData.ComputeNormals(t.pos, t.idx, n);
      t.mesh.updateVerticesData(VertexBuffer.NormalKind, n, false, false);
      t.mesh.refreshBoundingInfo();
      t.dirty = false; any = true;
    }
    if (any) this.lastNormals = time;
  }

  /** Back to the factory shape (a reset or a repair). */
  repair() {
    for (const t of this.targets) {
      if (t.pos.every((v, i) => v === t.base[i])) continue;
      t.pos.set(t.base);
      t.mesh.updateVerticesData(VertexBuffer.PositionKind, t.pos, false, false);
      if (t.baseN) t.mesh.updateVerticesData(VertexBuffer.NormalKind, t.baseN, false, false);
      t.mesh.refreshBoundingInfo();
      t.dirty = false;
    }
  }
}

