// Procedurally sculpted modern open-wheel race car (original design, original livery).
import {
  Scene, Mesh, TransformNode, Vector3, PBRMaterial, Color3, Texture, DynamicTexture, MultiMaterial, MeshBuilder,
} from '@babylonjs/core';
import { loft, lathe, wing, airfoil, plate, ellTube, Section, build } from './geom';

export const CAR = {
  wheelR: 0.36,
  frontZ: 1.80, rearZ: -1.80,
  frontX: 0.80, rearX: 0.78,
  frontW: 0.30, rearW: 0.40,
  wheelY: 0.36,
};

export interface WheelVis { pivot: TransformNode; spin: TransformNode; meshes: Mesh[]; arms: Mesh[]; left: boolean; front: boolean; }
export interface CarVisual {
  root: Mesh;
  body: Mesh;
  nose: Mesh;          // includes front wing while attached
  frontWing: Mesh;
  rearWing: Mesh;
  wheels: WheelVis[];
  mats: Record<string, PBRMaterial>;
  allMeshes: Mesh[];
}

const Z0 = -3.0, Z1 = 3.2; // livery v range

/** Paint scheme for one car. All teams and sponsors are made up. */
export interface Livery { primary: string; secondary: string; accent: string; name: string; sponsor: string; number: string; helmet: string; size: number; }
export const KESTREL_LIVERY: Livery = { primary: '#0b1630', secondary: '#19d3e8', accent: '#ff6a1a', name: 'KESTREL', sponsor: 'VANTA LABS', number: '27', helmet: '#f2bf14', size: 1024 };

