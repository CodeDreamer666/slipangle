// Headless drift test (npm run drift): the real Vehicle physics on a flat road. Compares holding a bend on grip
// (W and D) with a drift (W, S and D), then lets go mid-drift to check the car straightens without spinning.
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
const pe: any = scene.getPhysicsEngine();
const FIXED = 1 / 120;
pe.setTimeStep(FIXED);
const listeners: Record<string, ((e: any) => void)[]> = {};
(globalThis as any).addEventListener = (t: string, f: any) => { (listeners[t] ??= []).push(f); };
Object.defineProperty(globalThis, 'navigator', { value: { getGamepads: () => [] }, configurable: true });
const input = new Input();
const press = (codes: string[]) => { for (const c of ['KeyW', 'KeyA', 'KeyS', 'KeyD']) listeners[codes.includes(c) ? 'keydown' : 'keyup']?.forEach(f => f({ code: c, preventDefault() {} })); };
const ang = (x: number, z: number) => Math.atan2(x, z);
const wrapA = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const deg = (r: number) => (r * 180 / Math.PI).toFixed(0).padStart(4);

let fails = 0;
/** Enter at `kmh`, hold `keys` until the path has turned `turnDeg`, then `after` keys for `settle` s. */
function run(name: string, kmh: number, keys: string[], turnDeg: number, after: string[] = ['KeyW'], settle = 1.5) {
  car.reset(new Vector3(0, 0.03, 0), 0, kmh / 3.6);
  input.reset(); press([]);
  const inp: Inputs = { throttle: 0, brake: 0, steer: 0 };
  for (let k = 0; k < 30; k++) { car.preStep(FIXED, inp); pe._step(FIXED); car.postStep(FIXED); }
  press(keys);
  const p0 = root.position.clone();
  let t = 0, turned = 0, prevPath = ang(car.body.getLinearVelocity().x, car.body.getLinearVelocity().z), maxSlip = 0, minKmh = 999;
  let phase = 0, tTurn = -1, vTurn = 0, released = 0, spun = false;
  for (let k = 0; k < 12 * 120; k++) {
    input.update(FIXED, car.speed * 3.6);
    inp.throttle = input.state.throttle; inp.brake = input.state.brake; inp.steer = input.state.steer; inp.drift = input.state.drift;
    car.preStep(FIXED, inp); pe._step(FIXED); car.postStep(FIXED);
    t += FIXED;
    const v = car.body.getLinearVelocity();
    const path = ang(v.x, v.z);
    turned += wrapA(path - prevPath); prevPath = path;
    const f = Vector3.TransformNormal(Vector3.Forward(), root.computeWorldMatrix(true));
    const slip = wrapA(ang(f.x, f.z) - path);
    if (car.speed > 5) maxSlip = Math.max(maxSlip, Math.abs(slip));
    minKmh = Math.min(minKmh, car.speed * 3.6);
    if (phase === 0 && Math.abs(turned) >= turnDeg * Math.PI / 180) { phase = 1; tTurn = t; vTurn = car.speed * 3.6; press(after); released = t; }
    if (phase === 1 && car.speed > 5 && Math.abs(slip) > 1.2) spun = true;
    if (phase === 1 && t - released > settle) {
      const ok = !spun && (car.speed < 5 || Math.abs(slip) < 0.1);  // a few degrees is normal grip cornering
      if (!ok) fails++;
      const d = root.position.subtract(p0);
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(34)} ${turnDeg} deg turn in ${tTurn.toFixed(2)} s, ${vTurn.toFixed(0)} km/h at the end of it (slowest ${minKmh.toFixed(0)}), widest slip ${deg(maxSlip)} deg, after letting go slip ${deg(slip)} deg${spun ? ' SPUN' : ''}, ended ${d.length().toFixed(0)} m away`);
      return { tTurn, vTurn };
    }
    if (t > 10) { fails++; console.log(`FAIL ${name}: never turned ${turnDeg} deg (turned ${deg(turned)} deg)`); return { tTurn: 99, vTurn: 0 }; }
  }
  return { tTurn: 99, vTurn: 0 };
}
for (const arcade of [true, false]) {
  car.arcade = arcade;
  console.log(arcade ? '--- player car (arcade)' : '--- computer car (normal)');
  for (const kmh of [90, 140, 200]) {
    const g = run(`${kmh} km/h, grip (W+D)`, kmh, ['KeyW', 'KeyD'], 90);
    const b = run(`${kmh} km/h, brake then turn (S+D)`, kmh, ['KeyS', 'KeyD'], 90);
    const d = run(`${kmh} km/h, drift (W+S+D)`, kmh, ['KeyW', 'KeyS', 'KeyD'], 90);
    console.log(`     drift is ${(g.tTurn - d.tTurn).toFixed(2)} s quicker through 90 deg than grip, ${(b.tTurn - d.tTurn).toFixed(2)} s than braking`);
  }
  run('140 km/h, drift left then let go of all', 140, ['KeyW', 'KeyS', 'KeyA'], 45, []);
  run('140 km/h, drift then flick the other way', 140, ['KeyW', 'KeyS', 'KeyD'], 45, ['KeyW', 'KeyA'], 2);
}
// W and S with no steering still brakes to a stop
car.arcade = true;
car.reset(new Vector3(0, 0.03, 0), 0, 120 / 3.6); input.reset(); press(['KeyW', 'KeyS']);
{ const inp: Inputs = { throttle: 0, brake: 0, steer: 0 }; let t = 0;
  while (car.speed > 1 && t < 6) { input.update(FIXED, car.speed * 3.6); inp.throttle = input.state.throttle; inp.brake = input.state.brake; inp.steer = input.state.steer; inp.drift = input.state.drift; car.preStep(FIXED, inp); pe._step(FIXED); car.postStep(FIXED); t += FIXED; }
  const ok = t < 4; if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} W+S with no steering brakes from 120 km/h to a stop in ${t.toFixed(2)} s`); }
console.log(fails ? `${fails} FAILED` : 'all drift checks passed');
