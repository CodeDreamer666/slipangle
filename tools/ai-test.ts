// AI test with the real physics (npm run ai-test): every driver has the same base pace, personalities change mistakes
// and not speed, AI cars are damaged in real crashes, retire under the player's rules and are never put back, a
// repair the driver brought fixes the car once, and a stuck car backs out on its own.
import { NullEngine, Scene, Vector3, Mesh, TransformNode, HavokPlugin, PhysicsBody, PhysicsMotionType, PhysicsShapeBox, Quaternion } from '@babylonjs/core';
import HavokPhysics from '@babylonjs/havok';
import fs from 'node:fs';
import { Vehicle, MASK, Inputs } from '../src/vehicle';
import { buildTrackData, addWallColliders, ROAD_HALF, KERB_W } from '../src/track';
import { Race, RacingLine, AIDriver, RaceCar, DnfWatch, RACE_TOUGHNESS } from '../src/race';
import { traits } from '../src/personality';
import { DRIVERS } from '../src/teams';

let fails = 0, passes = 0;
const ok = (cond: boolean, what: string) => { if (cond) passes++; else { fails++; console.log('  FAIL ' + what); } };
const section = (s: string) => console.log(s);

const wasm = fs.readFileSync('node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm');
const hk = await HavokPhysics({ wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) } as any);
const scene = new Scene(new NullEngine());
scene.enablePhysics(new Vector3(0, -9.81, 0), new HavokPlugin(false, hk));
const pe: any = scene.getPhysicsEngine();
const FIXED = 1 / 120; pe.setTimeStep(FIXED);
const ground = new TransformNode('groundCol', scene);
const gb = new PhysicsBody(ground, PhysicsMotionType.STATIC, false, scene);
const gs = new PhysicsShapeBox(new Vector3(0, -0.5, 0), Quaternion.Identity(), new Vector3(20000, 1, 20000), scene);
gs.filterMembershipMask = MASK.GROUND; gb.shape = gs;
const T = buildTrackData(process.env.CIRCUIT);
addWallColliders(scene, T);
const line = new RacingLine(T);

let made = 0;
function makeCar(): Vehicle {
  const k = made++;
  const wheels = [0, 1, 2, 3].map(i => { const pivot = new TransformNode('p' + i, scene); const spin = new TransformNode('s' + i, scene); spin.parent = pivot; return { pivot, spin, meshes: [], arms: [], front: i < 2, left: i % 2 === 1 }; });
  const root = new Mesh('car' + k, scene); root.metadata = { carIdx: k };
  const vis: any = { root, body: new Mesh('b', scene), nose: new Mesh('n', scene), frontWing: new Mesh('fw', scene), rearWing: new Mesh('rw', scene), podL: new Mesh('pl', scene), podR: new Mesh('pr', scene), floor: new Mesh('fl', scene), cover: new Mesh('cv', scene), wheels, mats: {}, allMeshes: [] };
  return new Vehicle(scene, vis, T, { steering: true, abs: true, tc: true });
}
const none: Inputs = { throttle: 0, brake: 0, steer: 0 };
/** take a finished test's cars out of the world so they don't get in the next test's way */
const clear = (r: Race) => { for (const c of r.cars) { c.v.tidyLooseParts(0); c.v.body.dispose(); c.v.body.transformNode.setEnabled(false); } };
const step = (r: Race) => { r.preStep(FIXED, none); pe._step(FIXED); r.postStep(FIXED); };
const go = (r: Race) => { r.phase = 'go'; r.phaseT = 0; r.time = 0; };

section('same base pace for everyone');
{
  const ais = DRIVERS.slice(1).map((d, k) => new AIDriver(line, k + 1, traits(d.code)));
  ok(ais.every(a => a.mu === ais[0].mu && a.brakeMu === ais[0].brakeMu), 'every AI driver uses the same grip and braking');
  ok(ais.every(a => a.prof.every((v, i) => v === ais[0].prof[i])), 'every AI driver has the same speed plan round the lap');
  ok(!('pace' in DRIVERS[1]), 'drivers have no pace number any more');
  const a = new AIDriver(line, 1); a.setCar({ grip: 1.05 });
  const b = new AIDriver(line, 1); b.setCar({ grip: 0.89 });
  const sum = (p: Float32Array) => p.reduce((x, y) => x + y, 0);
  ok(sum(a.prof) > sum(b.prof), 'more tyre grip: faster plan (the same sum for every car)');
  const up = new AIDriver(line, 1); up.setCar({ power: 1.105, down: 1.12 });
  ok(sum(up.prof) > sum(ais[0].prof), 'upgrades make the plan faster');
  // solo laps: a careful driver and a reckless one lap in the same time on a clear track
  const laps: number[] = [];
  for (const code of ['CAS', 'ALB', 'TAK']) {
    const r = new Race(T, 2, line); const v = makeCar();
    const c = r.add({ name: code, code, num: 1, team: 0 }, v, true, 7);
    c.ai!.forceOff = 0;
    (c.ai as any).rollMistake = () => {};     // no mistakes here: this is about pace
    r.start([0]); go(r);
    const ends: number[] = [];
    while (r.time < 200 && !c.finished) { step(r); if (c.lapsDone > ends.length) ends.push(r.time); }
    laps.push(ends[1] - ends[0]);
    v.body.dispose(); v.body.transformNode.setEnabled(false);
  }
  ok(Math.max(...laps) - Math.min(...laps) < 0.1, `flying laps within 0.1 s whatever the personality (${laps.map(x => x.toFixed(2)).join(', ')} s)`);
}

