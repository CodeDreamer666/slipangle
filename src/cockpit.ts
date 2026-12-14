// The driver's own view in the cockpit: an F1 steering wheel with a small screen and shift lights, gloved hands on its
// grips, and forearms. The wheel turns with the steering, the hands turn with it, and the arms follow the hands.
// It is drawn only in the cockpit view, after the rest of the scene (its own rendering group), because the car's body
// shell closes over the cockpit opening and would hide it. About 20 small meshes, no shadows: cheap on weak laptops.
import {
  Scene, Mesh, MeshBuilder, TransformNode, Vector3, Quaternion, Color3, PBRMaterial, DynamicTexture, Matrix,
} from '@babylonjs/core';
import type { CarVisual } from './carModel';

export interface WheelState { steer: number; rpm: number; gear: number; reverse: boolean; speed: number; }

// all in the car's own frame (x right, y up, z forward); the driver's eyes are at (0, 0.885, -0.04)
const WHEEL_POS = new Vector3(0, 0.695, 0.40);
const WHEEL_TILT = 0.32;        // top of the wheel leans forward so it faces the driver
const STEER_RATIO = 5.2;        // steering wheel turn for each radian of front wheel angle
const MAX_TURN = 1.75;          // about 100 degrees each way, like a real F1 wheel
const GRIP_X = 0.128;

export class Cockpit {
  root: TransformNode;
  private spin: TransformNode;
  private wrists: TransformNode[] = [];
  private elbows = [new Vector3(-0.24, 0.53, 0.05), new Vector3(0.24, 0.53, 0.05)];
  private arms: Mesh[] = [];
  private meshes: Mesh[] = [];
  private screen: DynamicTexture;
  private screenT = 0; private last = '';
  private on = true;

  constructor(scene: Scene, car: CarVisual) {
    this.root = new TransformNode('cockpit', scene);
    this.root.parent = car.root;
    const wheel = new TransformNode('wheelTilt', scene);
    wheel.parent = this.root; wheel.position.copyFrom(WHEEL_POS); wheel.rotation.x = WHEEL_TILT;
    this.spin = new TransformNode('wheelSpin', scene); this.spin.parent = wheel;

    const carbon = car.mats.carbon, rubber = car.mats.rubber;
    const mat = (name: string, c: Color3, rough: number, metal = 0) => {
      const m = new PBRMaterial(name, scene); m.albedoColor = c; m.roughness = rough; m.metallic = metal; return m;
    };
    const alu = mat('ckAlu', new Color3(0.55, 0.56, 0.58), 0.35, 1);
    const glove = mat('ckGlove', new Color3(0.10, 0.10, 0.11), 0.85);
    const palm = mat('ckPalm', new Color3(0.42, 0.42, 0.44), 0.9);
    const suit = mat('ckSuit', new Color3(0.06, 0.08, 0.14), 0.8);
    const cuff = mat('ckCuff', new Color3(0.75, 0.08, 0.06), 0.7);
    const add = (m: Mesh, parent: TransformNode, material: PBRMaterial) => {
      m.parent = parent; m.material = material; m.renderingGroupId = 1; m.isPickable = false;
      // always drawn while shown: it sits right in front of the eyes, so culling it saves nothing and only risks it
      // vanishing when its bounding box lags behind the moving car
      m.receiveShadows = false; m.alwaysSelectAsActiveMesh = true; this.meshes.push(m); return m;
    };

    // --- the wheel: a carbon centre plate with the screen, two grips, buttons, dials and shift paddles
    const plate = add(MeshBuilder.CreateBox('ckPlate', { width: 0.21, height: 0.115, depth: 0.026 }, scene), this.spin, carbon);
    plate.position.z = 0.004;
    const top = add(MeshBuilder.CreateBox('ckTop', { width: 0.15, height: 0.02, depth: 0.03 }, scene), this.spin, carbon);
    top.position.set(0, 0.063, 0.004);
    for (const s of [-1, 1]) {
      const grip = add(MeshBuilder.CreateCapsule('ckGrip', { radius: 0.021, height: 0.145, tessellation: 10, subdivisions: 1 }, scene), this.spin, rubber);
      grip.position.set(s * GRIP_X, -0.004, -0.004); grip.rotation.z = s * 0.10;
      // shift paddle behind each grip (right: up, left: down)
      const pad = add(MeshBuilder.CreateBox('ckPaddle', { width: 0.07, height: 0.05, depth: 0.006 }, scene), this.spin, alu);
      pad.position.set(s * 0.085, 0.022, 0.03); pad.rotation.z = -s * 0.25;
      // two rotary dials and a row of buttons on each side of the screen
      const dial = add(MeshBuilder.CreateCylinder('ckDial', { diameter: 0.022, height: 0.012, tessellation: 12 }, scene), this.spin, alu);
      dial.rotation.x = Math.PI / 2; dial.position.set(s * 0.072, -0.03, -0.014);
      for (let i = 0; i < 3; i++) {
        const b = add(MeshBuilder.CreateCylinder('ckBtn', { diameter: 0.012, height: 0.008, tessellation: 8 }, scene), this.spin,
          i === 0 ? cuff : i === 1 ? palm : alu);
        b.rotation.x = Math.PI / 2; b.position.set(s * (0.058 + i * 0.012), 0.026 - i * 0.012, -0.015);
      }
    }
    // the screen with the shift lights along its top
    this.screen = new DynamicTexture('ckScreen', { width: 256, height: 128 }, scene, false);
    const sm = new PBRMaterial('ckScreenMat', scene);
    sm.unlit = true; sm.albedoColor = Color3.White(); sm.albedoTexture = this.screen; sm.emissiveColor = Color3.Black();
    const scr = add(MeshBuilder.CreatePlane('ckLcd', { width: 0.1, height: 0.05 }, scene), this.spin, sm);
    scr.position.set(0, 0.012, -0.0095);

    // --- gloved hands on the grips; they belong to the turning part of the wheel, so they turn with it
    for (const s of [-1, 1]) {
      const hand = new TransformNode('ckHand', scene); hand.parent = this.spin;
      hand.position.set(s * GRIP_X, 0.008, -0.006); hand.rotation.z = s * 0.10;
      const back = add(MeshBuilder.CreateSphere('ckGloveBack', { diameter: 1, segments: 8 }, scene), hand, glove);
      back.scaling.set(0.062, 0.095, 0.062); back.position.set(s * 0.012, 0, -0.018);
      const fingers = add(MeshBuilder.CreateSphere('ckFingers', { diameter: 1, segments: 8 }, scene), hand, palm);
      fingers.scaling.set(0.05, 0.085, 0.042); fingers.position.set(-s * 0.004, 0, 0.016);
      const thumb = add(MeshBuilder.CreateCapsule('ckThumb', { radius: 0.011, height: 0.05, tessellation: 8, subdivisions: 1 }, scene), hand, glove);
      thumb.position.set(-s * 0.026, 0.03, -0.022); thumb.rotation.z = s * 1.15;
      const band = add(MeshBuilder.CreateCylinder('ckCuff', { diameter: 0.052, height: 0.022, tessellation: 12 }, scene), hand, suit);
      band.position.set(s * 0.018, -0.052, -0.04); band.rotation.x = -0.6;
      const wrist = new TransformNode('ckWrist', scene); wrist.parent = hand; wrist.position.set(s * 0.02, -0.06, -0.05);
      this.wrists.push(wrist);
    }
    // --- forearms in the race suit, from the elbows (fixed) to the wrists (moving)
    for (let i = 0; i < 2; i++) {
      const arm = add(MeshBuilder.CreateCylinder('ckArm', { diameterTop: 0.068, diameterBottom: 0.092, height: 1, tessellation: 12 }, scene), this.root, suit);
      arm.rotationQuaternion = new Quaternion();
      this.arms.push(arm);
    }
    this.setVisible(false);
  }

