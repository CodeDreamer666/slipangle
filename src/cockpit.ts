// The driver's own view in the cockpit: a modern F1 steering wheel and the driver's gloved hands and forearms.
// The wheel is built like the real ones: a carbon face shaped like a flat-bottomed butterfly, fat rubber grips on the
// sides, a screen in the middle with the shift lights in a row above it, rotary dials, coloured buttons and the shift
// and clutch paddles behind. The hands wrap the grips from the outside with the fingers behind the wheel (on the
// paddles) and the thumbs resting on the face, the way drivers hold them.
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
  brakeBias: number; ers: number; boostOn: boolean; pitLimiter: boolean; neutral: boolean; tyreT: number[];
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

const PAGES = ['RACE', 'TYRES', 'SIMPLE'] as const;
const SW = 384, SH = 216; // screen texture size

function fmtT(t: number | null): string {
  if (t === null || !isFinite(t)) return '-:--.---';
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
}
/** Tyre colours like the real screens: blue cold, green in the window, yellow hot, red too hot. */
function tyreCol(t: number) { return t < 70 ? '#3b7bff' : t < 85 ? '#41d6c3' : t < 108 ? '#3ee86a' : t < 118 ? '#ffd400' : '#ff3b30'; }

// all in the car's own frame (x right, y up, z forward); the driver's eyes are at (0, 0.885, -0.04)
const WHEEL_POS = new Vector3(0, 0.662, 0.435);
const WHEEL_TILT = 0.42;        // top of the wheel leans forward so its face looks up at the driver
const STEER_RATIO = 5.2;        // steering wheel turn for each radian of front wheel angle
const MAX_TURN = 1.75;          // about 100 degrees each way, like a real F1 wheel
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
  private elbows = [new Vector3(-0.25, 0.50, 0.10), new Vector3(0.25, 0.50, 0.10)];
  private arms: Mesh[] = [];
  private screen: DynamicTexture;
  private leds: DynamicTexture;
  private screenT = 0; private last = '';
  private on = true;
  private page = 0;
  /** Timing shown on the screen; the game keeps this up to date. */
  timing: WheelTiming = { lapTime: null, delta: null, deltaLabel: 'DELTA', lastLap: null, bestLap: null, pos: null, cars: 20, lap: null, laps: null };

  constructor(scene: Scene, car: CarVisual) {
    this.root = new TransformNode('cockpit', scene);
    this.root.parent = car.root;
    const wheel = new TransformNode('wheelTilt', scene);
    wheel.parent = this.root; wheel.position.copyFrom(WHEEL_POS); wheel.rotation.x = WHEEL_TILT;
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
    const white = mat('ckWhite', new Color3(0.85, 0.85, 0.85), 0.5);
    const btn = [
      mat('ckBtnRed', new Color3(0.8, 0.05, 0.04), 0.45), mat('ckBtnYellow', new Color3(0.95, 0.75, 0.05), 0.45),
      mat('ckBtnBlue', new Color3(0.08, 0.3, 0.9), 0.45), mat('ckBtnGreen', new Color3(0.1, 0.7, 0.2), 0.45),
      mat('ckBtnOrange', new Color3(0.95, 0.4, 0.05), 0.45), white,
    ];
    // race gloves: dark with a coloured strap and logo patch, matching the car
    const glove = mat('ckGlove', new Color3(0.045, 0.05, 0.06), 0.85);
    const gloveAccent = mat('ckGloveAccent', new Color3(0.0, 0.62, 0.74), 0.7);
    const suit = mat('ckSuit', new Color3(0.035, 0.07, 0.14), 0.8);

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
    // the screen sits in a black bezel in the upper middle
    const bezel = add(MeshBuilder.CreateBox('ckBezel', { width: 0.118, height: 0.07, depth: 0.006 }, scene), black);
    bezel.position.set(0, 0.016, FACE_Z - 0.002);
    this.screen = new DynamicTexture('ckScreen', { width: SW, height: SH }, scene, false);
    const sm = new PBRMaterial('ckScreenMat', scene); sm.unlit = true; sm.albedoTexture = this.screen;
    const scr = add(MeshBuilder.CreatePlane('ckLcd', { width: 0.108, height: 0.0608 }, scene), sm);
    scr.position.set(0, 0.016, FACE_Z - 0.0055);
    this.leds = new DynamicTexture('ckLeds', { width: 256, height: 16 }, scene, false);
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
      // rotary dials: two by the screen and two lower down on each side, each with a white mark
      const dials: [number, number][] = [[0.083, 0.008], [0.072, -0.034], [0.034, -0.044]];
      dials.forEach(([dx, dy], i) => {
        const d = add(MeshBuilder.CreateCylinder('ckDial', { diameter: i === 0 ? 0.02 : 0.017, height: 0.011, tessellation: 14 }, scene), alu);
        d.rotation.x = Math.PI / 2; d.position.set(s * dx, dy, FACE_Z - 0.0055);
        const mark = add(MeshBuilder.CreateBox('ckDialMark', { width: 0.0022, height: 0.007, depth: 0.002 }, scene), white);
        mark.position.set(s * dx, dy + 0.004, FACE_Z - 0.0115); mark.rotation.z = s * (0.6 - i * 0.5);
        const skirt = add(MeshBuilder.CreateCylinder('ckDialSkirt', { diameter: (i === 0 ? 0.02 : 0.017) + 0.007, height: 0.003, tessellation: 14 }, scene), black);
        skirt.rotation.x = Math.PI / 2; skirt.position.set(s * dx, dy, FACE_Z - 0.0015);
      });
      // coloured push buttons up by the thumbs and down the sides
      const buttons: [number, number, number][] = [[0.07, 0.05, s < 0 ? 0 : 2], [0.088, 0.036, s < 0 ? 1 : 3], [0.097, 0.018, 5],
        [0.098, -0.012, s < 0 ? 4 : 5], [0.09, -0.03, 5]];
      for (const [bx, by, c] of buttons) {
        const b = add(MeshBuilder.CreateCylinder('ckBtn', { diameter: 0.011, height: 0.007, tessellation: 10 }, scene), btn[c]);
        b.rotation.x = Math.PI / 2; b.position.set(s * bx, by, FACE_Z - 0.0035);
      }
    }
    // two small buttons under the screen (neutral and pit limiter on the real ones)
    for (const [bx, c] of [[-0.012, 1], [0.012, 3]] as const) {
      const b = add(MeshBuilder.CreateCylinder('ckBtn', { diameter: 0.01, height: 0.007, tessellation: 10 }, scene), btn[c]);
      b.rotation.x = Math.PI / 2; b.position.set(bx, -0.026, FACE_Z - 0.0035);
    }

    // --- hands: the back of the glove wraps the outside of each grip, the fingers curl round behind the wheel onto
    // the paddles, and the thumb lies across the face by the top buttons
    for (const s of [-1, 1]) {
      const hand = new TransformNode('ckHand', scene); hand.parent = tmp;
      hand.position.set(s * GRIP_X, 0.006, 0); hand.rotation.z = s * 0.12;
      const back = add(MeshBuilder.CreateSphere('ckGloveBack', { diameter: 1, segments: 10 }, scene), glove, hand);
      back.scaling.set(0.042, 0.094, 0.066); back.position.set(s * 0.019, -0.002, 0.004); back.rotation.y = s * 0.25;
      // knuckles: four curled fingers behind the grip, peeking round its outer edge
      for (let k = 0; k < 4; k++) {
        const f = add(MeshBuilder.CreateCapsule('ckFinger', { radius: 0.0095, height: 0.05, tessellation: 8, subdivisions: 1 }, scene), glove, hand);
        f.position.set(s * 0.004, 0.03 - k * 0.021, 0.026); f.rotation.y = s * Math.PI / 2; f.rotation.z = 0.05;
      }
      // logo patch and wrist strap in the team colour
      const patch = add(MeshBuilder.CreateBox('ckPatch', { width: 0.004, height: 0.03, depth: 0.026 }, scene), gloveAccent, hand);
      patch.position.set(s * 0.04, 0.004, -0.006); patch.rotation.y = s * 0.25;
      const strap = add(MeshBuilder.CreateCylinder('ckStrap', { diameter: 0.058, height: 0.02, tessellation: 12 }, scene), gloveAccent, hand);
      strap.position.set(s * 0.024, -0.058, -0.012); strap.rotation.x = -0.35; strap.rotation.z = s * 0.25;
      // the thumb, in two parts, lying on the face toward the top buttons
      const t1 = add(MeshBuilder.CreateCapsule('ckThumb1', { radius: 0.0115, height: 0.04, tessellation: 8, subdivisions: 1 }, scene), glove, hand);
      t1.position.set(-s * 0.006, 0.024, -0.024); t1.rotation.z = s * 1.0;
      const t2 = add(MeshBuilder.CreateCapsule('ckThumb2', { radius: 0.0105, height: 0.032, tessellation: 8, subdivisions: 1 }, scene), glove, hand);
      t2.position.set(-s * 0.026, 0.04, -0.024); t2.rotation.z = s * 1.35;
      const wrist = new TransformNode('ckWrist', scene); wrist.parent = this.spin;
      // the wrist point, in the wheel's frame: below and outside the back of the hand, toward the driver
      const wp = Vector3.TransformCoordinates(new Vector3(s * 0.026, -0.07, -0.022), Matrix.RotationZ(s * 0.12)).add(new Vector3(s * GRIP_X, 0.006, 0));
      wrist.position.copyFrom(wp);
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
      const arm = MeshBuilder.CreateCylinder('ckArm', { diameterTop: 0.07, diameterBottom: 0.095, height: 1, tessellation: 12 }, scene);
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
    // the screen and shift lights, redrawn about 12 times a second
    this.screenT -= dt;
    if (this.screenT > 0) return;
    this.screenT = 1 / 12;
    this.drawLeds(v);
    this.drawScreen(v);
  }

  /** The rotary dial: the next screen page. Returns its name. */
  nextPage(): string { this.page = (this.page + 1) % PAGES.length; this.last = ''; return PAGES[this.page]; }

  private drawLeds(v: WheelState) {
    const now = performance.now();
    const lit = Math.max(0, Math.min(15, Math.round((v.rpm - 9000) / 3000 * 15)));
    const flash = lit >= 15 && Math.floor(now / 90) % 2 === 0;
    const lim = v.pitLimiter ? Math.floor(now / 250) % 2 : -1;
    const key = `${lit}|${flash}|${lim}|${v.boostOn}`;
    if (key === this.last) return;
    this.last = key;
    // shift lights: green, red, then blue, all flashing at the limit. Pit limiter: the outer ones flash blue and
    // yellow in turn, like the real cars. Boost: the two ends glow purple.
    const l = this.leds.getContext() as CanvasRenderingContext2D;
    l.fillStyle = '#020203'; l.fillRect(0, 0, 256, 16);
    for (let i = 0; i < 15; i++) {
      let col: string;
      if (lim >= 0) col = (i + lim) % 2 === 0 ? '#4a7dff' : '#ffd400';
      else {
        const on = flash ? false : i < lit;
        col = !on ? '#15171b' : i < 5 ? '#33ff66' : i < 10 ? '#ff2a2a' : '#4a7dff';
        if (v.boostOn && !on && (i === 0 || i === 14)) col = '#b44dff';
      }
      l.fillStyle = col;
      l.fillRect(3 + i * 17, 3, 13, 10);
    }
    this.leds.update();
  }

  private drawScreen(v: WheelState) {
    const t = this.timing;
    const c = this.screen.getContext() as CanvasRenderingContext2D;
    const gear = v.reverse ? 'R' : v.neutral || (v.speed < 0.5 && v.gear <= 1) ? 'N' : String(v.gear);
    const kmh = Math.round(v.speed * 3.6);
    const mono = (px: number, bold = true) => `${bold ? 'bold ' : ''}${px}px "DejaVu Sans Mono", Menlo, Consolas, monospace`;
    const sans = (px: number) => `bold ${px}px Arial, Helvetica, sans-serif`;
    const cell = (x: number, y: number, w: number, h: number) => { c.strokeStyle = '#e8e8e8'; c.lineWidth = 1.5; c.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1); };
    const label = (txt: string, x: number, y: number) => { c.fillStyle = '#9aa4ad'; c.font = sans(11); c.fillText(txt, x, y); };
    const val = (txt: string, x: number, y: number, col: string, px: number) => { c.fillStyle = col; c.font = mono(px); c.fillText(txt, x, y); };
    const tyre = (x: number, y: number, w: number, h: number, temp: number) => {
      c.fillStyle = tyreCol(temp); c.fillRect(x, y, w, h);
      c.fillStyle = '#05070a'; c.font = mono(17); c.fillText(temp.toFixed(0), x + w / 2, y + h / 2 + 1);
    };
    const deltaCol = t.delta === null ? '#ffffff' : t.delta < 0 ? '#3ee86a' : '#ff4b3e';
    const deltaTxt = t.delta === null ? '±0.000' : `${t.delta >= 0 ? '+' : '-'}${Math.abs(t.delta).toFixed(3)}`;
    const ersBar = (x: number, y: number, w: number, h: number) => {
      c.fillStyle = '#16202b'; c.fillRect(x, y, w, h);
      c.fillStyle = v.boostOn ? '#b44dff' : v.ers < 0.15 ? '#ff7a1a' : '#2f7bff'; c.fillRect(x, y, w * Math.max(0, Math.min(1, v.ers)), h);
    };
    c.fillStyle = '#000000'; c.fillRect(0, 0, SW, SH);
    c.textAlign = 'center'; c.textBaseline = 'middle';
    const page = PAGES[this.page];
    if (page === 'RACE') {
      // like a real race wheel: lap time and delta on top, gear in the middle with the tyres either side,
      // speed, last and best lap below, and position, lap, brake bias and the battery along the bottom
      cell(0, 0, 192, 44); label('CURRENT LAP', 96, 11); val(fmtT(t.lapTime), 96, 30, '#ffd400', 22);
      cell(192, 0, 192, 44); label(t.deltaLabel, 288, 11); val(deltaTxt, 288, 30, deltaCol, 22);
      cell(0, 44, 96, 92); label('TYRES', 48, 54);
      tyre(6, 63, 40, 32, v.tyreT[1]); tyre(50, 63, 40, 32, v.tyreT[0]);
      tyre(6, 99, 40, 32, v.tyreT[3]); tyre(50, 99, 40, 32, v.tyreT[2]);
      cell(96, 44, 192, 92);
      c.fillStyle = v.neutral ? '#ff4b3e' : '#ffd400'; c.font = sans(84); c.fillText(gear, 192, 94);
      cell(288, 44, 96, 46); label('KPH', 336, 53); val(String(kmh), 336, 73, '#3ee86a', 22);
      cell(288, 90, 96, 46); label('RPM', 336, 99); val(String(Math.round(v.rpm / 100) * 100), 336, 119, '#ffffff', 18);
      cell(0, 136, 192, 40); label('LAST LAP', 96, 146); val(fmtT(t.lastLap), 96, 163, '#3ee86a', 18);
      cell(192, 136, 192, 40); label('BEST LAP', 288, 146); val(fmtT(t.bestLap), 288, 163, '#b44dff', 18);
      cell(0, 176, 96, 40); label('POSITION', 48, 186); val(t.pos === null ? '-' : `P${t.pos}`, 48, 204, '#ffffff', 18);
      cell(96, 176, 96, 40); label('LAP', 144, 186); val(t.lap === null ? '-' : t.laps === null ? String(t.lap) : `${t.lap}/${t.laps}`, 144, 204, '#ffffff', 18);
      cell(192, 176, 96, 40); label('BRAKE BIAS', 240, 186); val((v.brakeBias * 100).toFixed(1), 240, 204, '#ffd400', 18);
      cell(288, 176, 96, 40); label(v.boostOn ? 'BOOST' : 'BATTERY', 336, 186); ersBar(296, 197, 80, 12);
    } else if (page === 'TYRES') {
      label('TYRE TEMPERATURE °C', 192, 12);
      tyre(60, 24, 120, 62, v.tyreT[1]); tyre(204, 24, 120, 62, v.tyreT[0]);
      tyre(60, 94, 120, 62, v.tyreT[3]); tyre(204, 94, 120, 62, v.tyreT[2]);
      c.fillStyle = '#9aa4ad'; c.font = sans(12); c.fillText('FL', 40, 55); c.fillText('FR', 344, 55); c.fillText('RL', 40, 125); c.fillText('RR', 344, 125);
      cell(0, 164, 128, 52); label('BRAKE BIAS', 64, 176); val((v.brakeBias * 100).toFixed(1), 64, 198, '#ffd400', 20);
      cell(128, 164, 256, 52); label(`${v.boostOn ? 'BOOST ON' : 'BATTERY'} ${Math.round(v.ers * 100)}%`, 256, 176); ersBar(140, 190, 232, 16);
    } else {
      // simple: just the gear, speed and delta, big
      c.fillStyle = v.neutral ? '#ff4b3e' : '#ffd400'; c.font = sans(150); c.fillText(gear, 192, 92);
      val(`${kmh}`, 70, 190, '#3ee86a', 34); label('KPH', 70, 160);
      val(deltaTxt, 270, 190, deltaCol, 30); label(t.deltaLabel, 270, 160);
    }
    if (v.pitLimiter) {
      c.fillStyle = Math.floor(performance.now() / 250) % 2 ? '#2f7bff' : '#ffd400';
      c.fillRect(96, 0, 192, 44); c.fillStyle = '#000000'; c.font = sans(22); c.fillText('PIT LIMITER', 192, 23);
    }
    this.screen.update();
  }
}
