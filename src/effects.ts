// Tyre smoke, skid marks, sparks, debris, impact smoke and heat haze.
import {
  Scene, ParticleSystem, Texture, Vector3, Color4, Mesh, VertexData, StandardMaterial, Color3, PBRMaterial,
  PostProcess, Effect, Camera, InstancedMesh,
} from '@babylonjs/core';
import { Quality } from './settings';
import { build } from './geom';

const SKID_SEG = 2400;

export class Effects {
  smoke: ParticleSystem[] = [];
  sparks: ParticleSystem;
  floorSp: ParticleSystem;
  dust: ParticleSystem;
  bigSmoke: ParticleSystem;
  private skid: Mesh; private skidPos: Float32Array; private skidCol: Float32Array; private skidIdx = 0;
  private skidLast: (Vector3 | null)[] = [null, null, null, null];
  private shards: { m: InstancedMesh; v: Vector3; w: Vector3; life: number }[] = [];
  private shardSrc: Mesh;
  haze?: PostProcess;
  hazeState = { x: 0.5, y: 0.6, r: 0.0, s: 0 };

  constructor(public scene: Scene, public q: Quality, smokeTex: Texture, sparkTex: Texture, carbon: PBRMaterial) {
    const smokeCap = q === 'low' ? 140 : q === 'medium' ? 260 : 420;
    for (let i = 0; i < 4; i++) {
      const ps = new ParticleSystem('tyreSmoke' + i, smokeCap, scene);
      ps.particleTexture = smokeTex;
      ps.emitter = new Vector3(0, -100, 0);
      ps.minEmitBox = new Vector3(-0.15, 0, -0.1); ps.maxEmitBox = new Vector3(0.15, 0.1, 0.1);
      ps.color1 = new Color4(0.86, 0.86, 0.88, 0.32); ps.color2 = new Color4(0.78, 0.78, 0.8, 0.22); ps.colorDead = new Color4(0.8, 0.8, 0.82, 0);
      ps.minSize = 0.7; ps.maxSize = 1.4; ps.minLifeTime = 1.0; ps.maxLifeTime = 2.4;
      ps.addSizeGradient(0, 0.6); ps.addSizeGradient(1, 3.6);
      ps.emitRate = 0; ps.blendMode = ParticleSystem.BLENDMODE_STANDARD;
      ps.gravity = new Vector3(0, 0.35, 0);
      ps.direction1 = new Vector3(-0.6, 0.3, -0.6); ps.direction2 = new Vector3(0.6, 1.0, 0.6);
      ps.minEmitPower = 0.4; ps.maxEmitPower = 1.6; ps.updateSpeed = 1 / 60;
      ps.minAngularSpeed = -0.6; ps.maxAngularSpeed = 0.6; ps.minInitialRotation = 0; ps.maxInitialRotation = 6.28;
      ps.isLocal = false;
      ps.start();
      this.smoke.push(ps);
    }
    // impact sparks (metal and carbon hitting a wall): short, hot, mostly along the car's path
    const sp = new ParticleSystem('sparks', q === 'low' ? 160 : 320, scene);
    sp.particleTexture = sparkTex;
    sp.emitter = new Vector3(0, -100, 0);
    sp.color1 = new Color4(2.2, 1.9, 1.3, 1); sp.color2 = new Color4(1.9, 1.4, 0.7, 1); sp.colorDead = new Color4(1, 0.35, 0.05, 0);
    sp.minSize = 0.015; sp.maxSize = 0.03; sp.minLifeTime = 0.08; sp.maxLifeTime = 0.3;
    sp.minScaleY = 8; sp.maxScaleY = 20;
    sp.billboardMode = ParticleSystem.BILLBOARDMODE_STRETCHED;
    sp.blendMode = ParticleSystem.BLENDMODE_ADD; sp.gravity = new Vector3(0, -9.81, 0);
    sp.direction1 = new Vector3(-2, 0.5, -2); sp.direction2 = new Vector3(2, 3, 2);
    sp.minEmitPower = 1; sp.maxEmitPower = 1; sp.emitRate = 0; sp.updateSpeed = 1 / 60;
    sp.start();
    this.sparks = sp;
    // Floor sparks. Real F1 sparks come from titanium skid blocks set into the plank under the car: when the floor
    // touches the road at speed they give short, thin, very bright white-yellow streaks that shoot back and low along
    // the road from under the car and die out within a few metres (they do not spray up or sideways).
    const fs = new ParticleSystem('floorSparks', q === 'low' ? 240 : 500, scene);
    fs.particleTexture = sparkTex;
    fs.emitter = new Vector3(0, -100, 0);
    fs.minEmitBox = new Vector3(-0.08, 0, -0.08); fs.maxEmitBox = new Vector3(0.08, 0, 0.08);
    fs.color1 = new Color4(2.6, 2.45, 2.1, 1); fs.color2 = new Color4(2.4, 2.0, 1.25, 1); fs.colorDead = new Color4(1.4, 0.55, 0.12, 0);
    fs.minSize = 0.011; fs.maxSize = 0.022; fs.minLifeTime = 0.06; fs.maxLifeTime = 0.2;
    fs.minScaleY = 16; fs.maxScaleY = 34;
    fs.billboardMode = ParticleSystem.BILLBOARDMODE_STRETCHED;
    fs.blendMode = ParticleSystem.BLENDMODE_ADD; fs.gravity = new Vector3(0, -9.81, 0);
    fs.minEmitPower = 1; fs.maxEmitPower = 1; fs.emitRate = 0; fs.updateSpeed = 1 / 120;
    fs.start();
    this.floorSp = fs;
    const du = new ParticleSystem('dust', q === 'low' ? 120 : 260, scene);
    du.particleTexture = smokeTex; du.emitter = new Vector3(0, -100, 0);
    du.color1 = new Color4(0.62, 0.55, 0.44, 0.45); du.color2 = new Color4(0.55, 0.5, 0.4, 0.3); du.colorDead = new Color4(0.6, 0.55, 0.45, 0);
    du.minSize = 0.6; du.maxSize = 1.5; du.minLifeTime = 0.8; du.maxLifeTime = 1.8; du.addSizeGradient(0, 0.7); du.addSizeGradient(1, 2.8);
    du.gravity = new Vector3(0, -0.6, 0); du.direction1 = new Vector3(-1, 0.5, -1); du.direction2 = new Vector3(1, 1.8, 1);
    du.blendMode = ParticleSystem.BLENDMODE_STANDARD; du.minEmitPower = 0.6; du.maxEmitPower = 2.2; du.emitRate = 0; du.updateSpeed = 1 / 60; du.start();
    this.dust = du;
    const bs = new ParticleSystem('impactSmoke', q === 'low' ? 80 : 180, scene);
    bs.particleTexture = smokeTex; bs.emitter = new Vector3(0, -100, 0);
    bs.color1 = new Color4(0.55, 0.55, 0.56, 0.55); bs.color2 = new Color4(0.42, 0.41, 0.4, 0.45); bs.colorDead = new Color4(0.5, 0.5, 0.5, 0);
    bs.minSize = 1.0; bs.maxSize = 2.2; bs.minLifeTime = 1.4; bs.maxLifeTime = 3.2; bs.addSizeGradient(0, 0.5); bs.addSizeGradient(1, 4.5);
    bs.gravity = new Vector3(0, 0.5, 0); bs.direction1 = new Vector3(-2, 0.5, -2); bs.direction2 = new Vector3(2, 2.5, 2);
    bs.blendMode = ParticleSystem.BLENDMODE_STANDARD; bs.minEmitPower = 0.5; bs.maxEmitPower = 3; bs.emitRate = 0; bs.updateSpeed = 1 / 60;
    bs.minAngularSpeed = -0.8; bs.maxAngularSpeed = 0.8; bs.maxInitialRotation = 6.28; bs.start();
    this.bigSmoke = bs;

    // skid marks: pooled quads in one mesh
    const pos = new Float32Array(SKID_SEG * 4 * 3).fill(0); pos.fill(-1000);
    const col = new Float32Array(SKID_SEG * 4 * 4).fill(0);
    const idx: number[] = []; const uv: number[] = [];
    for (let s = 0; s < SKID_SEG; s++) { const b = s * 4; idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3); uv.push(0, 0, 1, 0, 0, 1, 1, 1); }
    const skid = new Mesh('skids', scene);
    const vd = new VertexData(); vd.positions = pos; vd.indices = idx; vd.colors = col; vd.uvs = uv;
    vd.normals = new Float32Array(SKID_SEG * 4 * 3).map((_, i) => (i % 3 === 1 ? 1 : 0));
    vd.applyToMesh(skid, true);
    const sm = new StandardMaterial('skidMat', scene);
    sm.diffuseColor = new Color3(0.02, 0.02, 0.02); sm.specularColor = new Color3(0, 0, 0); sm.disableLighting = true;
    sm.emissiveColor = new Color3(0.015, 0.015, 0.016);
    sm.zOffset = -3; sm.backFaceCulling = false;
    skid.hasVertexAlpha = true; skid.material = sm; skid.isPickable = false; skid.alwaysSelectAsActiveMesh = true;
    this.skid = skid; this.skidPos = pos; this.skidCol = col;

