// Race mode core: racing line, AI drivers, grid, start lights, positions and finish. No DOM here, so the headless
// race test (tools/race-test.ts) runs exactly this code.
import { Vector3, Quaternion, PhysicsMotionType } from '@babylonjs/core';
import { Track, ROAD_HALF, KERB_W } from './track';
import { Vehicle, Inputs, steerLock } from './vehicle';
import { CAR } from './carModel';
import { Driver } from './teams';
import { traits, MISTAKES } from './personality';
import { seeded } from './tyres';

const G = 9.81;
const KA0 = 1.225 * 4.6 / (2 * 800);  // downforce per kg per (m/s)^2 — same numbers as the car (CLA 4.6, 800 kg)
const KD = 1.225 * 1.30 / (2 * 800);  // drag
const LINE_W = ROAD_HALF - 0.75;      // racing line may put the outer wheels onto the kerb edge
const LANE_W = ROAD_HALF - 0.95;      // limit for overtaking lines
const CAR_LEN = 5.6, CAR_WID = 2.0;
const PASS_MAX = 4.5;                 // furthest a passing move may take a car from the racing line (m)
// the steering help caps the turn rate at about this much sideways grip; keep a margin under it so the AI can still correct
const AID_MU = 1.05 * 1.75 * Number((globalThis as any).process?.env?.AID_M || 0.94), AID_KA = 0.6 * 4.6 / 800;
// the most sideways pull the car really holds in long fast corners (m/s^2 at full grip). The downforce sums say
// a 200 m bend is flat out at 330 km/h, but the tyres let go well before that
const ALAT = Number((globalThis as any).process?.env?.AI_ALAT) || 31;
const latV = (k: number, mu: number) => k < 1e-6 ? 97 : Math.sqrt(ALAT * Math.min(1, mu / 1.84) / k);
const aidV = (k: number) => { const den = k - AID_MU * AID_KA; return den <= 1e-6 ? 97 : Math.sqrt(AID_MU * G / den); };


const wrap = (x: number, L: number) => { x %= L; if (x > L / 2) x -= L; if (x < -L / 2) x += L; return x; };
const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);

/** Minimum-curvature racing line across the track width, as a lateral offset per track point (+ = left). */
export class RacingLine {
  lat: Float32Array; k: Float32Array; n: number;
  constructor(public T: Track, given?: Float32Array) {
    const n = T.n; this.n = n;
    const lat = given ?? new Float32Array(n);
    if (!given) this.optimise(lat);
    this.lat = lat;
    // signed curvature of the line itself (circle through points 4 apart), lightly smoothed
    const x = (i: number) => T.px[i] - T.tz[i] * lat[i], z = (i: number) => T.pz[i] + T.tx[i] * lat[i];
    const raw = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = (i - 4 + n) % n, b = (i + 4) % n;
      const ax = x(a), az = z(a), bx = x(i), bz = z(i), cx = x(b), cz = z(b);
      const cr = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
      const d = Math.hypot(bx - ax, bz - az) * Math.hypot(cx - bx, cz - bz) * Math.hypot(cx - ax, cz - az);
      raw[i] = d > 1e-6 ? 2 * cr / d : 0;
    }
    this.k = new Float32Array(n);
    for (let i = 0; i < n; i++) { let s = 0; for (let j = -3; j <= 3; j++) s += raw[(i + j + n) % n]; this.k[i] = s / 7; }
  }
  private optimise(lat: Float32Array) {
    const T = this.T, n = this.n;
    // Minimum-curvature line: start with the shortest path (pull each point toward the middle of its neighbours),
    // then relax the bending (each point toward where a smooth curve through its neighbours puts it), always inside
    // the track edges. Gives outside-inside-outside through bends and the widest arc through long ones.
    const P = (i: number) => { i = (i + n) % n; return [T.px[i] - T.tz[i] * lat[i], T.pz[i] + T.tx[i] * lat[i]]; };
    const relax = (i: number, mx: number, mz: number, w: number) => {
      const l = -(mx - T.px[i]) * T.tz[i] + (mz - T.pz[i]) * T.tx[i];
      lat[i] = clamp(lat[i] + (l - lat[i]) * w, -LINE_W, LINE_W);
    };
    for (const k of [40, 20, 10]) for (let it = 0; it < 80; it++) for (let i = 0; i < n; i++) {
      const a = P(i - k), b = P(i + k); relax(i, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0.7);
    }
    for (const k of [24, 14, 8, 5, 3]) for (let it = 0; it < 220; it++) for (let i = 0; i < n; i++) {
      const a = P(i - k), b = P(i + k), a2 = P(i - 2 * k), b2 = P(i + 2 * k);
      relax(i, (4 * (a[0] + b[0]) - a2[0] - b2[0]) / 6, (4 * (a[1] + b[1]) - a2[1] - b2[1]) / 6, 0.35);
    }
  }
  /** lateral offset of the line at track distance d (interpolated) */
  latAt(d: number): number {
    const T = this.T; const L = T.length; d = ((d % L) + L) % L;
    const s = T.sample(d); const i = s.i, j = (i + 1) % T.n;
    const seg = (j === 0 ? L : T.dist[j]) - T.dist[i]; const t = seg > 0 ? (d - T.dist[i]) / seg : 0;
    return this.lat[i] + (this.lat[j] - this.lat[i]) * t;
  }
  /** Speed the car can hold on the line at each point, for a driver using `mu` of grip. */
  profile(mu: number, brakeMu: number, accel = true, car: { down: number; power: number } = { down: 1, power: 1 }): Float32Array {
    const KA = KA0 * car.down;
    const T = this.T, n = T.n; const v = new Float32Array(n);
    const ds = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const x0 = T.px[i] - T.tz[i] * this.lat[i], z0 = T.pz[i] + T.tx[i] * this.lat[i];
      const x1 = T.px[j] - T.tz[j] * this.lat[j], z1 = T.pz[j] + T.tx[j] * this.lat[j];
      ds[i] = Math.hypot(x1 - x0, z1 - z0);
    }
    for (let i = 0; i < n; i++) {
      let k = 0; for (let j = -2; j <= 2; j++) k = Math.max(k, Math.abs(this.k[(i + j + n) % n]));
      const den = k - mu * KA;
      v[i] = Math.min(den <= 1e-6 ? 97 : Math.min(97, Math.sqrt(mu * G / den)), aidV(k) * Math.sqrt(Math.min(1, mu / 1.84)), latV(k, mu));
    }
    // braking pass (backwards): grip left over from cornering, plus drag
    for (let pass = 0; pass < 2; pass++) for (let s = 2 * n - 1; s >= 0; s--) {
      const i = s % n, j = (i + 1) % n;
      const vj = v[j]; const aTot = brakeMu * (G + KA * vj * vj);
      const aLat = vj * vj * Math.abs(this.k[j]);
      const aLong = Math.sqrt(Math.max(0, aTot * aTot - aLat * aLat)) * 0.92 + KD * vj * vj;
      v[i] = Math.min(v[i], Math.sqrt(vj * vj + 2 * aLong * ds[i]));
    }
    if (!accel) return v;
    // acceleration pass (forwards): engine power and rear grip
    for (let pass = 0; pass < 2; pass++) for (let s = 0; s < 2 * n; s++) {
      const i = s % n, j = (i + 1) % n; const vi = v[i];
      const aTot = mu * (G + KA * vi * vi) * 0.62;
      const aLat = vi * vi * Math.abs(this.k[i]);
      const aGrip = Math.sqrt(Math.max(0, aTot * aTot - aLat * aLat));
      const aPow = 0.93 * 746000 * car.power / (800 * Math.max(vi, 6));
      const acc = Math.max(0.5, Math.min(aGrip, aPow) - KD * vi * vi);
      v[j] = Math.min(v[j], Math.sqrt(vi * vi + 2 * acc * ds[i]));
    }
    return v;
  }
}
export interface RaceCar {
  idx: number;
  driver: Driver;
  v: Vehicle;
  ai: AIDriver | null;
  // tracking (updated every physics step)
  hint: number; d: number; lat: number; spd: number; heading: number; trackHeading: number;
  stillT: number;        // seconds spent (nearly) stopped since the green light: a stalled car, not one getting away
  prog: number;          // metres covered since the start line (negative on the grid)
  lastD: number;
  finished: boolean; finishT: number;
  /** Out of the race (DNF): the car is wrecked or stuck. outT is when it retired, why says what happened. */
  out: boolean; outT: number; why: string;
  /** a retired AI car is taken off the track a few seconds after it stops */
  hidden: boolean;
  pos: number;           // 1-based position
  bestLap: number; lastLap: number; lapStart: number; lapsDone: number;
  stuckT: number; respawns: number; contacts: number;
  /** the same retirement rules for every car */
  dnf: DnfWatch;
  /** Grand Prix repair: armed if the driver brought one; it fixes the car once, the first time it is badly hurt. */
  repairArmed: boolean; repairUsed: boolean; pendingRepair: boolean;
}