const lum = (hex: string) => { const n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };
const shade = (hex: string, f: number) => { const n = parseInt(hex.slice(1), 16); const c = (v: number) => Math.max(0, Math.min(255, Math.round(v * f))); return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`; };
const lin = (hex: string) => { const n = parseInt(hex.slice(1), 16); const f = (v: number) => Math.pow(v / 255, 2.2); return new Color3(f(n >> 16), f((n >> 8) & 255), f(n & 255)); };

function liveryTexture(scene: Scene, pod: boolean, lv: Livery): DynamicTexture {
  const S = lv.size, k = S / 1024;
  const dt = new DynamicTexture(pod ? 'liveryPod' : 'livery', { width: S, height: S }, scene, true);
  const g = dt.getContext() as CanvasRenderingContext2D;
  // canvas x = u (around: 0 bottom, .25 right side, .5 top, .75 left side); canvas y = 1 - v (v = forward)
  const yz = (z: number) => S * (1 - (z - Z0) / (Z1 - Z0));
  const navy = lv.primary, cyan = lv.secondary, orange = lv.accent;
  const white = lum(lv.primary) > 0.6 ? '#15171b' : '#f4f6f8';   // lettering that reads on the base colour
  g.fillStyle = navy; g.fillRect(0, 0, S, S);
  // subtle darker underside
  g.fillStyle = shade(lv.primary, 0.6); g.fillRect(0, 0, S * 0.12, S); g.fillRect(S * 0.88, 0, S * 0.12, S);
  // cyan sweep: starts on nose top, widens and flows down the sides toward the rear
  for (const side of [1, -1]) {
    g.beginPath();
    const steps = 60;
    for (let i = 0; i <= steps; i++) {
      const z = Z1 - (i / steps) * (Z1 - Z0);
      const t = i / steps;
      const centre = 0.5 + side * (0.02 + 0.20 * Math.pow(t, 1.3));
      const half = 0.012 + 0.05 * Math.sin(Math.min(1, t * 1.4) * Math.PI * 0.9);
      const x = S * (centre + side * half);
      if (i === 0) g.moveTo(x, yz(z)); else g.lineTo(x, yz(z));
    }
    for (let i = steps; i >= 0; i--) {
      const z = Z1 - (i / steps) * (Z1 - Z0);
      const t = i / steps;
      const centre = 0.5 + side * (0.02 + 0.20 * Math.pow(t, 1.3));
      const half = 0.012 + 0.05 * Math.sin(Math.min(1, t * 1.4) * Math.PI * 0.9);
      g.lineTo(S * (centre - side * half * 0.6), yz(z));
    }
    g.closePath(); g.fillStyle = cyan; g.fill();
    // thin orange accent line
    g.beginPath();
    for (let i = 0; i <= steps; i++) {
      const z = Z1 - (i / steps) * (Z1 - Z0);
      const t = i / steps;
      const centre = 0.5 + side * (0.02 + 0.20 * Math.pow(t, 1.3));
      const half = 0.012 + 0.05 * Math.sin(Math.min(1, t * 1.4) * Math.PI * 0.9);
      const x = S * (centre + side * (half + 0.008));
      if (i === 0) g.moveTo(x, yz(z)); else g.lineTo(x, yz(z));
    }
    g.lineWidth = 5 * k; g.strokeStyle = orange; g.stroke();
  }
  // centre white pinstripe on top
  g.fillStyle = white; g.fillRect(S * 0.497, yz(3.1), S * 0.006, yz(-2.4) - yz(3.1));
  // Text helper: draw rotated so letters read front-to-back along the car side
  const sideText = (txt: string, u: number, z: number, size: number, rightSide: boolean, color: string, font = 'italic 900') => {
    g.save();
    g.translate(S * u, yz(z));
    g.rotate(rightSide ? Math.PI / 2 : -Math.PI / 2);
    if (!rightSide) g.scale(-1, 1); else g.scale(-1, 1);
    g.font = `${font} ${Math.round(size * k)}px Arial, Helvetica, sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = color; g.fillText(txt, 0, 0);
    g.restore();
  };
  for (const right of [true, false]) {
    const u = right ? 0.255 : 0.745;
    if (pod) {
      sideText(lv.name, u, -0.45, 58, right, white);
    } else {
      sideText(lv.number, u - (right ? 0.03 : -0.03), -1.25, 64, right, white);
      if (lv.sponsor) sideText(lv.sponsor, u + (right ? 0.03 : -0.03), 0.75, 26, right, cyan, 'bold');
    }
  }
  // number on the nose top
  g.save(); g.translate(S * 0.5, yz(2.35)); g.rotate(Math.PI); g.scale(-1, 1);
  g.font = `italic 900 ${Math.round(56 * k)}px Arial, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = white; g.fillText(lv.number, 0, 0); g.restore();
  dt.update(true);
  dt.anisotropicFilteringLevel = 8;
  return dt;
}

function tyreTexture(scene: Scene): DynamicTexture {
  const W = 1024, H = 256;
  const dt = new DynamicTexture('tyreTex', { width: W, height: H }, scene, true);
  const g = dt.getContext() as CanvasRenderingContext2D;
  g.fillStyle = '#141414'; g.fillRect(0, 0, W, H);
  // tread band (middle): slightly lighter, scuffed
  g.fillStyle = '#1c1c1c'; g.fillRect(0, H * 0.32, W, H * 0.36);
  for (let i = 0; i < 1500; i++) {
    g.fillStyle = `rgba(${40 + Math.random() * 30},${40 + Math.random() * 30},${40 + Math.random() * 30},0.35)`;
    g.fillRect(Math.random() * W, H * 0.32 + Math.random() * H * 0.36, 2 + Math.random() * 8, 1);
  }
  // sidewalls: compound colour band + lettering
  for (const [y0, flip] of [[0, false], [H * 0.72, true]] as [number, boolean][]) {
    const band = flip ? y0 + H * 0.12 : y0 + H * 0.12;
    g.fillStyle = '#e8c21a'; g.fillRect(0, band, W, H * 0.025);
    g.font = 'bold 30px Arial, sans-serif'; g.fillStyle = '#d9d9d9'; g.textBaseline = 'middle';
    for (let k = 0; k < 2; k++) {
      g.save(); g.translate(W * (0.1 + k * 0.5), y0 + H * 0.07); if (flip) { g.scale(1, -1); }
      g.fillText('SLIPANGLE  RACING SLICK', 0, 0); g.restore();
    }
  }
  dt.update(true);
  return dt;
}

export function buildCar(scene: Scene, tex: { carbonAlb: Texture; carbonNrm: Texture }, lv: Livery = KESTREL_LIVERY): CarVisual {
  // ---------- materials ----------
  const paint = new PBRMaterial('paint', scene);
  paint.albedoTexture = liveryTexture(scene, false, lv);
  paint.metallic = 0.15; paint.roughness = 0.38;
  paint.clearCoat.isEnabled = true; paint.clearCoat.intensity = 0.85; paint.clearCoat.roughness = 0.07;
  paint.environmentIntensity = 1.0;

  const podPaint = paint.clone('podPaint'); podPaint.albedoTexture = liveryTexture(scene, true, lv);
  const plain = new PBRMaterial('plainPaint', scene);
  plain.albedoColor = lv === KESTREL_LIVERY ? new Color3(0.035, 0.07, 0.16) : lin(lv.primary).scale(0.9); plain.metallic = 0.15; plain.roughness = 0.38;
  plain.clearCoat.isEnabled = true; plain.clearCoat.roughness = 0.05;
  const carbon = new PBRMaterial('carbon', scene);
  carbon.albedoTexture = tex.carbonAlb; carbon.bumpTexture = tex.carbonNrm;
  for (const t of [tex.carbonAlb, tex.carbonNrm]) { t.uScale = 6; t.vScale = 6; }
  carbon.metallic = 0.1; carbon.roughness = 0.32;
  carbon.clearCoat.isEnabled = true; carbon.clearCoat.intensity = 0.55; carbon.clearCoat.roughness = 0.16; tex.carbonNrm.level = 0.6;

  const carbonMatte = new PBRMaterial('carbonMatte', scene);
  carbonMatte.albedoTexture = tex.carbonAlb; carbonMatte.bumpTexture = tex.carbonNrm;
  carbonMatte.metallic = 0.0; carbonMatte.roughness = 0.6;

  const rubber = new PBRMaterial('rubber', scene);
  rubber.albedoTexture = tyreTexture(scene); rubber.metallic = 0; rubber.roughness = 0.8; rubber.environmentIntensity = 0.45; rubber.albedoColor = new Color3(0.8, 0.8, 0.82);

  const rim = new PBRMaterial('rim', scene);
  rim.albedoColor = new Color3(0.06, 0.065, 0.07); rim.metallic = 0.8; rim.roughness = 0.35;

  const black = new PBRMaterial('inlet', scene);
  black.albedoColor = new Color3(0.01, 0.01, 0.012); black.metallic = 0; black.roughness = 0.9;

  const visor = new PBRMaterial('visor', scene);
  visor.albedoColor = new Color3(0.02, 0.02, 0.03); visor.metallic = 0.6; visor.roughness = 0.05;

  const helmet = new PBRMaterial('helmet', scene);
  helmet.albedoColor = lv === KESTREL_LIVERY ? new Color3(0.95, 0.75, 0.08) : lin(lv.helmet); helmet.metallic = 0.1; helmet.roughness = 0.3;
  helmet.clearCoat.isEnabled = true;

  const chrome = new PBRMaterial('metal', scene);
  chrome.albedoColor = new Color3(0.7, 0.7, 0.72); chrome.metallic = 1; chrome.roughness = 0.25;

  const mats = { paint, podPaint, plain, carbon, carbonMatte, rubber, rim, black, visor, helmet, chrome };
  const zr = { zMin: Z0, zMax: Z1 };

  // ---------- body ----------
  const sec = (z: number, w: number, h: number, y: number, n = 2.8, bot = 0.5, x = 0): Section => ({ z, w, h, y, n, bot, x });
  const nose = loft('nose', scene, [
    sec(3.02, 0.06, 0.045, 0.235, 2.2, 0.3), sec(2.85, 0.10, 0.065, 0.25, 2.4), sec(2.55, 0.145, 0.09, 0.29, 2.6),
    sec(2.15, 0.18, 0.12, 0.35, 2.8), sec(1.75, 0.215, 0.155, 0.43), sec(1.32, 0.25, 0.19, 0.50, 3.0),
  ], { around: 44, steps: 6, capStart: true, ...zr });
  nose.material = paint;

  const mono = loft('mono', scene, [
    sec(1.32, 0.25, 0.19, 0.50, 3.0), sec(0.95, 0.30, 0.22, 0.53, 3.2), sec(0.55, 0.37, 0.235, 0.54, 3.4),
    sec(0.10, 0.40, 0.19, 0.50, 3.6), sec(-0.35, 0.42, 0.25, 0.55, 3.4), sec(-0.72, 0.39, 0.29, 0.59, 3.0),
    sec(-1.10, 0.30, 0.29, 0.58, 2.8), sec(-1.60, 0.20, 0.23, 0.51, 2.6), sec(-2.05, 0.12, 0.15, 0.43, 2.4),
    sec(-2.38, 0.06, 0.08, 0.37, 2.2),
  ], { around: 48, steps: 6, capEnd: true, ...zr });
  mono.material = paint;

  // cockpit opening (dark inner tub) and padded headrest
  const tub = loft('tub', scene, [
    sec(0.52, 0.27, 0.06, 0.70, 3.5, 0), sec(0.15, 0.31, 0.06, 0.69, 3.5, 0), sec(-0.22, 0.30, 0.06, 0.73, 3.5, 0),
  ], { around: 32, steps: 4, capStart: true, capEnd: true, ...zr });
  tub.material = black;

  const helm = loft('helmet', scene, [
    sec(0.03, 0.02, 0.02, 0.83, 2), sec(-0.02, 0.10, 0.11, 0.84, 2), sec(-0.12, 0.125, 0.135, 0.84, 2),
    sec(-0.23, 0.115, 0.125, 0.83, 2), sec(-0.29, 0.02, 0.02, 0.82, 2),
  ], { around: 28, steps: 4, ...zr });
  helm.material = helmet;
  const vis = loft('visor', scene, [
    sec(0.0, 0.105, 0.04, 0.86, 2), sec(-0.06, 0.128, 0.045, 0.865, 2), sec(-0.10, 0.13, 0.04, 0.865, 2),
  ], { around: 28, steps: 3, arcFrom: 0.15, arcTo: 0.85, ...zr });
  vis.material = visor;

  // airbox + roll hoop + engine cover spine
  const airbox = loft('airbox', scene, [
    sec(-0.36, 0.10, 0.13, 0.92, 2.6, 0.2), sec(-0.50, 0.13, 0.15, 0.93, 2.6), sec(-0.80, 0.12, 0.14, 0.86, 2.6),
    sec(-1.20, 0.08, 0.12, 0.76, 2.4), sec(-1.70, 0.05, 0.08, 0.64, 2.2), sec(-2.10, 0.03, 0.04, 0.52, 2),
  ], { around: 32, steps: 6, capStart: true, ...zr });
  airbox.material = paint;
  const intake = loft('intake', scene, [sec(-0.355, 0.07, 0.09, 0.93, 2.4, 0), sec(-0.37, 0.07, 0.09, 0.93, 2.4, 0)],
    { around: 24, steps: 1, capStart: true, ...zr });
  intake.material = black;
  // shark fin
  const finOutline: [number, number][] = [];
  for (let i = 0; i <= 20; i++) { const t = i / 20; finOutline.push([-0.95 - t * 1.3, 0.98 - t * 0.20 + Math.sin(t * Math.PI) * 0.03]); }
  for (let i = 20; i >= 0; i--) { const t = i / 20; finOutline.push([-0.95 - t * 1.3, 0.78 - t * 0.30]); }
  const finPos: number[] = [], finIdx: number[] = [];
  const nF = finOutline.length;
  for (const x of [0.006, -0.006]) for (const [z, y] of finOutline) finPos.push(x, y, z);
  for (let i = 1; i < nF / 2 - 1; i++) {
    const a = i, b = i + 1, c = nF - 1 - i, d = nF - 2 - i;
    finIdx.push(a, c, b, b, c, d); finIdx.push(nF + a, nF + b, nF + c, nF + b, nF + d, nF + c);
  }
  for (let i = 0; i < nF; i++) { const j = (i + 1) % nF; finIdx.push(i, j, nF + i, j, nF + j, nF + i); }
  const fin = build('fin', scene, finPos, finIdx, finPos.map((_, k) => k % 3 === 0 ? 0.5 : 0).filter((_, k) => k % 3 !== 2).map((v, k) => k % 2 === 0 ? 0.5 : 0.3));
  fin.material = paint;

  // sidepods (built directly on each side so lettering reads correctly)
  const pods: Mesh[] = [];
  for (const sx of [1, -1]) {
    const p = loft(sx > 0 ? 'podR' : 'podL', scene, [
      sec(0.62, 0.17, 0.15, 0.36, 2.6, 0.5, sx * 0.56), sec(0.35, 0.235, 0.19, 0.35, 3.0, 0.6, sx * 0.575),
      sec(-0.20, 0.23, 0.18, 0.34, 3.2, 0.7, sx * 0.55), sec(-0.80, 0.18, 0.15, 0.30, 3.0, 0.7, sx * 0.47),
      sec(-1.35, 0.12, 0.11, 0.25, 2.8, 0.7, sx * 0.36), sec(-1.85, 0.06, 0.06, 0.20, 2.4, 0.6, sx * 0.24),
    ], { around: 40, steps: 6, capEnd: true, ...zr });
    p.material = podPaint; pods.push(p);
    const inl = loft('podInlet', scene, [sec(0.625, 0.14, 0.12, 0.365, 2.6, 0.5, sx * 0.56), sec(0.60, 0.14, 0.12, 0.365, 2.6, 0.5, sx * 0.56)],
      { around: 24, steps: 1, capStart: true, ...zr });
    inl.material = black; pods.push(inl);
    // mirror on a stalk
    const mir = loft('mirror', scene, [sec(0.58, 0.07, 0.035, 0.80, 2.4, 0, sx * 0.47), sec(0.52, 0.075, 0.04, 0.80, 2.6, 0, sx * 0.47), sec(0.47, 0.06, 0.03, 0.80, 2.2, 0, sx * 0.47)],
      { around: 20, steps: 2, capStart: true, capEnd: true, ...zr });
    mir.material = paint; pods.push(mir);
    const stalk = ellTube('mirrorStalk', scene, [new Vector3(sx * 0.42, 0.80, 0.52), new Vector3(sx * 0.32, 0.70, 0.50), new Vector3(sx * 0.30, 0.60, 0.48)], 0.012, 0.006, 8);
    stalk.material = carbon; pods.push(stalk);
  }

  // floor with edge and diffuser
  const floorOutline: [number, number][] = [];
  const fl = [[1.25, 0.30], [0.95, 0.42], [0.60, 0.76], [-0.6, 0.78], [-1.4, 0.70], [-1.62, 0.58], [-2.25, 0.52]];
  for (const [z, x] of fl) floorOutline.push([x, z]);
  for (let i = fl.length - 1; i >= 0; i--) floorOutline.push([-fl[i][1], fl[i][0]]);
  const floor = plate('floor', scene, floorOutline, 0.095, 0.025, 0.01);
  floor.material = carbonMatte;
  const diffuser = wing('diffuser', scene, airfoil(0.05, -0.04, 10), [
    { x: -0.52, y: 0.10, z: -1.62, chord: 0.66, pitch: 0.28 }, { x: 0.52, y: 0.10, z: -1.62, chord: 0.66, pitch: 0.28 },
  ]);
  diffuser.material = carbonMatte;

  // halo
  const haloPath: Vector3[] = [];
  for (let i = 0; i <= 26; i++) {
    const a = -Math.PI * 0.86 + (i / 26) * Math.PI * 1.72;
    haloPath.push(new Vector3(Math.sin(a) * 0.32, 0.93 + Math.cos(a) * 0.02, -0.10 + Math.cos(a) * 0.42));
  }
  const halo = ellTube('halo', scene, haloPath, 0.034, 0.028, 14);
  halo.material = paint;
  const pillar = ellTube('haloPillar', scene, [new Vector3(0, 0.74, 0.62), new Vector3(0, 0.84, 0.46), new Vector3(0, 0.935, 0.32)], 0.025, 0.02, 10, new Vector3(1, 0, 0));
  pillar.material = paint;
  const haloMounts: Mesh[] = [];
  for (const sx of [1, -1]) {
    const m = ellTube('haloMount', scene, [new Vector3(sx * 0.28, 0.92, -0.32), new Vector3(sx * 0.33, 0.80, -0.42), new Vector3(sx * 0.36, 0.70, -0.46)], 0.03, 0.025, 10);
    m.material = paint; haloMounts.push(m);
  }
  // T-camera pod on airbox
  const tcam = loft('tcam', scene, [sec(-0.42, 0.02, 0.02, 1.09, 2), sec(-0.46, 0.06, 0.035, 1.09, 2.4), sec(-0.60, 0.06, 0.035, 1.09, 2.4), sec(-0.64, 0.02, 0.02, 1.09, 2)],
    { around: 16, steps: 2, ...zr });
  tcam.material = paint;

  // ---------- front wing (separate part) ----------
  const fwParts: Mesh[] = [];
  const af = airfoil(0.10, 0.07, 12);
  const span = (y: number, z: number, chord: number, pitch: number, xin: number, xout: number, sweepUp = 0): any[] => {
    const st = [];
    for (let i = 0; i <= 8; i++) {
      const t = i / 8; const x = xin + (xout - xin) * t;
      st.push({ x, y: y + sweepUp * t * t, z: z - 0.08 * t * t, chord, pitch });
    }
    return st;
  };
  for (const sx of [1, -1]) {
    const flip = (st: any[]) => st.map(s => ({ ...s, x: s.x * sx }));
    const order = (st: any[]) => sx > 0 ? st : st.reverse();
    const e1 = wing('fw1', scene, af, order(flip(span(0.115, 3.12, 0.34, -0.08, 0.06, 0.96))));
    const e2 = wing('fw2', scene, af, order(flip(span(0.165, 2.86, 0.20, -0.40, 0.22, 0.95, 0.03))));
    const e3 = wing('fw3', scene, af, order(flip(span(0.215, 2.72, 0.15, -0.70, 0.30, 0.94, 0.05))));
    e1.material = paint; e2.material = carbon; e3.material = paint;
    fwParts.push(e1, e2, e3);
    // endplate
    const ep: [number, number][] = [[0.07, 3.16], [0.30, 3.05], [0.33, 2.62], [0.20, 2.45], [0.07, 2.55]];
    const end = plate('fwEnd', scene, ep.map(([y, z]) => [y, z]) as [number, number][], 0.0, 0.012, 0.004);
    // plate() builds in x-z with thickness along y; rotate into a vertical plane at the wing tip
    end.rotation.z = Math.PI / 2; end.position.x = sx * 0.965 + (sx > 0 ? 0.006 : -0.006);
    end.material = plain; fwParts.push(end);
    // pylon from nose to wing
    const pyl = plate('fwPylon', scene, [[0.11, 3.00], [0.27, 2.85], [0.27, 2.55], [0.11, 2.70]] as [number, number][], 0, 0.012, 0.004);
    pyl.rotation.z = Math.PI / 2; pyl.position.x = sx * 0.10; pyl.material = carbon; fwParts.push(pyl);
  }
  const frontWing = Mesh.MergeMeshes(fwParts, true, true, undefined, false, true)!;
  frontWing.name = 'frontWing';

  // ---------- rear wing (separate part) ----------
  const rwParts: Mesh[] = [];
  const raf = airfoil(0.12, 0.09, 12);
  const rspan = (y: number, z: number, chord: number, pitch: number) => {
    const st = []; for (let i = 0; i <= 10; i++) { const t = i / 10; const x = -0.49 + 0.98 * t; st.push({ x, y: y - 0.02 * (1 - Math.cos(t * Math.PI * 2)) * 0.5, z, chord, pitch }); }
    return st;
  };
  const rw1 = wing('rwMain', scene, raf, rspan(0.86, -2.28, 0.34, -0.22)); rw1.material = paint;
  const rw2 = wing('rwFlap', scene, raf, rspan(0.97, -2.55, 0.22, -0.62)); rw2.material = carbon;
  const beam = wing('beam', scene, raf, rspan(0.44, -2.30, 0.20, -0.15)); beam.material = carbon;
  rwParts.push(rw1, rw2, beam);
  for (const sx of [1, -1]) {
    const ep: [number, number][] = [[0.50, -2.20], [0.88, -2.17], [1.03, -2.30], [1.04, -2.70], [0.78, -2.72], [0.50, -2.50]];
    const end = plate('rwEnd', scene, ep, 0, 0.014, 0.005);
    end.rotation.z = Math.PI / 2; end.position.x = sx * 0.505 + (sx > 0 ? 0.007 : -0.007); end.material = plain; rwParts.push(end);
  }
  const swan = ellTube('swan', scene, [new Vector3(0, 0.50, -2.05), new Vector3(0, 0.75, -2.15), new Vector3(0, 0.95, -2.35), new Vector3(0, 0.92, -2.45)], 0.012, 0.06, 10, new Vector3(1, 0, 0));
  swan.material = carbon; rwParts.push(swan);
  const rearWing = Mesh.MergeMeshes(rwParts, true, true, undefined, false, true)!;
  rearWing.name = 'rearWing';

  // ---------- wheels ----------
  const wheels: WheelVis[] = [];
  const R = CAR.wheelR, Rr = 0.232;
  const makeWheel = (W: number) => {
    const h = W / 2;
    const prof: [number, number][] = [
      [Rr - 0.005, -h * 0.82], [Rr + 0.015, -h * 0.97], [Rr + 0.06, -h * 1.02], [R - 0.045, -h * 1.0], [R - 0.012, -h * 0.9],
      [R, -h * 0.72], [R, h * 0.72], [R - 0.012, h * 0.9], [R - 0.045, h * 1.0], [Rr + 0.06, h * 1.02], [Rr + 0.015, h * 0.97], [Rr - 0.005, h * 0.82],
    ];
    const vmap = [1.0, 0.98, 0.9, 0.78, 0.71, 0.68, 0.32, 0.29, 0.22, 0.1, 0.02, 0.0];
    const tyre = lathe('tyre', scene, prof, 56, vmap);
    tyre.material = rubber;
    // aero wheel cover (outer side, +x), slightly concave, plus inner rim barrel
    const cover = lathe('cover', scene, [[Rr - 0.005, h * 0.82], [Rr - 0.04, h * 0.80], [0.12, h * 0.72], [0.06, h * 0.74], [0.0, h * 0.76]], 40);
    cover.material = rim;
    const barrel = lathe('barrel', scene, [[Rr - 0.005, -h * 0.82], [Rr - 0.02, -h * 0.80], [Rr - 0.02, h * 0.8]], 40);
    barrel.material = rim;
    const nut = lathe('nut', scene, [[0.0, h * 0.86], [0.045, h * 0.86], [0.05, h * 0.78]], 6);
    nut.material = chrome;
    // brake duct drum on inner side
    const duct = lathe('duct', scene, [[0.0, -h * 0.85], [0.17, -h * 0.85], [0.19, -h * 0.95], [0.19, -h * 1.25], [0.1, -h * 1.35]], 24);
    duct.material = carbonMatte;
    return { tyre, cover, barrel, nut, duct };
  };
  const corners = [
    { front: true, left: false }, { front: true, left: true }, { front: false, left: false }, { front: false, left: true },
  ];
  for (const c of corners) {
    const W = c.front ? CAR.frontW : CAR.rearW;
    const x = (c.front ? CAR.frontX : CAR.rearX) * (c.left ? -1 : 1);
    const z = c.front ? CAR.frontZ : CAR.rearZ;
    const pivot = new TransformNode('wheelPivot', scene);
    pivot.position.set(x, CAR.wheelY, z);
    const outer = new TransformNode('wheelOuter', scene); outer.parent = pivot;
    if (c.left) outer.rotation.y = Math.PI; // outer face toward -x
    const spin = new TransformNode('wheelSpin', scene); spin.parent = outer;
    const p = makeWheel(W);
    const merged = Mesh.MergeMeshes([p.tyre, p.cover, p.barrel, p.nut], true, true, undefined, false, true)!;
    merged.parent = spin; merged.name = 'wheelMesh';
    p.duct.parent = outer;
    // suspension arms (aero section tubes), attached to chassis
    const sx = c.left ? -1 : 1;
    const arms: Mesh[] = [];
    const ax = Math.abs(x) - W / 2 - 0.06;
    const inX = c.front ? 0.22 : 0.30;
    const yb = c.front ? 0.0 : 0.0;
    const armDefs: Vector3[][] = c.front ? [
      [new Vector3(sx * inX, 0.52 + yb, z + 0.22), new Vector3(sx * ax, 0.48, z + 0.02)],
      [new Vector3(sx * inX, 0.50 + yb, z - 0.30), new Vector3(sx * ax, 0.48, z - 0.02)],
      [new Vector3(sx * inX, 0.30, z + 0.25), new Vector3(sx * ax, 0.24, z + 0.02)],
      [new Vector3(sx * inX, 0.30, z - 0.32), new Vector3(sx * ax, 0.24, z - 0.02)],
      [new Vector3(sx * (inX + 0.02), 0.58, z - 0.05), new Vector3(sx * ax, 0.26, z - 0.06)],
      [new Vector3(sx * inX, 0.42, z + 0.12), new Vector3(sx * ax, 0.36, z + 0.10)],
    ] : [
      [new Vector3(sx * inX, 0.50, z + 0.32), new Vector3(sx * ax, 0.50, z + 0.02)],
      [new Vector3(sx * inX, 0.48, z - 0.18), new Vector3(sx * ax, 0.50, z - 0.02)],
      [new Vector3(sx * inX, 0.24, z + 0.35), new Vector3(sx * ax, 0.22, z + 0.02)],
      [new Vector3(sx * inX, 0.24, z - 0.15), new Vector3(sx * ax, 0.22, z - 0.02)],
      [new Vector3(sx * inX, 0.30, z - 0.10), new Vector3(sx * ax, 0.36, z - 0.15)],
    ];
    for (const d of armDefs) { const a = ellTube('arm', scene, d, 0.032, 0.011, 8, new Vector3(0, 1, 0)); a.material = carbon; arms.push(a); }
    const armsMerged = Mesh.MergeMeshes(arms, true, true)!; armsMerged.name = 'arms';
    wheels.push({ pivot, spin, meshes: [merged, p.duct], arms: [armsMerged], left: c.left, front: c.front });
  }

  // ---------- assemble ----------
  const bodyMeshes = [mono, tub, helm, vis, airbox, intake, fin, ...pods, floor, diffuser, halo, pillar, ...haloMounts, tcam];
  const body = Mesh.MergeMeshes(bodyMeshes, true, true, undefined, false, true)!;
  body.name = 'carBody';
  const root = new Mesh('car', scene);
  body.parent = root;
  const noseMesh = nose; nose.parent = root;
  frontWing.parent = nose; // front wing rides on the nose
  rearWing.parent = root;
  for (const w of wheels) { w.pivot.parent = root; for (const a of w.arms) a.parent = root; }
  const all: Mesh[] = [body, noseMesh, frontWing, rearWing, ...wheels.flatMap(w => [...w.meshes, ...w.arms])];
  return { root, body, nose: noseMesh, frontWing, rearWing, wheels, mats, allMeshes: all };
}

/** Cheaper versions for cars further from the camera: plain wheels, and no ducts or suspension arms. Instances of these
 *  meshes follow the same levels. */
export function addCarLods(scene: Scene, vis: CarVisual) {
  const low = new Map<Mesh, Mesh>();
  for (const w of vis.wheels) {
    for (const m of w.meshes) {
      if (m.name !== 'wheelMesh') { m.addLODLevel(45, null); continue; }
      const W = w.front ? CAR.frontW : CAR.rearW;
      let lo = low.get(m);
      if (!lo) {
        lo = MeshBuilder.CreateCylinder('wheelLo', { diameter: CAR.wheelR * 2, height: W, tessellation: 14 }, scene);
        lo.rotation.z = Math.PI / 2; lo.bakeCurrentTransformIntoVertices();
        lo.material = vis.mats.rubber; lo.parent = m.parent; lo.position.copyFrom(m.position); lo.rotation.copyFrom(m.rotation);
        lo.isPickable = false; low.set(m, lo);
      }
      m.addLODLevel(70, lo);
    }
    for (const a of w.arms) a.addLODLevel(45, null);
  }
}

/** A copy of a car built from instances of another car's meshes (same paint, almost no extra GPU work). */
export function instanceCar(src: CarVisual, name: string): CarVisual {
  const map = new Map<TransformNode, TransformNode>();
  const root = new Mesh(name, src.root.getScene());
  map.set(src.root, root);
  const copy = (n: TransformNode): TransformNode => {
    let c = map.get(n); if (c) return c;
    const m = n as Mesh;
    c = m.getTotalVertices && m.getTotalVertices() > 0 ? m.createInstance(name + '_' + n.name) : new TransformNode(name + '_' + n.name, n.getScene());
    c.position.copyFrom(n.position); c.rotation.copyFrom(n.rotation); c.scaling.copyFrom(n.scaling);
    if (n.rotationQuaternion) c.rotationQuaternion = n.rotationQuaternion.clone();
    c.parent = n.parent ? copy(n.parent as TransformNode) : null;
    map.set(n, c); return c;
  };
  const all = src.allMeshes.map(m => copy(m) as unknown as Mesh);
  const wheels: WheelVis[] = src.wheels.map(w => ({ pivot: copy(w.pivot), spin: copy(w.spin), meshes: w.meshes.map(m => copy(m) as unknown as Mesh), arms: w.arms.map(m => copy(m) as unknown as Mesh), left: w.left, front: w.front }));
  return { root, body: copy(src.body) as unknown as Mesh, nose: copy(src.nose) as unknown as Mesh, frontWing: copy(src.frontWing) as unknown as Mesh, rearWing: copy(src.rearWing) as unknown as Mesh, wheels, mats: src.mats, allMeshes: all };
}

export function triangleCount(meshes: Mesh[]): number {
  return meshes.reduce((s, m) => s + (m.getTotalIndices() / 3), 0);
}

export { MultiMaterial };
