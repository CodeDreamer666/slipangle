// Headless check of the car model (npm run car): builds it with canvas drawing stubbed out, prints the triangle
// count, and writes the shape with a flat colour per part to .car-dump.json for tools/car-view.py to draw.
import { NullEngine, Scene, Texture, Mesh, VertexBuffer, PBRMaterial } from '@babylonjs/core';
import fs from 'node:fs';
import { buildCar, triangleCount, KESTREL_LIVERY } from '../src/carModel';

const ctx: any = new Proxy({}, { get: (_t, k) => (k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : k === 'measureText' ? () => ({ width: 10 }) : () => {}), set: () => true });
(globalThis as any).document = { createElement: () => ({ getContext: () => ctx, width: 0, height: 0, style: {} }) };
(globalThis as any).OffscreenCanvas = class { width: number; height: number; constructor(w: number, h: number) { this.width = w; this.height = h; } getContext() { return ctx; } };
const scene = new Scene(new NullEngine());
const t = () => new Texture(null, scene);
const car = buildCar(scene, { carbonAlb: t(), carbonNrm: t() });
console.log(`car: ${car.allMeshes.length} meshes, ${(triangleCount(car.allMeshes) / 1000).toFixed(1)}k triangles`);
const hex = (h: string) => { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
const colourOf = (m: Mesh): number[] => {
  const mat = m.material as PBRMaterial | null; const n = mat?.name ?? '';
  if (/^paint|plainPaint/.test(n)) return hex(KESTREL_LIVERY.primary);
  if (/podPaint/.test(n)) return hex(KESTREL_LIVERY.primary);
  if (/carbon/.test(n)) return [40, 42, 46];
  if (/rubber/.test(n)) return [28, 28, 30];
  if (/rim/.test(n)) return [60, 62, 66];
  if (/helmet/.test(n)) return hex(KESTREL_LIVERY.helmet);
  if (/metal/.test(n)) return [180, 180, 185];
  return [12, 12, 14];
};
const parts: any[] = [];
const walk = (m: Mesh) => {
  if (!m.getTotalVertices || m.getTotalVertices() === 0) return;
  m.computeWorldMatrix(true);
  const wm = m.getWorldMatrix();
  const p = m.getVerticesData(VertexBuffer.PositionKind)!; const idx = m.getIndices()!;
  const out: number[] = [];
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2]; const w = wm.m;
    out.push(x * w[0] + y * w[4] + z * w[8] + w[12], x * w[1] + y * w[5] + z * w[9] + w[13], x * w[2] + y * w[6] + z * w[10] + w[14]);
  }
  // a merged mesh keeps one material per submesh
  const mm: any = m.material;
  if (mm && mm.subMaterials) {
    for (const sm of m.subMeshes) { const sub = mm.subMaterials[sm.materialIndex]; const f = { material: sub } as any; parts.push({ name: m.name, col: colourOf(f), pos: out, idx: Array.from(idx.slice(sm.indexStart, sm.indexStart + sm.indexCount)) }); }
  } else parts.push({ name: m.name, col: colourOf(m), pos: out, idx: Array.from(idx) });
};
for (const m of scene.meshes as Mesh[]) if (m.isEnabled() && !/Lo$/.test(m.name)) walk(m);
fs.writeFileSync('.car-dump.json', JSON.stringify(parts));
console.log('wrote .car-dump.json');