section('mistakes come from consistency and the situation');
{
  // a spot about 60 m before a corner
  let d0 = 0;
  for (let i = 0; i < T.n; i += 5) { const a = new AIDriver(line, 1) as any; const b = a.nextBend(T.dist[i], 10, 140); if (b.at > 50 && b.at < 80) { d0 = T.dist[i]; break; } }
  const rate = (code: string, pressure: boolean, wet: number, damaged = false) => {
    const a = new AIDriver(line, 3, traits(code)) as any; a.wet = wet;
    const me: any = { d: d0, prog: 0, v: { bodyDamage: damaged ? 0.5 : 0, detached: new Set() } };
    a.profAt = (d: number, p?: Float32Array) => (p === a.brk ? 30 : 60);   // a corner with braking
    for (let k = 0; k < 40000; k++) { a.rolledUntil = -1e9; a.rollMistake(me, pressure); }
    return a.mistakes / 40000;
  };
  const steady = rate('CAS', false, 0), erratic = rate('ALB', false, 0);
  ok(erratic > steady * 3, `an inconsistent driver makes more mistakes (${(erratic * 100).toFixed(2)}% vs ${(steady * 100).toFixed(2)}% of corners)`);
  ok(steady > 0, 'even a very consistent driver makes the odd mistake');
  ok(rate('NAD', true, 0) > rate('NAD', false, 0) * 1.5, 'more mistakes under pressure');
  ok(rate('NAD', false, 1) > rate('NAD', false, 0) * 1.4, 'more mistakes on a very wet track');
  ok(rate('NAD', false, 0, true) > rate('NAD', false, 0) * 1.2, 'more mistakes with a damaged car');
  const a = new AIDriver(line, 3, traits('ALB')) as any; const me: any = { d: d0, prog: 0, v: { bodyDamage: 0, detached: new Set() } };
  a.profAt = (d: number, p?: Float32Array) => (p === a.brk ? 30 : 60);
  for (let k = 0; k < 20000; k++) { a.rolledUntil = -1e9; a.rollMistake(me, false); }
  ok(!a.mistakeLog.includes('loseControl'), 'no losing control on a dry track without pressure');
  ok(a.mistakeLog.includes('lateBrake') && a.mistakeLog.includes('missApex'), 'late braking and missed apexes both happen');
}

section('retirement rules (the same for the player and the AI)');
{
  const v = makeCar(); v.reset(new Vector3(T.px[10], 0.03, T.pz[10]), 0);
  const w = new DnfWatch();
  v.bodyDamage = 0.9; ok(w.check(v, FIXED, false) === 'the car is wrecked', 'wrecked at 90% body damage');
  v.bodyDamage = 0; v.detached.add('wFR' as any); ok(w.check(v, FIXED, false) === '', 'one wheel off: still running');
  v.detached.add('wRL' as any); ok(w.check(v, FIXED, false) === 'the car lost two wheels', 'out with two wheels off');
  v.detached.clear();
  v.vis.root.rotationQuaternion = Quaternion.RotationAxis(new Vector3(0, 0, 1), Math.PI);
  let why = ''; for (let t = 0; t < 3.2 && !why; t += FIXED) why = w.check(v, FIXED, false);
  ok(why === 'the car is on its side or upside down', 'out after 3 s upside down');
  v.vis.root.rotationQuaternion = Quaternion.Identity(); w.reset();
  why = ''; let t = 0; for (; t < 13 && !why; t += FIXED) why = w.check(v, FIXED, true);
  ok(why === 'the car is stuck' && t > 12, 'out after 12 s stuck while trying to move');
  w.reset(); why = ''; for (let t2 = 0; t2 < 13; t2 += FIXED) why = why || w.check(v, FIXED, false);
  ok(why === '', 'not "stuck" while the driver is not trying to move');
  v.body.dispose();
}

