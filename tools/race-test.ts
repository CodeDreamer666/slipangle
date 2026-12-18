// Headless race test: 20 cars (all AI-driven here, the player's slot too) race on the Marrowdale Ring layout with the
// real Vehicle physics and the real race/AI code. Prints solo lap times, then a full race: finishing order, best laps,
// car-to-car contacts, mistakes, retirements, time off the road and how long a physics step takes. Every driver has
// the same base pace; AI cars take damage and retire like the player's (DAMAGE=0 turns damage off).
// Usage: npm run race            (solo laps + a 3-lap race)
//        npm run race -- solo    (solo laps only)       RACE_LAPS=1 npm run race
import { NullEngine, Scene, Vector3, Mesh, TransformNode, HavokPlugin, PhysicsBody, PhysicsMotionType, PhysicsShapeBox, Quaternion } from '@babylonjs/core';
import HavokPhysics from '@babylonjs/havok';
import fs from 'node:fs';
import { Vehicle, MASK, Inputs } from '../src/vehicle';
import { buildTrackData, ROAD_HALF, KERB_W } from '../src/track';
import { Race, RacingLine, AIDriver, RaceCar, RACE_TOUGHNESS } from '../src/race';
import { traits } from '../src/personality';
import { DRIVERS } from '../src/teams';
// SEED=n makes a run repeatable (Math.random drives the AI's small variations and the start-light delay)
if (process.env.SEED) { let a = Number(process.env.SEED) >>> 0; Math.random = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const wasm = fs.readFileSync('node_modules/@babylonjs/havok/lib/esm/HavokPhysics.wasm');
const hk = await HavokPhysics({ wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) } as any);
const engine = new NullEngine();
const scene = new Scene(engine);
scene.enablePhysics(new Vector3(0, -9.81, 0), new HavokPlugin(false, hk));
const pe: any = scene.getPhysicsEngine();
const FIXED = 1 / 120;
pe.setTimeStep(FIXED);
const ground = new TransformNode('groundCol', scene);
const gb = new PhysicsBody(ground, PhysicsMotionType.STATIC, false, scene);
const gs = new PhysicsShapeBox(new Vector3(0, -0.5, 0), Quaternion.Identity(), new Vector3(20000, 1, 20000), scene);
gs.filterMembershipMask = MASK.GROUND; gb.shape = gs;

const T = buildTrackData(process.env.CIRCUIT);
const t0 = performance.now();
const line = new RacingLine(T);
console.log(`racing line built in ${(performance.now() - t0).toFixed(0)} ms; widest ${Math.max(...Array.from(line.lat).map(Math.abs)).toFixed(1)} m from centre`);

let made = 0;
function makeCar(): Vehicle {
  const k = made++;
  const wheels = [0, 1, 2, 3].map(i => { const pivot = new TransformNode('p' + i, scene); const spin = new TransformNode('s' + i, scene); spin.parent = pivot; return { pivot, spin, meshes: [], arms: [], front: i < 2, left: i % 2 === 1 }; });
  const root = new Mesh('car' + k, scene); root.metadata = { carIdx: k };
  const vis: any = { root, body: new Mesh('b', scene), nose: new Mesh('n', scene), frontWing: new Mesh('fw', scene), rearWing: new Mesh('rw', scene), podL: new Mesh('pl', scene), podR: new Mesh('pr', scene), floor: new Mesh('fl', scene), cover: new Mesh('cv', scene), wheels, mats: {}, allMeshes: [] };
  const v = new Vehicle(scene, vis, T, { steering: true, abs: true, tc: true });
  v.damage = process.env.DAMAGE !== '0'; v.toughness = RACE_TOUGHNESS;
  return v;
}

// ---------------- solo laps: one car, clear track
if (!process.argv.includes('race')) {
  const v = makeCar();
  const offs = (process.env.OFFS ?? '').split(',').filter(x => x).map(Number);
  for (const [code, fo] of offs.length ? offs.map(o => ['LIN', o]) : [['CAS', null], ['ALB', null]] as [string, number | null][]) {
    const ai = new AIDriver(line, 1, traits(code)); ai.forceOff = fo;
    const r = new Race(T, 2, line);
    const c = r.add({ name: 'solo', code, num: 1, team: 0 }, v, true, 1);
    c.ai = ai;
    r.start([0]); r.phase = 'go'; r.time = 0;
    let off = 0, maxLat = 0, worstD = 0, worstV = 0;
    const lapEnds: number[] = [];
    while (r.time < 2.5 * T.length / 50 + 20 && !c.finished) {
      r.preStep(FIXED, { throttle: 0, brake: 0, steer: 0 }); pe._step(FIXED); r.postStep(FIXED);
      if (process.env.D0 && c.d > Number(process.env.D0) && c.d < Number(process.env.D1) && Math.round(r.time * 120) % 12 === 0) console.log(`  t=${r.time.toFixed(2)} d=${c.d.toFixed(0)} lat=${c.lat.toFixed(1)} v=${(c.spd * 3.6).toFixed(0)} in=${r.inputs[c.idx].throttle.toFixed(2)}/${r.inputs[c.idx].brake.toFixed(2)}/${r.inputs[c.idx].steer.toFixed(2)} ${c.ai!.dbg}`);
      if (Math.abs(c.lat) > ROAD_HALF + KERB_W) off += FIXED;
      if (Math.abs(c.lat) > maxLat) { maxLat = Math.abs(c.lat); worstD = c.d; worstV = c.spd; }
      if (c.lapsDone > lapEnds.length) lapEnds.push(r.time);
    }
    console.log(`solo ${code}${fo !== null ? ' offset ' + fo + ' m' : ''}: lap 1 (standing start) ${lapEnds[0]?.toFixed(2)} s, lap 2 ${(lapEnds[1] - lapEnds[0]).toFixed(2)} s, widest ${maxLat.toFixed(1)} m at ${worstD.toFixed(0)} m (${(worstV * 3.6).toFixed(0)} km/h), ${off.toFixed(1)} s off track, mistakes ${ai.mistakes}`);
  }
  v.body.dispose();
}

