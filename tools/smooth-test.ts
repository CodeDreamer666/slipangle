// Headless smoothness test: the real Vehicle laps on flat ground with an auto driver, while the screen "refreshes" at
// different rates. For each frame it measures the speed the car appears to move at on screen (distance between the
// drawn positions divided by the frame time) and compares it with the car's real speed. Without interpolation the
// drawn car jumps by whole physics steps (0, 1, 2 or 3 per frame), which looks like stutter or the car being pulled
// back. With it (src/interp.ts, as in main.ts) the drawn speed should match the real speed.
// Usage: npm run smooth
import { NullEngine, Scene, Vector3, Mesh, TransformNode, HavokPlugin, PhysicsBody, PhysicsMotionType, PhysicsShapeBox, Quaternion } from '@babylonjs/core';
import HavokPhysics from '@babylonjs/havok';
import fs from 'node:fs';
import { Vehicle, MASK, Inputs } from '../src/vehicle';
import { buildTrackData } from '../src/track';
import { AutoDriver } from '../src/driver';
import { PoseLerp } from '../src/interp';

const wasm = fs.readFileSync('node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm');
const hk = await HavokPhysics({ wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) } as any);
const engine = new NullEngine();
const scene = new Scene(engine);
scene.enablePhysics(new Vector3(0, -9.81, 0), new HavokPlugin(false, hk));
const ground = new TransformNode('ground', scene);
const gb = new PhysicsBody(ground, PhysicsMotionType.STATIC, false, scene);
const gs = new PhysicsShapeBox(new Vector3(0, -0.5, 0), Quaternion.Identity(), new Vector3(20000, 1, 20000), scene);
gs.filterMembershipMask = MASK.GROUND; gb.shape = gs;
const mk = (n: string) => new Mesh(n, scene);
const wheels = [0, 1, 2, 3].map(i => { const pivot = new TransformNode('p' + i, scene); const spin = new TransformNode('s' + i, scene); spin.parent = pivot; return { pivot, spin, meshes: [], arms: [], front: i < 2, left: i % 2 === 1 }; });
const root = mk('car');
const vis: any = { root, body: mk('body'), nose: mk('nose'), frontWing: mk('fw'), rearWing: mk('rw'), podL: mk('podL'), podR: mk('podR'), floor: mk('floor'), cover: mk('cover'), wheels, mats: {}, allMeshes: [] };
const T = buildTrackData();
const car = new Vehicle(scene, vis, T, { steering: true, abs: true, tc: true });
const pe: any = scene.getPhysicsEngine();
const FIXED = 1 / 120;
pe.setTimeStep(FIXED);

// a repeatable random number generator, so both runs see the same frame times
let seed = 1;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

function run(name: string, frame: () => number, lerpOn: boolean) {
  seed = 7;
  const auto = new AutoDriver(T, 0.95);
  const s0 = T.sample(0);
  car.reset(new Vector3(s0.x, 0.03, s0.z), Math.atan2(s0.tx, s0.tz), 0);
  const lerp = new PoseLerp(); if (lerpOn) lerp.add(root, () => car.body);
  const inp: Inputs = { throttle: 0, brake: 0, steer: 0 };
  let acc = 0, hint = 0, t = 0;
  const last = new Vector3(); let have = false;
  const errs: number[] = []; let still = 0, frames = 0;
  while (t < 30) {
    const dt = frame(); t += dt;
    acc += Math.min(dt, 0.1);
    let n = 0;
    if (lerpOn) lerp.beginSteps();
    while (acc >= FIXED && n < 14) {
      if (lerpOn) lerp.beforeStep();
      root.computeWorldMatrix(true);
      const M = root.getWorldMatrix();
      hint = auto.drive(Vector3.TransformCoordinates(Vector3.Zero(), M), Vector3.TransformNormal(Vector3.Forward(), M), car.fwdSpeed, hint, inp);
      car.preStep(FIXED, inp); pe._step(FIXED); scene.onAfterPhysicsObservable.notifyObservers(scene); car.postStep(FIXED);
      acc -= FIXED; n++;
    }
    if (n >= 14) acc = 0;
    if (lerpOn) lerp.endSteps(n >= 14 ? 1 : acc / FIXED, n > 0);
    // what the screen shows this frame
    const p = root.position;
    if (have && t > 4 && car.speed > 20) {
      const shown = Vector3.Distance(p, last) / dt;
      errs.push((shown - car.speed) / car.speed);
      if (Vector3.DistanceSquared(p, last) < 1e-8) still++;
      frames++;
    }
    last.copyFrom(p); have = true;
  }
  const rms = Math.sqrt(errs.reduce((a, e) => a + e * e, 0) / errs.length) * 100;
  const worst = Math.max(...errs.map(Math.abs)) * 100;
  console.log(`${name.padEnd(28)} ${lerpOn ? 'smooth ON ' : 'smooth OFF'}  drawn speed off by ${rms.toFixed(1).padStart(5)} % on average, worst ${worst.toFixed(0).padStart(3)} %, frames where the car did not move ${(still / frames * 100).toFixed(1)} %` + (process.env.DBG ? ` end ${hint} ${car.speed.toFixed(4)}` : ''));
}
const cases: [string, () => number][] = [
  ['60 Hz screen', () => 1 / 60 + gauss() * 0.0012],
  ['75 Hz screen', () => 1 / 75 + gauss() * 0.0010],
  ['144 Hz screen', () => 1 / 144 + gauss() * 0.0006],
  ['weak laptop, 35-50 fps', () => 1 / (35 + rnd() * 15)],
];
for (const [n, f] of cases) { run(n, f, false); run(n, f, true); }