/** The car's own numbers the driver plans with: tyre and weather grip, and its engine, aero and brake upgrades. */
export interface CarSpec { grip: number; power: number; down: number; brake: number; }
/** What the car carries into a race (the vehicle's multipliers). */
export interface CarFit { gripMul: number; powerMul?: number; downMul?: number; dragUp?: number; brakeMul?: number; shiftDip?: number; }

/** Retirement, the same for the player and the AI: out when the car is wrecked, lost two wheels, has been upside
 *  down or on its side for 3 s, or cannot move for 12 s while the driver presses gas or brake. There is no reset. */
export class DnfWatch {
  flipT = 0; stuckT = 0;
  reset() { this.flipT = 0; this.stuckT = 0; }
  /** Returns why the car is out, or '' if it is still running. */
  check(v: Vehicle, dt: number, trying: boolean): string {
    const wheelsOff = (['wFR', 'wFL', 'wRR', 'wRL'] as const).filter(k => v.detached.has(k)).length;
    const q = v.vis.root.rotationQuaternion; const up = q ? 1 - 2 * (q.x * q.x + q.z * q.z) : 1;
    this.flipT = up < 0.3 ? this.flipT + dt : 0;
    this.stuckT = v.speed < 1.5 && trying ? this.stuckT + dt : 0;
    return v.bodyDamage >= 0.9 ? 'the car is wrecked' : wheelsOff >= 2 ? 'the car lost two wheels'
      : this.flipT > 3 ? 'the car is on its side or upside down' : this.stuckT > 12 ? 'the car is stuck' : '';
  }
}

const MU0 = Number((globalThis as any).process?.env?.AI_MU) || 1.84;    // every driver uses the whole grip of the car
const BMU0 = Number((globalThis as any).process?.env?.AI_BMU) || 1.66;
type Mistake = '' | 'lateBrake' | 'missApex' | 'loseControl';

/** One AI driver: follows the racing line at the car's full pace, races other cars in its own style (aggression,
 *  defensiveness, consistency) and gets itself out of trouble. Every driver has the same base pace: only the car
 *  (upgrades, tyres, damage), traffic and mistakes make one faster than another. */
export class AIDriver {
  prof: Float32Array;
  brk: Float32Array;
  off = 0; offTarget = 0;       // lateral shift from the racing line (m, + = left)
  passing: RaceCar | null = null;   // the car I am attacking
  passSide = 1; moving = false; switched = false;   // which side I go for, whether I have pulled out, cut back once
  private shutT = 0; private holdUntil = -1;         // how long the gap has been shut; keep my lane until then
  lastDefend = -10; defendOff = 0; waitRejoin = false; waitT = 0;
  mu = MU0; brakeMu = BMU0; ka = KA0;
  /** the car as fitted for this race; damage is taken off this while racing */
  base: CarSpec = { grip: 1, power: 1, down: 1, brake: 1 };
  private dmgKey = '';
  dbg = '';
  forceOff: number | null = null; // tests only: drive a fixed distance off the racing line
  react: number;
  agg: number; def: number; con: number;
  /** wetness of the track, 0 (dry) to 1 (very wet): set by the race, makes mistakes likelier */
  wet = 0;
  // ---- mistakes: rolled once per corner, from consistency and the situation
  mistakes = 0; mistakeLog: Mistake[] = [];
  private rolledUntil = -1e9; private mistake: Mistake = ''; private bendStart = 0; private bendEnd = 0; private bendSide = 0;
  private loseUntil = -1;
  // ---- getting unstuck: back away from a wall, then drive on
  private slowT = 0; private revUntil = -1; reversals = 0;
  // ---- going round a stopped or crawling car (a crash, a spin, a player who has not set off)
  detour: RaceCar | null = null; detourSide = 0; detours = 0;
  /** true while the driver is only waiting behind traffic (not stuck, not trying to move) */
  waiting = false;
  private rand: () => number;

