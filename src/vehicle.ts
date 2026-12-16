// Open-wheel car physics: Havok rigid body chassis + raycast suspension + simplified Pacejka tyres,
// aero downforce/drag, 1000 hp engine with 8-speed gearbox (top speed 360 km/h), driving aids, and part detachment on impact.
import {
  Scene, Vector3, Quaternion, Matrix, PhysicsBody, PhysicsMotionType, PhysicsShapeBox, PhysicsShapeContainer,
  PhysicsShapeCylinder, PhysicsRaycastResult, PhysicsEngine, TransformNode, Mesh, IPhysicsCollisionEvent, PhysicsShape,
} from '@babylonjs/core';
import { CarVisual, CAR } from './carModel';
import { Track, Surface } from './track';

import type { BodyDents } from './dent';
/** Velocity change in one crash (m/s, added up over ~0.15 s) that leaves the body unharmed, and the body damage per m/s past it. */
const BODY_HIT_FREE = 3, BODY_PER_DV = 0.03;
export const MASK = { CAR: 1, PARTS: 2, WALL: 4, PROPS: 8, GROUND: 16, GHOST: 32 };

export interface Inputs { throttle: number; brake: number; steer: number; noReverse?: boolean;
  /** Gas and brake held together while steering: slide the car through the bend (see Vehicle.driftAmt). */
  drift?: boolean; }
/** Drift: how much more sideways pull than the tyres' grip a full drift gives, and the speed it costs (m/s²). */
/** Front wheel lock (rad) at speed v: it shrinks as speed rises. The computer drivers use the same sum. */
export const steerLock = (v: number) => 0.34 / (1 + v * 0.045) + 0.035;
export const DRIFT_GAIN = 1.3, DRIFT_SCRUB = 1.0, DRIFT_MIN = 14;
export interface Aids { steering: boolean; abs: boolean; tc: boolean; }

const RHO = 1.225;
const MASS = 800;
const P_MAX = 746000;           // 1000 hp
// Gears spaced like a real F1 car's: each gear tops out at about 95, 130, 162, 194, 228, 265 and 305 km/h, and 8th
// runs into the rev limiter at 360 km/h, which is the car's top speed.
const RATIOS = [17.2, 12.58, 10.1, 8.43, 7.17, 6.17, 5.36, 4.56];
/** Shift up when the engine passes UPSHIFT_RPM; drop a gear once the gear below would run under DOWNSHIFT_RPM. */
const UPSHIFT_RPM = 11900, DOWNSHIFT_RPM = 11600;
const REV_LIMIT = 12400;
const CLA = 4.6, CDA = 0.92, FRONT_AERO = 0.44;  // low enough drag to reach 360 km/h
/** Default brake bias, the share of braking on the front axle. */
export const BIAS_DEF = 0.58;
/** Pit lane speed limit. */
export const PIT_KMH = 80;
/** Total brake torque over one front and one rear wheel (N·m). */
const BRAKE_T = 8400;
const MU0 = 1.75, ALPHA_P = 0.095, KAPPA_P = 0.10;
// rear tyres are much wider than the fronts on an F1 car (405 vs 305 mm): a bit more grip and a stiffer slip curve.
// Without this the car is neutral-to-oversteer, so a full keyboard steer input made the rear step out and the car snaked.
const REAR_MU = 1.08, ALPHA_PR = 0.085;
const MF_B = 1.10, MF_C = 1.85, MF_E = 0.15;
const L_REST = 0.12;
const SURF_MU: Record<Surface, number> = { road: 1, kerb: 1, grass: 0.58, gravel: 0.42, runoff: 0.92, sand: 0.45 };
// The player's arcade car: off the road it still grips evenly front and rear, so it slows down but never spins.
const ARCADE_MU: Record<Surface, number> = { road: 1, kerb: 1, grass: 0.8, gravel: 0.7, runoff: 0.95, sand: 0.72 };
// Extra rolling drag per wheel off the road, in newtons: a fixed part plus a part that grows with speed, up to a cap.
// Gravel slows a fast car hard (about 1 g) but still lets a car crawl out under power, at up to about 35 km/h, like
// real F1 gravel traps. (A fixed 1700 N per wheel used to be more than the rear tyres could push on gravel, so a car
// that stopped in a trap could never drive out.)
const SURF_DRAG: Record<Surface, [number, number, number]> = {
  road: [0, 0, 0], kerb: [0, 0, 0], grass: [250, 0, 250], gravel: [140, 62, 1800], runoff: [60, 4, 260], sand: [180, 45, 1300],
};

function mf(s: number) { const bs = MF_B * s; return Math.sin(MF_C * Math.atan(bs - MF_E * (bs - Math.atan(bs)))); }

export interface Wheel {
  front: boolean; left: boolean;
  hard: Vector3;          // local hardpoint (top of suspension travel)
  R: number; W: number; I: number;
  k: number; c: number;
  omega: number; angle: number;
  comp: number; prevComp: number; load: number;
  contact: boolean; surface: Surface; hint: number;
  slipA: number; slipK: number; fx: number; fy: number;
  brakeScale: number;
  attached: boolean;
  contactPoint: Vector3; contactNormal: Vector3;
  kerbPhase: number;
}

type PartKey = 'mono' | 'engine' | 'pods' | 'floor' | 'hoop' | 'nose' | 'frontWing' | 'rearWing' | 'wFR' | 'wFL' | 'wRR' | 'wRL';

export interface ImpactInfo { speed: number; g: number; point: Vector3; ground: boolean; dv: number; otherName: string; }

