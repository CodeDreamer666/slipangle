// Race mode core: racing line, AI drivers, grid, start lights, positions and finish. No DOM here, so the headless
// race test (tools/race-test.ts) runs exactly this code.
import { Vector3, Quaternion } from '@babylonjs/core';
import { Track, ROAD_HALF, KERB_W } from './track';
import { Vehicle, Inputs, DRIFT_GAIN, DRIFT_MIN, steerLock } from './vehicle';
import { CAR } from './carModel';
import { Driver } from './teams';

const G = 9.81;
const KA = 1.225 * 4.6 / (2 * 800);   // downforce per kg per (m/s)^2 — same numbers as the car (CLA 4.6, 800 kg)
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

// slow bends tighter than this (radius under about 65 m) are taken in a drift: gas and brake together while steering
export const DRIFT_K = 1 / 65;
const DRIFT_V = Math.sqrt(DRIFT_GAIN * 0.95);   // a drift holds about DRIFT_GAIN times the sideways pull: this much more speed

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
  /** The same line driven a little differently, for one driver: a bit narrower through the bends and a slow sway
   *  across the road on the straights, so the cars do not all sit on one line. */
  style(seed: number): RacingLine {
    const r = (k: number) => { const x = Math.sin(seed * 78.233 + k * 37.719) * 43758.5453; return x - Math.floor(x); };
    const T = this.T, L = T.length, n = this.n, lat = new Float32Array(n);
    const tight = r(1) * 0.22;
    const w = [[0.5 + r(2) * 0.9, 250 + r(3) * 300, r(4) * 6.28], [r(5) * 0.7, 600 + r(6) * 500, r(7) * 6.28]]
      .map(([a, len, ph]) => [a, 2 * Math.PI * Math.round(L / len) / L, ph]); // whole waves per lap, so the lap joins up
    for (let i = 0; i < n; i++) {
      const base = this.lat[i] * (1 - tight), d = T.dist[i];
      let sway = 0; for (const [a, f, ph] of w) sway += a * Math.sin(d * f + ph);
      lat[i] = base + sway * (1 - Math.abs(base) / LINE_W);   // sway fades out where the line touches the edge
    }
    return new RacingLine(T, lat);
  }
  /** lateral offset of the line at track distance d (interpolated) */
  latAt(d: number): number {
    const T = this.T; const L = T.length; d = ((d % L) + L) % L;
    const s = T.sample(d); const i = s.i, j = (i + 1) % T.n;
    const seg = (j === 0 ? L : T.dist[j]) - T.dist[i]; const t = seg > 0 ? (d - T.dist[i]) / seg : 0;
    return this.lat[i] + (this.lat[j] - this.lat[i]) * t;
  }
  /** Speed the car can hold on the line at each point, for a driver using `mu` of grip. */
  profile(mu: number, brakeMu: number, accel = true, drift = true): Float32Array {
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
      if (drift && k > DRIFT_K && v[i] * DRIFT_V > DRIFT_MIN + 2) v[i] *= DRIFT_V;   // drifted, so a bit quicker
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
      const aPow = 0.93 * 746000 / (800 * Math.max(vi, 6));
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
  prog: number;          // metres covered since the start line (negative on the grid)
  lastD: number;
  finished: boolean; finishT: number;
  /** Out of the race (DNF): the car is wrecked or stuck. outT is when it retired. */
  out: boolean; outT: number;
  pos: number;           // 1-based position
  bestLap: number; lastLap: number; lapStart: number; lapsDone: number;
  stuckT: number; respawns: number; contacts: number;
}

/** One AI driver: follows its own version of the racing line at its own pace, races other cars and gets itself out
 *  of trouble. */