  constructor(public line: RacingLine, seed: number, t: { agg: number; def: number; con: number } = { agg: 0.6, def: 0.6, con: 0.7 }) {
    this.agg = t.agg; this.def = t.def; this.con = t.con;
    this.rand = seeded(Math.floor(seed * 7919) + 17);
    // reaction at the start: steadier drivers get away more cleanly
    this.react = 0.16 + (1 - this.con) * 0.12 + this.rand() * 0.04;
    this.prof = this.brk = new Float32Array(0);
    this.refit(0, 1, 1, 4);
  }
  /** Fit the car for this race (tyre and weather grip, upgrades). The same for every driver. */
  setCar(spec: Partial<CarSpec>) {
    Object.assign(this.base, spec); this.dmgKey = ''; this.refit(0, 1, 1, 4);
  }
  /** Old name kept for callers that only change the grip. */
  setGrip(g: number) { this.setCar({ grip: g }); }
  /** Recompute the speed plan for the car as it is now: damage costs power, downforce and grip. */
  private refit(bd: number, aeroF: number, aeroR: number, wheels: number) {
    const b = this.base;
    const aeroBal = 1 - 0.15 * Math.abs(aeroF - aeroR);
    this.mu = MU0 * b.grip * aeroBal * (wheels < 4 ? 0.6 : 1);
    this.brakeMu = BMU0 * b.grip * (1 + 0.3 * (b.brake - 1)) * aeroBal * (wheels < 4 ? 0.6 : 1);
    const car = { down: b.down * (1 - 0.3 * bd) * (aeroF + aeroR) / 2, power: b.power * (1 - 0.35 * bd) };
    this.ka = KA0 * car.down;
    this.prof = this.line.profile(this.mu, this.brakeMu, true, car);
    this.brk = this.line.profile(this.mu, this.brakeMu, false, car);
  }
  private checkDamage(v: Vehicle) {
    const bd = Math.round(v.bodyDamage * 10) / 10;
    const wheels = 4 - (['wFR', 'wFL', 'wRR', 'wRL'] as const).filter(k => v.detached.has(k)).length;
    const key = `${bd}|${v.aeroF.toFixed(2)}|${v.aeroR.toFixed(2)}|${wheels}`;
    if (key === this.dmgKey) return;
    if (this.dmgKey === '' && key === '0|1.00|1.00|4') { this.dmgKey = key; return; }   // plan already fits a clean car
    this.dmgKey = key; this.refit(bd, v.aeroF, v.aeroR, wheels);
  }
  /** Clear the race state (new race). */
  resetRace() {
    this.off = 0; this.offTarget = 0; this.passing = null; this.moving = false; this.holdUntil = -1; this.lastDefend = -10;
    this.rolledUntil = -1e9; this.mistake = ''; this.loseUntil = -1; this.slowT = 0; this.revUntil = -1;
    this.mistakes = 0; this.mistakeLog = []; this.reversals = 0;
    this.detour = null; this.detourSide = 0; this.detours = 0; this.waiting = false;
  }

  profAt(d: number, prof = this.prof): number {
    const T = this.line.T; const s = T.sample(d); const j = (s.i + 1) % T.n; const L = T.length;
    const seg = (j === 0 ? L : T.dist[j]) - T.dist[s.i]; const t = seg > 0 ? (((d % L) + L) % L - T.dist[s.i]) / seg : 0;
    return prof[s.i] + (prof[j] - prof[s.i]) * clamp(t, 0, 1);
  }

