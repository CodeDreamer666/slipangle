// Headless controls test (npm run controls): the player's car (arcade) driven through the real keyboard Input class
// with timed key presses, to measure how the controls feel: how small a quick tap is, how fast a held key turns the
// car, whether a quick gas-to-brake change still brakes, and how calm a left-right slalom stays.
import { NullEngine, Scene, Vector3, Mesh, TransformNode, HavokPlugin, PhysicsBody, PhysicsMotionType, PhysicsShapeBox, Quaternion } from '@babylonjs/core';
import HavokPhysics from '@babylonjs/havok';
import fs from 'node:fs';
import { Vehicle, MASK, Inputs } from '../src/vehicle';
import { Input } from '../src/input';

const wasm = fs.readFileSync('node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm');
const hk = await HavokPhysics({ wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) } as any);
const scene = new Scene(new NullEngine());
scene.enablePhysics(new Vector3(0, -9.81, 0), new HavokPlugin(false, hk));
const ground = new TransformNode('ground', scene);
const gb = new PhysicsBody(ground, PhysicsMotionType.STATIC, false, scene);
const gs = new PhysicsShapeBox(new Vector3(0, -0.5, 0), Quaternion.Identity(), new Vector3(20000, 1, 20000), scene);
gs.filterMembershipMask = MASK.GROUND; gb.shape = gs;
const mk = (n: string) => new Mesh(n, scene);
const wheels = [0, 1, 2, 3].map(i => { const pivot = new TransformNode('p' + i, scene); const spin = new TransformNode('s' + i, scene); spin.parent = pivot; return { pivot, spin, meshes: [], arms: [], front: i < 2, left: i % 2 === 1 }; });
const root = mk('car');
const vis: any = { root, body: mk('body'), nose: mk('nose'), frontWing: mk('fw'), rearWing: mk('rw'), wheels, mats: {}, allMeshes: [] };
const track: any = { query: () => ({ i: 0, surface: 'road', lat: 0, d: 0 }) };
const car = new Vehicle(scene, vis, track, { steering: true, abs: true, tc: true });
car.arcade = true;
const pe: any = scene.getPhysicsEngine();
const FIXED = 1 / 120;
pe.setTimeStep(FIXED);
const listeners: Record<string, ((e: any) => void)[]> = {};
(globalThis as any).addEventListener = (t: string, f: any) => { (listeners[t] ??= []).push(f); };
Object.defineProperty(globalThis, 'navigator', { value: { getGamepads: () => [] }, configurable: true });
const input = new Input();
const ALL = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space'];
const press = (codes: string[]) => { for (const c of ALL) listeners[codes.includes(c) ? 'keydown' : 'keyup']?.forEach(f => f({ code: c, preventDefault() {} })); };
const heading = () => { const f = Vector3.TransformNormal(Vector3.Forward(), root.computeWorldMatrix(true)); return Math.atan2(f.x, f.z); };
const deg = (r: number) => r * 180 / Math.PI;

/** Drive from `kmh` with a list of [time, keys held from then on] and report what the car did. */
function drive(kmh: number, plan: [number, string[]][], seconds: number) {
  car.reset(new Vector3(0, 0.03, 0), 0, kmh / 3.6);
  input.reset(); press([]);
  const inp: Inputs = { throttle: 0, brake: 0, steer: 0 };
  for (let k = 0; k < 30; k++) { car.preStep(FIXED, inp); pe._step(FIXED); car.postStep(FIXED); }
  const h0 = heading();
  let maxYaw = 0, maxSlip = 0, maxDrift = 0, yawFlips = 0, lastYawSign = 0, t5 = -1, maxYawJerk = 0, prevYaw = 0;
  let pi = 0;
  for (let k = 0; k < seconds * 120; k++) {
    const t = k / 120;
    while (pi < plan.length && plan[pi][0] <= t + 1e-9) { press(plan[pi][1]); pi++; }
    input.update(FIXED, car.speed * 3.6);
    inp.throttle = input.state.throttle; inp.brake = input.state.brake; inp.steer = input.state.steer; inp.drift = input.state.drift;
    car.preStep(FIXED, inp); pe._step(FIXED); car.postStep(FIXED);
    const yaw = car.body.getAngularVelocity().y;
    maxYaw = Math.max(maxYaw, Math.abs(yaw));
    maxYawJerk = Math.max(maxYawJerk, Math.abs(yaw - prevYaw) / FIXED); prevYaw = yaw;
    if (Math.abs(yaw) > 0.05) { const s = Math.sign(yaw); if (lastYawSign && s !== lastYawSign) yawFlips++; lastYawSign = s; }
    const v = car.body.getLinearVelocity();
    if (car.speed > 5) maxSlip = Math.max(maxSlip, Math.abs(Math.atan2(Math.sin(heading() - Math.atan2(v.x, v.z)), Math.cos(heading() - Math.atan2(v.x, v.z)))));
    maxDrift = Math.max(maxDrift, car.driftAmt);
    if (t5 < 0 && Math.abs(heading() - h0) > 5 * Math.PI / 180) t5 = t + FIXED;
  }
  return { turned: deg(heading() - h0), kmh: car.speed * 3.6, maxYaw: deg(maxYaw), maxSlip: deg(maxSlip), maxDrift, yawFlips, t5, yawJerk: deg(maxYawJerk) };
}

