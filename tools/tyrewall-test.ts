// Headless tyre wall test (npm run tyrewall): drives the real car from the gravel straight into the tyre wall and
// into the bare barrier, and prints how far the car's side got past the tyres' front face. Before the tyre wall had
// its own collider the car went 1.2 m into the tyres and its body vanished under them.
import { NullEngine, Scene, Vector3, Mesh, TransformNode, HavokPlugin, PhysicsBody, PhysicsMotionType, PhysicsShapeBox, Quaternion } from '@babylonjs/core';
import HavokPhysics from '@babylonjs/havok';
import fs from 'node:fs';
import { Vehicle, MASK } from '../src/vehicle';
import { buildTrackData, addWallColliders } from '../src/track';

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
const vis: any = { root: mk('car'), body: mk('body'), nose: mk('nose'), frontWing: mk('fw'), rearWing: mk('rw'), podL: mk('podL'), podR: mk('podR'), floor: mk('floor'), cover: mk('cover'), wheels, mats: {}, allMeshes: [] };
const car = new Vehicle(scene, vis, T, { steering: true, abs: true, tc: true });
car.damage = false;
const pe: any = scene.getPhysicsEngine();
const FIXED = 1 / 120; pe.setTimeStep(FIXED);
const step = (th: number, steer = 0) => { car.preStep(FIXED, { throttle: th, brake: 0, steer }); pe._step(FIXED); car.postStep(FIXED); };

// deepest gravel point on each side (tyre wall there) and a point with a bare barrier
let iL = 0, iR = 0; for (let i = 0; i < T.n; i++) { if (T.gravelL[i] > T.gravelL[iL]) iL = i; if (T.gravelR[i] > T.gravelR[iR]) iR = i; }
let iBare = 0; for (let i = 0; i < T.n; i++) if (T.gravelL[i] === 0 && T.gravelR[i] === 0 && T.dist[i] > 1500) { iBare = i; break; }
let bad = 0;
function hit(i: number, side: number, tyres: boolean, angleDeg: number, kmh: number) {
  const B = (side > 0 ? T.barrierL : T.barrierR)[i];
  const face = tyres ? B - 1.25 : B + 0.05;
  const nx = -T.tz[i] * side, nz = T.tx[i] * side; // towards the wall
  const lat0 = face - 14;
  const x = T.px[i] + nx * lat0, z = T.pz[i] + nz * lat0;
  const a = angleDeg * Math.PI / 180;
  const dx = T.tx[i] * Math.cos(a) + nx * Math.sin(a), dz = T.tz[i] * Math.cos(a) + nz * Math.sin(a);
  car.reset(new Vector3(x, 0.03, z), Math.atan2(dx, dz), 0);
  car.body.setLinearVelocity(new Vector3(dx, 0, dz).scale(kmh / 3.6));
  let maxIn = -99;
  for (let t = 0; t < 5; t += FIXED) {
    step(0.6);
    const p = car.body.transformNode.position;
    const q = T.query(p.x, p.z, i); // lateral offset from the centre line, + is left
    const Bq = (side > 0 ? T.barrierL : T.barrierR)[q.i];
    const faceQ = tyres ? Bq - 1.25 : Bq + 0.05;
    maxIn = Math.max(maxIn, side * q.lat + 1.0 - faceQ); // car is about 2 m wide: its side is ~1 m from the centre
  }
  const ok = maxIn < 0.35;
  if (!ok) bad++;
  console.log(`${tyres ? 'tyre wall' : 'barrier  '} side ${side > 0 ? 'L' : 'R'} at ${T.dist[i].toFixed(0)} m, ${angleDeg}°, ${kmh} km/h: car side got ${maxIn.toFixed(2)} m past the wall face ${ok ? 'ok' : 'TOO FAR'}`);
}
for (const [kmh, ang] of [[30, 90], [60, 45], [120, 25], [10, 10]]) {
  hit(iL, 1, true, ang, kmh); hit(iR, -1, true, ang, kmh); hit(iBare, 1, false, ang, kmh);
}
console.log(bad ? `${bad} runs went too far into a wall` : 'all runs stopped at the wall face');