  /** Fastest speed allowed now so the car can still make every bend of the path it is about to drive (off the
   *  racing line the bends are tighter, so the racing-line speeds would be too fast there). */
  private pathSpeed(me: RaceCar, spd: number): number {
    const T = this.line.T, n = T.n, lat = this.line.lat;
    const mu = this.mu, bmu = this.brakeMu, KA = this.ka;
    const horizon = 30 + spd * spd / (2 * bmu * G * 1.1);
    const step = 4; // track points are 2 m apart
    // from where the car is now, onto the planned line (pure pursuit closes the gap over about one look-ahead)
    const offNow = me.lat - this.line.lat[me.hint], Ld = 6 + spd * 0.3;
    const offAt = (s: number) => { const plan = this.off + (this.offTarget - this.off) * Math.min(1, s / 35); return offNow + (plan - offNow) * Math.min(1, s / Ld); };
    const P = (k: number, s: number) => {
      const i = (me.hint + k) % n; const l = clamp(lat[i] + offAt(s), -LANE_W - 0.6, LANE_W + 0.6);
      return [T.px[i] - T.tz[i] * l, T.pz[i] + T.tx[i] * l];
    };
    let vAllow = 999;
    let prev = P(0, 0), cur = P(step, step * 2);
    for (let k = step; k * 2 <= horizon; k += step) {
      const next = P(k + step, (k + step) * 2);
      const cr = (cur[0] - prev[0]) * (next[1] - prev[1]) - (cur[1] - prev[1]) * (next[0] - prev[0]);
      const dd = Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) * Math.hypot(next[0] - cur[0], next[1] - cur[1]) * Math.hypot(next[0] - prev[0], next[1] - prev[1]);
      const kap = dd > 1e-6 ? Math.abs(2 * cr / dd) : 0;
      const den = kap - mu * KA;
      const vmax = Math.min((den <= 1e-6 ? 97 : Math.sqrt(mu * G / den)) * 0.98, aidV(kap), latV(kap, mu));
      const dec = bmu * (G + KA * vmax * vmax) * 0.8;
      vAllow = Math.min(vAllow, Math.sqrt(vmax * vmax + 2 * dec * Math.max(0, k * 2 - 6)));
      prev = cur; cur = next;
    }
    return vAllow;
  }

  /** The next real corner ahead: how far (m), which way it turns (+ = left) and how long it is. */
  private nextBend(d: number, from = 10, to = 250, kMin = 1 / 180): { at: number; side: number; len: number } {
    const T = this.line.T;
    for (let s = from; s <= to; s += 6) {
      const k = this.line.k[T.sample(d + s).i];
      if (Math.abs(k) > kMin) {
        let len = 0;
        while (len < 300 && Math.abs(this.line.k[T.sample(d + s + len).i]) > kMin * 0.6) len += 6;
        return { at: s, side: Math.sign(k), len };
      }
    }
    return { at: 999, side: 0, len: 0 };
  }

  /** Roll for a mistake at the next corner, once per corner: likelier for an inconsistent driver, under pressure, in
   *  the wet and with a damaged car. Never random off the cuff: each one happens at a corner, for a reason. */
  private rollMistake(me: RaceCar, pressure: boolean) {
    const b = this.nextBend(me.d, 10, 140);
    if (b.at > 140 || me.prog + b.at < this.rolledUntil) return;
    this.bendStart = me.prog + b.at; this.bendEnd = this.bendStart + b.len; this.bendSide = b.side;
    this.rolledUntil = this.bendEnd + 10;
    const M = MISTAKES;
    const base = M.floor + (1 - M.floor) * (1 - this.con);
    const damaged = me.v.bodyDamage >= 0.3 || me.v.detached.size > 0;
    const mult = (pressure ? M.pressure : 1) * (1 + (M.wet - 1) * this.wet) * (damaged ? M.damage : 1);
    const r = this.rand();
    const pL = M.lateBrake * base * mult * (1 + 0.5 * this.agg);   // a hard charger brakes too late more often
    const pA = M.missApex * base * mult;
    const pC = pressure || this.wet > 0.4 ? M.loseControl * base * mult : 0;
    this.mistake = r < pL ? 'lateBrake' : r < pL + pA ? 'missApex' : r < pL + pA + pC ? 'loseControl' : '';
    // a corner taken flat out has no braking point to miss: the late braker runs wide there instead
    if (this.mistake === 'lateBrake' && this.profAt(me.d + b.at, this.brk) > this.profAt(me.d) - 3) this.mistake = 'missApex';
    if (this.mistake) { this.mistakes++; this.mistakeLog.push(this.mistake); }
  }

  drive(me: RaceCar, cars: RaceCar[], time: number, dt: number, out: Inputs) {
    const T = this.line.T, L = T.length;
    const spd = Math.max(0, me.v.fwdSpeed);
    this.checkDamage(me.v);
    const lineHere = this.line.latAt(me.d);
    const offRoad = Math.abs(me.lat) > ROAD_HALF + 0.4;
    const agg = this.agg, def = this.def;

    // ---------------- traffic ----------------
    // a car that has stopped for good (spun, stalled, a player who has not set off), not one queueing behind it
    const stalled = (o: RaceCar) => o.stillT > 1.2 && !(o.ai && (o.ai.waiting || o.ai.detour));
    let vCap = 999;
    let block: RaceCar | null = null, blockGap = 1e9;
    let lo = -LANE_W, hi = LANE_W;       // where I may put the car (absolute lateral position) because of cars alongside
    let pressure = false;
    for (const o of cars) {
      if (o === me || o.out || (o.finished && o.spd < 5)) continue;
      const gap = wrap(o.d - me.d, L);
      if (gap < 0 && gap > -22 && o.spd > spd - 1) pressure = true;   // someone right behind me
      if (gap < -CAR_LEN * 1.6 || gap > 90) continue;
      if (Math.abs(o.lat) > ROAD_HALF + KERB_W + 2 && Math.abs(gap) > CAR_LEN) continue; // off in the run-off: ignore
      if (Math.abs(gap) < CAR_LEN * 1.3) {
        // alongside: leave a car's width of air between us; the car further back gives way if squeezed
        pressure = true;
        const need = CAR_WID + 0.8, sep = o.lat - me.lat;
        if (Math.abs(sep) < need + 0.6) {
          // going round it: keep to the side I chose, even if I am still a little to the other side of its centre
          const above = o === this.detour ? this.detourSide > 0 : sep < 0;
          if (!above) hi = Math.min(hi, o.lat - need); else lo = Math.max(lo, o.lat + need);
          if (gap > 0.5 && Math.abs(sep) < CAR_WID + 0.3 && o !== this.detour) {
            vCap = Math.min(vCap, o.spd - 1.5);
            // nose-to-tail with a car that has stopped: it is in my way, so it can be gone round like any block
            if (stalled(o) && gap < blockGap) { blockGap = gap; block = o; }
          }
        }
        continue;
      }
      if (gap > 0 && gap < 25) pressure = true;
      // where I will be when I reach them (I close onto my planned line over about one look-ahead)
      const Ldn = 6 + spd * 0.3, offNow = me.lat - lineHere, f = Math.min(1, Math.max(0, gap) / Ldn);
      const myLatThere = clamp(this.line.latAt(o.d) + offNow + (this.offTarget - offNow) * f, -LANE_W - 0.6, LANE_W + 0.6);
      const closing = Math.max(0, spd - o.spd);
      const margin = CAR_WID + 0.5 + Math.min(1.5, closing * 0.06);
      if (o === this.detour) continue;        // going round it: handled below
      if (gap > 0 && (Math.abs(o.lat - myLatThere) < margin || Math.abs(o.lat - me.lat) < margin - 0.2 && gap < 25 + closing)) {
        // a car ahead in my lane: keep about a third of a second behind it unless I get past
        if (gap < blockGap) { blockGap = gap; block = o; }
        const want = 3 + spd * 0.3;
        const free = gap - CAR_LEN - want;
        vCap = Math.min(vCap, o.spd + (free > 0 ? Math.sqrt(2 * 8 * free) : free * 1.5));
      }
    }
    const squeezed = lo > hi;
    if (squeezed) { const m = (lo + hi) / 2; lo = hi = m; }
    if (!offRoad && time > 2) this.rollMistake(me, pressure);
    const bend = this.nextBend(me.d);

    // ---------------- a stopped or crawling car in my lane: go round it, whatever the corner ----------------
    // Same base pace means the normal passing rules wait for an edge; a car that has stopped has none to give, so pick
    // a side with room, slow down and drive past. Without this the whole field queues behind a spun or parked car.
    if (this.detour) {
      const t = this.detour, g = wrap(t.d - me.d, L);
      if (t.out || t.hidden || t.spd > 6 || g < -CAR_LEN * 1.5 || g > 60) this.detour = null;
    }
    if (!this.detour && block && stalled(block) && blockGap < 25 + spd) {
      const sideRoom = (sd: number) => {
        const goal = block!.lat + sd * (CAR_WID + 1.3);
        if (Math.abs(goal) > ROAD_HALF + KERB_W + 1.5) return false;      // no room this side: past the kerb
        for (const o of cars) {
          if (o === me || o === block || o.out) continue;
          const og = wrap(o.d - me.d, L);
          if (og > -CAR_LEN && og < blockGap + CAR_LEN * 2 && Math.abs(o.lat - goal) < CAR_WID + 0.4) return false;
        }
        return true;
      };
      // the side I am already on first (crossing behind it means nudging it); dead behind it, the side with more road
      const rel = me.lat - block.lat;
      const first = Math.abs(rel) > 0.4 ? Math.sign(rel) : block.lat > lineHere ? -1 : 1;
      for (const sd of [first, -first]) if (sideRoom(sd)) { this.detour = block; this.detourSide = sd; this.detours++; break; }
    }
    if (this.detour) {
      const t = this.detour, g = wrap(t.d - me.d, L);
      // already clearly on the other side of it: go round that way instead of crossing behind it
      const rel = me.lat - t.lat;
      if (Math.abs(rel) > 0.6 && Math.sign(rel) !== this.detourSide && Math.abs(t.lat - Math.sign(rel) * (CAR_WID + 1.3)) <= ROAD_HALF + KERB_W + 1.5) this.detourSide = Math.sign(rel);
      const goal = clamp(t.lat + this.detourSide * (CAR_WID + 1.3), -(ROAD_HALF + KERB_W + 1.5), ROAD_HALF + KERB_W + 1.5);
      this.passing = null; this.moving = false;
      this.offTarget = goal - this.line.latAt(t.d);
      // while still in its lane, walk past it (the car has to roll to steer out; at this speed a touch does no harm),
      // then pass at a careful speed once out of its lane
      const inLane = Math.abs(me.lat - t.lat) < CAR_WID + 0.25 && g > 0;
      if (inLane) vCap = Math.min(vCap, clamp(1 + (g - CAR_LEN - 0.9) * 0.6, 1, 2.5));
      else vCap = Math.min(vCap, 14 + Math.max(0, -g) * 2);
    }

    // ---------------- attacking: close in, sit in the tow, then pull out for the next corner ----------------
    if (!this.detour && !this.passing && block && blockGap < 20 + spd * 1.3) {
      // same base pace for all: a pass needs a real edge (a tow, a better car, their mistake). A hard charger goes for
      // smaller edges than a patient driver
      const theirs = block.ai ? block.ai.profAt(me.d + 40) : block.spd;
      if (spd > block.spd + (1.6 - 1.2 * agg) || this.profAt(me.d + 40) > theirs + (0.6 - 0.4 * agg) || (me.v.tow < 0.85 && agg > 0.5)) {
        this.passing = block; this.moving = false; this.switched = false;
      }
    }
    if (this.passing) {
      const tgt = this.passing, g = wrap(tgt.d - me.d, L);
      const bendAt = bend.at, bendSide = bend.side;
      const air = CAR_WID + 0.4 + 0.5 * (1 - agg);   // how much room I want beside the other cars
      const room = (sd: number) => {
        const goal = clamp(tgt.lat + sd * (CAR_WID + 1.0), -LANE_W, LANE_W);
        if (Math.abs(goal - tgt.lat) < CAR_WID + 0.6 || Math.abs(goal - this.line.latAt(tgt.d)) > PASS_MAX) return NaN;
        for (const o of cars) {
          if (o === me || o === tgt || o.out) continue;
          const og = wrap(o.d - me.d, L);
          if (og > -CAR_LEN * 1.5 && og < g + 30 && Math.abs(o.lat - goal) < air) return NaN;
        }
        return goal;
      };
      if (g < -CAR_LEN * 1.5 || g > 120 || tgt.out) this.passing = null;            // done, or they got away
      else {
        // pick or change sides only on a straight, never while braking for a corner or turning in
        const calm = Math.abs(this.line.k[me.hint]) < 1 / 300 && bendAt > 50 - 30 * agg;
        if (!this.moving && calm && time > this.holdUntil && (g < 9 + 6 * agg || (g < 20 + 15 * agg && bendAt > 50 - 15 * agg))) {
          // close enough: go for the inside of the next corner, or the other side if the inside is shut
          const first = bendSide || (me.lat >= tgt.lat ? 1 : -1);
          for (const sd of [first, -first]) {
            // a cautious driver does not try round the outside of a corner it will not be alongside for
            if (sd !== bendSide && bendSide !== 0 && bendAt < 60 && agg < 0.5) continue;
            if (!Number.isNaN(room(sd))) { this.passSide = sd; this.moving = true; this.shutT = 0; break; }
          }
        }
        let goal = this.moving ? room(this.passSide) : NaN;
        this.shutT = this.moving && Number.isNaN(goal) ? this.shutT + dt : 0;
        // not alongside yet as the corner arrives, on the outside: back out and wait for the next chance
        if (this.moving && bendAt < 25 && g > CAR_LEN * 0.5 && bendSide !== 0 && this.passSide !== bendSide && agg < 0.8) {
          this.moving = false; this.holdUntil = time + 1.5;
        }
        if (this.shutT > 0.6) {
          // they shut the door: cut back to the other side once, otherwise hold my lane for a moment and wait for the next go
          if (!this.switched && calm && bendAt > 60 && !Number.isNaN(room(-this.passSide))) { this.passSide = -this.passSide; this.switched = true; goal = room(this.passSide); }
          else { this.moving = false; this.holdUntil = time + 1.0 + (1 - agg); }
          this.shutT = 0;
        }
        if (this.moving) { if (!Number.isNaN(goal)) this.offTarget = goal - this.line.latAt(tgt.d); }
        else if (time < this.holdUntil) { /* keep my lane */ }
        else if (calm && bendAt > 40 && g < 60) this.offTarget = clamp(tgt.lat - this.line.latAt(tgt.d), -PASS_MAX, PASS_MAX); // in their tow
        else this.offTarget = 0;
      }
    }
    if (!this.passing && !this.detour) {
      this.offTarget = 0;
      // defend: move once toward the side of a car closing in from behind (not when it is already alongside, never in
      // a braking zone). A stubborn defender does it often and wide; an easy-going one lets a clearly faster car by
      const calmHere = Math.abs(this.line.k[me.hint]) < 1 / 300 && bend.at > 25;
      for (const o of cars) {
        if (o === me || o.out) continue;
        const g = wrap(o.d - me.d, L);
        if (g < -CAR_LEN * 1.6 && g > -20 && o.spd > spd + 1.5 && calmHere && time - this.lastDefend > 7 - 4 * def) {
          if (def < 0.4 && o.spd > spd + 4) continue;
          // cover the inside of the next corner if they are there, otherwise block their tow
          const side = bend.at < 150 && Math.sign(o.lat - lineHere) === bend.side ? bend.side : Math.sign(o.lat - lineHere);
          if (side !== 0) { this.defendOff = side * (0.8 + 1.0 * def); this.lastDefend = time; }
        }
      }
      if (time - this.lastDefend < 2.5) this.offTarget = this.defendOff;
    }
    // a missed apex: the car runs wide through the corner
    const inMistake = this.mistake && me.prog > this.bendStart - 40 && me.prog < this.bendEnd + 20;
    if (this.mistake === 'missApex' && me.prog > this.bendStart - 10 && me.prog < this.bendStart + 60) this.offTarget += -this.bendSide * MISTAKES.missApexOff;
    if (this.mistake && me.prog > this.bendEnd + 20) this.mistake = '';
    if (this.forceOff !== null) this.offTarget = this.forceOff;
    // stay on the road and clear of cars alongside
    this.offTarget = clamp(this.offTarget, -2 * LANE_W, 2 * LANE_W);
    if (lo > -LANE_W || hi < LANE_W) this.offTarget = clamp(this.offTarget, lo - lineHere, hi - lineHere);
    if (offRoad) {
      // rejoin: wait beside the track while cars are coming, then come back at the road edge
      const side = Math.sign(me.lat);
      const edge = side * (ROAD_HALF - 1.3);
      let traffic = false;
      for (const o of cars) {
        if (o === me || o.out) continue;
        const g = wrap(o.d - me.d, L);
        if (g > -90 && g < 8 && Math.abs(o.lat - edge) < 4 && o.spd > spd + 4) { traffic = true; break; }
      }
      this.waitT = traffic ? this.waitT + dt : 0;
      if (this.waitT > 3) traffic = false;   // do not wait for ever: come back carefully at the edge
      const tgt = traffic ? side * Math.max(Math.min(Math.abs(me.lat), ROAD_HALF + 3), ROAD_HALF + 1.8) : edge;
      this.off = this.offTarget = tgt - lineHere;
      this.waitRejoin = traffic;
    } else this.waitRejoin = false;
    // change lanes briskly on straights, gently in bends
    const rate = (1.0 + spd * 0.035) / (1 + Math.abs(this.line.k[me.hint]) * 80) * dt;
    this.off += clamp(this.offTarget - this.off, -rate, rate);

    // ---------------- speed ----------------
    const look = spd * 0.12 + 2;
    // in a tow go as fast as the next braking point allows; out of it, keep any speed the tow gave until then
    const pf = this.prof, bf = this.brk;
    const vBrk = this.profAt(me.d + look, bf);
    let vT = me.v.tow < 0.97 ? vBrk : Math.max(this.profAt(me.d + look, pf), Math.min(spd, vBrk));
    if (Math.abs(this.off) > 0.3 || Math.abs(this.offTarget) > 0.3) vT = Math.min(vT, this.pathSpeed(me, spd));
    // braking too late for this corner: carries too much speed in
    if (this.mistake === 'lateBrake' && inMistake && me.prog < this.bendStart + 20 && vT < spd) vT *= 1 + MISTAKES.lateBrakeSpeed;
    // a brave dive up the inside: brake a touch later than usual when alongside into the corner
    if (this.moving && this.passing && this.passSide === bend.side && bend.at < 60 && agg > 0.6 && vT < spd) vT *= 1 + 0.03 * agg;
    // boxed in: drop back. When already stopped, creep instead (a car right ahead still caps the speed above)
    if (squeezed) vT = Math.min(vT, Math.max(spd - 2, 1.5));
    // lap one: the pack is tight, so brake a little earlier with cars just ahead (more so for a careful driver)
    if (time < 40 && block && blockGap < 35) vT *= 0.93 + 0.03 * agg;
    vT = Math.min(vT, vCap);
    if (offRoad) vT = Math.min(vT, this.waitRejoin ? 12 : 26);
    // pointing the wrong way: creep round
    const hErr = Math.abs(wrap(me.heading - me.trackHeading, Math.PI * 2));
    if (hErr > 1.3) vT = Math.min(vT, 8);

    // ---------------- steering: pure pursuit on the planned path ----------------
    // going round a stopped car at walking pace: look closer, so the car turns out sharply in the little room there is
    const Ld = (this.detour && spd < 6 ? 3 : 6) + spd * 0.3;
    const dT = me.d + Ld;
    const s = T.sample(dT);
    const latT = offRoad ? lineHere + this.off : clamp(this.line.latAt(dT) + this.off, -LANE_W - 0.6, LANE_W + 0.6);
    const tx = s.x - s.tz * latT, tz = s.z + s.tx * latT;
    const p = me.v.vis.root.position;
    const dx = tx - p.x, dz = tz - p.z; const dist = Math.max(2, Math.hypot(dx, dz));
    const vel = me.v.body.getLinearVelocity();
    const alpha = wrap(Math.atan2(dx, dz) - me.heading, Math.PI * 2);
    const kappa = 2 * Math.sin(alpha) / dist;          // path curvature that reaches the target point
    const vC = Math.max(4, spd);
    const Lw = CAR.frontZ - CAR.rearZ;
    const maxSteer = steerLock(spd);
    const aMax = 1.05 * 1.75 * (G + 0.6 * spd * spd * 4.6 / 800);
    // steering help (on for the AI) turns the stick into a yaw-rate request; below ~50 km/h it is a plain wheel angle
    const blend = clamp((spd - 6) / 8, 0, 1);
    const stHigh = kappa * vC / Math.min(maxSteer * vC / Lw, aMax / vC);
    const stLow = Math.atan(kappa * Lw) / maxSteer;
    out.steer = clamp(stLow + (stHigh - stLow) * blend, -1, 1);

    this.dbg = `off=${this.off.toFixed(1)} offT=${this.offTarget.toFixed(1)} vT=${(vT * 3.6).toFixed(0)} cap=${(vCap * 3.6).toFixed(0)} pass=${this.passing?.driver.code ?? '-'}${this.moving ? (this.passSide > 0 ? 'L' : 'R') : ''} mis=${this.mistake || '-'} det=${this.detour ? this.detour.driver.code + (this.detourSide > 0 ? "L" : "R") : "-"}`;
    const e = vT - spd;
    if (e > 0) { out.throttle = clamp(0.35 + e * 0.5, 0, 1); out.brake = 0; }
    else { out.throttle = e > -1 ? clamp(0.3 + e * 0.3, 0, 1) : 0; out.brake = e < -0.6 ? clamp(-e * 0.22, 0, 1) : 0; }
    // losing the rear under pressure: too much throttle out of the corner, and too slow to catch it
    if (this.mistake === 'loseControl' && me.prog > this.bendStart + (this.bendEnd - this.bendStart) * 0.6 && this.loseUntil < 0) this.loseUntil = time + 0.35;
    const losing = this.loseUntil > 0 && time < this.loseUntil;
    if (losing) { out.throttle = 1; out.brake = 0; }
    if (this.loseUntil > 0 && time >= this.loseUntil && this.mistake !== 'loseControl') this.loseUntil = -1;
    if (this.mistake === '' && this.loseUntil > 0 && time > this.loseUntil + 1) this.loseUntil = -1;
    // catching a slide: the car is moving in a different direction from where it points. Ease off the throttle and the
    // brakes so the tyres can grip again, and steer along the direction of travel
    if (spd > 10 && !losing) {
      const slip = wrap(Math.atan2(vel.x, vel.z) - me.heading, Math.PI * 2);
      if (Math.abs(slip) > 0.14) {
        out.throttle = Math.min(out.throttle, Math.abs(slip) > 0.25 ? 0 : 0.2);
        out.brake = Math.min(out.brake, 0.3);
        if (Math.abs(slip) > 0.25) out.steer = clamp(slip * 2.5, -1, 1);
      }
    }
    // ---------------- getting unstuck: nose in a wall or beached, back out and try again ----------------
    out.noReverse = true;
    // stuck means pushing on the throttle and going nowhere (a wall, the gravel); braking behind traffic is waiting
    this.waiting = out.throttle <= 0.3 && (this.detour !== null || block !== null && blockGap < 30);
    const trying = out.throttle > 0.3;
    // the timer only runs while driving forward; after backing out the car gets a moment to pull away
    if (time < this.revUntil) this.slowT = -1;
    else this.slowT = me.v.speed < 1.5 && trying && !me.finished ? this.slowT + dt : Math.min(0, this.slowT);
    if (this.slowT > 1.5) { this.revUntil = time + 3.2; this.slowT = -1; this.reversals++; }
    if (time < this.revUntil) {
      // the car selects reverse after holding the brake at a stop; in reverse the brake pedal drives it backwards.
      // Steer the opposite way, so the nose swings toward the road
      out.noReverse = false; out.throttle = 0; out.brake = 1;
      out.steer = clamp(-Math.sign(alpha) * 1, -1, 1);
      if (time > this.revUntil - 0.25) { out.brake = 0; out.throttle = 0.4; }   // back into a forward gear
    }
  }
}

