// Headless test of the steering wheel's controls (npm run wheel): overtake boost and its battery, brake bias,
// the pit limiter and neutral, with the real Vehicle physics on a flat road.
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
const vis: any = { root, body: mk('body'), nose: mk('nose'), frontWing: mk('fw'), rearWing: mk('rw'), wheels, mats: {}, allMeshes: [] };
let surf = 'road'; let gravelFromZ = 1e9;
const track: any = { query: (x: number, z: number) => ({ i: 0, surface: z > gravelFromZ ? surf : 'road', lat: 0, d: 0 }) };
const aidsOn = !process.argv.includes('noaids');
const car = new Vehicle(scene, vis, track, { steering: aidsOn, abs: aidsOn, tc: aidsOn });
const pe: any = scene.getPhysicsEngine();
const FIXED = 1 / 120;
pe.setTimeStep(FIXED);
const step = (inp: Inputs) => { car.preStep(FIXED, inp); pe._step(FIXED); car.postStep(FIXED); };

const kmh = () => car.fwdSpeed * 3.6;
const z = () => car.body.transformNode.position.z;
function start(v = 0) { car.reset(new Vector3(0, 0.03, 0), 0, 0); for (let i = 0; i < 60; i++) step({ throttle: 0, brake: 1, steer: 0 }); if (v) while (kmh() < v) step({ throttle: 1, brake: 0, steer: 0 }); }
let fails = 0; const check = (ok: boolean, msg: string) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) fails++; };

// boost: 100 to 250 km/h with and without, and the battery it uses
const run = (boost: boolean) => { start(100); car.boost = boost; let t = 0; while (kmh() < 250 && t < 30) { step({ throttle: 1, brake: 0, steer: 0 }); t += FIXED; } const e = car.ers; car.boost = false; return [t, e]; };
const [tN] = run(false), [tB, eB] = run(true);
check(tB < tN - 0.15, `boost: 100-250 km/h in ${tB.toFixed(2)} s with boost, ${tN.toFixed(2)} s without; battery left ${(eB * 100).toFixed(0)}%`);
// battery runs out, then braking fills it again
start(100); car.boost = true; let t = 0; while (car.ers > 0 && t < 40) { step({ throttle: 1, brake: 0, steer: 0 }); t += FIXED; } car.boost = false;
check(t > 15 && t < 25, `boost: a full battery lasts ${t.toFixed(1)} s`);
let e0 = car.ers; t = 0; while (kmh() > 60) { step({ throttle: 0, brake: 1, steer: 0 }); t += FIXED; }
check(car.ers > e0 + 0.1, `braking ${t.toFixed(1)} s from top speed to 60 km/h charged the battery to ${(car.ers * 100).toFixed(0)}%`);
// brake bias: stopping from 250 km/h, aids on
for (const b of [0.52, 0.58, 0.66]) {
  start(250); car.brakeBias = b; const z0 = z(); let st = 0;
  while (kmh() > 5 && st < 10) { step({ throttle: 0, brake: 1, steer: 0 }); st += FIXED; }
  console.log(`     brake bias ${(b * 100).toFixed(0)}% front: 250-5 km/h in ${(z() - z0).toFixed(1)} m`);
}
car.brakeBias = 0.58;
// pit limiter
start(0); car.pitLimiter = true; let mx = 0; for (t = 0; t < 12; t += FIXED) { step({ throttle: 1, brake: 0, steer: 0 }); if (t > 4) mx = Math.max(mx, kmh()); }
check(mx < 82 && kmh() > 76, `pit limiter: full throttle holds ${kmh().toFixed(1)} km/h (highest ${mx.toFixed(1)})`);
car.pitLimiter = false;
// neutral: no drive, the engine revs
start(0); car.neutral = true; for (t = 0; t < 3; t += FIXED) step({ throttle: 1, brake: 0, steer: 0 });
check(kmh() < 1 && car.rpm > 10000, `neutral: full throttle for 3 s, ${kmh().toFixed(1)} km/h, ${car.rpm.toFixed(0)} rpm`);
car.neutral = false; for (t = 0; t < 2; t += FIXED) step({ throttle: 1, brake: 0, steer: 0 });
check(kmh() > 40, `back in gear: ${kmh().toFixed(0)} km/h after 2 s`);
console.log(fails ? `${fails} checks failed` : 'all checks passed');
