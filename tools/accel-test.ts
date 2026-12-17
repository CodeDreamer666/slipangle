// Headless straight-line test: full throttle from a standstill on a flat road with the real Vehicle physics. Prints
// 0-100 / 0-200 / 0-300 km/h times, top speed, how often traction control cut power and gear-change power cuts, then
// the slow-down when lifting off at 300 km/h. Usage: npm run accel   (aids on)  /  npm run accel -- noaids
import { NullEngine, Scene, Vector3, Mesh, TransformNode, HavokPlugin, PhysicsBody, PhysicsMotionType, PhysicsShapeBox, Quaternion } from '@babylonjs/core';
import HavokPhysics from '@babylonjs/havok';
import fs from 'node:fs';
import { Vehicle, MASK, Inputs } from '../src/vehicle';

const wasm = fs.readFileSync('node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm');
const hk = await HavokPhysics({ wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) } as any);
const engine = new NullEngine();
const scene = new Scene(engine);
scene.enablePhysics(new Vector3(0, -9.81, 0), new HavokPlugin(false, hk));
const ground = new TransformNode('groundCol', scene);
const gb = new PhysicsBody(ground, PhysicsMotionType.STATIC, false, scene);
const gs = new PhysicsShapeBox(new Vector3(0, -0.5, 0), Quaternion.Identity(), new Vector3(40000, 1, 40000), scene);
gs.filterMembershipMask = MASK.GROUND; gb.shape = gs;
const mk = (n: string) => new Mesh(n, scene);
const wheels = [0, 1, 2, 3].map(i => { const pivot = new TransformNode('p' + i, scene); const spin = new TransformNode('s' + i, scene); spin.parent = pivot; return { pivot, spin, meshes: [], arms: [], front: i < 2, left: i % 2 === 1 }; });
const root = mk('car');
const vis: any = { root, body: mk('body'), nose: mk('nose'), frontWing: mk('fw'), rearWing: mk('rw'), podL: mk('podL'), podR: mk('podR'), floor: mk('floor'), cover: mk('cover'), wheels, mats: {}, allMeshes: [] };
const track: any = { query: () => ({ i: 0, surface: 'road', lat: 0, d: 0 }) };
const aidsOn = !process.argv.includes('noaids');
const car = new Vehicle(scene, vis, track, { steering: aidsOn, abs: aidsOn, tc: aidsOn });
car.onDetach = k => console.log('  DETACHED', k);
const pe: any = scene.getPhysicsEngine();
const FIXED = 1 / 120;
pe.setTimeStep(FIXED);
const step = (inp: Inputs) => { car.preStep(FIXED, inp); pe._step(FIXED); car.postStep(FIXED); };

car.reset(new Vector3(0, 0.03, 0), 0, 0);
for (let i = 0; i < 60; i++) step({ throttle: 0, brake: 1, steer: 0 });
const marks = [100, 200, 300]; const hit: Record<number, number> = {};
let t = 0, tcT = 0, shiftT = 0, shifts = 0, lastGear = car.gear, cutLoss = 0, line = '';
while (t < 25) {
  step({ throttle: 1, brake: 0, steer: 0 }); t += FIXED;
  const kmh = car.fwdSpeed * 3.6;
  if (car.tcActive) tcT += FIXED;
  if (car.shiftTimer > 0) shiftT += FIXED;
  if (car.gear !== lastGear) { shifts++; lastGear = car.gear; }
  for (const m of marks) if (!hit[m] && kmh >= m) hit[m] = t;
  if (Math.floor(t + 1e-9) !== Math.floor(t - FIXED + 1e-9) && t < 12) line += ` ${t.toFixed(0)}s:${kmh.toFixed(0)}/g${car.gear}/${car.rpm.toFixed(0)}`;
}
console.log(`aids ${aidsOn ? 'ON' : 'OFF'}`);
console.log(`0-100 ${hit[100]?.toFixed(2)} s, 0-200 ${hit[200]?.toFixed(2)} s, 0-300 ${hit[300]?.toFixed(2) ?? '-'} s, speed after 25 s ${(car.fwdSpeed * 3.6).toFixed(0)} km/h`);
console.log(`traction control active ${tcT.toFixed(2)} s, gear changes ${shifts}, time in gear-change power cut ${shiftT.toFixed(2)} s`);
console.log('per second (km/h / gear / rpm):' + line);
// lift off at top speed: how quickly the car slows with no pedals
const v0 = car.fwdSpeed * 3.6; let tl = 0; const lift: string[] = [];
while (tl < 3) { step({ throttle: 0, brake: 0, steer: 0 }); tl += FIXED; if (Math.floor(tl + 1e-9) !== Math.floor(tl - FIXED + 1e-9)) lift.push(`${(car.fwdSpeed * 3.6).toFixed(0)}`); }
console.log(`lift off from ${v0.toFixed(0)} km/h, speed each second: ${lift.join(', ')} (avg ${((v0 - car.fwdSpeed * 3.6) / 3 / 3.6 / 9.81).toFixed(2)} g)`);
// cruise: part throttle at 150 km/h, how much throttle holds the speed