export type RacePhase = 'grid' | 'lights' | 'go' | 'done';
/** parts break off less easily when racing than in the bare physics tests (the player's car uses the same) */
export const RACE_TOUGHNESS = 1.8;

/** Runs a race: grid, start lights, progress, positions, finish order. Every car can be damaged and retire; there is
 *  no respawning. */
export class Race {
  cars: RaceCar[] = [];
  line: RacingLine;
  phase: RacePhase = 'grid';
  time = 0;            // race clock (from lights out)
  phaseT = 0;
  lightsOn = 0;        // 0..5 red lights lit
  outDelay = 1;
  finishOrder: RaceCar[] = [];
  leaderDone = false;
  inputs: Inputs[] = [];
  onContact: ((a: RaceCar, b: RaceCar | null) => void) | null = null;
  /** an AI car retired (for a message) */
  onRetire: ((c: RaceCar) => void) | null = null;
  /** an AI car used its repair (for a message) */
  onRepair: ((c: RaceCar) => void) | null = null;
  /** Putting a car back on the track keeps its damage (Grand Prix: only a repair fixes the car). */
  keepDamage = false;
  /** wetness of the track, 0 (dry) to 1 (very wet): the drivers make more mistakes */
  wet = 0;
  /** AI cars take damage and retire like the player's (tests can turn it off) */
  aiDamage = true;
  private tidyT = 0;

