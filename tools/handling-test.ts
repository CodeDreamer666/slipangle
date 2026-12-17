// Headless handling test: runs the real Vehicle physics (Havok, no graphics) on a flat road with scripted keyboard
// inputs and prints what the car does. Usage: npm run handling   (aids on)  /  npm run handling -- noaids
import { NullEngine, Scene, Vector3, Mesh, TransformNode, HavokPlugin, PhysicsBody, PhysicsMotionType, PhysicsShapeBox, Quaternion } from '@babylonjs/core';
import HavokPhysics from '@babylonjs/havok';
import fs from 'node:fs';
import { Vehicle, MASK, Inputs } from '../src/vehicle';
import { Input } from '../src/input';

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
// HALF=1: the two wheels on one side run on grass (a car dropping two wheels off the road)
const track: any = { query: (x: number) => ({ i: 0, surface: process.env.HALF && x < 0 ? (process.env.HALF === 'gravel' ? 'gravel' : 'grass') : 'road', lat: 0, d: 0 }) };
const aidsOn = !process.argv.includes('noaids');
const car = new Vehicle(scene, vis, track, { steering: aidsOn, abs: aidsOn, tc: aidsOn });
car.arcade = process.argv.includes('arcade');
const pe: any = scene.getPhysicsEngine();
const FIXED = 1 / 120;
pe.setTimeStep(FIXED); // same fixed world step as the game (main.ts)

// keyboard simulation through the real Input class (keys pressed via fake events)
const listeners: Record<string, ((e: any) => void)[]> = {};
(globalThis as any).addEventListener = (t: string, f: any) => { (listeners[t] ??= []).push(f); };
Object.defineProperty(globalThis, 'navigator', { value: { getGamepads: () => [] }, configurable: true });
const input = new Input();
const press = (codes: string[]) => { for (const c of ['KeyW', 'KeyA', 'KeyS', 'KeyD']) listeners[codes.includes(c) ? 'keydown' : 'keyup']?.forEach(f => f({ code: c, preventDefault() {} })); };

function run(name: string, kmh: number, keys: string[], seconds = 1.5, later?: { at: number; keys: string[] }) {
  car.reset(new Vector3(0, 0.03, 0), 0, kmh / 3.6);
  input.reset(); press([]);
  const inp: Inputs = { throttle: 0, brake: 0, steer: 0 };
  // settle 0.25 s holding speed with no keys
  for (let k = 0; k < 30; k++) { inp.throttle = 0.0; inp.brake = 0; inp.steer = 0; car.preStep(FIXED, inp); pe._step(FIXED); car.postStep(FIXED); }
  const v0 = car.speed * 3.6;
  press(keys);
  let heading0 = Math.atan2(...(() => { const f = Vector3.TransformNormal(Vector3.Forward(), root.computeWorldMatrix(true)); return [f.x, f.z] as [number, number]; })());
  const out: string[] = [];
  let maxYaw = 0, t25 = -1, minYaw = Infinity, maxRear = 0, yaw10 = 0;
  const every = Number(process.env.EVERY ?? 30);
  for (let k = 0; k < seconds * 120; k++) {
    if (later && k === Math.round(later.at * 120)) press(later.keys);
    input.update(FIXED, car.speed * 3.6);
    inp.throttle = input.state.throttle; inp.brake = input.state.brake; inp.steer = input.state.steer;
    car.preStep(FIXED, inp); pe._step(FIXED); car.postStep(FIXED);
    const yaw = car.body.getAngularVelocity().y;
    if (Math.abs(yaw) > Math.abs(maxYaw)) maxYaw = yaw;
    if (k + 1 === 12) yaw10 = yaw;
    if (k >= 36 && car.speed > 8) minYaw = Math.min(minYaw, Math.abs(yaw));
    maxRear = Math.max(maxRear, Math.abs(car.wheels[2].slipA + car.wheels[3].slipA) / 2);
    const f = Vector3.TransformNormal(Vector3.Forward(), root.computeWorldMatrix(true));
    const dh = Math.atan2(f.x, f.z) - heading0;
    if (t25 < 0 && Math.abs(dh) > 5 * Math.PI / 180) t25 = (k + 1) / 120;
    if ((k + 1) % every === 0) out.push(`${((k + 1) / 120).toFixed(2)}s v=${(car.speed * 3.6).toFixed(0)} steerIn=${inp.steer.toFixed(2)} thr=${inp.throttle} brk=${inp.brake} wheel=${(car.steer * 180 / Math.PI).toFixed(1)}° yaw=${(yaw * 180 / Math.PI).toFixed(0)}°/s slipF=${(car.wheels[0].slipA * 180 / Math.PI).toFixed(1)}° slipR=${(car.wheels[2].slipA * 180 / Math.PI).toFixed(1)}° ABS=${car.absActive ? 1 : 0} TC=${car.tcActive ? 1 : 0} kR=${car.wheels[2].slipK.toFixed(3)} g=${(car as any).gear} head=${(dh * 180 / Math.PI).toFixed(0)}°`);
  }
  const f = Vector3.TransformNormal(Vector3.Forward(), root.computeWorldMatrix(true));
  const turned = (Math.atan2(f.x, f.z) - heading0) * 180 / Math.PI;
  console.log(`\n## ${name}: start ${v0.toFixed(0)} km/h, keys ${keys.join('+') || 'none'} -> turned ${turned.toFixed(0)}° in ${seconds}s, end ${(car.speed * 3.6).toFixed(0)} km/h, peak yaw ${(maxYaw * 180 / Math.PI).toFixed(0)}°/s, 5° heading after ${t25 < 0 ? 'never' : t25.toFixed(2) + 's'}, yaw at 0.1s ${(Math.abs(yaw10) * 180 / Math.PI).toFixed(0)}°/s, lowest yaw after 0.3s ${(minYaw === Infinity ? 0 : minYaw * 180 / Math.PI).toFixed(0)}°/s, max rear slip ${(maxRear * 180 / Math.PI).toFixed(1)}°`);
  if (process.argv.includes('v')) for (const l of out) console.log('   ' + l);
  return turned;
}

console.log(`aids ${aidsOn ? 'ON' : 'OFF'}`);
for (const k of [60, 120, 200]) run(`A at ${k}`, k, ['KeyA']);
run('W+A from 60', 60, ['KeyW', 'KeyA']);
run('W+A from 120', 120, ['KeyW', 'KeyA']);
run('S+A from 200 (trail braking)', 200, ['KeyS', 'KeyA']);
run('S+A from 120', 120, ['KeyS', 'KeyA']);
run('W+A+S from 120', 120, ['KeyW', 'KeyA', 'KeyS']);
run('W+A+S from 200', 200, ['KeyW', 'KeyA', 'KeyS']);
run('W+A from 20 (hairpin exit)', 20, ['KeyW', 'KeyA'], 2);
run('W from 20 (straight launch)', 20, ['KeyW'], 2);
run('W+D at 185, then S+D after 0.5s (braking mid-corner)', 185, ['KeyW', 'KeyD'], 1.5, { at: 0.5, keys: ['KeyS', 'KeyD'] });