export class Vehicle {
  body: PhysicsBody;
  wheels: Wheel[] = [];
  gear = 1; rpm = 4000; shiftTimer = 0; reverse = false;
  steer = 0; steerInput = 0;
  tcActive = false; absActive = false;
  speed = 0; fwdSpeed = 0;
  gLong = 0; gLat = 0; gNow = 0;
  aeroF = 1; aeroR = 1; dragMul = 1; airTime = 0;
  tow = 1;   // drag share left when running in another car's slipstream (set by the race each step)
  /** Arcade driving (the player): the car goes where it is pointed; wheel lock, wheelspin and slides are handled for
   *  you, and a small mistake never spins the car. */
  arcade = false;
  /** Tyre grip for this compound in this weather (1 = medium tyre on a dry track). */
  gripMul = 1;
  /** Upgrades: engine power, brake force, downforce, drag, and how much drive is lost during a gear change. */
  powerMul = 1; brakeMul = 1; downMul = 1; dragUp = 1; shiftDip = 0.7;
  /** How badly the main body (tub, sidepods, engine cover, floor) is smashed, 0 to 1. A smashed body loses power and
   *  downforce. It only goes back to 0 on a reset or a repair. */
  bodyDamage = 0;
  /** Crumples the body meshes where they are hit (player's car only). */
  dents: BodyDents | null = null;
  /** Called when the body damage crosses a step (0.3, 0.6, 0.9). */
  onBodyDamage: ((level: number) => void) | null = null;
  private hitAcc = 0; private hitPeak = 0;
  private rDes = 0;
  /** 0..1: how far into a drift the car is. While drifting the tyres let go and the car follows a tighter arc than
   *  grip allows, nose turned in by up to about 17 degrees, losing a little speed instead of braking hard. */
  driftAmt = 0; private driftDir = 0;
  // --- the steering wheel's controls (player car) ---
  /** Front share of the braking force, like the BB dial on a real wheel (0.52 to 0.66). */
  brakeBias = BIAS_DEF;
  /** Pit lane speed limiter: holds the car at 80 km/h. */
  pitLimiter = false;
  /** Gearbox in neutral: the engine revs freely and drives nothing. */
  neutral = false;
  /** Tyre surface temperatures in °C (FR, FL, RR, RL): a simple estimate from tyre slip and speed, for the screen. */
  tyreT = [70, 70, 70, 70];
  detached = new Set<PartKey>();
  looseBodies: { body: PhysicsBody | null; node: TransformNode; key: PartKey; t: number }[] = [];
  onImpact: ((e: ImpactInfo) => void) | null = null;
  onDetach: ((key: string, node: TransformNode) => void) | null = null;
  onScrape: ((p: Vector3, intensity: number) => void) | null = null;
  scrapeLevel = 0;
  odo = 0;
  /** parts can break off (off for AI cars in a race, so a nudge does not end their race) */
  damage = true;
  /** How hard a hit must be to break a part off. 1 in the crash test; higher in time trial and races, where a kerb
   *  or a small nudge should not rip a wing off. */
  toughness = 1;
  onCarHit: ((otherIdx: number, impulse: number) => void) | null = null;
  private scrapeHold = 0;
  private nRpm = 4000;
  private velHist: Vector3[] = [];
  private shapes: { key: PartKey; shape: PhysicsShape; pos: Vector3; ext: Vector3 }[] = [];
  private ray = new PhysicsRaycastResult();
  private tmp = { m: new Matrix(), q: new Quaternion() };
  private lastImpactT = -1;
  time = 0;
  frozen = false;
  revHold = 0;
  dbgNoLat = false;
  private orig = new Map<TransformNode, { parent: TransformNode | null; pos: Vector3; rot: Vector3; quat: Quaternion | null }>();

  constructor(public scene: Scene, public vis: CarVisual, public track: Track, public aids: Aids) {
    const root = vis.root;
    root.rotationQuaternion = Quaternion.Identity();
    for (const n of [vis.nose, vis.frontWing, vis.rearWing, ...vis.wheels.map(w => w.pivot)] as TransformNode[])
      this.orig.set(n, { parent: n.parent as TransformNode | null, pos: n.position.clone(), rot: n.rotation.clone(), quat: n.rotationQuaternion?.clone() ?? null });
    this.body = new PhysicsBody(root, PhysicsMotionType.DYNAMIC, false, scene);
    const defs: [PartKey, Vector3, Vector3][] = [
      ['mono', new Vector3(0, 0.47, 0.2), new Vector3(0.8, 0.46, 2.2)],
      ['engine', new Vector3(0, 0.45, -1.6), new Vector3(0.62, 0.48, 1.4)],
      ['pods', new Vector3(0, 0.33, -0.45), new Vector3(1.52, 0.38, 1.9)],
      ['floor', new Vector3(0, 0.095, -0.35), new Vector3(1.5, 0.07, 3.2)],
      ['hoop', new Vector3(0, 0.9, -0.75), new Vector3(0.3, 0.38, 0.7)],
      ['nose', new Vector3(0, 0.36, 2.25), new Vector3(0.42, 0.28, 1.6)],
      ['frontWing', new Vector3(0, 0.2, 2.86), new Vector3(1.95, 0.24, 0.6)],
      ['rearWing', new Vector3(0, 0.74, -2.45), new Vector3(1.04, 0.66, 0.62)],
    ];
    for (const [key, pos, ext] of defs) this.shapes.push({ key, shape: this.makeBox(pos, ext, key), pos, ext });
    // wheels
    vis.wheels.forEach((wv, i) => {
      const W = wv.front ? CAR.frontW : CAR.rearW;
      const x = (wv.front ? CAR.frontX : CAR.rearX) * (wv.left ? -1 : 1);
      const z = wv.front ? CAR.frontZ : CAR.rearZ;
      const staticComp = 0.016;
      this.wheels.push({
        front: wv.front, left: wv.left, hard: new Vector3(x, CAR.wheelY + L_REST - staticComp, z),
        R: CAR.wheelR, W, I: 1.3, k: wv.front ? 115000 : 135000, c: wv.front ? 5200 : 6000,
        omega: 0, angle: 0, comp: staticComp, prevComp: staticComp, load: 0, contact: false, surface: 'road', hint: 0,
        slipA: 0, slipK: 0, fx: 0, fy: 0, brakeScale: 1, attached: true, contactPoint: new Vector3(), contactNormal: new Vector3(0, 1, 0), kerbPhase: 0,
      });
      const key = (['wFR', 'wFL', 'wRR', 'wRL'] as PartKey[])[i];
      // kept clear of the ground (bottom 0.16 m up) in case a container child filter is not honoured
      const pos = new Vector3(x, CAR.wheelY + 0.09, z);
      const ext = new Vector3(W + 0.02, 0.5, 0.66);
      // attached wheels collide with walls, props and other cars only; the ground is handled by the suspension rays
      this.shapes.push({ key, shape: this.makeBox(pos, ext, key, MASK.WALL | MASK.PROPS | MASK.PARTS | MASK.CAR), pos, ext });
    });
    this.rebuildShape();
    this.body.setCollisionCallbackEnabled(true);
    this.body.getCollisionObservable().add(e => this.onCollision(e));
  }