  constructor(public T: Track, public laps: number, line?: RacingLine) {
    this.line = line ?? new RacingLine(T);
  }

  add(driver: Driver, v: Vehicle, isAI: boolean, seed: number): RaceCar {
    const c: RaceCar = {
      idx: this.cars.length, driver, v, ai: isAI ? new AIDriver(this.line, seed, traits(driver.code)) : null,
      hint: 0, d: 0, lat: 0, spd: 0, heading: 0, trackHeading: 0, stillT: 0, prog: 0, lastD: 0,
      finished: false, finishT: 0, out: false, outT: 0, why: '', hidden: false, pos: this.cars.length + 1, bestLap: Infinity, lastLap: Infinity, lapStart: 0, lapsDone: 0,
      stuckT: 0, respawns: 0, contacts: 0, dnf: new DnfWatch(), repairArmed: false, repairUsed: false, pendingRepair: false,
    };
    if (isAI) {
      v.damage = this.aiDamage; v.toughness = RACE_TOUGHNESS;
      // a repair, if the driver brought one, fixes the car the first time it is badly hurt or loses a part
      const hurt = () => { if (c.repairArmed && !c.repairUsed && !c.out && !c.pendingRepair) c.pendingRepair = true; };
      v.onBodyDamage = level => { if (level >= 0.6) hurt(); };
      v.onDetach = () => hurt();
    }
    this.cars.push(c); this.inputs.push({ throttle: 0, brake: 1, steer: 0 });
    return c;
  }

