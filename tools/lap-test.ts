// Headless lap test: a keyboard-only driver (full A/D, W, S presses through the real Input class) laps the
// Marrowdale Ring layout on flat ground with the real Vehicle physics. Prints lap time, how far it ran wide and any spins.
// Usage: npm run lap   (aids on)  /  npm run lap -- noaids
import { NullEngine, Scene, Vector3, Mesh, TransformNode, HavokPlugin, PhysicsBody, PhysicsMotionType, PhysicsShapeBox, Quaternion } from '@babylonjs/core';
import HavokPhysics from '@babylonjs/havok';
import fs from 'node:fs';
import { Vehicle, MASK, Inputs } from '../src/vehicle';
import { Input } from '../src/input';
import { buildTrackData, ROAD_HALF, KERB_W } from '../src/track';
import { AutoDriver } from '../src/driver';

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
const T = buildTrackData(process.env.CIRCUIT);
const aidsOn = !process.argv.includes('noaids');
// 'holdw': keep W held while braking too (W+S together), as a player mashing keys might
const holdW = process.argv.includes('holdw');
const car = new Vehicle(scene, vis, T, { steering: aidsOn, abs: aidsOn, tc: aidsOn });
car.arcade = process.argv.includes('arcade');
const pe: any = scene.getPhysicsEngine();
const FIXED = 1 / 120;
pe.setTimeStep(FIXED); // same fixed world step as the game (main.ts)
const listeners: Record<string, ((e: any) => void)[]> = {};
(globalThis as any).addEventListener = (t: string, f: any) => { (listeners[t] ??= []).push(f); };
Object.defineProperty(globalThis, 'navigator', { value: { getGamepads: () => [] }, configurable: true });
const input = new Input();
const down = new Set<string>();
const key = (c: string, on: boolean) => { if (on === down.has(c)) return; if (on) down.add(c); else down.delete(c); listeners[on ? 'keydown' : 'keyup']?.forEach(f => f({ code: c, preventDefault() {} })); };

function lap(pace: number) {
  const auto = new AutoDriver(T, pace);
  const s0 = T.sample(0);
  car.reset(new Vector3(s0.x, 0.03, s0.z), Math.atan2(s0.tx, s0.tz), 0);
  input.reset(); for (const c of [...down]) key(c, false);
  const inp: Inputs = { throttle: 0, brake: 0, steer: 0 }, want: Inputs = { throttle: 0, brake: 0, steer: 0 };
  let scr = 0, bursts = 0, wasScr = false, scrMinV = 999, minPlank = 9, hint = 0, dist = 0, lastD = 0, t = 0, maxLat = 0, offs = 0, spins = 0, spun = false, worstAt = 0;
  while (t < 200) {
    root.computeWorldMatrix(true);
    const M = root.getWorldMatrix();
    const p = Vector3.TransformCoordinates(Vector3.Zero(), M), f = Vector3.TransformNormal(Vector3.Forward(), M);
    hint = auto.drive(p, f, car.fwdSpeed, hint, want);
    // a keyboard player: full keys only
    key('KeyA', want.steer < -0.25); key('KeyD', want.steer > 0.25);
    key('KeyW', holdW ? want.throttle > 0.3 || want.brake > 0.05 : want.throttle > 0.3 && want.brake === 0); key('KeyS', want.brake > 0.05 || (car.fwdSpeed < 0.5 && false));
    input.update(FIXED, car.speed * 3.6);
    inp.throttle = input.state.throttle; inp.brake = input.state.brake; inp.steer = input.state.steer;
    car.preStep(FIXED, inp); pe._step(FIXED); car.postStep(FIXED); t += FIXED;
    if (car.scrapeLevel > 0) { scr += FIXED; scrMinV = Math.min(scrMinV, car.speed * 3.6); if (!wasScr) bursts++; } wasScr = car.scrapeLevel > 0;
    minPlank = Math.min(minPlank, Vector3.TransformCoordinates(new Vector3(0, 0.06, -0.3), M).y);
    const q = T.query(p.x, p.z, hint);
    let dd = q.d - lastD; if (dd < -T.length / 2) dd += T.length; if (dd > T.length / 2) dd -= T.length; dist += dd; lastD = q.d;
    if (Math.abs(q.lat) > maxLat) { maxLat = Math.abs(q.lat); worstAt = q.d; }
    if (Math.abs(q.lat) > ROAD_HALF + KERB_W) offs += FIXED;
    const s = T.sample(q.d); const ang = Math.acos(Math.max(-1, Math.min(1, f.x * s.tx + f.z * s.tz)));
    if (ang > 1.0 && !spun) { spins++; spun = true; } else if (ang < 0.3) spun = false;
    if (process.env.DBG && Math.abs(t % (Number(process.env.DT) || 2)) < FIXED) console.log(`  t=${t.toFixed(0)} d=${q.d.toFixed(0)} dist=${dist.toFixed(0)} v=${(car.speed * 3.6).toFixed(0)} lat=${q.lat.toFixed(1)} keys=${[...down].join("+")} wheel=${(car.steer * 57.3).toFixed(1)} yaw=${(car.body.getAngularVelocity().y * 57.3).toFixed(0)} sF=${(car.wheels[0].slipA * 57.3).toFixed(1)} sR=${(car.wheels[2].slipA * 57.3).toFixed(1)} abs=${car.absActive ? 1 : 0}`);
    if (process.env.TYRES && Math.abs(t % 5) < FIXED) console.log(`  t=${t.toFixed(0)} v=${(car.speed * 3.6).toFixed(0)} tyres ${car.tyreT.map(x => x.toFixed(0)).join(' ')}`);
    if (dist >= T.length) break;
  }
  console.log(`pace ${pace}: ${dist >= T.length ? 'lap ' + t.toFixed(1) + ' s' : 'no lap in 200 s (' + dist.toFixed(0) + ' m)'}, widest ${maxLat.toFixed(1)} m from centre at ${worstAt.toFixed(0)} m (road edge ${ROAD_HALF} m, kerb to ${ROAD_HALF + KERB_W} m), ${offs.toFixed(1)} s off track, spins ${spins}; floor sparks ${scr.toFixed(1)} s in ${bursts} bursts (slowest ${scrMinV < 999 ? scrMinV.toFixed(0) : '-'} km/h), lowest plank ${(minPlank * 100).toFixed(1)} cm, parts off ${car.partsLost}`);
}
console.log(`aids ${aidsOn ? 'ON' : 'OFF'}${holdW ? ', W held while braking' : ''}`);
for (const p of (process.env.PACE ? [Number(process.env.PACE)] : [0.8, 0.92, 1.0, 1.15])) lap(p);
