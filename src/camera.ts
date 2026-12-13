// Low TV-style chase camera with lag, FOV widening with speed and shake; plus a cockpit-ish T-cam and orbit.
import { Scene, FreeCamera, Vector3, Quaternion, TransformNode, Scalar } from '@babylonjs/core';

export type CamMode = 'chase' | 'tcam' | 'far';

export class ChaseCam {
  cam: FreeCamera;
  mode: CamMode = 'chase';
  private pos = new Vector3(); private look = new Vector3();
  private shakeAmp = 0; private shakeT = 0;
  private yaw = 0;
  baseFov = 0.88;
  orbit = false; orbitAngle = 0;
  constructor(scene: Scene) {
    this.cam = new FreeCamera('chase', new Vector3(0, 3, -8), scene);
    this.cam.minZ = 0.1; this.cam.maxZ = 6000; this.cam.fov = this.baseFov;
    this.cam.inputs.clear();
  }
  shake(a: number) { this.shakeAmp = Math.min(1.2, Math.max(this.shakeAmp, a)); }
  snap(target: TransformNode) { this.update(target, 0, 1, true); }
  update(target: TransformNode, speed: number, dt: number, snap = false) {
    const m = target.getWorldMatrix();
    const p = m.getTranslation();
    const q = target.rotationQuaternion ?? Quaternion.FromEulerVector(target.rotation);
    const fwd = Vector3.Forward().rotateByQuaternionToRef(q, new Vector3());
    const fh = new Vector3(fwd.x, 0, fwd.z); if (fh.lengthSquared() < 1e-4) fh.set(0, 0, 1); fh.normalize();
    let targetYaw = Math.atan2(fh.x, fh.z);
    if (this.orbit) { this.orbitAngle += dt * 0.12; targetYaw = this.orbitAngle; }
    if (snap) this.yaw = targetYaw;
    let dy = targetYaw - this.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.yaw += dy * Math.min(1, dt * (this.orbit ? 50 : 7.5));
    const dir = new Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const kmh = speed * 3.6;
    let wantPos: Vector3, wantLook: Vector3;
    if (this.orbit) {
      const rt = new Vector3(dir.z, 0, -dir.x);
      wantPos = p.add(dir.scale(-7.2)).add(new Vector3(0, 1.25, 0));
      wantLook = p.add(new Vector3(0, 0.55, 0)).add(rt.scale(-2.6));
    } else if (this.mode === 'chase') {
      const back = 5.6 + Math.min(1.4, kmh / 250);
      wantPos = p.add(dir.scale(-back)).add(new Vector3(0, 1.45, 0));
      wantLook = p.add(dir.scale(4.5)).add(new Vector3(0, 0.75, 0));
    } else if (this.mode === 'far') {
      wantPos = p.add(dir.scale(-10)).add(new Vector3(0, 3.2, 0));
      wantLook = p.add(dir.scale(5)).add(new Vector3(0, 0.6, 0));
    } else {
      const up = Vector3.Up().rotateByQuaternionToRef(q, new Vector3());
      wantPos = p.add(up.scale(1.18)).add(fwd.scale(-0.55));
      wantLook = wantPos.add(fwd.scale(10)).add(up.scale(-0.4));
    }
    if (snap || this.mode === 'tcam') { this.pos.copyFrom(wantPos); this.look.copyFrom(wantLook); }
    else {
      const kp = 1 - Math.exp(-dt * 14), kl = 1 - Math.exp(-dt * 20);
      this.pos = Vector3.Lerp(this.pos, wantPos, kp);
      this.look = Vector3.Lerp(this.look, wantLook, kl);
      // keep the camera above the ground
      this.pos.y = Math.max(this.pos.y, 0.5);
    }
    // shake
    this.shakeT += dt;
    this.shakeAmp *= Math.exp(-dt * 6);
    const s = this.shakeAmp;
    const off = new Vector3(Math.sin(this.shakeT * 71) * s * 0.06, Math.sin(this.shakeT * 89 + 1) * s * 0.07, 0);
    this.cam.position.copyFrom(this.pos.add(off));
    this.cam.setTarget(this.look.add(off.scale(0.5)));
    const wantFov = this.mode === 'tcam' ? 1.0 + Math.min(0.18, kmh / 1600) : this.baseFov + Math.min(0.26, Math.max(0, kmh - 60) / 1000);
    this.cam.fov = snap ? wantFov : Scalar.Lerp(this.cam.fov, wantFov, Math.min(1, dt * 3));
  }
}