  /** Fit a car for this race: tyre and weather grip, and its upgrades. The AI driver plans with the same numbers. */
  fit(c: RaceCar, f: CarFit) {
    const v = c.v;
    v.gripMul = f.gripMul;
    v.powerMul = f.powerMul ?? 1; v.downMul = f.downMul ?? 1; v.dragUp = f.dragUp ?? 1; v.brakeMul = f.brakeMul ?? 1; v.shiftDip = f.shiftDip ?? 0.7;
    c.ai?.setCar({ grip: f.gripMul, power: v.powerMul, down: v.downMul, brake: v.brakeMul });
  }

  /** Grid slot k (0 = pole): two staggered columns, 8 m apart, behind the start line. */
  gridSlot(k: number) {
    const back = 14 + k * 8;
    const lat = k % 2 === 0 ? 2.6 : -2.6;
    const d = this.T.length - back;
    const s = this.T.sample(d);
    return { pos: new Vector3(s.x - s.tz * lat, 0.03, s.z + s.tx * lat), heading: Math.atan2(s.tx, s.tz), d, lat, back };
  }

  /** order: car indexes in grid order */
  start(order: number[]) {
    order.forEach((ci, k) => {
      const c = this.cars[ci]; const g = this.gridSlot(k);
      c.v.reset(g.pos, g.heading, 0);
      const q = this.T.query(g.pos.x, g.pos.z, 0);
      c.hint = q.i; c.d = g.d; c.lastD = g.d; c.lat = g.lat; c.prog = -g.back; c.spd = 0; c.stillT = 0;
      c.finished = false; c.finishT = 0; c.out = false; c.outT = 0; c.why = ''; c.hidden = false; c.pos = k + 1; c.bestLap = Infinity; c.lastLap = Infinity; c.lapStart = 0; c.lapsDone = 0;
      c.stuckT = 0; c.respawns = 0; c.contacts = 0; c.dnf.reset(); c.repairUsed = false; c.pendingRepair = false;
      if (c.ai) { c.ai.resetRace(); c.ai.wet = this.wet; }
    });
    this.phase = 'grid'; this.phaseT = 0; this.time = 0; this.lightsOn = 0; this.finishOrder = []; this.leaderDone = false;
    this.outDelay = 0.6 + Math.random() * 1.8;
  }

  /** Grid order from car performance: on the same pace, the better fitted car (tyres, upgrades) qualifies higher,
   *  with a little spread from each driver's lap. Returns car indexes, fastest first. */
  qualifying(rnd: () => number = Math.random): number[] {
    const score = (c: RaceCar) => {
      const v = c.v;
      const car = c.v.gripMul * (1 + 0.25 * (v.powerMul - 1) + 0.35 * (v.downMul - 1) + 0.15 * (v.brakeMul - 1));
      const lap = c.ai ? (rnd() - 0.5) * 0.012 * (1.4 - c.ai.con) : 0;
      return car + lap;
    };
    return this.cars.map(c => ({ i: c.idx, s: score(c) })).sort((a, b) => b.s - a.s).map(x => x.i);
  }

  get player(): RaceCar | undefined { return this.cars.find(c => !c.ai); }