// ---------------- full race
if (!process.argv.includes('solo')) {
  const laps = Number(process.env.RACE_LAPS) || 3;
  const race = new Race(T, laps, line);
  const cars: RaceCar[] = [];
  for (let i = 0; i < 20; i++) {
    const v = makeCar();
    const c = race.add(DRIVERS[i], v, !(i === 0 && process.env.PLAYER), i + 1);   // PLAYER=1: slot 0 is a player who never moves
    if (process.env.REPAIRS) c.repairArmed = true;   // REPAIRS=1: every car brings a repair
    cars.push(c);
  }
  // player's slot: drive it with an AI at full pace as a stand-in
  const contacts: { t: number; a: string; b: string; imp: number }[] = [];
  cars.forEach(c => {
    c.v.onCarHit = (o, imp) => {
      const b = cars.find(x => (x.v.vis.root.metadata as any).carIdx === o)!;
      if (c.idx < b.idx && process.env.DBG) console.log(`  hit t=${race.time.toFixed(1)} ${c.driver.code}(d=${c.d.toFixed(0)},lat=${c.lat.toFixed(1)},v=${(c.spd*3.6).toFixed(0)}) ${b.driver.code}(d=${b.d.toFixed(0)},lat=${b.lat.toFixed(1)},v=${(b.spd*3.6).toFixed(0)}) ${(imp/800).toFixed(1)} m/s`);
      if (c.idx < b.idx) contacts.push({ t: race.time, a: c.driver.code, b: b.driver.code, imp });
    };
  });
  // grid: shuffled by a fixed pattern so fast and slow drivers are mixed (player in 10th)
  const order = [6, 2, 16, 4, 10, 14, 7, 3, 8, 0, 18, 1, 5, 13, 11, 9, 15, 12, 17, 19];
  if (process.env.POLE) { order.splice(order.indexOf(0), 1); order.unshift(0); }   // POLE=1: the player starts first
  if (process.env.PARK) {
    // same as the game between races: cars parked as static bodies far away, then woken up for the start
    cars.forEach((c, i) => { c.v.reset(new Vector3(6000 + i * 40, 2, 6000), 0); c.v.body.setMotionType(PhysicsMotionType.STATIC); });
    for (let k = 0; k < 60; k++) pe._step(FIXED);
    cars.forEach(c => c.v.body.setMotionType(PhysicsMotionType.DYNAMIC));
  }
  race.start(order);
  const offT = new Array(20).fill(0); const wasOff = new Array(20).fill(false);
  let steps = 0, stepMs = 0, overtakes = 0;
  let prevPos = cars.map(c => c.pos);
  const posLog: string[] = [];
  // PLAYER_THR=x: the player's car holds that much throttle and never steers (a beginner who drives into a wall)
  const noInput: Inputs = { throttle: Number(process.env.PLAYER_THR ?? 0), brake: 0, steer: 0 };
  while (race.time < laps * Math.max(110, T.length / 35) + 60) {
    const a = performance.now();
    race.preStep(FIXED, noInput); pe._step(FIXED); race.postStep(FIXED);
    stepMs += performance.now() - a; steps++;
    if (race.phase !== 'go' && race.phase !== 'done') continue;
    // RETIRE=t: the player's slot retires (DNF) t seconds into the race
    if (process.env.RETIRE && !cars[0].out && race.time > Number(process.env.RETIRE)) { race.retire(cars[0], 'test'); console.log(`  ${cars[0].driver.code} retires at t=${race.time.toFixed(1)} in P${cars[0].pos}`); }
    if (process.env.DBGCAR && steps % 15 === 0) { const c = cars.find(x => x.driver.code === process.env.DBGCAR)!; if (race.time > Number(process.env.T0 ?? 0) && race.time < Number(process.env.T1 ?? 999)) console.log(`  ${c.driver.code} t=${race.time.toFixed(2)} d=${c.d.toFixed(0)} lat=${c.lat.toFixed(1)} v=${(c.spd * 3.6).toFixed(0)} in=${race.inputs[c.idx].throttle.toFixed(2)}/${race.inputs[c.idx].brake.toFixed(2)}/${race.inputs[c.idx].steer.toFixed(2)} ${c.ai!.dbg}`); }
    cars.forEach((c, i) => {
      const isOff = Math.abs(c.lat) > ROAD_HALF + KERB_W;
      if (isOff) { if (process.env.DBG && !wasOff[i]) console.log(`  off: t=${race.time.toFixed(1)} ${c.driver.code} d=${c.d.toFixed(0)} lat=${c.lat.toFixed(1)} v=${(c.spd * 3.6).toFixed(0)} km/h near: ${cars.filter(o => o !== c && Math.abs(((o.d - c.d + 1.5 * T.length) % T.length) - T.length / 2) < 15).map(o => o.driver.code + '(' + (((o.d - c.d + 1.5 * T.length) % T.length) - T.length / 2).toFixed(0) + ',' + o.lat.toFixed(1) + ')').join(' ')}`); offT[i] += FIXED; }
      wasOff[i] = isOff;
    });
    const pos = cars.map(c => c.pos);
    // count a pass when two cars swap places (ignoring swaps caused by finishing)
    for (let i = 0; i < 20; i++) for (let j = 0; j < 20; j++) if (prevPos[i] > prevPos[j] && pos[i] < pos[j] && !cars[i].finished && !cars[j].finished) overtakes++;
    prevPos = pos;
    if (steps % (120 * 15) === 0) posLog.push(`t=${race.time.toFixed(0)}s: ` + cars.slice().sort((x, y) => x.pos - y.pos).slice(0, 6).map(c => c.driver.code).join(' '));
    if (cars.every(c => c.finished || c.out)) break;
  }
  console.log(`\nRACE ${laps} laps, 20 cars. Start order: ${order.map(i => DRIVERS[i].code).join(' ')}`);
  for (const l of posLog) console.log('  ' + l);
  const res = cars.slice().sort((x, y) => x.pos - y.pos);
  const winner = res[0];
  for (const c of res) {
    const t = c.out ? `OUT ${c.why.replace('the car ', '')}` : c.finished ? (c === winner ? fmt(c.finishT) : '+' + (c.finishT - winner.finishT).toFixed(1) + ' s') : `DNF (${(c.prog / T.length).toFixed(2)} laps)`;
    const tr = traits(c.driver.code), ai = c.ai ?? { mistakes: 0, mistakeLog: [], reversals: 0 } as any;
    const dmg = `dmg ${(c.v.bodyDamage * 100).toFixed(0)}%${c.v.detached.size ? ` -${c.v.detached.size} parts` : ''}${c.repairUsed ? ' repaired' : ''}`;
    console.log(`  P${String(c.pos).padStart(2)} ${c.driver.code} A${(tr.agg * 100).toFixed(0)}/D${(tr.def * 100).toFixed(0)}/C${(tr.con * 100).toFixed(0)}  ${t.padEnd(18)} best ${fmt(c.bestLap)}  off ${offT[c.idx].toFixed(1)} s  mistakes ${ai.mistakes}${ai.mistakes ? ' (' + ai.mistakeLog.join(',') + ')' : ''}  backed out ${ai.reversals}  went round ${ai.detours ?? 0}  ${dmg}  grid P${order.indexOf(c.idx) + 1}`);
  }
  // group contact events into incidents: same pair, less than 1.5 s apart
  const inc: { a: string; b: string; t0: number; t1: number; imp: number; n: number }[] = [];
  for (const x of contacts) {
    const o = inc.find(i => i.a === x.a && i.b === x.b && x.t - i.t1 < 1.5);
    if (o) { o.t1 = x.t; o.imp = Math.max(o.imp, x.imp); o.n++; } else inc.push({ a: x.a, b: x.b, t0: x.t, t1: x.t, imp: x.imp, n: 1 });
  }
  const hard = inc.filter(x => x.imp > 2400);
  console.log(`finished ${cars.filter(c => c.finished).length}/20; overtakes ${overtakes}; car-to-car incidents ${inc.length} (hard ones, > 3 m/s: ${hard.length}); retired ${cars.filter(c => c.out).length}; mistakes ${cars.reduce((a, c) => a + (c.ai?.mistakes ?? 0), 0)}; repairs used ${cars.filter(c => c.repairUsed).length}`);
  for (const x of inc.slice(0, 12)) console.log(`  contact t=${x.t0.toFixed(1)}-${x.t1.toFixed(1)} ${x.a}-${x.b} ${(x.imp / 800).toFixed(1)} m/s x${x.n}`);
  console.log(`physics step with 20 cars: ${(stepMs / steps).toFixed(3)} ms average (${steps} steps) -> ${(stepMs / steps * 120 / 10).toFixed(1)} % of one CPU core at 120 steps/s`);
}
function fmt(t: number) { if (!isFinite(t)) return '-'; const m = Math.floor(t / 60); return `${m}:${(t - m * 60).toFixed(3).padStart(6, '0')}`; }
