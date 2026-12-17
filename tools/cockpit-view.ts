// Headless look at the driver's view (npm run cockpitview): builds the car and the cockpit (wheel, hands, arms),
// turns the wheel to a few steering angles, and writes the shapes with a flat colour per material to
// .cockpit-dump.json for tools/cockpit-view.py to draw from the driver's eyes.
import { NullEngine, Scene, Texture, Mesh, VertexBuffer, PBRMaterial } from '@babylonjs/core';
import fs from 'node:fs';
import { buildCar } from '../src/carModel';
import { Cockpit } from '../src/cockpit';

const ctx: any = new Proxy({}, { get: (_t, k) => (k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : k === 'measureText' ? () => ({ width: 10 }) : () => {}), set: () => true });
(globalThis as any).document = { createElement: () => ({ getContext: () => ctx, width: 0, height: 0, style: {} }) };
(globalThis as any).OffscreenCanvas = class { width: number; height: number; constructor(w: number, h: number) { this.width = w; this.height = h; } getContext() { return ctx; } };
(globalThis as any).performance ??= { now: () => 0 };
const scene = new Scene(new NullEngine());
const t = () => new Texture(null, scene);
const car = buildCar(scene, { carbonAlb: t(), carbonNrm: t() });
const ck = new Cockpit(scene, car);
const srgb = (c: number) => Math.round(255 * Math.pow(Math.max(0, Math.min(1, c)), 1 / 2.2));
const colourOf = (mat: PBRMaterial | null): number[] => {
  if (!mat) return [12, 12, 14];
  const n = mat.name;
  if (/ckLcd|ckScreen/.test(n)) return [10, 10, 12];
  if (/ckLed/.test(n)) return [40, 200, 80];
  if (/^paint|plainPaint|podPaint/.test(n)) return [229, 32, 43];
  const c = mat.albedoColor; return [srgb(c.r), srgb(c.g), srgb(c.b)];
};
const dump = (steer: number, kmh: number) => {
  ck.steerIn = steer;
  for (let i = 0; i < 40; i++) ck.update({ steer: 0, rpm: 10000, gear: 3, reverse: false, speed: kmh / 3.6, brakeBias: 0.58, pitLimiter: false, neutral: false, tyreT: [80, 80, 80, 80] } as any, true, 0.05);
  const parts: any[] = [];
  for (const m of scene.meshes as Mesh[]) {
    if (!m.isEnabled() || !m.getTotalVertices || m.getTotalVertices() === 0 || /Lo$/.test(m.name)) continue;
    m.computeWorldMatrix(true);
    const w = m.getWorldMatrix().m;
    const p = m.getVerticesData(VertexBuffer.PositionKind)!; const idx = m.getIndices()!;
    const out: number[] = [];
    for (let i = 0; i < p.length; i += 3) { const x = p[i], y = p[i + 1], z = p[i + 2]; out.push(x * w[0] + y * w[4] + z * w[8] + w[12], x * w[1] + y * w[5] + z * w[9] + w[13], x * w[2] + y * w[6] + z * w[10] + w[14]); }
    const mm: any = m.material; const group = m.renderingGroupId;
    if (mm && mm.subMaterials) for (const sm of m.subMeshes) parts.push({ name: m.name, group, col: colourOf(mm.subMaterials[sm.materialIndex]), pos: out, idx: Array.from(idx.slice(sm.indexStart, sm.indexStart + sm.indexCount)) });
    else parts.push({ name: m.name, group, col: colourOf(mm), pos: out, idx: Array.from(idx) });
  }
  return parts;
};
const shots = (process.env.SHOTS ?? '0:150,0.5:150,1:60,-1:40').split(',').map(s => s.split(':').map(Number));
fs.writeFileSync('.cockpit-dump.json', JSON.stringify(shots.map(([s, k]) => ({ steer: s, kmh: k, parts: dump(s, k) }))));
console.log('wrote .cockpit-dump.json');