  /** A retired car (DNF) is a ghost: other cars drive through it, while it still sits on the ground and walls. */
  ghost = false;
  setGhost(on: boolean) {
    if (this.ghost === on) return;
    this.ghost = on;
    const m = on ? MASK.GHOST : MASK.CAR;
    for (const s of this.shapes) s.shape.filterMembershipMask = m;
    if (this.body.shape) this.body.shape.filterMembershipMask = m;
  }

  private makeBox(pos: Vector3, ext: Vector3, key: string, collide = MASK.WALL | MASK.PROPS | MASK.PARTS | MASK.GROUND | MASK.CAR): PhysicsShape {
    const s = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), ext, this.scene);
    s.material = { friction: key === 'floor' ? 0.32 : 0.45, restitution: 0.12 };
    s.filterMembershipMask = MASK.CAR; s.filterCollideMask = collide;
    return s;
  }

  private rebuildShape() {
    const c = new PhysicsShapeContainer(this.scene);
    for (const s of this.shapes) if (!this.detached.has(s.key)) c.addChild(s.shape, s.pos, Quaternion.Identity());
    c.filterMembershipMask = this.ghost ? MASK.GHOST : MASK.CAR;
    const old = this.body.shape;
    const lv = this.body.getLinearVelocity(), av = this.body.getAngularVelocity();
    this.body.shape = c;
    const lost = (this.detached.has('frontWing') ? 8 : 0) + (this.detached.has('rearWing') ? 7 : 0) + (this.detached.has('nose') ? 10 : 0) +
      ['wFR', 'wFL', 'wRR', 'wRL'].filter(k => this.detached.has(k as PartKey)).length * 14;
    // Havok stores inertia per unit of mass, so divide the real values (kg·m²) by the mass.
    const m = MASS - lost;
    this.body.setMassProperties({ mass: m, centerOfMass: new Vector3(0, 0.30, -0.15), inertia: new Vector3(1250 / m, 1400 / m, 240 / m), inertiaOrientation: Quaternion.Identity() });
    this.body.setLinearVelocity(lv); this.body.setAngularVelocity(av);
    if (old && old !== c) (old as PhysicsShapeContainer).dispose?.();
    this.body.setLinearDamping(0.0); this.body.setAngularDamping(0.03);
  }

  reset(pos: Vector3, heading: number, speed = 0, keepDamage = false) {
    this.setGhost(false);
    if (!keepDamage) {
      for (const l of this.looseBodies) l.body?.dispose();
      this.looseBodies = [];
      this.restoreParts();
      this.detached.clear();
      this.aeroF = this.aeroR = this.dragMul = 1;
      this.bodyDamage = 0; this.dents?.repair();
    }
    this.airTime = 0;
    const root = this.vis.root;
    root.position.copyFrom(pos);
    root.rotationQuaternion = Quaternion.FromEulerAngles(0, heading, 0);
    this.body.disablePreStep = false;
    this.rebuildShape();
    // teleport the Havok body right away so the first step does not start from the old pose
    root.computeWorldMatrix(true);
    (this.scene.getPhysicsEngine() as any)?.getPhysicsPlugin?.()?.setPhysicsBodyTransformation?.(this.body, root);
    const fwd = new Vector3(Math.sin(heading), 0, Math.cos(heading));
    this.body.setLinearVelocity(fwd.scale(speed));
    this.body.setAngularVelocity(Vector3.Zero());
    for (const w of this.wheels) { w.omega = speed / w.R; if (!keepDamage) w.attached = true; w.comp = 0.016; w.brakeScale = 1; }
    this.gear = speed > 0 ? this.gearFor(speed) : 1; this.reverse = false; this.steer = 0;
    this.pitLimiter = false; this.neutral = false;
    this.tyreT = [70, 70, 70, 70];
    this.velHist = [];
    this.lastImpactT = -1;
    this.scene.onAfterPhysicsObservable.addOnce(() => { this.body.disablePreStep = true; });
  }

  /** A repair while driving: every broken part goes back on at once and the car keeps its speed and place. */
  repairInPlace() {
    for (const l of this.looseBodies) l.body?.dispose();
    this.looseBodies = [];
    this.restoreParts();
    this.detached.clear();
    this.aeroF = this.aeroR = this.dragMul = 1;
    this.bodyDamage = 0; this.dents?.repair();
    this.rebuildShape();
    for (const w of this.wheels) { if (!w.attached) { w.attached = true; w.omega = this.fwdSpeed / w.R; w.comp = 0.016; } w.brakeScale = 1; }
  }

  /** Put every part back on the car with its original local transform. */
  restoreParts() {
    for (const [n, o] of this.orig) {
      n.parent = o.parent;
      n.position.copyFrom(o.pos);
      if (o.quat) n.rotationQuaternion = o.quat.clone(); else { n.rotationQuaternion = null; n.rotation.copyFrom(o.rot); }
    }
    for (const w of this.vis.wheels) for (const a of w.arms) a.setEnabled(true);
    for (const n of this.orig.keys()) n.setEnabled(true);
  }

  /** Clear away parts that broke off more than maxAge seconds ago (time trial and race), so the debris does not
   *  lie around the track as odd floating shapes. The parts come back on the car when it is reset. */
  tidyLooseParts(maxAge: number) {
    for (const l of this.looseBodies) {
      if (!l.body || this.time - l.t < maxAge) continue;
      l.body.dispose(); l.body = null; l.node.setEnabled(false);
    }
  }

  private gearFor(v: number) {
    for (let g = 1; g <= 8; g++) { const rpm = (v / CAR.wheelR) * RATIOS[g - 1] * 60 / (2 * Math.PI); if (rpm < 11200) return g; }
    return 8;
  }

  /** Called before each fixed physics substep. */
  preStep(dt: number, inp: Inputs) {
    this.time += dt;
    this.dents?.update(this.time);
    this.hitAcc *= Math.exp(-dt / 0.15); this.hitPeak = Math.min(this.hitPeak, this.hitAcc);
    const body = this.body; const root = this.vis.root;
    root.computeWorldMatrix(true);
    const M = root.getWorldMatrix();
    const up = Vector3.TransformNormal(Vector3.Up(), M).normalize();
    const fwd = Vector3.TransformNormal(Vector3.Forward(), M).normalize();
    const right = Vector3.TransformNormal(Vector3.Right(), M).normalize();
    const v = body.getLinearVelocity();
    const w = body.getAngularVelocity();
    const com = Vector3.TransformCoordinates(new Vector3(0, 0.30, -0.15), M);
    this.speed = v.length();
    this.fwdSpeed = Vector3.Dot(v, fwd);
    const pe = this.scene.getPhysicsEngine() as any;

    // ---------------- input processing & aids ----------------
    let throttle = inp.throttle, brake = inp.brake;
    const vFwd0 = Math.max(0, this.fwdSpeed);
    const wantDrift = !!inp.drift && vFwd0 > DRIFT_MIN && Math.abs(inp.steer) > 0.2 && !this.reverse && !this.pitLimiter
      && this.wheels.some(x => x.attached && x.contact);
    if (wantDrift && this.driftAmt < 0.05) this.driftDir = Math.sign(inp.steer);
    const driftOn = wantDrift && Math.sign(inp.steer) === this.driftDir;
    this.driftAmt = driftOn ? Math.min(1, this.driftAmt + dt * 5) : Math.max(0, this.driftAmt - dt * 4);
    if (driftOn) { throttle = Math.min(throttle, 0.5); brake = 0; }       // the slide itself does the slowing
    else if (throttle > 0.05 && brake > 0.05 && !this.reverse) throttle = 0;  // gas and brake without a drift: the brake wins
    // pit limiter: no power above the limit, and fading in just below it so the speed settles there
    if (this.pitLimiter) throttle = Math.min(throttle, Math.max(0, (PIT_KMH / 3.6 - this.fwdSpeed) * 0.8));
    if (this.reverse) { const t = throttle; throttle = brake; brake = t; if (inp.throttle > 0.1 && Math.abs(this.fwdSpeed) < 1) this.reverse = false; }
    else if (!inp.noReverse && inp.brake > 0.5 && inp.throttle < 0.1 && Math.abs(this.fwdSpeed) < 0.6) { this.revHold += dt; if (this.revHold > 0.35) this.reverse = true; }
    else this.revHold = 0;
    const vAbs = Math.max(0, this.fwdSpeed);
    const maxSteer = steerLock(vAbs);
    let target = inp.steer * maxSteer;
    if (this.arcade) { this.aids.steering = true; this.aids.abs = true; this.aids.tc = true; }
    if (this.aids.steering) {
      // Steering help works like a driver's hands: the key asks for a turn rate, and the wheel is set to get it.
      // Feed-forward gives the turn at once; feedback on the real yaw rate catches the rear before it steps out,
      // so a full keyboard press no longer makes the car snake (the old help kept steering the front wheels straight).
      const vr = Vector3.Dot(v, right);
      const yawRate = Vector3.Dot(w, up);
      const L = CAR.frontZ - CAR.rearZ;
      const vC = Math.max(4, vAbs);
      const aMax = 1.05 * MU0 * (9.81 + 0.6 * vAbs * vAbs * CLA / MASS) * (brake > 0.3 ? 0.9 : 1);
      const rDes = inp.steer * Math.min(maxSteer * vC / L, aMax * this.gripMul / vC);
      this.rDes = rDes;
      const blend = Math.min(1, Math.max(0, (vAbs - 6) / 8)); // full effect above about 50 km/h
      const ff = rDes * L / vC;
      const fb = 0.15 * (rDes - yawRate);
      target = target + blend * (ff + fb - target);
      // never ask the front tyres for more slip than their peak
      const vFrontLat = vr + yawRate * CAR.frontZ;
      const beta = Math.atan2(vFrontLat, Math.max(5, vAbs));
      target = Math.max(beta - ALPHA_P * 1.15, Math.min(beta + ALPHA_P * 1.15, target));
      target = Math.max(-0.42, Math.min(0.42, target));
    }
    const rate = 7 * dt; // front wheels turn quickly so key presses show at once
    this.steer += Math.max(-rate, Math.min(rate, target - this.steer));

    // ---------------- engine & gearbox ----------------
    const rearOmega = (this.wheels[2].omega + this.wheels[3].omega) / 2;
    const ratio = this.reverse ? 12 : RATIOS[this.gear - 1];
    let engOmega = Math.abs(rearOmega) * ratio;
    const idle = 4000 * 2 * Math.PI / 60;
    const clutchSlip = engOmega < idle * 1.6;
    if (clutchSlip) engOmega = idle * 1.6 + throttle * idle * 0.6;
    this.rpm = engOmega * 60 / (2 * Math.PI);
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    if (!this.reverse && this.shiftTimer <= 0) {
      const spinning = Math.abs(rearOmega) * CAR.wheelR > Math.abs(this.speed) * 1.25 + 3;
      // gears go on road speed, so wheelspin and a wheel locking for a moment under braking do not move the gearbox
      // (it only shifts up early if the engine is about to hit the limiter). Lifting off or braking, it drops a gear
      // as soon as the gear below fits, so the gear always matches the speed; the old rule waited until the engine
      // fell to 7400 rpm, which left the car in 7th or 8th at 220 km/h after braking. On the throttle it waits a
      // little longer, so it never shifts up and down in turn.
      const roadRpm = (g: number) => Math.abs(this.fwdSpeed) / CAR.wheelR * RATIOS[g - 1] * 60 / (2 * Math.PI);
      if ((roadRpm(this.gear) > UPSHIFT_RPM || this.rpm > REV_LIMIT - 100) && this.gear < 8 && !spinning) { this.gear++; this.shiftTimer = 0.03; }
      else if (this.gear > 1 && roadRpm(this.gear - 1) < (throttle > 0.3 ? DOWNSHIFT_RPM - 1000 : DOWNSHIFT_RPM) && !clutchSlip) { this.gear--; this.shiftTimer = 0.05; }
    }
    let tEng = this.powerMul * (1 - 0.35 * this.bodyDamage) * Math.min(640, P_MAX / Math.max(engOmega, 400));
    // the rev limiter: power fades out over the last 200 rpm, so 8th gear holds the car at 360 km/h
    tEng *= Math.max(0, Math.min(1, (REV_LIMIT - this.rpm) / 200));
    let driveT = tEng * throttle * ratio * 0.93;
    // F1 gearboxes shift without a break in drive; a short, small dip in torque is all you feel
    if (this.shiftTimer > 0) driveT *= this.shiftDip;
    if (throttle < 0.05 && !clutchSlip) driveT = -0.08 * 640 * ratio * Math.min(1, this.rpm / 9000);
    if (this.reverse) driveT = -Math.abs(driveT) * (throttle > 0.05 ? 1 : 0) * 0.22;
    if (this.neutral && !this.reverse) {
      // nothing goes to the wheels; the engine revs up and down freely with the throttle
      driveT = 0;
      this.nRpm += ((4000 + throttle * 8000) - this.nRpm) * Math.min(1, dt * (throttle > 0.05 ? 5 : 2.5));
      this.rpm = this.nRpm;
    } else this.nRpm = this.rpm;
    // traction control works inside the fast wheel loop below (like ABS): it holds rear wheelspin just under the
    // tyre's peak, less when the tyre is also holding the car sideways. (The old one cut power in big steps and only
    // looked at forward spin, so launches were slow and W+A out of a slow corner could still spin the car.)
    this.tcActive = false;

    // ---------------- aero ----------------
    const vAir = Math.max(0, this.fwdSpeed);
    const q = 0.5 * RHO * vAir * vAir;
    // downforce needs the car upright and near the ground; a tumbling or flying car gets almost none
    const upright = Math.max(0, up.y);
    const aeroScale = upright * upright * (this.airTime > 0.08 ? 0.12 : 1);
    const bodyAero = 1 - 0.3 * this.bodyDamage;
    const dfF = q * CLA * this.downMul * FRONT_AERO * this.aeroF * aeroScale * bodyAero, dfR = q * CLA * this.downMul * (1 - FRONT_AERO) * this.aeroR * aeroScale * bodyAero;
    const pF = Vector3.TransformCoordinates(new Vector3(0, 0.3, CAR.frontZ), M);
    const pR = Vector3.TransformCoordinates(new Vector3(0, 0.3, CAR.rearZ), M);
    body.applyImpulse(up.scale(-dfF * dt), pF);
    body.applyImpulse(up.scale(-dfR * dt), pR);
    const sp = this.speed;
    if (sp > 0.1) body.applyImpulse(v.scale(-0.5 * RHO * CDA * this.dragMul * this.dragUp * this.tow * sp * dt), com);

    // ---------------- wheels ----------------
    this.absActive = false;
    let anyContact = false;
    for (const wh of this.wheels) {
      if (!wh.attached) continue;
      const hard = Vector3.TransformCoordinates(wh.hard, M);
      const rayLen = L_REST + wh.R;
      const to = hard.add(up.scale(-rayLen));
      pe.raycastToRef(hard, to, this.ray, { collideWith: MASK.GROUND });
      wh.prevComp = wh.comp;
      if (!this.ray.hasHit) { wh.contact = false; wh.comp = 0; wh.load = 0; this.spinFree(wh, dt, wh.front ? 0 : driveT / 2, brake); continue; }
      const hitDist = Vector3.Distance(hard, this.ray.hitPointWorld);
      // surface & kerb bumps
      const qy = this.track.query(this.ray.hitPointWorld.x, this.ray.hitPointWorld.z, wh.hint);
      wh.hint = qy.i; wh.surface = qy.surface;
      let bump = 0;
      if (qy.surface === 'kerb') { wh.kerbPhase += Math.abs(this.fwdSpeed) * dt; bump = 0.016 + 0.006 * Math.sin(wh.kerbPhase * Math.PI * 2 / 1.0); }  // a small rumble, never a launch
      else if (qy.surface === 'gravel' || qy.surface === 'sand') bump = 0.004 * Math.sin(this.time * 90 + wh.hard.x * 10);
      else if (qy.surface === 'grass') bump = 0.006 * Math.sin(this.time * 31 + wh.hard.z * 7);
      wh.comp = Math.max(0, rayLen - hitDist + bump);
      if (wh.comp <= 0) { wh.contact = false; wh.load = 0; this.spinFree(wh, dt, wh.front ? 0 : driveT / 2, brake); continue; }
      wh.contact = true; anyContact = true;
      const n = this.ray.hitNormalWorld.clone().normalize();
      wh.contactNormal.copyFrom(n);
      wh.contactPoint.copyFrom(this.ray.hitPointWorld);
      const compVel = (wh.comp - wh.prevComp) / dt;
      let Fz = wh.k * wh.comp + wh.c * compVel;
      if (wh.comp > 0.085) Fz += (wh.comp - 0.085) * 900000; // bump stop
      Fz = Math.max(0, Math.min(Fz, 60000));
      wh.load = Fz;
      // contact velocity
      const cp = this.ray.hitPointWorld;
      const r = cp.subtract(com);
      const vc = v.add(Vector3.Cross(w, r));
      // wheel heading
      const st = wh.front ? this.steer : 0;
      const cs = Math.cos(st), sn = Math.sin(st);
      let wf = fwd.scale(cs).add(right.scale(sn));
      wf = wf.subtract(n.scale(Vector3.Dot(wf, n))).normalize();
      const wr = Vector3.Cross(n, wf).normalize();
      const vLong = Vector3.Dot(vc, wf), vLat = Vector3.Dot(vc, wr);
      const denom = Math.max(Math.abs(vLong), 3.0);
      const tanA = vLat / denom;
      wh.slipA = Math.atan(tanA);
      let mu = MU0 * (1 - 0.10 * (Fz / 3000 - 1));
      mu = Math.max(1.15, Math.min(1.95, mu)) * (this.arcade ? ARCADE_MU : SURF_MU)[wh.surface] * (wh.front ? 1 : REAR_MU) * this.gripMul;
      const aP = wh.front ? ALPHA_P : ALPHA_PR;
      // brakes
      const bMax = BRAKE_T * this.brakeMul * (wh.front ? this.brakeBias : 1 - this.brakeBias);
      let bT = brake * bMax;
      // ABS works inside the fast wheel loop below (about 1200 times a second). It holds each wheel's braking slip
      // just under the tyre's peak, and lower when the tyre is also needed for cornering, so the car still turns
      // while braking. (The old ABS let the wheels lock and release about ten times a second; locked front wheels
      // have no sideways grip, so S+A went straight.)
      const abs = this.aids.abs && bT > 0;
      const syRaw = Math.abs(tanA) / (wh.front ? ALPHA_P : ALPHA_PR), syA = Math.min(1, syRaw);
      const kTarget = KAPPA_P * 0.95 * Math.sqrt(Math.max(0.12, 1 - syA * syA));
      let absCut = 0;
      const tc = this.aids.tc && !wh.front && throttle > 0.05 && !this.reverse;
      const tD = wh.front ? 0 : driveT / 2;
      // integrate wheel spin with inner substeps (stiff), averaging tyre forces
      const N = 10, h = dt / N;
      let sFx = 0, sFy = 0;
      for (let it = 0; it < N; it++) {
        const kappa = (wh.omega * wh.R - vLong) / denom;
        const sx = kappa / KAPPA_P, sy = tanA / aP;
        const s = Math.hypot(sx, sy);
        let fx = 0, fy = 0;
        if (s > 1e-6) { const F = mu * Fz * mf(s); fx = F * sx / s; fy = -F * sy / s; }
        // low-speed lateral damping (stops creeping when parked)
        if (Math.abs(vLong) < 1.5) fy = Math.max(-mu * Fz, Math.min(mu * Fz, fy - vLat * 400));
        let tDi = tD;
        if (tc && tD > 0 && syRaw > 1.1) { tDi = 0; this.tcActive = true; } // rear sliding sideways: no power until it grips
        else if (tc && tD > 0 && kappa > kTarget) { tDi = Math.min(tD, Math.max(0, fx * wh.R)); this.tcActive = true; }
        let T = tDi - fx * wh.R;
        const om0 = wh.omega;
        wh.omega += (T / wh.I) * h;
        let bTi = bT;
        if (abs && kappa < -kTarget) { bTi = 0; absCut++; }
        if (bTi > 0) {
          const dOm = (bTi / wh.I) * h;
          if (Math.abs(wh.omega) <= dOm) wh.omega = 0; else wh.omega -= Math.sign(wh.omega) * dOm;
        }
        if (om0 !== 0 && Math.sign(wh.omega) !== Math.sign(om0) && bTi > 0) wh.omega = 0;
        sFx += fx; sFy += fy;
        wh.slipK = kappa;
      }
      if (absCut > 0 && brake > 0.1) this.absActive = true;
      const Fx = sFx / N, Fy = this.dbgNoLat ? 0 : sFy / N * (1 - this.driftAmt); // drifting: the arc is set below
      wh.fx = Fx; wh.fy = Fy;
      // tyre temperature for the screen: heated by the power lost in sliding plus a little rolling, cooled by the air
      const slipP = Math.abs(Fx * (wh.omega * wh.R - vLong)) + Math.abs(Fy * vLat);
      const ti = this.wheels.indexOf(wh);
      const tt = this.tyreT[ti];
      this.tyreT[ti] = tt + dt * ((slipP + 0.02 * Fz * Math.abs(vLong)) / 2600 - (tt - 30) * (0.02 + Math.abs(vLong) * 0.0012));
      // rolling / surface drag
      const [d0, d1, dMax] = SURF_DRAG[wh.surface];
      const surfDrag = Math.min(dMax, d0 + d1 * Math.abs(vLong));
      const roll = (0.012 * Fz + surfDrag) * Math.sign(vLong) * Math.min(1, Math.abs(vLong));
      const F = wf.scale(Fx - roll).add(wr.scale(Fy)).add(n.scale(Fz));
      body.applyImpulse(F.scale(dt), cp);
      wh.angle += wh.omega * dt;
    }
    // Arcade stability: the car may slide a little, but never more than a few degrees and never into a spin. Any
    // sideways speed past that is scrubbed off, and any turn rate past what the driver asks for is taken away.
    if (this.driftAmt > 0 && anyContact) this.driftStep(dt, inp, driftOn, maxSteer, up, fwd, right);
    if (this.arcade && anyContact && vAbs > 7 && !this.reverse && this.driftAmt < 0.02) {
      const v2 = body.getLinearVelocity(), w2 = body.getAngularVelocity();   // after this step's tyre forces
      const vr = Vector3.Dot(v2, right), yawRate = Vector3.Dot(w2, up);
      const k = Math.min(1, dt * 7);
      const bMax = Math.tan(0.07) * vAbs;
      if (Math.abs(vr) > bMax) body.setLinearVelocity(v2.subtract(right.scale((vr - Math.sign(vr) * bMax) * k)));
      const lim = Math.abs(this.rDes) * 1.12 + 0.06;
      if (Math.abs(yawRate) > lim) body.setAngularVelocity(w2.subtract(up.scale((yawRate - Math.sign(yawRate) * lim) * k)));
    }
    // Floor contact. The plank and its titanium skid blocks only touch the road when the car is squashed down by
    // downforce at high speed and meets a bump or a crest, or bottoms out over a kerb at speed. A small, made-up
    // road bump pattern (by distance travelled) gives the short bursts seen on real cars; slow kerb hops give none.
    this.odo += sp * dt;
    const plankY = Vector3.TransformCoordinates(new Vector3(0, 0.06, -0.3), M).y;
    const roughness = sp > 30 ? 0.014 * Math.max(0, Math.sin(this.odo * 0.31) * Math.sin(this.odo * 1.73 + 0.6)) * Math.min(1, (sp - 30) / 30) : 0;
    const kerbHit = sp > 36 && this.wheels.some(x => x.attached && x.contact && x.surface === 'kerb' && x.comp > 0.09);
    const gap = plankY - roughness;
    const touching = sp > 25 && (gap < 0.016 || kerbHit || plankY < 0.0);
    this.scrapeHold = touching ? 0.05 + Math.random() * 0.04 : Math.max(0, this.scrapeHold - dt); // a touch throws sparks for a few hundredths of a second
    this.scrapeLevel = this.scrapeHold > 0 && sp > 25 ? Math.min(1, (sp - 20) / 55) : 0;
    if (this.scrapeLevel > 0 && this.onScrape) {
      const z = [0.95, -0.3, -1.35][(Math.random() * 3) | 0]; // front, middle and rear skid blocks
      this.onScrape(Vector3.TransformCoordinates(new Vector3((Math.random() - 0.5) * 0.25, 0.03, z), M), this.scrapeLevel);
    }
    this.airTime = anyContact ? 0 : this.airTime + dt;
  }

  /** Drift: the car's path bends as the steering asks, up to DRIFT_GAIN times what grip alone allows, while the
   *  nose is turned into the bend. Once the keys let go, the nose swings back in line with the path before the
   *  tyres take over again, so the car straightens instead of spinning. */
  private driftStep(dt: number, inp: Inputs, on: boolean, maxSteer: number, up: Vector3, fwd: Vector3, right: Vector3) {
    const body = this.body, a = this.driftAmt;
    const v = body.getLinearVelocity(), w = body.getAngularVelocity();
    const vUp = Vector3.Dot(v, up);
    const vh = v.subtract(up.scale(vUp));
    const s = vh.length();
    if (s < 3) return;
    const L = CAR.frontZ - CAR.rearZ, vC = Math.max(4, s);
    // grip of what the tyres are on: a drift on grass or gravel holds the car no better than driving on it does
    let sm = 0, sc = 0;
    for (const wh of this.wheels) if (wh.attached && wh.contact) { sm += (this.arcade ? ARCADE_MU : SURF_MU)[wh.surface]; sc++; }
    const aGrip = MU0 * this.gripMul * (sc ? sm / sc : 1) * (9.81 + 0.6 * s * s * CLA / MASS);
    // the turn of the path itself: while the drift fades out the car still follows the wheel at normal grip
    const gain = on ? DRIFT_GAIN : 1;
    const omP = inp.steer * Math.min(maxSteer * vC / L * gain, gain * 1.05 * aGrip / vC) * a;
    // heading against the path: + when the nose points right of where the car is going
    const vf = Vector3.Dot(vh, fwd), vr = Vector3.Dot(vh, right);
    const beta = -Math.atan2(vr, Math.max(0.5, vf));
    const betaT = on ? this.driftDir * 0.3 * a : 0;
    const yawT = omP + 5 * (betaT - beta);
    const yaw = Vector3.Dot(w, up);
    body.setAngularVelocity(w.add(up.scale((yawT - yaw) * Math.min(1, dt * 14))));
    // turn the velocity along the arc and take off the speed the slide costs
    const th = omP * dt;
    const c = Math.cos(th), sn = Math.sin(th);
    const fx = vh.x * c + vh.z * sn, fz = -vh.x * sn + vh.z * c;   // a turn about +Y, right-handed for +steer
    const k = Math.max(0, s - DRIFT_SCRUB * a * dt) / s;
    body.setLinearVelocity(new Vector3(fx * k, 0, fz * k).add(up.scale(vUp)));
  }

  private spinFree(wh: Wheel, dt: number, T: number, brake: number) {
    wh.omega += (T / (wh.I * 2)) * dt;
    if (brake > 0) wh.omega *= Math.max(0, 1 - brake * dt * 30);
    wh.omega *= 1 - dt * 0.3;
    wh.omega = Math.max(-400, Math.min(400, wh.omega));
    wh.angle += wh.omega * dt;
    wh.slipK = 0; wh.slipA = 0; wh.fx = wh.fy = 0;
  }

  /** After each physics substep: G-force measurement (50 ms window = typical structural crush time). */
  postStep(dt: number) {
    const v = this.body.getLinearVelocity().clone();
    this.velHist.push(v);
    const win = Math.round(0.05 / dt);
    if (this.velHist.length > win + 1) this.velHist.shift();
    if (this.velHist.length > win) {
      const a = v.subtract(this.velHist[0]).scale(1 / (win * dt));
      a.y += 9.81; // accelerometer feels gravity
      this.gNow = a.length() / 9.81;
      const M = this.vis.root.getWorldMatrix();
      const fwd = Vector3.TransformNormal(Vector3.Forward(), M).normalize();
      const right = Vector3.TransformNormal(Vector3.Right(), M).normalize();
      this.gLong = Vector3.Dot(a, fwd) / 9.81; this.gLat = Vector3.Dot(a, right) / 9.81;
    }
  }

  private onCollision(e: IPhysicsCollisionEvent) {
    const imp = e.impulse || 0;
    if (!e.point || imp < 600) return;
    const other = e.collidedAgainst;
    const otherCar = other?.transformNode?.metadata?.carIdx;
    if (otherCar !== undefined && this.onCarHit) this.onCarHit(otherCar as number, imp);
    const isGround = other && other.transformNode && other.transformNode.name === 'groundCol';
    // local point on the car
    const inv = this.vis.root.computeWorldMatrix(true).clone().invert();
    const lp = Vector3.TransformCoordinates(e.point, inv);
    const dv = imp / MASS; // m/s change from this contact
    if (this.onImpact && dv > 1.5 && this.time - this.lastImpactT > 0.05) {
      this.lastImpactT = this.time;
      this.onImpact({ speed: this.speed, g: this.gNow, point: e.point.clone(), ground: !!isGround, dv, otherName: other?.transformNode?.name ?? '' });
    }
    if (!this.damage) return;
    // damage thresholds (velocity change from a single contact)
    const candidates: [PartKey, number][] = [];
    const near = (key: PartKey) => {
      const s = this.shapes.find(x => x.key === key)!;
      const d = lp.subtract(s.pos); const e2 = s.ext.scale(0.5);
      const dx = Math.max(0, Math.abs(d.x) - e2.x), dy = Math.max(0, Math.abs(d.y) - e2.y), dz = Math.max(0, Math.abs(d.z) - e2.z);
      return Math.hypot(dx, dy, dz);
    };
    const thr: Record<string, number> = { frontWing: 2.0, nose: 4.5, rearWing: 4.0, wFR: 4.0, wFL: 4.0, wRR: 4.8, wRL: 4.8 };
    // barriers and tyre walls are a real crash: the car breaks there as easily as in the crash test,
    // even in a race where knocks with other cars and kerbs are softened
    const otherName = other?.transformNode?.name ?? '';
    const tough = otherName === 'barrierCol' || otherName === 'tyreCol' ? Math.min(1, this.toughness) : this.toughness;
    for (const key of Object.keys(thr) as PartKey[]) {
      if (this.detached.has(key)) continue;
      const d = near(key);
      if (d < 0.35 && dv * (isGround ? 0.6 : 1) > thr[key] * tough) candidates.push([key, d]);
    }
    // a really big hit shakes loose parts anywhere
    if (dv > 8 * tough) for (const key of Object.keys(thr) as PartKey[]) if (!this.detached.has(key) && Math.random() < Math.min(0.6, (dv - 6 * tough) * 0.06)) candidates.push([key, 1]);
    for (const [key] of candidates) this.detach(key, e.normal ?? Vector3.Up(), dv);
    // the main body crumples too. A crash is spread over many contact events, so they are added up over a short
    // window; the body takes damage as that total rises past what a firm nudge gives.
    const hitDv = isGround ? (dv > 6 ? (dv - 6) * 0.5 : 0) : dv;
    if (hitDv > 0.3) {
      this.hitAcc += hitDv / tough;
      const over = Math.max(0, this.hitAcc - BODY_HIT_FREE), was = Math.max(0, this.hitPeak - BODY_HIT_FREE);
      if (over > was) {
        const inc = over - was;
        this.hitPeak = this.hitAcc;
        const before = this.bodyDamage;
        this.bodyDamage = Math.min(1, this.bodyDamage + inc * BODY_PER_DV);
        for (const step of [0.3, 0.6, 0.9]) if (before < step && this.bodyDamage >= step) this.onBodyDamage?.(step);
        if (this.dents) {
          // dent the panel nearest the contact (wheels and wings stick out past the body), pushed in toward the middle
          const z = Math.max(-2.6, Math.min(2.9, lp.z));
          const half = z > 1.0 ? 0.22 : z > -1.45 ? (z > 0.5 ? 0.42 : 0.76) : 0.34;
          const c = new Vector3(Math.max(-half, Math.min(half, lp.x)), Math.max(0.15, Math.min(0.85, lp.y)), z);
          const inLocal = new Vector3(-c.x, 0.45 - c.y, -c.z * 0.25);
          if (inLocal.lengthSquared() < 1e-4) inLocal.set(0, -1, 0);
          const M = this.vis.root.getWorldMatrix();
          const inward = Vector3.TransformNormal(inLocal.normalize(), M).normalize();
          this.dents.dent(Vector3.TransformCoordinates(c, M), inward, Math.min(0.12, inc * 0.03), 0.45 + Math.min(0.4, this.hitAcc * 0.025));
        }
      }
    }
  }

  detach(key: PartKey, normal: Vector3, dv: number) {
    if (this.detached.has(key)) return;
    if (key === 'frontWing' && this.detached.has('nose')) return;
    this.detached.add(key);
    if (key === 'nose') this.detached.add('frontWing');
    const vis = this.vis;
    let node: TransformNode; let shape: PhysicsShape; let mass: number;
    const wheelIdx = { wFR: 0, wFL: 1, wRR: 2, wRL: 3 } as Record<string, number>;
    if (key in wheelIdx) {
      const i = wheelIdx[key]; const wv = vis.wheels[i]; const wh = this.wheels[i];
      wh.attached = false;
      for (const a of wv.arms) a.setEnabled(false);
      node = wv.pivot;
      const h = wh.W / 2;
      shape = new PhysicsShapeCylinder(new Vector3(-h, 0, 0), new Vector3(h, 0, 0), wh.R, this.scene);
      mass = 14;
      shape.material = { friction: 0.9, restitution: 0.35 };
    } else {
      const mesh: Mesh = key === 'nose' ? vis.nose : key === 'frontWing' ? vis.frontWing : vis.rearWing;
      node = mesh;
      const s = this.shapes.find(x => x.key === key)!;
      let ext = s.ext.clone(); let pos = s.pos.clone();
      if (key === 'nose' && !this.vis.frontWing.parent) { /* wing already gone */ }
      else if (key === 'nose') { ext = new Vector3(1.95, 0.4, 2.0); pos = new Vector3(0, 0.3, 2.35); }
      mass = key === 'nose' ? 16 : 8;
      // shape centre relative to the mesh origin (meshes are modelled in car space, origin at car origin)
      shape = new PhysicsShapeBox(pos, Quaternion.Identity(), ext.scale(0.9), this.scene);
      shape.material = { friction: 0.5, restitution: 0.2 };
    }
    shape.filterMembershipMask = MASK.PARTS; shape.filterCollideMask = MASK.GROUND | MASK.WALL | MASK.PROPS | MASK.PARTS;
    // keep world transform, detach from the car
    // world matrices can be a frame old (physics runs before render), so refresh the chain first
    this.vis.root.computeWorldMatrix(true);
    if (node.parent && node.parent !== this.vis.root) (node.parent as TransformNode).computeWorldMatrix(true);
    node.computeWorldMatrix(true);
    const pointVel = this.pointVelocity(node.getAbsolutePosition());
    // never faster than the car plus a little spin, whatever the numbers say
    const carLV = this.body.getLinearVelocity();
    const spinPart = pointVel.subtract(carLV);
    if (spinPart.length() > 12) spinPart.normalize().scaleInPlace(12);
    pointVel.copyFrom(carLV.add(spinPart));
    node.setParent(null);
    if (!node.rotationQuaternion) node.rotationQuaternion = Quaternion.FromEulerVector(node.rotation);
    const b = new PhysicsBody(node, PhysicsMotionType.DYNAMIC, false, this.scene);
    b.shape = shape;
    const com = key in wheelIdx ? Vector3.Zero() : (shape as PhysicsShapeBox).getBoundingBox ? Vector3.Zero() : Vector3.Zero();
    void com;
    b.setMassProperties({ mass });
    const kick = normal.scale(Math.min(8, dv * 0.35)).add(new Vector3((Math.random() - 0.5) * 3, 2 + Math.random() * 3, (Math.random() - 0.5) * 3));
    b.setLinearVelocity(pointVel.add(kick));
    b.setAngularVelocity(new Vector3((Math.random() - 0.5) * 25, (Math.random() - 0.5) * 25, (Math.random() - 0.5) * 25));
    b.setAngularDamping(0.15); b.setLinearDamping(0.02);
    this.looseBodies.push({ body: b, node, key, t: this.time });
    // aero loss
    if (key === 'frontWing' || key === 'nose') this.aeroF = 0.35;
    if (key === 'rearWing') { this.aeroR = 0.55; this.dragMul = 0.8; }
    this.rebuildShape();
    this.onDetach?.(key, node);
  }

  pointVelocity(p: Vector3): Vector3 {
    const com = Vector3.TransformCoordinates(new Vector3(0, 0.30, -0.15), this.vis.root.getWorldMatrix());
    return this.body.getLinearVelocity().add(Vector3.Cross(this.body.getAngularVelocity(), p.subtract(com)));
  }

  /** Update visual wheels (suspension travel, steering, spin). */
  syncVisuals() {
    this.vis.wheels.forEach((wv, i) => {
      const wh = this.wheels[i];
      if (!wh.attached) return;
      const len = Math.max(0, Math.min(L_REST, L_REST - wh.comp));
      wv.pivot.position.y = wh.hard.y - len;
      if (wh.front) wv.pivot.rotation.y = this.steer;
      wv.spin.rotation.x = wv.left ? -wh.angle : wh.angle;
    });
  }

  get partsLost(): number { return this.detached.size; }
}

export { Matrix, Mesh };
