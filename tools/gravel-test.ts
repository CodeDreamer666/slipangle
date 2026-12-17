// Headless gravel and grass test (npm run gravel). Was: headless straight-line test: full throttle from a standstill on a flat road with the real Vehicle physics. Prints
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
let surf = 'road'; let gravelFromZ = 1e9;
const track: any = { query: (x: number, z: number) => ({ i: 0, surface: z > gravelFromZ ? surf : 'road', lat: 0, d: 0 }) };
const aidsOn = !process.argv.includes('noaids');
const car = new Vehicle(scene, vis, track, { steering: aidsOn, abs: aidsOn, tc: aidsOn });
car.onDetach = k => console.log('  DETACHED', k);
const pe: any = scene.getPhysicsEngine();
const FIXED = 1 / 120;
pe.setTimeStep(FIXED);
const step = (inp: Inputs) => { car.preStep(FIXED, inp); pe._step(FIXED); car.postStep(FIXED); };


const kmh = () => car.fwdSpeed * 3.6;
function standing(s: string) {
  surf = s; gravelFromZ = -1e9;
  car.reset(new Vector3(0, 0.03, 0), 0, 0);
  for (let i = 0; i < 60; i++) step({ throttle: 0, brake: 1, steer: 0 });
  let t = 0; const out: string[] = [];
  while (t < 12) { step({ throttle: 1, brake: 0, steer: 0 }); t += FIXED; if (Math.abs(t - Math.round(t)) < FIXED / 2 && Math.round(t) % 2 === 0) out.push(kmh().toFixed(0)); }
  console.log(`${s}: full throttle from a stop, km/h every 2 s: ${out.join(', ')}`);
}
function entry(s: string, v0: number, brake: number) {
  surf = s; gravelFromZ = 1e9;
  car.reset(new Vector3(0, 0.03, 0), 0, 0);
  for (let i = 0; i < 60; i++) step({ throttle: 0, brake: 1, steer: 0 });
  while (kmh() < v0) step({ throttle: 1, brake: 0, steer: 0 });
  const z0 = car.body.transformNode.position.z; gravelFromZ = z0;
  let t = 0; const out: string[] = [];
  while (t < 8 && kmh() > 3) { step({ throttle: 0, brake, steer: 0 }); t += FIXED; if (Math.abs(t * 2 - Math.round(t * 2)) < FIXED) out.push(kmh().toFixed(0)); }
  console.log(`${s}: enter at ${v0} km/h, brake ${brake}: stops after ${(car.body.transformNode.position.z - z0).toFixed(0)} m, ${t.toFixed(1)} s; km/h each 0.5 s: ${out.join(' ')}`);
}
for (const s of ['gravel', 'grass']) standing(s);
for (const s of ['gravel', 'grass']) for (const v of [120, 220]) for (const b of [0, 1]) entry(s, v, b);