  /** Before each physics step: AI inputs (the player's inputs are passed in) and each car's preStep. */
  preStep(dt: number, playerInput: Inputs) {
    this.phaseT += dt;
    if (this.phase === 'grid' && this.phaseT > 1.0) { this.phase = 'lights'; this.phaseT = 0; }
    if (this.phase === 'lights') {
      this.lightsOn = Math.min(5, 1 + Math.floor(this.phaseT));
      if (this.phaseT >= 5 + this.outDelay) { this.phase = 'go'; this.phaseT = 0; this.lightsOn = 0; this.time = 0; }
    }
    const racing = this.phase === 'go' || this.phase === 'done';
    if (racing) this.time += dt;
    // slipstream: right behind another car at speed there is less air to push, up to a third less drag
    for (const c of this.cars) {
      c.v.tow = 1;
      if (c.spd < 25 || c.out) continue;
      for (const o of this.cars) {
        if (o === c || o.out) continue;
        const g = wrap(o.d - c.d, this.T.length);
        if (g > CAR_LEN && g < 45 && Math.abs(o.lat - c.lat) < 1.6) c.v.tow = Math.min(c.v.tow, 1 - 0.35 * (1 - g / 45));
      }
    }
    for (const c of this.cars) {
      if (c.hidden) continue;
      const inp = this.inputs[c.idx];
      if (c.pendingRepair && c.ai) { c.pendingRepair = false; c.repairUsed = true; c.v.repairInPlace(); c.ai.setCar({}); this.onRepair?.(c); }
      if (c.out) c.v.setGhost(true);
      if (!racing || c.out) { inp.throttle = 0; inp.brake = 1; inp.steer = 0; inp.noReverse = true; }
      else if (!c.ai) { inp.throttle = playerInput.throttle; inp.brake = playerInput.brake; inp.steer = playerInput.steer; inp.noReverse = playerInput.noReverse; }
      else if (this.time < c.ai.react) { inp.throttle = 0; inp.brake = 1; inp.steer = 0; }
      else if (c.finished && this.time - c.finishT > 1) { c.ai.drive(c, this.cars, this.time, dt, inp); inp.throttle = Math.min(inp.throttle, c.spd > 40 ? 0 : 0.5); }
      else c.ai.drive(c, this.cars, this.time, dt, inp);
      c.v.preStep(dt, inp);
    }
  }

  /** After each physics step: progress, laps, positions, finish, retirements. */
  postStep(dt: number) {
    const T = this.T, L = T.length;
    const racing = this.phase === 'go' || this.phase === 'done';
    for (const c of this.cars) {
      if (c.hidden) continue;
      c.v.postStep(dt);
      const root = c.v.vis.root; const p = root.position;
      const q = T.query(p.x, p.z, c.hint); c.hint = q.i;
      const dEx = q.d + (p.x - T.px[q.i]) * T.tx[q.i] + (p.z - T.pz[q.i]) * T.tz[q.i];
      c.d = ((dEx % L) + L) % L; c.lat = q.lat; c.spd = c.v.speed;
      c.stillT = (this.phase === 'go' || this.phase === 'done') && c.spd < 2 && !c.finished ? c.stillT + dt : 0;
      const qt = root.rotationQuaternion ?? Quaternion.Identity();
      // heading from the body's forward axis
      const fx = 2 * (qt.x * qt.z + qt.w * qt.y), fz = 1 - 2 * (qt.x * qt.x + qt.y * qt.y);
      c.heading = Math.atan2(fx, fz); c.trackHeading = Math.atan2(T.tx[q.i], T.tz[q.i]);
      let dd = wrap(c.d - c.lastD, L); c.lastD = c.d;
      if (Math.abs(dd) > 40) dd = 0;
      if (!racing) continue;
      c.prog += dd;
      // the start line is at progress 0, so lap k ends when progress passes k laps
      while (!c.finished && !c.out && c.prog >= (c.lapsDone + 1) * L) {
        c.lastLap = this.time - c.lapStart;
        c.bestLap = Math.min(c.bestLap, c.lastLap);
        c.lapsDone++; c.lapStart = this.time;
        if (c.lapsDone >= this.laps) { c.finished = true; c.finishT = this.time; this.finishOrder.push(c); this.phase = 'done'; }
      }
      this.watchAi(c, dt);
    }
    // broken-off parts lie on the track for a few seconds, then are cleared away
    this.tidyT += dt;
    if (this.tidyT > 0.5) { this.tidyT = 0; for (const c of this.cars) if (c.ai && !c.hidden) c.v.tidyLooseParts(6); }
    // positions: finished cars in finishing order, then by distance covered
    const sorted = this.cars.slice().sort((a, b) => {
      if (a.finished && b.finished) return a.finishT - b.finishT;
      if (a.finished) return -1; if (b.finished) return 1;
      if (a.out || b.out) return a.out && b.out ? b.outT - a.outT : a.out ? 1 : -1; // retired cars go last
      return b.prog - a.prog;
    });
    sorted.forEach((c, i) => { c.pos = i + 1; });
  }

  /** AI cars retire under the same rules as the player; a retired car is taken off the track a few seconds later. */
  private watchAi(c: RaceCar, dt: number) {
    if (!c.ai) return;
    if (c.out) {
      if (this.time - c.outT > 4 && !c.hidden) this.hide(c);
      return;
    }
    if (c.finished || this.time < 2 || c.pendingRepair) return;   // a repair on its way: the car is not out
    const inp = this.inputs[c.idx];
    // same rule as the player (stuck while trying to move), but an AI car waiting behind traffic is not trying
    const why = c.dnf.check(c.v, dt, inp.throttle > 0.3 || (inp.brake > 0.3 && !c.ai.waiting));
    if (why) this.retire(c, why);
  }
  /** Take a car out of the race. */
  retire(c: RaceCar, why: string) {
    if (c.out || c.finished) return;
    c.out = true; c.outT = this.time; c.why = why;
    if (c.ai) this.onRetire?.(c);
  }
  private hide(c: RaceCar) {
    c.hidden = true;
    c.v.tidyLooseParts(0);
    c.v.reset(new Vector3(6000 + c.idx * 40, 2, 6000), 0, 0, true);
    c.v.body.setMotionType(PhysicsMotionType.STATIC);
    c.v.vis.root.setEnabled(false);
  }

  /** Gap in seconds from car a back to car b (b behind), from distance and b's average speed. */
  gap(a: RaceCar, b: RaceCar): number {
    if (a.finished && b.finished) return b.finishT - a.finishT;
    const vAvg = Math.max(20, b.prog / Math.max(1, this.time));
    return Math.max(0, (a.prog - b.prog) / vAvg);
  }

  /** Estimated race time for a car still running (for the results table). */
  estimate(c: RaceCar): number {
    if (c.finished) return c.finishT;
    const vAvg = Math.max(20, c.prog / Math.max(1, this.time));
    return this.time + (this.laps * this.T.length - c.prog) / vAvg;
  }
}
