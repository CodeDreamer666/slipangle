// The driver's own view in the cockpit: a modern F1 steering wheel and the driver's gloved hands and forearms.
// The wheel is built like the real ones: a carbon face shaped like a flat-bottomed butterfly, fat rubber grips on the
// sides, a big screen filling the middle with the shift lights in a row above it, and the shift and clutch paddles
// behind. The buttons and dials of the real wheels are left off: here they did nothing, and the screen gets the room.
// The hands wrap the grips from the outside with the fingers behind the wheel (on the paddles) and the thumbs
// resting on the face, the way drivers hold them.
// The wheel turns with the steering, the hands turn with it, and the arms follow the hands. All of the wheel and both
// hands are merged into one mesh (a handful of draw calls), drawn only in the cockpit view and after the rest of the
// scene (its own rendering group), because the car's body shell closes over the cockpit opening and would hide it.
import {
  Scene, Mesh, MeshBuilder, TransformNode, Vector3, Quaternion, Color3, PBRMaterial, DynamicTexture, Matrix,
  VertexData, Texture,
} from '@babylonjs/core';
import type { CarVisual } from './carModel';

export interface WheelState {
  steer: number; rpm: number; gear: number; reverse: boolean; speed: number;
  brakeBias: number; pitLimiter: boolean; neutral: boolean; tyreT: number[];
}

/** Timing for the wheel's screen, filled in by the game each frame. null hides a value (shown as dashes). */
export interface WheelTiming {
  lapTime: number | null;
  /** Time trial: against your best lap; race: gap to the car ahead. */
  delta: number | null; deltaLabel: string;
  lastLap: number | null; bestLap: number | null;
  pos: number | null; cars: number;
  lap: number | null; laps: number | null;
}

const LW = 384, LH = 216; // the screen's layout size, in the units the drawing code uses
// the screen texture itself: well over the layout size, so the small labels stay sharp up close (less on Low)

function fmtT(t: number | null): string {
  if (t === null || !isFinite(t)) return '-:--.---';
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
}

// all in the car's own frame (x right, y up, z forward); the driver's eyes are at (0, 0.885, -0.04)
const WHEEL_POS = new Vector3(0, 0.662, 0.435);
const WHEEL_TILT = 0.42;        // top of the wheel leans forward so its face looks up at the driver
const WHEEL_SCALE = 1.3;        // drawn larger than life, so the screen can be read at a glance while driving
/** How far the wheel turns at full input, by speed, like an F1 onboard: about 90 degrees each way in a slow hairpin,
 *  about 50 at 100 km/h, and under 30 on a fast straight where drivers only make small, smooth inputs. */
const wheelLock = (kmh: number) => 0.45 + 1.15 * Math.exp(-Math.max(0, kmh - 30) / 75);
const STEER_W = 13;             // how quickly the wheel follows the input (a spring, so it never snaps)
const GRIP_X = 0.129;           // grip centre from the middle; the whole wheel is about 28 cm wide
const FACE_Z = -0.012;          // front face of the carbon body (toward the driver is -z)

