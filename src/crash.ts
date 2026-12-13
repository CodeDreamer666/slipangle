// Crash Test props: concrete block wall, tyre barrier and launch ramp, all physics-driven.
import {
  Scene, Mesh, Vector3, Quaternion, PhysicsBody, PhysicsMotionType, PhysicsShapeBox, PhysicsShapeCylinder, PhysicsShapeConvexHull,
  PBRMaterial, Texture, DynamicTexture, TransformNode, InstancedMesh, Color3, VertexData,
} from '@babylonjs/core';
import { lathe, build } from './geom';
import { MASK } from './vehicle';

export type Obstacle = 'wall' | 'tyres' | 'ramp';

export interface Props { nodes: TransformNode[]; bodies: PhysicsBody[]; dispose(): void; }

let blockMesh: Mesh | null = null, tyreMesh: Mesh | null = null, rampMesh: Mesh | null = null;

function chamferBlock(scene: Scene, w: number, h: number, d: number, c: number): Mesh {
  // octagonal profile in x-y extruded along z, UVs in metres
  const hw = w / 2, hh = h / 2;
  const prof: [number, number][] = [[-hw + c, -hh], [hw - c, -hh], [hw, -hh + c], [hw, hh - c], [hw - c, hh], [-hw + c, hh], [-hw, hh - c], [-hw, -hh + c]];
  const pos: number[] = [], idx: number[] = [], uv: number[] = [];
  const n = prof.length; let acc = 0;
  for (let i = 0; i <= n; i++) {
    const p = prof[i % n];
    if (i > 0) { const q = prof[i - 1]; acc += Math.hypot(p[0] - q[0], p[1] - q[1]); }
    for (const z of [-d / 2, d / 2]) { pos.push(p[0], p[1], z); uv.push(acc / 2, (z + d / 2) / 2); }
  }
  for (let i = 0; i < n; i++) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  for (const z of [-d / 2, d / 2]) {
    const base = pos.length / 3;
    for (const p of prof) { pos.push(p[0], p[1], z); uv.push((p[0] + hw) / w, (p[1] + hh) / h); }
    for (let i = 1; i < n - 1; i++) { if (z < 0) idx.push(base, base + i, base + i + 1); else idx.push(base, base + i + 1, base + i); }
  }
  return build('block', scene, pos, idx, uv, true);
}

function hazardTexture(scene: Scene): DynamicTexture {
  const t = new DynamicTexture('hazard', { width: 512, height: 256 }, scene, true);
  const g = t.getContext() as CanvasRenderingContext2D;
  g.fillStyle = '#9a9c9f'; g.fillRect(0, 0, 512, 256);
  // speckle
  for (let i = 0; i < 3000; i++) { const v = 110 + Math.random() * 60; g.fillStyle = `rgba(${v},${v - 3},${v - 8},0.5)`; g.fillRect(Math.random() * 512, Math.random() * 256, 2, 2); }
  // yellow/black chevron band on the upper part
  g.save(); g.beginPath(); g.rect(0, 20, 512, 70); g.clip();
  g.fillStyle = '#e8b417'; g.fillRect(0, 20, 512, 70);
  g.fillStyle = '#151515';
  for (let x = -100; x < 600; x += 56) { g.beginPath(); g.moveTo(x, 20); g.lineTo(x + 28, 20); g.lineTo(x + 98, 90); g.lineTo(x + 70, 90); g.fill(); }
  g.restore();
  // grime
  const gr = g.createLinearGradient(0, 160, 0, 256); gr.addColorStop(0, 'rgba(40,35,30,0)'); gr.addColorStop(1, 'rgba(40,35,30,0.45)');
  g.fillStyle = gr; g.fillRect(0, 160, 512, 96);
  t.update(); return t;
}