const f0 = (x: number) => x.toFixed(0), f1 = (x: number) => x.toFixed(1), f2 = (x: number) => x.toFixed(2);
console.log('Quick taps (a short press of A, then nothing for 1 s): how far the car turns. Smaller = finer corrections.');
for (const kmh of [120, 250]) for (const tap of [0.05, 0.1, 0.2]) {
  const r = drive(kmh, [[0, ['KeyA']], [tap, []]], 1.2);
  console.log(`  ${kmh} km/h, ${tap.toFixed(2)} s tap: turned ${f1(Math.abs(r.turned))} deg, peak turn rate ${f0(r.maxYaw)} deg/s, sharpest change in turn rate ${f0(r.yawJerk)} deg/s per s`);
}
console.log('Holding A for 1.5 s: total turn and how soon it shows (5 deg).');
for (const kmh of [60, 120, 200, 280]) {
  const r = drive(kmh, [[0, ['KeyA']]], 1.5);
  console.log(`  ${kmh} km/h: turned ${f0(Math.abs(r.turned))} deg, 5 deg after ${f2(r.t5)} s, peak ${f0(r.maxYaw)} deg/s`);
}
console.log('Gas to brake into a right-hand bend at 220 km/h: W+D, then S pressed while W is still held for a short moment.');
for (const overlap of [0.1, 0.2]) {
  const r = drive(220, [[0, ['KeyW', 'KeyD']], [0.3, ['KeyW', 'KeyS', 'KeyD']], [0.3 + overlap, ['KeyS', 'KeyD']]], 1.5);
  console.log(`  W and S overlap ${overlap.toFixed(2)} s: speed after 1.5 s ${f0(r.kmh)} km/h, drift reached ${f2(r.maxDrift)} (0 = no drift)`);
}
console.log('Drift on purpose at 160 km/h (W+D, then the drift keys held for 1 s).');
for (const [name, keys] of [['W+S+D', ['KeyW', 'KeyS', 'KeyD']], ['W+Space+D', ['KeyW', 'Space', 'KeyD']]] as [string, string[]][]) {
  const r = drive(160, [[0, ['KeyW', 'KeyD']], [0.2, keys], [1.2, ['KeyW']]], 2.4);
  console.log(`  ${name}: drift reached ${f2(r.maxDrift)}, widest slide ${f0(r.maxSlip)} deg, turned ${f0(Math.abs(r.turned))} deg, ${f0(r.kmh)} km/h at the end`);
}
console.log('Slalom at 150 km/h: A and D in turn every 0.35 s for 2.8 s, then hands off.');
{
  const plan: [number, string[]][] = [];
  for (let i = 0; i < 8; i++) plan.push([i * 0.35, ['KeyW', i % 2 ? 'KeyD' : 'KeyA']]);
  plan.push([2.8, ['KeyW']]);
  const r = drive(150, plan, 4);
  console.log(`  peak turn rate ${f0(r.maxYaw)} deg/s, widest slide ${f1(r.maxSlip)} deg, sharpest change in turn rate ${f0(r.yawJerk)} deg/s per s, heading at the end ${f1(r.turned)} deg`);
}
