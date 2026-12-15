// Headless check that every circuit's scenery builds without errors (npm run visuals), and a count of what it made.
// Canvas drawing is stubbed out, since there is no canvas in Node.
import { NullEngine, Scene, Vector3, HavokPlugin, Texture, Mesh } from '@babylonjs/core';
import HavokPhysics from '@babylonjs/havok';
import fs from 'node:fs';
import { buildTrackData, buildTrackVisuals, CIRCUITS } from '../src/track';

const ctx: any = new Proxy({}, { get: (_t, k) => (k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : k === 'measureText' ? () => ({ width: 10 }) : () => {}), set: () => true });
(globalThis as any).document = { createElement: () => ({ getContext: () => ctx, width: 0, height: 0, style: {} }) };
(globalThis as any).OffscreenCanvas = class { width: number; height: number; constructor(w: number, h: number) { this.width = w; this.height = h; } getContext() { return ctx; } };
const wasm = fs.readFileSync('node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm');
const hk = await HavokPhysics({ wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) } as any);
for (const c of CIRCUITS) {
  const scene = new Scene(new NullEngine());
  scene.enablePhysics(new Vector3(0, -9.81, 0), new HavokPlugin(false, hk));
  const t = () => new Texture(null, scene);
  const tex = { asphaltA: t(), asphaltN: t(), asphaltORM: t(), grassA: t(), grassN: t(), gravelA: t(), gravelN: t(), concreteA: t(), concreteN: t(), crowd: t(), sandA: t(), trees: [t(), t(), t(), t()] };
  const T = buildTrackData(c.id);
  const t0 = performance.now();
  buildTrackVisuals(scene, T, tex as any, 'medium');
  let tris = 0; for (const m of scene.meshes as Mesh[]) tris += (m.getTotalIndices?.() || 0) / 3;
  // nothing solid may sit on the road: check grandstands, pit building, billboards against the centre line
  const bad: string[] = [];
  for (const m of scene.meshes) {
    if (!/grandstand|pits|billboard|pitWall|pitLane/i.test(m.name) || m.parent) continue;
    let hint = 0, bd = Infinity; for (let i = 0; i < T.n; i++) { const dd = (m.position.x - T.px[i]) ** 2 + (m.position.z - T.pz[i]) ** 2; if (dd < bd) { bd = dd; hint = i; } }
    const q = T.query(m.position.x, m.position.z, hint);
    if (Math.abs(q.lat) < (/pitWall/.test(m.name) ? 13 : /pitLane/.test(m.name) ? 7.5 + 6 + 6 : 8.9 + 1) - (/pitWall|pitLane/.test(m.name) ? 0.01 : 0)) bad.push(`${m.name} at ${q.d.toFixed(0)} m, ${q.lat.toFixed(1)} m from centre`);
  }
  console.log(`${c.name.padEnd(16)} built in ${(performance.now() - t0).toFixed(0)} ms, ${scene.meshes.length} meshes, ${(tris / 1000).toFixed(0)}k triangles${bad.length ? '; ON THE ROAD: ' + bad.join('; ') : '; nothing on the road'}`);
  scene.dispose();
}
process.exit(0);