  setVisible(on: boolean) {
    if (on === this.on) return;
    this.on = on; this.root.setEnabled(on);
  }

  /** Per frame, after the car's pose is final. Does nothing while hidden. */
  update(v: WheelState, visible: boolean, dt: number) {
    this.setVisible(visible);
    if (!visible) return;
    const turn = Math.max(-MAX_TURN, Math.min(MAX_TURN, v.steer * STEER_RATIO));
    this.spin.rotation.z = -turn; // clockwise for a right turn
    // the arms: from each elbow to its wrist, in the car's frame
    this.root.computeWorldMatrix(true);
    const inv = Matrix.Invert(this.root.getWorldMatrix());
    const up = Vector3.Up();
    for (let i = 0; i < 2; i++) {
      const w = Vector3.TransformCoordinates(this.wrists[i].computeWorldMatrix(true).getTranslation(), inv);
      // the elbows drop and swing out a little as the hands go round the wheel
      const side = i === 0 ? -1 : 1;
      const e = this.elbows[i].add(new Vector3(side * Math.max(0, side * turn) * 0.03, -Math.abs(turn) * 0.02, 0));
      const d = w.subtract(e); const len = d.length();
      const arm = this.arms[i];
      arm.position.copyFrom(e.add(w).scale(0.5));
      arm.scaling.set(1, len, 1);
      Quaternion.FromUnitVectorsToRef(up, d.scale(1 / len), arm.rotationQuaternion!);
    }
    // the screen: gear, speed and the shift lights, redrawn about 15 times a second
    this.screenT -= dt;
    if (this.screenT > 0) return;
    this.screenT = 1 / 15;
    const lit = Math.max(0, Math.min(15, Math.round((v.rpm - 9000) / 3000 * 15)));
    const gear = v.reverse ? 'R' : v.speed < 0.5 && v.gear <= 1 ? 'N' : String(v.gear);
    const kmh = Math.round(v.speed * 3.6);
    const key = `${lit}|${gear}|${kmh}`;
    if (key === this.last) return;
    this.last = key;
    const c = this.screen.getContext() as CanvasRenderingContext2D;
    c.fillStyle = '#05070a'; c.fillRect(0, 0, 256, 128);
    for (let i = 0; i < 15; i++) {
      const on = i < lit;
      c.fillStyle = !on ? '#1a1d22' : i < 5 ? '#2ee86a' : i < 10 ? '#ff3030' : '#3a7bff';
      c.beginPath(); c.arc(16 + i * 16, 12, 6, 0, Math.PI * 2); c.fill();
    }
    c.fillStyle = '#ffffff'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.font = 'bold 84px sans-serif'; c.fillText(gear, 128, 78);
    c.font = 'bold 30px sans-serif'; c.fillStyle = '#ffd400'; c.fillText(String(kmh), 44, 78);
    c.font = '16px sans-serif'; c.fillStyle = '#9aa3ad'; c.fillText('KM/H', 44, 104);
    c.font = 'bold 26px sans-serif'; c.fillStyle = '#ffffff'; c.fillText(String(Math.round(v.rpm / 100) * 100), 212, 78);
    c.font = '16px sans-serif'; c.fillStyle = '#9aa3ad'; c.fillText('RPM', 212, 104);
    this.screen.update();
  }
}