export function buildProps(scene: Scene, kind: Obstacle, at: Vector3, heading: number, tex: { concreteN: Texture; rubber: PBRMaterial }, addCaster: (m: Mesh | InstancedMesh) => void, opts: { landZ?: number } = {}): Props {
  const nodes: TransformNode[] = []; const bodies: PhysicsBody[] = [];
  const fwd = new Vector3(Math.sin(heading), 0, Math.cos(heading)), right = new Vector3(Math.cos(heading), 0, -Math.sin(heading));
  const rotQ = Quaternion.FromEulerAngles(0, heading, 0);
  const place = (n: TransformNode, local: Vector3, yaw = 0) => {
    n.position.copyFrom(at.add(right.scale(local.x)).add(fwd.scale(local.z))); n.position.y = local.y;
    n.rotationQuaternion = Quaternion.FromEulerAngles(0, heading + yaw, 0);
    n.computeWorldMatrix(true);
  };
  if (!blockMesh) {
    blockMesh = chamferBlock(scene, 2.4, 1.0, 1.0, 0.08);
    const m = new PBRMaterial('blockMat', scene); m.albedoTexture = hazardTexture(scene); m.bumpTexture = tex.concreteN;
    m.metallic = 0; m.roughness = 0.85; blockMesh.material = m; blockMesh.receiveShadows = true; blockMesh.setEnabled(false);
  }
  if (!tyreMesh) {
    // tyre: lathe of a rounded rectangle cross-section around the X axis, then turned upright (axis = Y)
    const prof: [number, number][] = [];
    const ri = 0.2, ro = 0.32, hw = 0.11;
    prof.push([ri, -hw * 0.8]);
    for (let i = 0; i <= 12; i++) { const a = -Math.PI / 2 + (i / 12) * Math.PI; prof.push([ro - 0.05 + Math.cos(a) * 0.05, Math.sin(a) * hw]); }
    prof.push([ri, hw * 0.8]); prof.push([ri - 0.01, 0]); prof.push([ri, -hw * 0.8]);
    tyreMesh = lathe('stackTyre', scene, prof, 18);
    tyreMesh.rotation.z = Math.PI / 2; tyreMesh.bakeCurrentTransformIntoVertices();
    tyreMesh.material = tex.rubber; tyreMesh.receiveShadows = true; tyreMesh.setEnabled(false);
  }
  const dyn = (n: TransformNode, shape: PhysicsShapeBox | PhysicsShapeCylinder | PhysicsShapeConvexHull, mass: number, fr = 0.6, rest = 0.1) => {
    const b = new PhysicsBody(n, PhysicsMotionType.DYNAMIC, false, scene);
    shape.filterMembershipMask = MASK.PROPS; shape.material = { friction: fr, restitution: rest };
    b.shape = shape; b.setMassProperties({ mass }); b.setLinearDamping(0.05); b.setAngularDamping(0.1);
    bodies.push(b);
    return b;
  };
  if (kind === 'wall') {
    for (let row = 0; row < 3; row++) for (let i = -3; i <= 3; i++) {
      const inst = blockMesh.createInstance('blk'); inst.setEnabled(true);
      const off = row % 2 ? 1.2 : 0;
      if (row % 2 && i === 3) { inst.dispose(); continue; }
      place(inst, new Vector3(i * 2.42 + off, 0.5 + row * 1.0, 0));
      nodes.push(inst); addCaster(inst);
      dyn(inst, new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(2.4, 1.0, 1.0), scene), 1400, 0.7, 0.02);
    }
  } else if (kind === 'tyres') {
    for (let r = 0; r < 2; r++) for (let i = -5; i <= 5; i++) for (let h = 0; h < 4; h++) {
      const inst = tyreMesh.createInstance('ty'); inst.setEnabled(true);
      place(inst, new Vector3(i * 0.66 + (r ? 0.33 : 0), 0.11 + h * 0.225, r * 0.62));
      nodes.push(inst); addCaster(inst);
      dyn(inst, new PhysicsShapeCylinder(new Vector3(0, -0.11, 0), new Vector3(0, 0.11, 0), 0.32, scene), 28, 0.9, 0.3);
    }
  } else {
    if (!rampMesh) {
      // twisted wedge: 10 m long, 6 m wide, left edge higher than the right so the car rolls in the air
      const L = 10, W = 6, HL = 1.6, HR = 1.0;
      const v = [-W / 2, 0, 0, W / 2, 0, 0, -W / 2, 0, L, W / 2, 0, L, -W / 2, HL, L, W / 2, HR, L];
      const pos: number[] = [], idx: number[] = [], uv: number[] = [];
      const quad = (a: number, b: number, c: number, d: number, us: number, vs: number) => {
        const s = pos.length / 3; for (const k of [a, b, c, d]) pos.push(v[k * 3], v[k * 3 + 1], v[k * 3 + 2]);
        uv.push(0, 0, us, 0, 0, vs, us, vs); idx.push(s, s + 2, s + 1, s + 1, s + 2, s + 3);
      };
      quad(0, 1, 4, 5, 1, 1); // slope
      quad(2, 3, 4, 5, 1, 0.3); // back
      const tri = (a: number, b: number, c: number) => { const s = pos.length / 3; for (const k of [a, b, c]) pos.push(v[k * 3], v[k * 3 + 1], v[k * 3 + 2]); uv.push(0, 0, 1, 0, 1, 0.3); idx.push(s, s + 1, s + 2); };
      tri(0, 4, 2); tri(1, 3, 5);
      rampMesh = build('ramp', scene, pos, idx, uv);
      const vd = VertexData.ExtractFromMesh(rampMesh); VertexData.ComputeNormals(vd.positions!, vd.indices!, vd.normals!); vd.applyToMesh(rampMesh);
      const m = new PBRMaterial('rampMat', scene); m.albedoTexture = hazardTexture(scene); m.bumpTexture = tex.concreteN; m.metallic = 0; m.roughness = 0.8;
      m.backFaceCulling = false; m.albedoColor = new Color3(1, 1, 1);
      rampMesh.material = m; rampMesh.receiveShadows = true; rampMesh.setEnabled(false);
    }
    const r = rampMesh.clone('rampI'); r.setEnabled(true); place(r, new Vector3(0, 0, 0)); nodes.push(r); addCaster(r);
    const b = new PhysicsBody(r, PhysicsMotionType.STATIC, false, scene);
    const sh = new PhysicsShapeConvexHull(r, scene); sh.filterMembershipMask = MASK.GROUND; sh.material = { friction: 0.8, restitution: 0.05 }; b.shape = sh; bodies.push(b);
    // tyre wall further down the road to land into
    for (let r2 = 0; r2 < 2; r2++) for (let i = -6; i <= 6; i++) for (let h = 0; h < 5; h++) {
      const inst = tyreMesh.createInstance('ty'); inst.setEnabled(true);
      place(inst, new Vector3(i * 0.66 + (r2 ? 0.33 : 0), 0.11 + h * 0.225, (opts.landZ ?? 34) + r2 * 0.62));
      nodes.push(inst); addCaster(inst);
      dyn(inst, new PhysicsShapeCylinder(new Vector3(0, -0.11, 0), new Vector3(0, 0.11, 0), 0.32, scene), 28, 0.9, 0.3);
    }
    // concrete backstop behind the landing tyres
    for (let row = 0; row < 2; row++) for (let i = -2; i <= 2; i++) {
      const inst = blockMesh.createInstance('blk'); inst.setEnabled(true);
      place(inst, new Vector3(i * 2.42 + (row ? 1.21 : 0), 0.5 + row * 1.0, (opts.landZ ?? 34) + 2.0));
      nodes.push(inst); addCaster(inst);
      dyn(inst, new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(2.4, 1.0, 1.0), scene), 1400, 0.7, 0.02);
    }
  }
  void rotQ;
  return {
    nodes, bodies,
    dispose() { for (const b of bodies) b.dispose(); for (const n of nodes) n.dispose(); },
  };
}
