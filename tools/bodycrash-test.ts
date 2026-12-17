// Headless body crash test (npm run bodycrash): drives the real car into a bare barrier at several speeds and angles,
// with race toughness, and prints how badly the main body is damaged, how far the body panels were pushed in, how
// many parts broke off, and that the car did not pass through the wall.
import { NullEngine, Scene, Vector3, Mesh, MeshBuilder, VertexBuffer, TransformNode, HavokPlugin, PhysicsBody, PhysicsMotionType, PhysicsShapeBox, Quaternion } from '@babylonjs/core';
import HavokPhysics from '@babylonjs/havok';
import fs from 'node:fs';
import { Vehicle, MASK } from '../src/vehicle';
import { buildTrackData, addWallColliders } from '../src/track';
import { BodyDents } from '../src/dent';

const wasm = fs.readFileSync('node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm');
const hk = await HavokPhysics({ wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) } as any);
const scene = new Scene(new NullEngine());
scene.enablePhysics(new Vector3(0, -9.81, 0), new HavokPlugin(false, hk));
const ground = new TransformNode('ground', scene);
const gb = new PhysicsBody(ground, PhysicsMotionType.STATIC, false, scene);
const gs = new PhysicsShapeBox(new Vector3(0, -0.5, 0), Quaternion.Identity(), new Vector3(20000, 1, 20000), scene);
gs.filterMembershipMask = MASK.GROUND; gb.shape = gs;
const T = buildTrackData(process.env.CIRCUIT);
addWallColliders(scene, T);
const mk = (n: string) => new Mesh(n, scene);
const wheels = [0, 1, 2, 3].map(i => { const pivot = new TransformNode('p' + i, scene); const spin = new TransformNode('s' + i, scene); spin.parent = pivot; return { pivot, spin, meshes: [], arms: [], front: i < 2, left: i % 2 === 1 }; });
const bodyM = MeshBuilder.CreateSphere('body', { diameterX: 1.5, diameterY: 0.9, diameterZ: 5.2, segments: 24, updatable: true }, scene);
const vis: any = { root: mk('car'), body: bodyM, nose: mk('nose'), frontWing: mk('fw'), rearWing: mk('rw'), podL: mk('podL'), podR: mk('podR'), floor: mk('floor'), cover: mk('cover'), wheels, mats: {}, allMeshes: [] };
const car = new Vehicle(scene, vis, T, { steering: true, abs: true, tc: true });
car.damage = true;
bodyM.parent = vis.root; bodyM.position.set(0, 0.45, 0);
car.dents = new BodyDents([bodyM]);
const base = Float32Array.from(bodyM.getVerticesData(VertexBuffer.PositionKind)!);
const pe: any = scene.getPhysicsEngine();
const FIXED = 1 / 120; pe.setTimeStep(FIXED);
const step = (th: number, steer = 0) => { car.preStep(FIXED, { throttle: th, brake: 0, steer }); pe._step(FIXED); car.postStep(FIXED); };

let iBare = 0; for (let i = 0; i < T.n; i++) if (T.gravelL[i] === 0 && T.gravelR[i] === 0 && T.dist[i] > 1500) { iBare = i; break; }
let bad = 0;
function hit(kmh: number, angleDeg: number) {
  const i = iBare, side = 1;
  const face = T.barrierL[i] + 0.05;
  const nx = -T.tz[i] * side, nz = T.tx[i] * side;
  const lat0 = face - 8;
  const x = T.px[i] + nx * lat0, z = T.pz[i] + nz * lat0;
  const a = angleDeg * Math.PI / 180;
  const dx = T.tx[i] * Math.cos(a) + nx * Math.sin(a), dz = T.tz[i] * Math.cos(a) + nz * Math.sin(a);
  car.reset(new Vector3(x, 0.03, z), Math.atan2(dx, dz), kmh / 3.6);
  car.toughness = 1.8;
  car.body.setLinearVelocity(new Vector3(dx, 0, dz).scale(kmh / 3.6));
  let maxIn = -99;
  for (let t = 0; t < 6; t += FIXED) {
    step(0);
    const p = car.body.transformNode.position;
    const q = T.query(p.x, p.z, i);
    maxIn = Math.max(maxIn, q.lat + 0.7 - (T.barrierL[q.i] + 0.05));   // the tub and sidepods are about 1.5 m wide
  }
  const pos = bodyM.getVerticesData(VertexBuffer.PositionKind)!;
  let dent = 0, nan = false;
  for (let k = 0; k < pos.length; k++) { if (!isFinite(pos[k])) nan = true; }
  for (let k = 0; k < pos.length; k += 3) dent = Math.max(dent, Math.hypot(pos[k] - base[k], pos[k + 1] - base[k + 1], pos[k + 2] - base[k + 2]));
  const ok = maxIn < 0.35 && !nan;
  if (!ok) bad++;
  console.log(`${String(kmh).padStart(3)} km/h at ${String(angleDeg).padStart(2)}°: body damage ${(car.bodyDamage * 100).toFixed(0).padStart(3)} %, deepest dent ${(dent * 100).toFixed(0).padStart(2)} cm, parts off ${car.partsLost} [${[...car.detached].join(' ')}], body side past wall ${maxIn.toFixed(2)} m ${ok ? 'ok' : 'BAD'}`);
}
for (const [kmh, ang] of [[30, 90], [60, 45], [90, 45], [120, 25], [160, 25], [200, 45], [250, 90]]) hit(kmh, ang);
console.log(bad ? `${bad} runs went wrong` : 'all runs ok');