export class AIDriver {
  prof: Float32Array;
  brk: Float32Array;
  profG: Float32Array; brkG: Float32Array;   // the same without drifting, for when traffic rules a drift out            // the same speeds without the engine limit: how fast I may go if a tow pulls me faster
  off = 0; offTarget = 0;       // lateral shift from the racing line (m, + = left)
  passing: RaceCar | null = null;   // the car I am attacking
  passSide = 1; moving = false; switched = false;   // which side I go for, whether I have pulled out, cut back once
  private shutT = 0; private holdUntil = -1;         // how long the gap has been shut; keep my lane until then
  lastDefend = -10; defendOff = 0; waitRejoin = false; waitT = 0;
  mu: number; brakeMu: number;
  dbg = '';
  forceOff: number | null = null; // tests only: drive a fixed distance off the racing line
  react: number;
  vary = 1;
  drifting = false;             // taking this bend in a drift
  private varyT = 0;
  constructor(public line: RacingLine, public pace: number, seed: number) {
    // grip the driver dares to use: a top driver gets right to the car's limit, slower ones leave a margin
    this.mu = (Number((globalThis as any).process?.env?.AI_MU) || 1.84) * pace;
    this.brakeMu = (Number((globalThis as any).process?.env?.AI_BMU) || 1.66) * pace;
    const r = Math.sin(seed * 12.9898) * 43758.5453; const f = r - Math.floor(r);
    this.react = 0.16 + f * 0.16;
    // some drivers brake a little earlier than others
    this.brakeMu *= 0.96 + ((f * 7.31) % 1) * 0.05;
    this.prof = line.profile(this.mu, this.brakeMu);
    this.brk = line.profile(this.mu, this.brakeMu, false);
    this.profG = line.profile(this.mu, this.brakeMu, true, false);
    this.brkG = line.profile(this.mu, this.brakeMu, false, false);
  }
  /** Tyre and weather grip for this race (1 = medium tyre, dry): the driver uses the same share of the grip there is. */
  setGrip(g: number) {
    if (g === 1) return;
    this.mu *= g; this.brakeMu *= g;
    this.prof = this.line.profile(this.mu, this.brakeMu);
    this.brk = this.line.profile(this.mu, this.brakeMu, false);
    this.profG = this.line.profile(this.mu, this.brakeMu, true, false);
    this.brkG = this.line.profile(this.mu, this.brakeMu, false, false);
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
    const mu = this.mu * this.vary, bmu = this.brakeMu;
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

  drive(me: RaceCar, cars: RaceCar[], time: number, dt: number, out: Inputs) {
    const T = this.line.T, L = T.length;
    const spd = Math.max(0, me.v.fwdSpeed);
    // small lap-to-lap variation so the same driver is not a metronome
    this.varyT -= dt; if (this.varyT <= 0) { this.varyT = 4 + Math.random() * 4; this.vary = 1 - Math.random() * 0.012; }
    const lineHere = this.line.latAt(me.d);
    const offRoad = Math.abs(me.lat) > ROAD_HALF + 0.4;

    // ---------------- traffic ----------------
    let vCap = 999;
    let block: RaceCar | null = null, blockGap = 1e9;
    let lo = -LANE_W, hi = LANE_W;       // where I may put the car (absolute lateral position) because of cars alongside
    for (const o of cars) {
      if (o === me || o.out || (o.finished && o.spd < 5)) continue;
      const gap = wrap(o.d - me.d, L);
      if (gap < -CAR_LEN * 1.6 || gap > 90) continue;
      if (Math.abs(o.lat) > ROAD_HALF + KERB_W + 2 && Math.abs(gap) > CAR_LEN) continue; // off in the run-off: ignore
      if (Math.abs(gap) < CAR_LEN * 1.3) {
        // alongside: leave a car's width of air between us; the car further back gives way if squeezed
        const need = CAR_WID + 0.8, sep = o.lat - me.lat;
        if (Math.abs(sep) < need + 0.6) {
          if (sep >= 0) hi = Math.min(hi, o.lat - need); else lo = Math.max(lo, o.lat + need);
          if (gap > 0.5 && Math.abs(sep) < CAR_WID + 0.3) vCap = Math.min(vCap, o.spd - 1.5);
        }
        continue;
      }
      // where I will be when I reach them (I close onto my planned line over about one look-ahead)
      const Ldn = 6 + spd * 0.3, offNow = me.lat - lineHere, f = Math.min(1, Math.max(0, gap) / Ldn);
      const myLatThere = clamp(this.line.latAt(o.d) + offNow + (this.offTarget - offNow) * f, -LANE_W - 0.6, LANE_W + 0.6);
      const closing = Math.max(0, spd - o.spd);
      const margin = CAR_WID + 0.5 + Math.min(1.5, closing * 0.06);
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

    // ---------------- attacking: close in, sit in the tow, then pull out for the next corner ----------------
    if (!this.passing && block && blockGap < 20 + spd * 1.3) {
      const theirPace = block.ai ? block.ai.profAt(me.d + 40) * block.ai.pace : block.spd;
      if (spd > block.spd + 1 || this.profAt(me.d + 40) * this.pace > theirPace + 0.4) {
        this.passing = block; this.moving = false; this.switched = false;
      }
    }
    if (this.passing) {
      const tgt = this.passing, g = wrap(tgt.d - me.d, L);
      // the next real corner: its distance and which way it turns (the inside is the side to go for)
      let bendAt = 999, bendSide = 0;
      for (let s = 10; s <= 250; s += 10) { const k = this.line.k[T.sample(me.d + s).i]; if (Math.abs(k) > 1 / 180) { bendAt = s; bendSide = Math.sign(k); break; } }
      const room = (sd: number) => {
        const goal = clamp(tgt.lat + sd * (CAR_WID + 1.0), -LANE_W, LANE_W);
        if (Math.abs(goal - tgt.lat) < CAR_WID + 0.6 || Math.abs(goal - this.line.latAt(tgt.d)) > PASS_MAX) return NaN;
        for (const o of cars) {
          if (o === me || o === tgt) continue;
          const og = wrap(o.d - me.d, L);
          if (og > -CAR_LEN * 1.5 && og < g + 30 && Math.abs(o.lat - goal) < CAR_WID + 0.6) return NaN;
        }
        return goal;
      };
      if (g < -CAR_LEN * 1.5 || g > 120) this.passing = null;            // done, or they got away
      else {
        // pick or change sides only on a straight, never while braking for a corner or turning in
        const calm = Math.abs(this.line.k[me.hint]) < 1 / 300 && bendAt > 30;
        if (!this.moving && calm && time > this.holdUntil && (g < 12 || (g < 30 && bendAt > 50))) {
          // close enough: go for the inside of the next corner, or the other side if the inside is shut
          const first = bendSide || (me.lat >= tgt.lat ? 1 : -1);
          for (const sd of [first, -first]) if (!Number.isNaN(room(sd))) { this.passSide = sd; this.moving = true; this.shutT = 0; break; }
        }
        let goal = this.moving ? room(this.passSide) : NaN;
        this.shutT = this.moving && Number.isNaN(goal) ? this.shutT + dt : 0;
        if (this.shutT > 0.6) {
          // they shut the door: cut back to the other side once, otherwise hold my lane for a moment and wait for the next go
          if (!this.switched && calm && bendAt > 60 && !Number.isNaN(room(-this.passSide))) { this.passSide = -this.passSide; this.switched = true; goal = room(this.passSide); }
          else { this.moving = false; this.holdUntil = time + 1.0; }
          this.shutT = 0;
        }
        if (this.moving) { if (!Number.isNaN(goal)) this.offTarget = goal - this.line.latAt(tgt.d); }
        else if (time < this.holdUntil) { /* keep my lane */ }
        else if (calm && bendAt > 40 && g < 60) this.offTarget = clamp(tgt.lat - this.line.latAt(tgt.d), -PASS_MAX, PASS_MAX); // in their tow
        else this.offTarget = 0;
      }
    }
    if (!this.passing) {
      this.offTarget = 0;
      // defend once: move toward the side of a car closing in from behind (not when it is already alongside)
      for (const o of cars) {
        if (o === me) continue;
        const g = wrap(o.d - me.d, L);
        if (g < -CAR_LEN * 1.6 && g > -20 && o.spd > spd + 1.5 && time - this.lastDefend > 5) {
          const side = Math.sign(o.lat - lineHere);
          if (side !== 0) { this.defendOff = side * 1.4; this.lastDefend = time; }
        }
      }
      if (time - this.lastDefend < 2.5) this.offTarget = this.defendOff;
    }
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
        if (o === me) continue;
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
    // no drifting into a car just ahead or beside me, or in the first-lap pack (first 50 s): then plan the bends at grip speed
    const crowded = (!!block && blockGap < 30) || lo > -LANE_W || hi < LANE_W || time < 50;
    const useDrift = this.drifting || !crowded;
    const pf = useDrift ? this.prof : this.profG, bf = useDrift ? this.brk : this.brkG;
    const vBrk = this.profAt(me.d + look, bf);
    let vT = (me.v.tow < 0.97 ? vBrk : Math.max(this.profAt(me.d + look, pf), Math.min(spd, vBrk))) * this.vary;
    if (Math.abs(this.off) > 0.3 || Math.abs(this.offTarget) > 0.3) vT = Math.min(vT, this.pathSpeed(me, spd));
    if (squeezed) vT = Math.min(vT, spd - 2);
    // lap one: the pack is tight, so brake a little earlier with cars just ahead
    if (time < 40 && block && blockGap < 35) vT *= 0.95;
    vT = Math.min(vT, vCap);
    if (offRoad) vT = Math.min(vT, this.waitRejoin ? 12 : 26);
    // pointing the wrong way: creep round
    const hErr = Math.abs(wrap(me.heading - me.trackHeading, Math.PI * 2));
    if (hErr > 1.3) vT = Math.min(vT, 8);

    // ---------------- steering: pure pursuit on the planned path ----------------
    const Ld = 6 + spd * 0.3;
    const dT = me.d + Ld;
    const s = T.sample(dT);
    const latT = offRoad ? lineHere + this.off : clamp(this.line.latAt(dT) + this.off, -LANE_W - 0.6, LANE_W + 0.6);
    const tx = s.x - s.tz * latT, tz = s.z + s.tx * latT;
    const p = me.v.vis.root.position;
    const dx = tx - p.x, dz = tz - p.z; const dist = Math.max(2, Math.hypot(dx, dz));
    // in a drift the nose points into the bend, so aim along the way the car is actually going
    const vel = me.v.body.getLinearVelocity();
    const aimH = me.v.driftAmt > 0.05 && spd > 5 ? Math.atan2(vel.x, vel.z) : me.heading;
    const alpha = wrap(Math.atan2(dx, dz) - aimH, Math.PI * 2);
    const kappa = 2 * Math.sin(alpha) / dist;          // path curvature that reaches the target point
    const vC = Math.max(4, spd);
    const Lw = CAR.frontZ - CAR.rearZ;
    const maxSteer = steerLock(spd);
    const aMax = 1.05 * 1.75 * (G + 0.6 * spd * spd * 4.6 / 800);
    // steering help (on for the AI) turns the stick into a yaw-rate request; below ~50 km/h it is a plain wheel angle
    const blend = clamp((spd - 6) / 8, 0, 1);
    // ---------------- drift: slow bends are taken sliding, gas and brake held together ----------------
    let kAhead = 0;
    for (let sd = 0; sd <= look + 6; sd += 2) kAhead = Math.max(kAhead, Math.abs(this.line.k[T.sample(me.d + sd).i]));
    // a drift can hardly slow the car, so only drift where no more braking is needed in the next stretch
    let vAhead = vT;
    for (let sd = 0; sd <= 30; sd += 5) vAhead = Math.min(vAhead, this.profAt(me.d + look + sd, pf) * this.vary);
    const eNow = vAhead - spd;
    if (this.drifting) this.drifting = kAhead > DRIFT_K * 0.85 && spd > DRIFT_MIN && !offRoad && hErr < 0.8 && eNow > -3;
    else this.drifting = kAhead > DRIFT_K && spd > DRIFT_MIN + 1 && !offRoad && hErr < 0.5 && eNow > -1 && !crowded;
    const dGain = this.drifting ? DRIFT_GAIN * Math.max(0.4, me.v.driftAmt) : 1;
    const stHigh = kappa * vC / (dGain * Math.min(maxSteer * vC / Lw, aMax / vC));
    const stLow = Math.atan(kappa * Lw) / maxSteer;
    out.steer = clamp(stLow + (stHigh - stLow) * blend, -1, 1);

    this.dbg = `off=${this.off.toFixed(1)} offT=${this.offTarget.toFixed(1)} line=${lineHere.toFixed(1)} vT=${(vT * 3.6).toFixed(0)} prof=${(this.profAt(me.d + look) * 3.6).toFixed(0)} cap=${(vCap * 3.6).toFixed(0)} lo=${lo.toFixed(1)} hi=${hi.toFixed(1)} pass=${this.passing?.driver.code ?? '-'}${this.moving ? (this.passSide > 0 ? 'L' : 'R') : ''} def=${(time - this.lastDefend).toFixed(1)} drift=${this.drifting ? 1 : 0}`;
    const e = vT - spd;
    if (e > 0) { out.throttle = clamp(0.35 + e * 0.5, 0, 1); out.brake = 0; }
    else { out.throttle = e > -1 ? clamp(0.3 + e * 0.3, 0, 1) : 0; out.brake = e < -0.6 ? clamp(-e * 0.22, 0, 1) : 0; }
    // catching a slide: the car is moving in a different direction from where it points. Ease off the throttle and the
    // brakes so the tyres can grip again, and steer along the direction of travel
    if (this.drifting) { out.drift = true; out.throttle = 1; out.brake = 1; }   // the car keeps the drift on part throttle
    else if (spd > 10 && me.v.driftAmt < 0.05) {
      const slip = wrap(Math.atan2(vel.x, vel.z) - me.heading, Math.PI * 2);
      if (Math.abs(slip) > 0.14) {
        out.throttle = Math.min(out.throttle, Math.abs(slip) > 0.25 ? 0 : 0.2);
        out.brake = Math.min(out.brake, 0.3);
        if (Math.abs(slip) > 0.25) out.steer = clamp(slip * 2.5, -1, 1);
      }
    }
    out.noReverse = true;
  }
}

export type RacePhase = 'grid' | 'lights' | 'go' | 'done';

/** Runs a race: grid, start lights, progress, positions, finish order. */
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
  /** Putting a car back on the track keeps its damage (Grand Prix: only a repair fixes the car). */
  keepDamage = false;

  constructor(public T: Track, public laps: number, line?: RacingLine) {
    this.line = line ?? new RacingLine(T);
  }

  add(driver: Driver, v: Vehicle, isAI: boolean, seed: number): RaceCar {
    const c: RaceCar = {
      idx: this.cars.length, driver, v, ai: isAI ? new AIDriver(this.line.style(seed), driver.pace, seed) : null,
      hint: 0, d: 0, lat: 0, spd: 0, heading: 0, trackHeading: 0, prog: 0, lastD: 0,
      finished: false, finishT: 0, out: false, outT: 0, pos: this.cars.length + 1, bestLap: Infinity, lastLap: Infinity, lapStart: 0, lapsDone: 0,
      stuckT: 0, respawns: 0, contacts: 0,
    };
    this.cars.push(c); this.inputs.push({ throttle: 0, brake: 1, steer: 0 });
    return c;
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
      c.hint = q.i; c.d = g.d; c.lastD = g.d; c.lat = g.lat; c.prog = -g.back; c.spd = 0;
      c.finished = false; c.finishT = 0; c.out = false; c.outT = 0; c.pos = k + 1; c.bestLap = Infinity; c.lastLap = Infinity; c.lapStart = 0; c.lapsDone = 0;
      c.stuckT = 0; c.respawns = 0; c.contacts = 0;
      if (c.ai) { c.ai.off = 0; c.ai.offTarget = 0; c.ai.passing = null; }
    });
    this.phase = 'grid'; this.phaseT = 0; this.time = 0; this.lightsOn = 0; this.finishOrder = []; this.leaderDone = false;
    this.outDelay = 0.6 + Math.random() * 1.8;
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
      if (c.spd < 25) continue;
      for (const o of this.cars) {
        if (o === c || o.out) continue;
        const g = wrap(o.d - c.d, this.T.length);
        if (g > CAR_LEN && g < 45 && Math.abs(o.lat - c.lat) < 1.6) c.v.tow = Math.min(c.v.tow, 1 - 0.35 * (1 - g / 45));
      }
    }
    for (const c of this.cars) {
      const inp = this.inputs[c.idx];
      if (c.out) c.v.setGhost(true);
      inp.drift = false;
      if (!racing || c.out) { inp.throttle = 0; inp.brake = 1; inp.steer = 0; inp.noReverse = true; }
      else if (!c.ai) { inp.throttle = playerInput.throttle; inp.brake = playerInput.brake; inp.steer = playerInput.steer; inp.noReverse = playerInput.noReverse; inp.drift = playerInput.drift; }
      else if (this.time < c.ai.react) { inp.throttle = 0; inp.brake = 1; inp.steer = 0; }
      else if (c.finished && this.time - c.finishT > 1) { c.ai.drive(c, this.cars, this.time, dt, inp); inp.throttle = Math.min(inp.throttle, c.spd > 40 ? 0 : 0.5); }
      else c.ai.drive(c, this.cars, this.time, dt, inp);
      c.v.preStep(dt, inp);
    }
  }

  /** After each physics step: progress, laps, positions, finish, recovery. */
  postStep(dt: number) {
    const T = this.T, L = T.length;
    const racing = this.phase === 'go' || this.phase === 'done';
    for (const c of this.cars) {
      c.v.postStep(dt);
      const root = c.v.vis.root; const p = root.position;
      const q = T.query(p.x, p.z, c.hint); c.hint = q.i;
      const dEx = q.d + (p.x - T.px[q.i]) * T.tx[q.i] + (p.z - T.pz[q.i]) * T.tz[q.i];
      c.d = ((dEx % L) + L) % L; c.lat = q.lat; c.spd = c.v.speed;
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
      this.recover(c, dt);
    }
    // positions: finished cars in finishing order, then by distance covered
    const sorted = this.cars.slice().sort((a, b) => {
      if (a.finished && b.finished) return a.finishT - b.finishT;
      if (a.finished) return -1; if (b.finished) return 1;
      if (a.out || b.out) return a.out && b.out ? b.outT - a.outT : a.out ? 1 : -1; // retired cars go last
      return b.prog - a.prog;
    });
    sorted.forEach((c, i) => { c.pos = i + 1; });
  }

  /** AI cars that are stuck, beached or facing the wrong way for too long get put back on the track. */
  private recover(c: RaceCar, dt: number) {
    if (!c.ai || c.finished || c.out) return;
    const wrongWay = Math.abs(wrap(c.heading - c.trackHeading, Math.PI * 2)) > 1.6;
    const up = c.v.vis.root.rotationQuaternion ? 1 - 2 * (c.v.vis.root.rotationQuaternion.x ** 2 + c.v.vis.root.rotationQuaternion.z ** 2) : 1;
    const offTrack = Math.abs(c.lat) > ROAD_HALF + KERB_W + 0.6;
    if ((c.spd < 3 || wrongWay || up < 0.3) && this.time > 3) c.stuckT += dt;
    else if (offTrack && this.time > 3) c.stuckT += dt * 0.5;   // beached in the run-off for ~7 s
    else c.stuckT = Math.max(0, c.stuckT - dt * 2);
    if (c.stuckT < 3.5) return;
    if (this.respawn(c, c.stuckT >= 10)) c.respawns++;
  }

  /** Put a car back on the racing line a little behind where it is: never on top of another car, and (unless forced)
   *  only when no moving car is coming up behind. Returns false if there is no safe spot yet. */
  respawn(c: RaceCar, force = false): boolean {
    const L = this.T.length;
    let dR = NaN;
    for (const back of [5, 20, 35, -15, 50]) {
      const dd = c.d - back, lt = this.line.latAt(dd);
      let ok = true;
      for (const o of this.cars) {
        if (o === c || o.out) continue;
        const g = wrap(o.d - dd, L);
        if (Math.abs(g) < 12 && Math.abs(o.lat - lt) < 4) { ok = false; break; }       // a car sits there
        if (!force && o.spd >= 8 && g > -45 && g < 12 && Math.abs(o.lat) < ROAD_HALF + 2) { ok = false; break; } // one is coming
      }
      if (ok) { dR = dd; break; }
    }
    if (Number.isNaN(dR)) return false;
    const s = this.T.sample(dR); const lat = this.line.latAt(dR);
    c.v.reset(new Vector3(s.x - s.tz * lat, 0.03, s.z + s.tx * lat), Math.atan2(s.tx, s.tz), 12, this.keepDamage && !c.ai);
    c.stuckT = 0; c.lastD = ((dR % L) + L) % L; c.prog -= wrap(c.d - c.lastD, L); c.d = c.lastD; c.hint = s.i;
    if (c.ai) { c.ai.off = 0; c.ai.offTarget = 0; c.ai.passing = null; }
    return true;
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