/** A flat plate from an outline that every point of which can be seen from (0,0): front, back and the edge. */
function plate(name: string, scene: Scene, outline: [number, number][], depth: number, uvScale: number): Mesh {
  const pos: number[] = [], nrm: number[] = [], uv: number[] = [], idx: number[] = [];
  const n = outline.length;
  for (const [side, z, nz] of [[0, -depth / 2, -1], [1, depth / 2, 1]] as const) {
    const base = pos.length / 3;
    pos.push(0, 0, z); nrm.push(0, 0, nz); uv.push(0.5, 0.5);
    for (const [x, y] of outline) { pos.push(x, y, z); nrm.push(0, 0, nz); uv.push(0.5 + x * uvScale, 0.5 + y * uvScale); }
    for (let i = 0; i < n; i++) {
      const a = base + 1 + i, b = base + 1 + (i + 1) % n;
      // seen from the driver (-z) the outline runs clockwise; Babylon draws clockwise triangles as front faces
      if (side === 0) idx.push(base, a, b); else idx.push(base, b, a);
    }
  }
  for (let i = 0; i < n; i++) {
    const [x0, y0] = outline[i], [x1, y1] = outline[(i + 1) % n];
    const ex = x1 - x0, ey = y1 - y0, l = Math.hypot(ex, ey) || 1;
    const nx = -ey / l, ny = ex / l; // outward for a clockwise outline
    const base = pos.length / 3;
    pos.push(x0, y0, -depth / 2, x1, y1, -depth / 2, x1, y1, depth / 2, x0, y0, depth / 2);
    for (let k = 0; k < 4; k++) nrm.push(nx, ny, 0);
    uv.push(0, 0, l * uvScale, 0, l * uvScale, depth * uvScale, 0, depth * uvScale);
    idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
  const m = new Mesh(name, scene);
  const vd = new VertexData(); vd.positions = pos; vd.normals = nrm; vd.uvs = uv; vd.indices = idx; vd.applyToMesh(m);
  return m;
}

export class Cockpit {
  root: TransformNode;
  private spin: TransformNode;
  private wrists: TransformNode[] = [];
  // elbows low and in by the driver's sides, so the forearms come up from below the view to the gloves
  private elbows = [new Vector3(-0.25, 0.47, 0.06), new Vector3(0.25, 0.47, 0.06)];
  private arms: Mesh[] = [];
  private screen: DynamicTexture;
  private leds: DynamicTexture;
  private screenT = 0; private last = ''; private lastScreen = '';
  /** The driver's steering input, -1 to 1 (the game sets it each frame). The wheel follows this, not the front tyres,
   *  so the steering aids' small corrections at the tyres don't make the wheel twitch in the driver's hands. */
  steerIn = 0;
  private turn = 0; private turnV = 0;
  private SW: number; private SH: number;
  private on = true;
  /** Timing shown on the screen; the game keeps this up to date. */
  timing: WheelTiming = { lapTime: null, delta: null, deltaLabel: 'DELTA', lastLap: null, bestLap: null, pos: null, cars: 20, lap: null, laps: null };

  constructor(scene: Scene, car: CarVisual, low = false) {
    this.SW = low ? 768 : 1024; this.SH = low ? 432 : 576;
    const SW = this.SW, SH = this.SH;
    this.root = new TransformNode('cockpit', scene);
    this.root.parent = car.root;
    const wheel = new TransformNode('wheelTilt', scene);
    wheel.parent = this.root; wheel.position.copyFrom(WHEEL_POS); wheel.rotation.x = WHEEL_TILT; wheel.scaling.setAll(WHEEL_SCALE);
    this.spin = new TransformNode('wheelSpin', scene); this.spin.parent = wheel;

    const mat = (name: string, c: Color3, rough: number, metal = 0) => {
      const m = new PBRMaterial(name, scene); m.albedoColor = c; m.roughness = rough; m.metallic = metal; return m;
    };
    // carbon face with a visible weave
    const carbon = mat('ckCarbon', new Color3(0.30, 0.30, 0.32), 0.38);
    const weave = car.mats.carbon?.albedoTexture as Texture | null;
    if (weave) { carbon.albedoTexture = weave; carbon.albedoColor = new Color3(0.75, 0.75, 0.8); }
    carbon.backFaceCulling = false;
    const grip = mat('ckGrip', new Color3(0.035, 0.035, 0.04), 0.92);
    const gripBand = mat('ckGripBand', new Color3(0.0, 0.55, 0.65), 0.7);
    const alu = mat('ckAlu', new Color3(0.62, 0.63, 0.66), 0.3, 1);
    const black = mat('ckBlack', new Color3(0.012, 0.012, 0.014), 0.5);
    // race gloves: white fireproof suede with red panels on the backs and a black elastic cuff; red race suit
    const glove = mat('ckGlove', new Color3(0.70, 0.71, 0.73), 0.9);
    const gloveAccent = mat('ckGloveAccent', new Color3(0.72, 0.03, 0.04), 0.75);
    const gloveDark = mat('ckGloveCuff', new Color3(0.03, 0.03, 0.035), 0.9);
    const suit = mat('ckSuit', new Color3(0.55, 0.02, 0.03), 0.85);

    // every wheel and hand part is built around a temporary origin, then all are merged into one mesh on the wheel
    const tmp = new TransformNode('ckTmp', scene);
    const parts: Mesh[] = [];
    const add = <T extends Mesh>(m: T, material: PBRMaterial, parent: TransformNode = tmp) => { m.parent = parent; m.material = material; parts.push(m); return m; };

    // --- wheel body: flat-bottomed butterfly outline, clockwise from the top centre as the driver sees it
    const half: [number, number][] = [[0, 0.074], [0.04, 0.073], [0.075, 0.068], [0.098, 0.058], [0.112, 0.04], [0.114, 0.0],
      [0.11, -0.03], [0.098, -0.048], [0.07, -0.058], [0.035, -0.062], [0, -0.062]];
    const outline: [number, number][] = [...half, ...half.slice(1, -1).reverse().map(([x, y]) => [-x, y] as [number, number])];
    // the two halves above run right side top to bottom, then left side bottom to top: clockwise from the driver
    const body = add(plate('ckBody', scene, outline, 0.024, 6), carbon);
    body.position.z = FACE_Z + 0.012;
    // a raised black rim along the top that carries the shift lights
    const rim = add(MeshBuilder.CreateBox('ckRim', { width: 0.15, height: 0.014, depth: 0.012 }, scene), black);
    rim.position.set(0, 0.064, FACE_Z - 0.002);
    // the screen fills the face between the thumbs, in a thin black bezel
    const bezel = add(MeshBuilder.CreateBox('ckBezel', { width: 0.162, height: 0.0945, depth: 0.006 }, scene), black);
    bezel.position.set(0, 0.008, FACE_Z - 0.002);
    // mipmaps and anisotropic filtering keep the text crisp when the screen is seen at an angle or smaller than
    // its texture, instead of the shimmering, soft look of plain filtering
    this.screen = new DynamicTexture('ckScreen', { width: SW, height: SH }, scene, true, Texture.TRILINEAR_SAMPLINGMODE);
    this.screen.anisotropicFilteringLevel = 8;
    const sm = new PBRMaterial('ckScreenMat', scene); sm.unlit = true; sm.albedoTexture = this.screen;
    const scr = add(MeshBuilder.CreatePlane('ckLcd', { width: 0.152, height: 0.0855 }, scene), sm);
    scr.position.set(0, 0.008, FACE_Z - 0.0055);
    this.leds = new DynamicTexture('ckLeds', { width: 256, height: 16 }, scene, false);
    // upload both textures once now: a dynamic texture counts as not ready until its first upload, and the game waits
    // for every material to be ready before it opens, even while the wheel is hidden
    this.screen.getContext().fillRect(0, 0, SW, SH); this.screen.update();
    this.leds.getContext().clearRect(0, 0, 256, 16); this.leds.update();
    const lm = new PBRMaterial('ckLedMat', scene); lm.unlit = true; lm.albedoTexture = this.leds;
    const ledStrip = add(MeshBuilder.CreatePlane('ckLedStrip', { width: 0.13, height: 0.0085 }, scene), lm);
    ledStrip.position.set(0, 0.064, FACE_Z - 0.0085);

    for (const s of [-1, 1]) {
      // fat rubber grips, a little wider apart at the bottom, with a coloured band at the top
      const g = add(MeshBuilder.CreateCapsule('ckGrip', { radius: 0.02, height: 0.15, tessellation: 12, subdivisions: 2 }, scene), grip);
      g.position.set(s * GRIP_X, -0.004, -0.002); g.rotation.z = s * 0.12; g.scaling.set(1, 1, 1.15);
      const band = add(MeshBuilder.CreateCylinder('ckGripBand', { diameter: 0.042, height: 0.012, tessellation: 12 }, scene), gripBand);
      band.position.set(s * (GRIP_X - 0.006), 0.058, -0.002); band.rotation.z = s * 0.12;
      // shift paddle (upper) and clutch paddle (lower) behind each grip; their tips show past the wheel's edge
      const sp = add(MeshBuilder.CreateBox('ckShift', { width: 0.085, height: 0.045, depth: 0.005 }, scene), carbon);
      sp.position.set(s * 0.1, 0.05, 0.022); sp.rotation.z = -s * 0.35;
      const cl = add(MeshBuilder.CreateBox('ckClutch', { width: 0.07, height: 0.03, depth: 0.005 }, scene), alu);
      cl.position.set(s * 0.085, -0.035, 0.026); cl.rotation.z = s * 0.25;
    }

    // --- hands. Each glove is built around its grip, in the grip's own frame: y along the grip, x straight out from
    // the wheel, z forward (away from the driver). The palm sits on the outside of the grip, the four fingers wrap
    // round the front of it toward the paddles, the thumb lies on the face of the wheel beside the screen, and a
    // cuff runs down from the palm to the wrist. The tubes are thin and low in sides, so both hands stay light.
    const RX = 0.021, RZ = 0.024;   // the grip's half-width and half-depth (it is a slightly flattened capsule)
    const ring = (th: number, y: number, out: number, sx: number) =>
      new Vector3(sx * Math.cos(th) * (RX + out), y, Math.sin(th) * (RZ + out));
    for (const s of [-1, 1]) {
      const gf = new TransformNode('ckGripFrame', scene); gf.parent = tmp;
      gf.position.set(s * GRIP_X, -0.004, -0.002); gf.rotation.z = s * 0.12;
      // fingers: index at the top to the little finger at the bottom, each in three bends round the grip
      const fingers = [[0.036, 0.0098], [0.013, 0.0102], [-0.010, 0.0098], [-0.031, 0.0086]];
      fingers.forEach(([y, r], k) => {
        const path: Vector3[] = [];
        const th0 = -0.55, th1 = 2.35 - k * 0.08;
        for (let i = 0; i <= 8; i++) { const th = th0 + (th1 - th0) * (i / 8); path.push(ring(th, y - (i / 8) * 0.004, r * 0.92, s)); }
        const f = MeshBuilder.CreateTube('ckFinger', { path, radius: r, tessellation: 8, cap: Mesh.CAP_ALL,
          radiusFunction: (i: number) => r * (i === 0 ? 1.08 : i > 6 ? 0.86 : 1) }, scene);
        add(f, glove, gf);
      });
      // knuckle pads: a red panel across the back of the fingers where they leave the palm
      const kp = add(MeshBuilder.CreateSphere('ckKnuckle', { diameter: 1, segments: 8 }, scene), gloveAccent, gf);
      kp.scaling.set(0.018, 0.088, 0.04); kp.position.copyFrom(ring(-0.25, 0.003, 0.012, s)); kp.rotation.y = -s * 0.25;
      // the palm and back of the hand, on the outside of the grip and turned a little toward the driver
      const palm = add(MeshBuilder.CreateSphere('ckPalm', { diameter: 1, segments: 10 }, scene), glove, gf);
      palm.scaling.set(0.032, 0.1, 0.054); palm.position.copyFrom(ring(-0.6, -0.008, 0.011, s)); palm.rotation.y = s * 0.55;
      const back = add(MeshBuilder.CreateSphere('ckBack', { diameter: 1, segments: 8 }, scene), gloveAccent, gf);
      back.scaling.set(0.02, 0.07, 0.04); back.position.copyFrom(ring(-0.62, -0.006, 0.026, s)); back.rotation.y = s * 0.55;
      // the thumb: from the heel of the palm, over the front of the grip, lying on the wheel's face toward the screen
      const tp = [ring(-1.2, 0.004, 0.006, s), new Vector3(s * -0.004, 0.028, -0.034), new Vector3(s * -0.024, 0.04, -0.031), new Vector3(s * -0.04, 0.045, -0.028)];
      const th = MeshBuilder.CreateTube('ckThumb', { path: tp, radius: 0.011, tessellation: 8, cap: Mesh.CAP_ALL,
        radiusFunction: (i: number) => [0.0135, 0.0112, 0.0104, 0.0094][i] }, scene);
      add(th, glove, gf);
      // cuff: from the bottom of the palm down and back toward the driver, black elastic with a red strap
      const c0 = ring(-0.75, -0.052, 0.012, s), c1 = c0.add(new Vector3(s * 0.008, -0.034, -0.016));
      const cuff = MeshBuilder.CreateTube('ckCuff', { path: [c0, c1], radius: 0.026, tessellation: 10, cap: Mesh.CAP_ALL,
        radiusFunction: (i: number) => (i === 0 ? 0.024 : 0.029) }, scene);
      add(cuff, gloveDark, gf);
      const strap = MeshBuilder.CreateTube('ckStrap', { path: [c0.add(c1.subtract(c0).scale(0.25)), c0.add(c1.subtract(c0).scale(0.6))], radius: 0.028, tessellation: 10, cap: Mesh.CAP_ALL }, scene);
      add(strap, gloveAccent, gf);
      // the wrist point, where the forearm joins the cuff, in the frame that turns with the wheel
      const wrist = new TransformNode('ckWrist', scene); wrist.parent = this.spin;
      gf.computeWorldMatrix(true); tmp.computeWorldMatrix(true);
      wrist.position.copyFrom(Vector3.TransformCoordinates(c1, gf.computeWorldMatrix(true).multiply(Matrix.Invert(tmp.computeWorldMatrix(true)))));
      this.wrists.push(wrist);
    }
    // one mesh for the whole wheel and both hands, with one sub-mesh per material
    tmp.computeWorldMatrix(true);
    for (const p of parts) p.computeWorldMatrix(true);
    const merged = Mesh.MergeMeshes(parts, true, true, undefined, false, true)!;
    merged.name = 'ckWheel';
    merged.parent = this.spin;
    tmp.dispose();
    this.setup(merged);

    // --- forearms in the race suit, from the elbows (fixed) to the wrists (moving)
    for (let i = 0; i < 2; i++) {
      const arm = MeshBuilder.CreateCylinder('ckArm', { diameterTop: 0.066, diameterBottom: 0.086, height: 1, tessellation: 14 }, scene);
      arm.parent = this.root; arm.material = suit; arm.rotationQuaternion = new Quaternion();
      this.setup(arm);
      this.arms.push(arm);
    }
    this.setVisible(false);
  }

  private setup(m: Mesh) {
    m.renderingGroupId = 1; m.isPickable = false; m.receiveShadows = false;
    // always drawn while shown: it sits right in front of the eyes, so culling it saves nothing and only risks it
    // vanishing when its bounding box lags behind the moving car
    m.alwaysSelectAsActiveMesh = true;
  }

  setVisible(on: boolean) {
    if (on === this.on) return;
    this.on = on; this.root.setEnabled(on);
  }

  /** Per frame, after the car's pose is final. Does nothing while hidden. */
  update(v: WheelState, visible: boolean, dt: number) {
    this.setVisible(visible);
    if (!visible) return;
    // the wheel follows the driver's input on a firm spring: quick, but it eases in and out like real hands do
    const want = Math.max(-1, Math.min(1, this.steerIn)) * wheelLock(v.speed * 3.6);
    for (let n = Math.max(1, Math.ceil(dt / (1 / 120))), h = dt / n, i = 0; i < n; i++) {
      this.turnV += (STEER_W * STEER_W * (want - this.turn) - 2 * STEER_W * this.turnV) * h;
      this.turn += this.turnV * h;
    }
    const turn = this.turn;
    this.spin.rotation.z = -turn; // clockwise for a right turn, round the column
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
    // the screen and shift lights, redrawn about 12 times a second
    this.screenT -= dt;
    if (this.screenT > 0) return;
    this.screenT = 1 / 12;
    this.drawLeds(v);
    this.drawScreen(v);
  }

  private drawLeds(v: WheelState) {
    const now = performance.now();
    const lit = Math.max(0, Math.min(15, Math.round((v.rpm - 9000) / 3000 * 15)));
    const flash = lit >= 15 && Math.floor(now / 90) % 2 === 0;
    const lim = v.pitLimiter ? Math.floor(now / 250) % 2 : -1;
    const key = `${lit}|${flash}|${lim}`;
    if (key === this.last) return;
    this.last = key;
    // shift lights: green, red, then blue, all flashing at the limit. Pit limiter: the outer ones flash blue and
    // yellow in turn, like the real cars.
    const l = this.leds.getContext() as CanvasRenderingContext2D;
    l.fillStyle = '#020203'; l.fillRect(0, 0, 256, 16);
    for (let i = 0; i < 15; i++) {
      let col: string;
      if (lim >= 0) col = (i + lim) % 2 === 0 ? '#4a7dff' : '#ffd400';
      else {
        const on = flash ? false : i < lit;
        col = !on ? '#15171b' : i < 5 ? '#33ff66' : i < 10 ? '#ff2a2a' : '#4a7dff';
      }
      l.fillStyle = col;
      l.fillRect(3 + i * 17, 3, 13, 10);
    }
    this.leds.update();
  }

  /** One screen with only what matters while driving, in big type: gear, speed, position, lap and the gap.
   *  Tyre temperatures, revs, brake bias and lap times are left off. */
  private drawScreen(v: WheelState) {
    const t = this.timing;
    const c = this.screen.getContext() as CanvasRenderingContext2D;
    const gear = v.reverse ? 'R' : v.neutral || (v.speed < 0.5 && v.gear <= 1) ? 'N' : String(v.gear);
    const kmh = Math.round(v.speed * 3.6);
    const font = (px: number) => `bold ${px}px Arial, Helvetica, sans-serif`;
    const label = (txt: string, x: number, y: number) => { c.fillStyle = '#e4eaef'; c.font = font(19); c.fillText(txt, x, y); };
    const big = (txt: string, x: number, y: number, col: string, px: number) => { c.fillStyle = col; c.font = font(px); c.fillText(txt, x, y); };
    const deltaCol = t.delta === null ? '#ffffff' : t.delta < 0 ? '#3ee86a' : '#ff4b3e';
    const deltaTxt = t.delta === null ? '±0.0' : `${t.delta >= 0 ? '+' : '-'}${Math.abs(t.delta).toFixed(1)}`;
    // redraw only when something on it changed: each upload of the bigger texture costs a little
    const key = `${gear}|${kmh}|${t.pos}|${t.lap}|${t.laps}|${deltaTxt}|${deltaCol}|${t.deltaLabel}|${v.neutral}`;
    if (key === this.lastScreen) return;
    this.lastScreen = key;
    c.setTransform(this.SW / LW, 0, 0, this.SH / LH, 0, 0);
    c.fillStyle = '#000000'; c.fillRect(0, 0, LW, LH);
    c.textAlign = 'center'; c.textBaseline = 'middle';
    // dividers
    c.fillStyle = '#2a3038'; c.fillRect(112, 8, 2, 200); c.fillRect(270, 8, 2, 200);
    // left: position over lap
    label('POS', 56, 22); big(t.pos === null ? '-' : `P${t.pos}`, 56, 66, '#ffffff', 50);
    label('LAP', 56, 124); big(t.lap === null ? '-' : t.laps === null ? String(t.lap) : `${t.lap}/${t.laps}`, 56, 166, '#ffffff', 44);
    // middle: the gear, as large as it fits
    big(gear, 192, 110, v.neutral ? '#ff4b3e' : '#ffd400', 190);
    // right: speed over the gap
    label('KM/H', 327, 22); big(String(kmh), 327, 70, '#3ee86a', kmh >= 100 ? 54 : 62);
    label(t.deltaLabel.includes('GAP') ? 'GAP AHEAD' : 'VS BEST', 327, 124); big(deltaTxt, 327, 164, deltaCol, 34);
    this.screen.update();
  }
}