    // debris shards
    const sh: number[] = [-0.06, 0, -0.04, 0.07, 0, -0.03, 0.0, 0, 0.08, -0.06, 0.012, -0.04, 0.07, 0.012, -0.03, 0.0, 0.012, 0.08];
    const shi = [0, 1, 2, 3, 5, 4, 0, 3, 1, 1, 3, 4, 1, 4, 2, 2, 4, 5, 2, 5, 0, 0, 5, 3];
    this.shardSrc = build('shard', scene, sh, shi);
    this.shardSrc.material = carbon; this.shardSrc.isVisible = false;
    const nShards = q === 'low' ? 24 : 60;
    for (let i = 0; i < nShards; i++) {
      const m = this.shardSrc.createInstance('sh' + i); m.setEnabled(false);
      const s = 0.6 + Math.random() * 1.4; m.scaling.set(s, s, s);
      this.shards.push({ m, v: new Vector3(), w: new Vector3(), life: 0 });
    }
  }

  wheelSmoke(i: number, p: Vector3, amount: number, color?: 'dust') {
    const ps = color === 'dust' ? this.dust : this.smoke[i];
    if (amount <= 0) return;
    (ps.emitter as Vector3).copyFrom(p);
    ps.manualEmitCount = (ps.manualEmitCount < 0 ? 0 : ps.manualEmitCount) + Math.round(amount * (this.q === 'low' ? 2 : 3));
  }

  /** Impact sparks at p; dir is roughly where they fly (world m/s). */
  sparkAt(p: Vector3, n: number, dir?: Vector3) {
    (this.sparks.emitter as Vector3).copyFrom(p);
    const d = dir ?? Vector3.Zero();
    this.sparks.direction1.set(d.x * 0.5 - 2, d.y * 0.5 + 0.3, d.z * 0.5 - 2);
    this.sparks.direction2.set(d.x * 1.0 + 2, d.y * 1.0 + 2.2, d.z * 1.0 + 2);
    this.sparks.manualEmitCount = Math.max(0, this.sparks.manualEmitCount) + n;
  }

  /** Skid-block sparks from under a car at p moving with velocity carVel; k 0..1 is how hard the floor is hitting. */
  floorSparks(p: Vector3, carVel: Vector3, k: number) {
    const fs = this.floorSp;
    (fs.emitter as Vector3).copyFrom(p);
    // world velocity: between 30 % and 75 % of the car's, so from the car they streak backwards; a little up, almost no sideways
    const sx = -carVel.z, sz = carVel.x; const sl = Math.hypot(sx, sz) || 1; const lx = sx / sl * 0.7, lz = sz / sl * 0.7;
    fs.direction1.set(carVel.x * 0.3 - lx, 0.15, carVel.z * 0.3 - lz);
    fs.direction2.set(carVel.x * 0.75 + lx, 0.9, carVel.z * 0.75 + lz);
    const n = Math.round((this.q === 'low' ? 1.5 : 2.5) * (0.5 + k) + Math.random());
    fs.manualEmitCount = Math.max(0, fs.manualEmitCount) + n;
  }

  /** A thin trail of smoke from a smashed engine cover; k 0..1 is how bad the damage is. */
  engineSmoke(p: Vector3, k: number) {
    (this.bigSmoke.emitter as Vector3).copyFrom(p);
    this.bigSmoke.manualEmitCount = Math.max(0, this.bigSmoke.manualEmitCount) + (k > 0.85 ? 2 : 1);
  }

  impact(p: Vector3, strength: number, vel: Vector3) {
    (this.bigSmoke.emitter as Vector3).copyFrom(p);
    this.bigSmoke.manualEmitCount = Math.max(0, this.bigSmoke.manualEmitCount) + Math.round(Math.min(60, 8 + strength * 2));
    this.sparkAt(p, Math.round(Math.min(90, 14 + strength * 3)), vel.scale(0.5));
    const nDeb = Math.min(this.shards.length, Math.round(strength * 0.8));
    let k = 0;
    for (const s of this.shards) {
      if (k >= nDeb) break;
      if (s.life > 0) continue;
      k++;
      s.life = 3 + Math.random() * 2;
      s.m.setEnabled(true);
      s.m.position.copyFrom(p).addInPlace(new Vector3((Math.random() - 0.5) * 0.8, Math.random() * 0.4, (Math.random() - 0.5) * 0.8));
      s.v.copyFrom(vel.scale(0.4 + Math.random() * 0.5)).addInPlace(new Vector3((Math.random() - 0.5) * 9, 2 + Math.random() * 7, (Math.random() - 0.5) * 9));
      s.w.set((Math.random() - 0.5) * 30, (Math.random() - 0.5) * 30, (Math.random() - 0.5) * 30);
    }
  }

  /** Add a skid segment for wheel i from its last point to p; strength 0..1 (0 ends the mark). */
  skidMark(i: number, p: Vector3, right: Vector3, width: number, strength: number) {
    if (strength <= 0.02) { this.skidLast[i] = null; return; }
    const last = this.skidLast[i];
    if (!last) { this.skidLast[i] = p.clone(); return; }
    if (Vector3.DistanceSquared(last, p) < 0.25 * 0.25) return;
    if (Vector3.DistanceSquared(last, p) > 4) { this.skidLast[i] = p.clone(); return; }
    const s = this.skidIdx; this.skidIdx = (this.skidIdx + 1) % SKID_SEG;
    const hw = width * 0.5; const y = 0.025;
    const P = this.skidPos, C = this.skidCol, b = s * 12, c = s * 16;
    const lr = this.prevRight[i] ?? right;
    P.set([last.x - lr.x * hw, y, last.z - lr.z * hw, last.x + lr.x * hw, y, last.z + lr.z * hw, p.x - right.x * hw, y, p.z - right.z * hw, p.x + right.x * hw, y, p.z + right.z * hw], b);
    const a0 = this.prevAlpha[i] ?? 0, a1 = Math.min(0.75, strength * 0.8);
    C.set([0, 0, 0, a0, 0, 0, 0, a0, 0, 0, 0, a1, 0, 0, 0, a1], c);
    this.prevAlpha[i] = a1; this.prevRight[i] = right.clone();
    last.copyFrom(p);
    this.skidDirty = true;
  }
  private prevAlpha: number[] = []; private prevRight: (Vector3 | undefined)[] = [];
  private skidDirty = false;
  clearSkids() {
    this.skidPos.fill(-1000); this.skidCol.fill(0); this.skidDirty = true; this.skidLast = [null, null, null, null];
    for (const s of this.shards) { s.life = 0; s.m.setEnabled(false); }
  }

  update(dt: number) {
    if (this.skidDirty) {
      this.skid.updateVerticesData('position', this.skidPos, false, false);
      this.skid.updateVerticesData('color', this.skidCol, false, false);
      this.skidDirty = false;
    }
    for (const s of this.shards) {
      if (s.life <= 0) continue;
      s.life -= dt;
      s.v.y -= 9.81 * dt;
      s.m.position.addInPlace(s.v.scale(dt));
      s.m.rotation.addInPlace(s.w.scale(dt));
      if (s.m.position.y < 0.01) { s.m.position.y = 0.01; s.v.y = -s.v.y * 0.3; s.v.x *= 0.6; s.v.z *= 0.6; s.w.scaleInPlace(0.5); }
      if (s.life <= 0) s.m.setEnabled(false);
    }
  }

  addHaze(camera: Camera) {
    if (!Effect.ShadersStore['hazeFragmentShader']) {
      Effect.ShadersStore['hazeFragmentShader'] = `
precision highp float; varying vec2 vUV; uniform sampler2D textureSampler; uniform vec2 center; uniform float radius; uniform float strength; uniform float time; uniform float aspect;
void main(void){
  vec2 d = (vUV - center); d.x *= aspect;
  float m = smoothstep(radius, radius*0.2, length(d*vec2(1.0,0.8))) * smoothstep(center.y - radius*0.05, center.y + radius*0.35, vUV.y);
  vec2 off = vec2(sin(vUV.y*95.0 - time*16.0) + 0.5*sin(vUV.x*60.0 + time*11.0), cos(vUV.y*70.0 - time*13.0)) * 0.0007 * strength * m;
  gl_FragColor = texture2D(textureSampler, vUV + off);
}`;
    }
    const pp = new PostProcess('haze', 'haze', ['center', 'radius', 'strength', 'time', 'aspect'], null, 1.0, camera);
    let t = 0;
    pp.onApply = eff => {
      t += this.scene.getEngine().getDeltaTime() / 1000;
      eff.setFloat2('center', this.hazeState.x, this.hazeState.y);
      eff.setFloat('radius', this.hazeState.r); eff.setFloat('strength', this.hazeState.s);
      eff.setFloat('time', t); eff.setFloat('aspect', this.scene.getEngine().getAspectRatio(camera));
    };
    this.haze = pp;
  }
}
