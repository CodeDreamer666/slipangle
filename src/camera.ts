// Cameras: first-person cockpit (driver's eyes, with the head moved by G-forces), low TV-style chase camera, far chase,
// T-cam and orbit, plus a look-back view for each.
import { Scene, FreeCamera, Vector3, Quaternion, TransformNode, Scalar, PhysicsRaycastResult } from '@babylonjs/core';

export type CamMode = 'cockpit' | 'chase' | 'tcam' | 'far';

/** What the car is doing, for head movement in the cockpit and the chase camera's small surge. */
export interface CarMotion { gLat: number; gLong: number; yawRate: number; }

/** A spring that follows a target like a driver's neck muscles: quick, no overshoot. */
class Spring {
  x = 0; v = 0;
  constructor(public w: number) { }
  step(target: number, dt: number) {
    // critically damped, split into small steps so a long frame cannot make it ring
    const n = Math.max(1, Math.ceil(dt / 0.01)), h = dt / n;
    for (let i = 0; i < n; i++) { const a = this.w * this.w * (target - this.x) - 2 * this.w * this.v; this.v += a * h; this.x += this.v * h; }
    return this.x;
  }
  set(x: number) { this.x = x; this.v = 0; }
}

export class ChaseCam {
  cam: FreeCamera;
  mode: CamMode = 'cockpit';
  /** 0 turns camera shake off, 1 is full shake. */
  shakeScale = 1;
  /** 0 keeps the driver's head still in the cockpit view, 1 lets G-forces move it. */
  headScale = 1;
  /** Held to look behind the car. */
  lookBack = false;
  private pos = new Vector3(); private look = new Vector3();
  private shakeAmp = 0; private shakeT = 0;
  private yaw = 0; private camY = 0;
  // head movement in the cockpit (metres and radians, in the car's frame)
  private headX = new Spring(9); private headZ = new Spring(9); private headY = new Spring(9);
  private headRoll = new Spring(7); private headYaw = new Spring(4);
  // chase camera surge with acceleration
  private surge = new Spring(3);
  private wasBack = false;
  baseFov = 0.88;
  orbit = false; orbitAngle = 0;
  constructor(scene: Scene) {
    this.cam = new FreeCamera('chase', new Vector3(0, 3, -8), scene);
    this.cam.minZ = 0.1; this.cam.maxZ = 6000; this.cam.fov = this.baseFov;
    this.cam.inputs.clear();
  }
  shake(a: number) { this.shakeAmp = Math.min(1.2, Math.max(this.shakeAmp, a)); }
  snap(target: TransformNode) {
    for (const s of [this.headX, this.headZ, this.headY, this.headRoll, this.headYaw, this.surge]) s.set(0);
    this.update(target, 0, 1, true);
  }
  /** True while the cockpit's own view (wheel, hands) should be drawn. */
  get inCockpit() { return this.mode === 'cockpit' && !this.orbit && !this.lookBack; }