/** A race with one AI car, sent into the wall at a speed and angle. */
function crash(kmh: number, angleDeg: number, armed: boolean) {
  const r = new Race(T, 3, line); const v = makeCar();
  const c = r.add(DRIVERS[5], v, true, 11);
  c.repairArmed = armed;
  r.start([0]); go(r);
  for (let k = 0; k < 120 * 3; k++) step(r);        // drive off the grid
  let i = 0; for (let j = 0; j < T.n; j++) if (T.gravelL[j] === 0 && T.gravelR[j] === 0 && T.dist[j] > 1500) { i = j; break; }
  const nx = -T.tz[i], nz = T.tx[i]; const lat0 = T.barrierL[i] + 0.05 - 3;
  const a = angleDeg * Math.PI / 180; const dx = T.tx[i] * Math.cos(a) + nx * Math.sin(a), dz = T.tz[i] * Math.cos(a) + nz * Math.sin(a);
  v.reset(new Vector3(T.px[i] + nx * lat0, 0.03, T.pz[i] + nz * lat0), Math.atan2(dx, dz), kmh / 3.6, true);
  v.body.setLinearVelocity(new Vector3(dx, 0, dz).scale(kmh / 3.6));
  c.hint = i; c.lastD = T.dist[i]; c.d = T.dist[i];
  let maxDmg = 0, parts = 0, hidden = false;
  for (let k = 0; k < 120 * 10; k++) { step(r); maxDmg = Math.max(maxDmg, v.bodyDamage); parts = Math.max(parts, v.detached.size); if (c.hidden) hidden = true; }
  return { c, v, r, maxDmg, parts, hidden };
}

section('AI damage, retirement and repairs');
{
  const hard = crash(220, 50, false);
  ok(hard.c.v.damage && hard.c.v.toughness === RACE_TOUGHNESS, 'AI cars can be damaged, as hard as the player\'s car');
  ok(hard.parts > 0, `a big crash breaks parts off an AI car (${hard.parts} parts)`);
  ok(hard.c.out && hard.c.why !== '', `the wrecked AI car retires (${hard.c.why})`);
  ok(hard.hidden, 'a retired AI car is taken off the track a few seconds later');
  ok(hard.c.respawns === 0 && !('respawn' in hard.r), 'no AI car is ever put back on the track');
  ok(hard.r.cars.filter(c => c.pos === 1).length === 1 && hard.c.pos === 1, 'positions still work with a retired car');
  clear(hard.r);
  const fixed = crash(90, 45, true);
  if (process.env.DBG) console.log('  fixed', fixed.c.out, fixed.c.why, fixed.maxDmg, fixed.parts, fixed.v.bodyDamage, fixed.c.repairUsed);
  ok(fixed.c.repairUsed, 'an AI car that brought a repair uses it after a heavy hit');
  ok(fixed.v.bodyDamage < 0.6, `the repair fixed the car (body damage now ${(fixed.v.bodyDamage * 100).toFixed(0)}%)`);
  clear(fixed.r);
  const unfixed = crash(90, 45, false);
  ok(!unfixed.c.repairUsed && (unfixed.v.detached.size > 0 || unfixed.v.bodyDamage > 0.3 || unfixed.c.out), 'without a repair the damage stays');
  clear(unfixed.r);
  // damage costs the driver pace: its plan for the rest of the race is slower
  const r = new Race(T, 3, line); const v = makeCar(); const c = r.add(DRIVERS[3], v, true, 4);
  r.start([0]); go(r); for (let k = 0; k < 60; k++) step(r);
  const sum = (p: Float32Array) => p.reduce((x, y) => x + y, 0);
  const clean = sum(c.ai!.prof);
  v.bodyDamage = 0.5; v.aeroF = 0.35; for (let k = 0; k < 2; k++) step(r);
  if (process.env.DBG) console.log('  dmg', clean, sum(c.ai!.prof), v.bodyDamage, v.aeroF, r.time, c.ai!.react);
  ok(sum(c.ai!.prof) < clean * 0.98, 'a damaged AI car plans slower laps (less power and downforce)');
  clear(r);
  // a second big hit after the repair is not fixed again
  const again = crash(90, 45, true);
  again.c.pendingRepair = false; const usedBefore = again.c.repairUsed;
  again.v.onBodyDamage?.(0.6);
  ok(usedBefore && !again.c.pendingRepair, 'a repair works once per race');
  clear(again.r);
}