  private wallRay = new PhysicsRaycastResult();
  update(target: TransformNode, speed: number, dt: number, snap = false, motion?: CarMotion) {
    // recompute: the cached matrix is from the last frame, which puts a rigid camera metres behind the car at speed
    const m = target.computeWorldMatrix(true);
    const p = m.getTranslation();
    const q = target.rotationQuaternion ?? Quaternion.FromEulerVector(target.rotation);
    const fwd = Vector3.Forward().rotateByQuaternionToRef(q, new Vector3());
    const fh = new Vector3(fwd.x, 0, fwd.z); if (fh.lengthSquared() < 1e-4) fh.set(0, 0, 1); fh.normalize();
    let targetYaw = Math.atan2(fh.x, fh.z);
    if (this.orbit) { this.orbitAngle += dt * 0.12; targetYaw = this.orbitAngle; }
    // switching into or out of the look-back view jumps straight there
    if (this.lookBack !== this.wasBack) { snap = true; this.wasBack = this.lookBack; }
    if (snap) { this.yaw = targetYaw; this.camY = p.y; }
    let dy = targetYaw - this.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    // the chase cameras swing round a little behind the car, so a turn shows as the car rotating on screen first and
    // the view following, instead of the whole picture jerking with every key press
    this.yaw += dy * Math.min(1, dt * (this.orbit ? 50 : this.mode === 'chase' || this.mode === 'far' ? 7 : 11));
    // only the height is smoothed (kerbs and bumps), never the distance: a smoothed distance let the car run metres
    // ahead of the camera at speed and surge back and forth with every gear change
    this.camY += (p.y - this.camY) * Math.min(1, dt * 8);
    const dir = new Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const rt = new Vector3(dir.z, 0, -dir.x);
    const base = new Vector3(p.x, this.camY, p.z);
    const kmh = speed * 3.6;
    const g = motion ?? { gLat: 0, gLong: 0, yawRate: 0 };
    const clampG = (x: number, a: number) => Math.max(-a, Math.min(a, isFinite(x) ? x : 0));
    let wantPos: Vector3, wantLook: Vector3;
    let fov: number;
    let roll = 0;
    if (this.orbit) {
      wantPos = base.add(dir.scale(-7.2)).add(new Vector3(0, 1.25, 0));
      wantLook = base.add(new Vector3(0, 0.55, 0)).add(rt.scale(-2.6));
      fov = this.baseFov;
    } else if (this.lookBack && (this.mode === 'chase' || this.mode === 'far')) {
      // in front of the car, looking back at it and the cars behind
      const ahead = this.mode === 'far' ? 9 : 6.2, up = this.mode === 'far' ? 2.6 : 1.5;
      wantPos = base.add(dir.scale(ahead)).add(new Vector3(0, up, 0));
      wantLook = base.add(dir.scale(-6)).add(new Vector3(0, 0.6, 0));
      fov = 0.95;
    } else if (this.lookBack) {
      // cockpit and T-cam: a rear-facing camera on top of the roll hoop, like the real cars carry
      const eye = Vector3.TransformCoordinates(new Vector3(0, 1.27, -0.5), m);
      wantPos = eye;
      wantLook = eye.add(fh.scale(-10)).add(new Vector3(0, -0.75, 0));
      fov = 1.0;
    } else if (this.mode === 'chase') {
      const surge = this.surge.step(clampG(g.gLong, 4) * 0.16, dt); // falls back a little when accelerating, closes in under braking
      const back = 5.6 + Math.min(1.4, kmh / 250) + clampG(surge, 0.6);
      wantPos = base.add(dir.scale(-back)).add(new Vector3(0, 1.45, 0));
      wantLook = base.add(dir.scale(4.5)).add(new Vector3(0, 0.75, 0));
      fov = this.baseFov + Math.min(0.12, Math.max(0, kmh - 60) / 1600);
    } else if (this.mode === 'far') {
      wantPos = base.add(dir.scale(-10)).add(new Vector3(0, 3.2, 0));
      wantLook = base.add(dir.scale(5)).add(new Vector3(0, 0.6, 0));
      fov = this.baseFov + Math.min(0.12, Math.max(0, kmh - 60) / 1600);
    } else if (this.mode === 'cockpit') {
      // Driver's eye point. G-forces move the head like a real driver's: pushed to the outside of a corner and tipped
      // a little, forward under braking and back under power. The eyes also turn a little toward where the car is
      // turning (drivers look at the apex). All small and smooth: the horizon stays level, which is easier on the
      // stomach than a rigid camera, and the Head movement setting turns it off.
      const k = this.headScale;
      const hx = this.headX.step(-clampG(g.gLat, 5) * 0.011 * k, dt);
      const hz = this.headZ.step(-clampG(g.gLong, 5) * 0.009 * k, dt);
      const hy = this.headY.step(-Math.max(0, -clampG(g.gLong, 5)) * 0.003 * k - Math.abs(clampG(g.gLat, 5)) * 0.002 * k, dt);
      roll = this.headRoll.step(-clampG(g.gLat, 5) * 0.005 * k, dt); // tips toward the outside of the corner
      const lookYaw = this.headYaw.step(clampG(g.yawRate * 0.09, 0.16) * k, dt);
      // first person: where the driver's eyes would be, looking over the steering wheel (drawn by the cockpit)
      // with the nose and the tops of the front tyres below the road ahead. The seat is empty, so nothing of the car's own body is in the way.
      const eye = Vector3.TransformCoordinates(new Vector3(hx, 0.885 + hy, -0.04 + hz), m);
      const pitch = Math.max(-0.12, Math.min(0.12, Math.asin(Math.max(-1, Math.min(1, fwd.y))) / 3));
      const c = Math.cos(lookYaw), s = Math.sin(lookYaw);
      const lookDir = new Vector3(fh.x * c + fh.z * s, 0, -fh.x * s + fh.z * c);
      wantPos = eye;
      wantLook = eye.add(lookDir.scale(10 * Math.cos(pitch))).add(new Vector3(0, 10 * Math.sin(pitch) - 0.35, 0));
      fov = 1.05;
    } else {
      // T-cam: the TV onboard camera fixed on top of the airbox, just above and behind the seat. It is
      // bolted to the car, so it moves and tilts with it exactly, and it looks a little down the car: the top of the
      // empty cockpit at the bottom of the picture, then the nose and the front wheels, then the track.
      const up = Vector3.Up().rotateByQuaternionToRef(q, new Vector3());
      wantPos = Vector3.TransformCoordinates(new Vector3(0, 1.2, -0.58), m);
      wantLook = wantPos.add(fwd.scale(10)).add(up.scale(-1.1));
      fov = 1.0 + Math.min(0.08, kmh / 3000);
    }
    // in the cockpit the near plane keeps the view clear; the wheel and hands sit well beyond it
    this.cam.minZ = this.mode === 'cockpit' && !this.orbit && !this.lookBack ? 0.16 : 0.1;
    this.pos.copyFrom(wantPos); this.look.copyFrom(wantLook);
    // a chase camera never looks through a barrier: when a wall stands between the car and the camera (the car up
    // against it, or turned round), the camera comes in to the car's side of the wall
    if (!this.orbit && (this.mode === 'chase' || this.mode === 'far')) {
      const pe = this.cam.getScene().getPhysicsEngine() as any;
      if (pe) {
        const from = base.add(new Vector3(0, 0.9, 0));
        pe.raycastToRef(from, this.pos, this.wallRay, { collideWith: 4 });
        if (this.wallRay.hasHit) {
          const d = this.wallRay.hitPointWorld.subtract(from);
          const len = d.length();
          const keep = Math.max(0.6, len - 0.45);
          this.pos.copyFrom(from.add(d.normalize().scale(keep)));
          this.pos.y = Math.max(this.pos.y, from.y + 0.35);   // look down over the car rather than from inside it
        }
      }
    }
    if (this.mode !== 'cockpit' && this.mode !== 'tcam') this.pos.y = Math.max(this.pos.y, 0.5);
    // shake
    this.shakeT += dt;
    this.shakeAmp *= Math.exp(-dt * 6);
    const sh = this.shakeAmp * this.shakeScale * (this.mode === 'cockpit' ? 0.35 : 1);
    const off = new Vector3(Math.sin(this.shakeT * 71) * sh * 0.06, Math.sin(this.shakeT * 89 + 1) * sh * 0.07, 0);
    this.cam.position.copyFrom(this.pos.add(off));
    this.cam.setTarget(this.look.add(off.scale(0.5)));
    // head roll: tip the up vector a little toward the side the head leans
    const fwdC = this.look.subtract(this.pos).normalize();
    const rightC = Vector3.Cross(Vector3.Up(), fwdC).normalize();
    this.cam.upVector.copyFrom(Vector3.Up().scale(Math.cos(roll)).add(rightC.scale(Math.sin(roll))));
    this.cam.fov = snap ? fov : Scalar.Lerp(this.cam.fov, fov, Math.min(1, dt * 3));
  }
}