section('a stuck AI car backs out');
{
  const r = new Race(T, 3, line); const v = makeCar(); const c = r.add(DRIVERS[8], v, true, 9);
  r.start([0]); go(r);
  for (let k = 0; k < 120 * 3; k++) step(r);
  // nose against the wall, pointing at it
  let i = 0; for (let j = 0; j < T.n; j++) if (T.gravelL[j] === 0 && T.gravelR[j] === 0 && T.dist[j] > 1500) { i = j; break; }
  const nx = -T.tz[i], nz = T.tx[i]; const lat0 = T.barrierL[i] - 3.2;
  const a = 75 * Math.PI / 180; const dx = T.tx[i] * Math.cos(a) + nx * Math.sin(a), dz = T.tz[i] * Math.cos(a) + nz * Math.sin(a);
  v.reset(new Vector3(T.px[i] + nx * lat0, 0.03, T.pz[i] + nz * lat0), Math.atan2(dx, dz), 0, true);
  c.hint = i; c.lastD = T.dist[i]; c.d = T.dist[i];
  if (process.env.DBG) console.log('  before stuck', v.bodyDamage, c.out, c.why, [...v.detached]);
  const p0 = v.vis.root.position.clone(); let minFwd = 0; const prog0 = c.prog;
  for (let k = 0; k < 120 * 12; k++) { step(r); minFwd = Math.min(minFwd, v.fwdSpeed); if (process.env.DBG && k % 30 === 0) console.log(`  t=${r.time.toFixed(1)} v=${v.fwdSpeed.toFixed(1)} lat=${c.lat.toFixed(1)} prog=${c.prog.toFixed(0)} in=${r.inputs[0].throttle.toFixed(1)}/${r.inputs[0].brake.toFixed(1)}/${r.inputs[0].steer.toFixed(1)} rev=${v.reverse} out=${c.out} ${c.why}`); }
  ok(c.ai!.reversals > 0 && minFwd < -0.5, `the car reversed away from the wall (${c.ai!.reversals} times)`);
  ok(!c.out && c.prog - prog0 > 50, `and drove on (${(c.prog - prog0).toFixed(0)} m further round, ${Vector3.Distance(p0, v.vis.root.position).toFixed(0)} m away)`);
  clear(r);
}

section('AI cars drive round a player who stays on the grid');
{
  // the player's car sits on pole and never moves: the AI cars behind it must go round, not queue or give up
  const r = new Race(T, 3, line);
  const n = 8;
  const cs = DRIVERS.slice(0, n).map((d, i) => r.add(d, makeCar(), i > 0, i + 1));
  r.start(cs.map((_, i) => i));
  for (let k = 0; k < 120 * 12 && r.phase !== 'go'; k++) step(r);
  for (let k = 0; k < 120 * 45; k++) { step(r); if (process.env.DBG && k % 120 === 0) console.log(`  t=${r.time.toFixed(0)} parked lat=${cs[0].lat.toFixed(1)} d=${cs[0].d.toFixed(0)} v=${cs[0].spd.toFixed(1)}`); if (process.env.DBGCAR && k % 60 === 0) { const c = cs.find(x => x.driver.code === process.env.DBGCAR)!; console.log(`  t=${r.time.toFixed(1)} ${c.driver.code} d=${c.d.toFixed(0)} lat=${c.lat.toFixed(1)} v=${(c.spd * 3.6).toFixed(0)} in=${r.inputs[c.idx].throttle.toFixed(2)}/${r.inputs[c.idx].brake.toFixed(2)}/${r.inputs[c.idx].steer.toFixed(2)} ${c.ai!.dbg}`); } }
  const me = cs[0], ais = cs.slice(1);
  if (process.env.DBG) console.log(`  parked car lat ${me.lat.toFixed(1)} d ${me.d.toFixed(0)} dmg ${me.v.bodyDamage.toFixed(2)}`);
  const past = ais.filter(c => !c.out && c.prog > me.prog + 300);
  if (process.env.DBG || past.length < ais.length) for (const c of ais) console.log(`  ${c.driver.code} prog=${c.prog.toFixed(0)} out=${c.out} ${c.why} reversals=${c.ai!.reversals} detours=${c.ai!.detours}`);
  ok(past.length === ais.length, `every AI car got past the parked car and drove on (${past.length} of ${ais.length})`);
  ok(ais.every(c => !c.out), 'no AI car retired as stuck behind it');
  ok(ais.every(c => c.ai!.reversals === 0), 'no AI car had to back out');
  ok(Math.abs(me.lat) < ROAD_HALF + KERB_W, 'the parked car was not pushed off the track');
  clear(r);
}

console.log(`\n${passes} passed, ${fails} failed`);
if (fails) process.exit(1);
