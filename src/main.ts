// Slipangle — game entry: loading, modes (Time Trial / Race vs AI / Grand Prix), HUD, settings and credits.
import { skyHdrUrl } from './skyUrl';
import {
  Engine, Scene, Vector3, Texture, PBRMaterial, Color3, HavokPlugin, Matrix,
  Mesh, InstancedMesh, PhysicsEngine, PhysicsMotionType,
} from '@babylonjs/core';
import HavokPhysics from '@babylonjs/havok';
import havokWasmUrl from '@babylonjs/havok/lib/esm/HavokPhysics.wasm?url';
import { loadSettings, saveSettings, detectQuality, Quality, Settings } from './settings';
import { createEnv, Env } from './env';
import { buildTrackData, buildTrackVisuals, Track, ROAD_HALF, KERB_W, CIRCUITS, circuitName } from './track';
import { roundColour, circuitOutline, outlineSvg, countryCode } from './look';
import { buildCar, triangleCount, CarVisual, addCarLods, instanceCar, Livery } from './carModel';
import { Race, RacingLine, RaceCar, DnfWatch } from './race';
import { DRIVERS, TEAMS } from './teams';
import { Vehicle, Inputs } from './vehicle';
import { Input } from './input';
import { BodyDents } from './dent';
import { setupTouch } from './touch';
import { ChaseCam } from './camera';
import { Cockpit } from './cockpit';
import { PoseLerp } from './interp';
import { Effects } from './effects';
import { Sound } from './audio';
import { AutoDriver } from './driver';
import { CREDITS_HTML } from './credits';
import { LD, loadInfo, saveLoadInfo, takeNextKick, showForReload, paint } from './loadscreen';
import {
  GPState, loadGP, saveGP, newGP, POINTS, RACE_MONEY, FINAL_PRIZE, UPGRADES, upgradeEffect, NO_UPGRADES,
  standings, money, GP_LAPS, TyreId, planRound, finishRound, payFinal, resOf, pickOf,
} from './grandprix';
import { TYRES, tyre, tyreGrip, bestTyre, gripPct, Conditions, Wetness, WET_NAME, TEMP_NAME, WETNESS, wetLook } from './tyres';
import { buyUpgrade, upgradeCost } from './aiStrategy';

/** Conditions outside a Grand Prix: a dry, mild track (the car keeps its plain grip there). */
const PLAIN: Conditions = { temp: 28, band: 'moderate', wet: 'dry' };
type Mode = 'menu' | 'tt' | 'race';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const show = (id: string, on = true) => $(id).classList.toggle('hidden', !on);
const fmt = (t: number) => { if (!isFinite(t)) return '--:--.---'; const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(3).padStart(6, '0')}`; };

const settings: Settings = loadSettings();
const canvas = $<HTMLCanvasElement>('c');
const params = new URLSearchParams(location.search);
// no 3D graphics (hardware acceleration off, a very old browser): say so on the loading screen instead of hanging
if (!(() => { try { const t = document.createElement('canvas'); return !!(t.getContext('webgl2') || t.getContext('webgl')); } catch { return false; } })()) {
  LD.draw(loadInfo(params.get('circuit') || settings.circuit));
  LD.fail('This browser cannot show 3D graphics. Try Chrome or Edge with hardware acceleration turned on.');
  throw new Error('WebGL is not available');
}
const engine = new Engine(canvas, true, { stencil: true, powerPreference: 'high-performance', preserveDrawingBuffer: params.has('shot') }, false);
const det = detectQuality(engine._gl as WebGL2RenderingContext);
const quality: Quality = params.get('q') ? det.q : settings.quality === 'auto' ? det.q : settings.quality;
const dpr = window.devicePixelRatio || 1;
const baseScaling = 1 / (quality === 'low' ? 1 : quality === 'medium' ? Math.min(dpr, 1.25) : Math.min(dpr, 2));
engine.setHardwareScalingLevel(baseScaling);
addEventListener('resize', () => engine.resize());

const scene = new Scene(engine);
scene.skipPointerMovePicking = true;
scene.autoClear = false; scene.autoClearDepthAndStencil = true;
const FIXED = 1 / 120;
let mode: Mode = 'menu';
let paused = false;
let timeScale = 1;
let physAcc = 0;

let ready = false;
let pendingStart: (() => void) | null = null;

// ------------------------------------------------------------------ boot
async function boot() {
  const hkP = HavokPhysics({ locateFile: () => havokWasmUrl });
  const T = buildTrackData(params.get('circuit') || settings.circuit);
  // the loading screen: this circuit's outline and name, kept for next time too
  const ldInfo = loadInfo(T.id, T);
  saveLoadInfo(T.id, ldInfo);
  LD.draw({ ...ldInfo, kick: takeNextKick(T.id) });
  $('tag').textContent = `Open-wheel racing at ${T.name}`;
  $('circBtn').querySelector('.sub')!.textContent = T.name;
  const tl = (u: string, noMip = false) => new Texture(u, scene, noMip, true, Texture.TRILINEAR_SAMPLINGMODE);
  const tex = {
    asphaltA: tl('./tex/asphalt_albedo.jpg'), asphaltN: tl('./tex/asphalt_normal.jpg'), asphaltORM: tl('./tex/asphalt_orm.jpg'),
    grassA: tl('./tex/grass_albedo.jpg'), grassN: tl('./tex/grass_normal.jpg'), gravelA: tl('./tex/gravel_albedo.jpg'), gravelN: tl('./tex/gravel_normal.jpg'),
    concreteA: tl('./tex/concrete_albedo.jpg'), concreteN: tl('./tex/concrete_normal.jpg'), crowd: tl('./tex/crowd.jpg'),
    sandA: tl('./tex/sand_albedo.jpg'),
    trees: [tl('./tex/tree0.png'), tl('./tex/tree1.png'), tl('./tex/tree2.png'), tl('./tex/tree3.png')],
  };
  for (const t of Object.values(tex)) if (t instanceof Texture) t.anisotropicFilteringLevel = quality === 'low' ? 4 : 8;
  const carbonAlb = tl('./tex/carbon_albedo.jpg'), carbonNrm = tl('./tex/carbon_normal.jpg');
  const smokeTex = tl('./tex/smoke.png'), sparkTex = tl('./tex/spark.png');
  smokeTex.hasAlpha = true; sparkTex.hasAlpha = true;
  // Real progress. The first 12 % is the game's own download (index.html counts that). Then every file that has to
  // arrive (textures, physics, sky), building the circuit and the car, and last the graphics programs for each part.
  const files = [...Object.values(tex).flat() as Texture[], carbonAlb, carbonNrm, smokeTex, sparkTex];
  let hkDone = false, envDone = false, built = 0, shaders = 0, shaderPoll = 0;
  const progress = (txt?: string, snap = false) => {
    const got = files.filter(t => t.isReady()).length + (hkDone ? 4 : 0) + (envDone ? 4 : 0);
    LD.set(Math.min(0.98, 0.12 + 0.45 * got / (files.length + 8) + 0.18 * built + 0.23 * shaders), txt, snap);
  };
  const progTimer = setInterval(() => {
    if (shaderPoll && ++shaderPoll % 3 === 0) {
      const parts = scene.meshes.filter(m => m.isEnabled() && m.subMeshes?.length);
      if (parts.length) shaders = Math.max(shaders, parts.filter(m => m.isReady(true)).length / parts.length);
    }
    progress();
  }, 150);
  progress('Loading textures and physics');
  const envP = skyHdrUrl().then(u => createEnv(scene, quality, u)).then(e => { envDone = true; return e; });
  const hk = await hkP; hkDone = true;
  progress('Building the circuit', true);
  await paint();
  scene.enablePhysics(new Vector3(0, -9.81, 0), new HavokPlugin(true, hk));
  const pe = scene.getPhysicsEngine() as PhysicsEngine;
  pe.setTimeStep(FIXED);
  buildTrackVisuals(scene, T, tex, quality);
  built = 0.6;
  progress('Loading the sky');
  const env = await envP;
  progress('Preparing your car', true);
  await paint();
  const car = buildCar(scene, { carbonAlb, carbonNrm });
  for (const m of car.allMeshes) { env.addCaster(m); m.receiveShadows = true; }
  car.root.metadata = { carIdx: 0 };
  for (const m of T.shadowCasters) env.addCaster(m);
  const game = new Game(scene, env, T, car, { smokeTex, sparkTex, concreteN: tex.concreteN });
  (window as any).__tris = triangleCount(car.allMeshes);
  built = 1;
  progress('Getting the graphics ready', true);
  shaderPoll = 1;
  // wait for the shaders, but never longer than 12 s: a part that is not ready by then still draws once it is, and
  // the menu must not stay locked behind the loading bar
  await Promise.race([scene.whenReadyAsync(), new Promise<void>(res => setTimeout(() => {
    const late = scene.meshes.filter(m => m.subMeshes?.length && !m.isReady(true)).map(m => m.name);
    console.warn('Opening before everything was ready. Not ready yet:', late.join(', ') || '(no meshes)');
    res();
  }, 12000))]);
  clearInterval(progTimer);
  ready = true;
  game.enterMenu();
  let gpGo = false; try { gpGo = sessionStorage.getItem('slipangle.gpgo') === '1'; sessionStorage.setItem('slipangle.gpgo', '0'); } catch { /* storage blocked */ }
  if (gpGo && game.gp?.pick && game.gp.calendar[game.gp.round]?.circuit === T.id) game.startRace(true);
  else if (gpGo) game.openGP();
  if (pendingStart) { const p = pendingStart; pendingStart = null; p(); }
  // the screen fills up, the five lights come on and go out, and it fades to the menu (or the grid)
  LD.done();
  (window as any).__ready = true;
  (window as any).__game = game;
}

// ------------------------------------------------------------------ game
class Game {
  vehicle: Vehicle;
  input = new Input();
  cam: ChaseCam;
  cockpit: Cockpit;
  /** Draws every car between its last two physics steps, so motion is smooth at any frame rate. */
  lerp = new PoseLerp();
  // dynamic resolution: render fewer pixels while the frame rate is low (weak laptops in a full race)
  private resLevel = baseScaling; private resT = 0; private resFrames = 0; private resGoodT = 0;
  private resHold = 0; private resDropFps = 0; private resDropK = 1;
  fx: Effects;
  sound = new Sound();
  auto: AutoDriver;
  autoOn = false;
  inputs: Inputs = { throttle: 0, brake: 0, steer: 0 };
  hint = 0;
  // time trial
  lapRunning = false; lapTime = 0; lapDist = 0; lastD = 0; lapValid = true; lapCount = 0;
  best = Infinity; bestSplits: number[] = []; curSplits: number[] = []; lastLap = Infinity;
  camMode: 'cockpit' | 'chase' | 'tcam' | 'far' = settings.camera;
  fpsHist: number[] = []; fpsTick = 0; showFps = params.has('fps');
  private msgTimer = 0;
  // race
  race: Race | null = null; raceLine: RacingLine | null = null; raceLaps = 3;
  aiCars: { vis: CarVisual; v: Vehicle }[] = [];
  raceEndT = -1; towerT = 0; resultT = 0; lightsT = 0;
  private lastShake = 0;
  // Grand Prix
  gp: GPState | null = loadGP();
  gpRace = false; gpDone = false;
  repairArmed = false; repairUsed = false; pendingRepair = false;
  /** Out of the race or run (DNF): the car is wrecked, lost two wheels, is upside down or is stuck. */
  dnf = false; private dnfWatch = new DnfWatch();
  wetness: Wetness = 'dry';
  gpTyre: TyreId | null = null; gpRepair = false;

  constructor(public scene: Scene, public env: Env, public T: Track, public car: CarVisual, public tex: { smokeTex: Texture; sparkTex: Texture; concreteN: Texture }) {
    this.vehicle = new Vehicle(scene, car, T, { steering: true, abs: true, tc: true });
    this.vehicle.dents = new BodyDents([car.body, car.nose, car.podL, car.podR, car.cover]);
    this.vehicle.arcade = true;
    this.vehicle.brakeBias = 0.58; // fixed: the brake bias key was removed
    this.cam = new ChaseCam(scene);
    this.cam.shakeScale = settings.cameraShake ? 1 : 0;
    this.cam.headScale = settings.headMovement ? 1 : 0;
    this.cockpit = new Cockpit(scene, car, quality === 'low');
    this.lerp.add(car.root, () => this.vehicle.body);
    scene.activeCamera = this.cam.cam;
    env.setCameras([this.cam.cam]);
    this.fx = new Effects(scene, quality, tex.smokeTex, tex.sparkTex, car.mats.carbon);
    // no heat haze: it blurred the cars ahead
    this.auto = new AutoDriver(T);
    try { this.sound.muted = localStorage.getItem('slipangle.mute') === '1'; } catch { /* storage blocked */ }
    this.loadBest();
    this.buildMinimap();
    this.hookVehicle();
    this.hookPhysics();
    this.hookUI();
    scene.onBeforeAnimationsObservable.add(() => this.frameInput());
    scene.onBeforeRenderObservable.add(() => this.frameVisual());
  }

  // ---------------- physics hooks
  hookPhysics() {
    const sc = this.scene as any;
    sc._advancePhysicsEngineStep = (stepMs: number) => {
      const pe = sc._physicsEngine; if (!pe || paused) return;
      physAcc += Math.min(stepMs / 1000, 0.1) * timeScale;
      let n = 0;
      this.lerp.beginSteps();
      while (physAcc >= FIXED && n < 14) {
        this.lerp.beforeStep();
        sc.onBeforePhysicsObservable.notifyObservers(sc);
        pe._step(FIXED);
        sc.onAfterPhysicsObservable.notifyObservers(sc);
        physAcc -= FIXED; n++;
      }
      if (n >= 14) physAcc = 0;
      this.lerp.endSteps(n >= 14 ? 1 : physAcc / FIXED, n > 0);
    };
    this.scene.onBeforePhysicsObservable.add(() => {
      const v = this.vehicle;
      if (this.pendingRepair) { this.pendingRepair = false; this.repairUsed = true; v.repairInPlace(); }
      const inp = this.inputs;
      // parts break off less easily when racing than in the bare physics tests
      v.toughness = mode === 'tt' || mode === 'race' ? 1.8 : 1;
      inp.noReverse = mode !== 'tt' && mode !== 'race';
      if (mode === 'menu') { inp.throttle = 0; inp.brake = 1; inp.steer = 0; }
      else if (this.autoOn) {
        const p = this.car.root.position; const f = Vector3.TransformNormal(Vector3.Forward(), this.car.root.computeWorldMatrix(true));
        this.hint = this.auto.drive(p, f, v.fwdSpeed, this.hint, inp);
      } else if (this.dnf) { inp.throttle = 0; inp.brake = 1; inp.steer = 0; }
      else { inp.throttle = this.input.state.throttle; inp.brake = this.input.state.brake; inp.steer = this.input.state.steer; }
      if (mode === 'race' && this.race) this.race.preStep(FIXED, inp);
      else v.preStep(FIXED, inp);
    });
    this.scene.onAfterPhysicsObservable.add(() => {
      if (mode === 'race' && this.race) { this.race.postStep(FIXED); this.raceStep(); }
      else this.vehicle.postStep(FIXED);
      if (mode === 'tt') this.lapStep(FIXED);
      this.checkDnf(FIXED);
    });
  }

  hookVehicle() {
    const v = this.vehicle;
    v.onImpact = e => {
      const vel = v.body.getLinearVelocity();
      const strength = e.dv;
      if (strength > 2.5) { this.fx.impact(e.point, strength, vel); this.sound.crash(strength); }
      else this.fx.sparkAt(e.point, 10, vel.scale(0.4));
      const now = performance.now();
      if (now - this.lastShake > 60) { this.cam.shake(Math.min(1.2, strength / 12)); this.lastShake = now; }
    };
    v.onScrape = (p, k) => { this.fx.floorSparks(p, v.body.getLinearVelocity(), k); this.sound.scrape(k); };
    v.onBodyDamage = level => {
      if (mode !== 'tt' && mode !== 'race') return;
      if (level >= 0.6 && mode === 'race' && this.gpRace && this.repairArmed && !this.repairUsed) { this.pendingRepair = true; this.flash('Heavy body damage. Your repair fixed the car.', 4); return; }
      if (level >= 0.9) return; // the DNF message says it
      if (level >= 0.6) this.flash('Heavy body damage: the car is losing power and grip. One more big hit and you are out.', 4);
      else this.flash('Body damaged: a little less power and grip.', 3);
    };
    v.onDetach = (key, node) => {
      this.fx.sparkAt(node.getAbsolutePosition(), 25, v.body.getLinearVelocity().scale(0.4));
      if (mode === 'tt' || mode === 'race') {
        const names: Record<string, string> = { frontWing: 'Front wing', nose: 'Nose', rearWing: 'Rear wing', podL: 'A sidepod', podR: 'A sidepod', floor: 'The floor', hoop: 'The engine cover', wFR: 'A wheel', wFL: 'A wheel', wRR: 'A wheel', wRL: 'A wheel' };
        if (mode === 'race' && this.gpRace && this.repairArmed && !this.repairUsed) { this.pendingRepair = true; this.flash(`${names[key] ?? 'A part'} broke off. Your repair fixed the car.`, 4); }
        else {
          const extra = key.startsWith('w') ? ' Lose another wheel and you are out.' : '';
          const gp = mode === 'race' && this.gpRace ? ` ${this.repairUsed ? 'Your repair is used up' : 'You brought no repair'} for this race.` : '';
          this.flash(`${names[key] ?? 'A part'} ${key === 'floor' ? 'broke off, so the car has much less grip' : 'broke off'}.${gp}${extra}`, 4);
        }
      }
    };
  }

  // ---------------- per-frame
  frameInput() {
    const dt = Math.min(0.1, engine.getDeltaTime() / 1000);
    this.input.update(dt, this.vehicle.speed * 3.6);
  }

  frameVisual() {
    const dt = Math.min(0.1, engine.getDeltaTime() / 1000);
    const v = this.vehicle;
    v.syncVisuals();
    // broken-off parts lie on the track for a few seconds, then are cleared away
    if ((mode === 'tt' || mode === 'race') && !paused) v.tidyLooseParts(6);
    if (mode === 'race') this.syncAi();
    // effects from tyres
    if (!paused) this.tyreEffects();
    this.fx.update(dt);
    // camera
    const target = this.car.root;
    const driving = mode === 'tt' || mode === 'race';
    this.scene.activeCamera = this.cam.cam;
    this.cam.lookBack = driving && !paused && this.input.lookBack;
    const up = Vector3.TransformNormal(Vector3.Up(), target.getWorldMatrix());
    const yawRate = Vector3.Dot(v.body.getAngularVelocity(), up);
    this.cam.update(target, v.speed, dt, false, { gLat: v.gLat, gLong: v.gLong, yawRate });
    // first person: the driver's steering wheel, hands and arms are drawn in front of the eyes
    this.cockpit.steerIn = driving && !paused ? this.inputs.steer : 0;
    this.cockpit.update(v, this.cam.inCockpit, dt);
    // heat haze behind the car (High)
    if (this.fx.haze) {
      const ex = Vector3.TransformCoordinates(new Vector3(0, 1.05, -2.55), target.getWorldMatrix());
      const cam = this.cam.cam;
      const p = Vector3.Project(ex, Matrix.Identity(), this.scene.getTransformMatrix(), cam.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight()));
      const dist = Vector3.Distance(cam.position, ex);
      this.fx.hazeState.x = p.x / engine.getRenderWidth(); this.fx.hazeState.y = 1 - p.y / engine.getRenderHeight();
      this.fx.hazeState.r = Math.min(0.2, 0.55 / Math.max(1, dist));
      this.fx.hazeState.s = (mode === 'tt' || mode === 'race') && p.z < 1 ? 0.4 + this.inputs.throttle * 0.8 * Math.min(1, v.rpm / 10000) : 0;
    }
    // sound
    const squeal = v.wheels.reduce((m, w) => Math.max(m, w.contact && (w.surface === 'road' || w.surface === 'kerb') ? Math.max(0, Math.hypot(w.slipK / 0.1, Math.tan(w.slipA) / 0.095) - 1.1) : 0), 0);
    this.sound.update(v.rpm, this.inputs.throttle, Math.min(1, squeal * 0.6) * Math.min(1, v.speed / 15), (mode === 'tt' || mode === 'race') && !paused);
    // HUD
    if (mode === 'tt' || mode === 'race') this.updateHud(dt);
    if (mode === 'race') this.raceHud(dt);
    // fps tracking
    const f = engine.getFps(); if (isFinite(f)) { this.fpsHist.push(f); if (this.fpsHist.length > 600) this.fpsHist.shift(); }
    if (driving && !paused) this.dynamicResolution(dt);
    if (this.showFps && (this.fpsTick = (this.fpsTick + 1) % 15) === 0) $('fps').textContent = `${f.toFixed(0)} fps, ${quality}, ${Math.round(100 / this.resLevel)}% resolution`;
    if (this.msgTimer > 0) { this.msgTimer -= dt; if (this.msgTimer <= 0) $('msg').textContent = ''; }
  }

  /** Every 2 s: if the game ran under 50 fps, draw fewer pixels (down to about 63% each way); after a steady
   *  58+ fps for 6 s, go back up toward the chosen quality. Fewer pixels is the cheapest way to keep a weak GPU
   *  smooth, and a smooth frame rate matters more for driving than a sharp picture. */
  dynamicResolution(dt: number) {
    if (params.has('fixedres')) return;
    this.resT += dt; this.resFrames++;
    if (this.resT < 2) return;
    const fps = this.resFrames / this.resT; this.resT = 0; this.resFrames = 0;
    if (this.resHold > 0) { this.resHold -= 2; return; }
    // if the last drop in resolution did not help (the browser is capped at 30 fps, or the CPU is the limit), undo it
    if (this.resDropFps > 0) {
      const helped = fps > this.resDropFps * 1.04;
      if (!helped) { this.setRes(this.resLevel / this.resDropK); this.resHold = 30; }
      this.resDropFps = 0;
      if (!helped) return;
    }
    const maxLevel = Math.max(baseScaling, 1.6);   // at most ~63% of the pixels each way: lower looks blurry
    if (fps < 50 && this.resLevel < maxLevel - 1e-3) {
      const k = Math.min(maxLevel / this.resLevel, fps < 35 ? 1.25 : 1.12);
      this.resDropFps = fps; this.resDropK = k; this.resGoodT = 0; this.setRes(this.resLevel * k);
    } else if (fps >= 58 && this.resLevel > baseScaling + 1e-3) {
      this.resGoodT += 2;
      if (this.resGoodT >= 6) { this.resGoodT = 0; this.setRes(Math.max(baseScaling, this.resLevel / 1.1)); }
    } else this.resGoodT = 0;
  }
  private setRes(level: number) { this.resLevel = level; engine.setHardwareScalingLevel(level); }

  tyreEffects() {
    const v = this.vehicle; const M = this.car.root.getWorldMatrix();
    const right = Vector3.TransformNormal(Vector3.Right(), M).normalize();
    let kerb = false;
    // a badly smashed body smokes from the engine cover
    if (v.bodyDamage > 0.55 && Math.random() < (v.bodyDamage - 0.45) * 0.6) this.fx.engineSmoke(Vector3.TransformCoordinates(new Vector3(0, 0.85, -1.7), M), v.bodyDamage);
    v.wheels.forEach((w, i) => {
      if (!w.attached || !w.contact) { this.fx.skidMark(i, w.contactPoint, right, w.W, 0); return; }
      const s = Math.hypot(w.slipK / 0.1, Math.tan(w.slipA) / 0.095);
      const sp = v.speed;
      if (w.surface === 'road' || w.surface === 'kerb') {
        if (w.surface === 'kerb') kerb = true;
        const smoke = s > 1.35 && (sp > 3 || Math.abs(w.omega * w.R) > 5) ? Math.min(3, (s - 1.35) * 1.5) : 0;
        if (smoke > 0) this.fx.wheelSmoke(i, w.contactPoint.add(new Vector3(0, 0.15, 0)), smoke);
        this.fx.skidMark(i, w.contactPoint, right, w.W, s > 1.05 && sp > 2 ? Math.min(1, (s - 1.05) * 1.2) : 0);
      } else {
        this.fx.skidMark(i, w.contactPoint, right, w.W, 0);
        if (sp > 6) this.fx.wheelSmoke(i, w.contactPoint.add(new Vector3(0, 0.1, 0)), Math.min(2.5, sp / (w.surface === 'gravel' ? 12 : 30)), 'dust');
      }
    });
    if (kerb && v.speed > 12) this.cam.shake(0.12 + Math.min(0.15, v.speed / 600));
  }

  // ---------------- HUD
  updateHud(_dt: number) {
    const v = this.vehicle;
    $('speed').textContent = String(Math.round(Math.max(0, v.fwdSpeed) * 3.6));
    $('gear').textContent = v.reverse ? 'R' : v.speed < 0.5 && this.inputs.throttle < 0.05 ? 'N' : String(v.gear);
    this.setShiftLights(v.rpm);
    $('gval').textContent = (mode === 'tt' || mode === 'race' ? Math.hypot(v.gLat, v.gLong) : v.gNow).toFixed(1);
    if (mode === 'tt') {
      $('lapTime').textContent = this.lapRunning ? fmt(this.lapTime) : fmt(0);
      $('lapLbl').textContent = 'Lap'; $('bestLbl').textContent = 'Best';
      $('bestTime').textContent = fmt(this.best);
      const dEl = $('delta');
      const k = Math.floor(this.lapDist / 10);
      if (this.lapRunning && this.bestSplits.length > k + 1 && k > 0) {
        const bt = this.bestSplits[k] + (this.bestSplits[k + 1] - this.bestSplits[k]) * ((this.lapDist - k * 10) / 10);
        const d = this.lapTime - bt;
        this.cockpit.timing.delta = d;
        dEl.textContent = `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(3)}`;
        dEl.className = 'val num'; $('deltaBox').classList.toggle('ahead', d < 0); $('deltaBox').classList.toggle('behind', d >= 0);
      } else { dEl.textContent = '±0.000'; dEl.className = 'val num'; $('deltaBox').classList.remove('ahead', 'behind'); this.cockpit.timing.delta = null; }
      const tm = this.cockpit.timing;
      tm.lapTime = this.lapRunning ? this.lapTime : null; tm.deltaLabel = 'DELTA TO BEST';
      tm.lastLap = isFinite(this.lastLap) ? this.lastLap : null; tm.bestLap = isFinite(this.best) ? this.best : null;
      tm.pos = null; tm.lap = this.lapRunning ? this.lapCount + 1 : null; tm.laps = null;
    } // in a race the timing is filled in by raceHud
    const p = this.car.root.position;
    const dot = $('mmDot'); dot.setAttribute('cx', ((p.x - this.mm.x0) * this.mm.s + this.mm.ox).toFixed(1)); dot.setAttribute('cy', ((-p.z - this.mm.z0) * this.mm.s + this.mm.oy).toFixed(1));
  }
  /** 15 shift lights, lit in order from 7000 rpm; all of them flash at the shift point. */
  shiftLit = -1;
  setShiftLights(rpm: number) {
    const lit = rpm > 12000 ? 16 : Math.max(0, Math.min(15, Math.floor((rpm - 7000) / 5000 * 15)));
    if (lit === this.shiftLit) return;
    this.shiftLit = lit;
    const el = $('shift'); el.classList.toggle('limit', lit === 16);
    const ls = el.children; for (let i = 0; i < 15; i++) ls[i].classList.toggle('on', i < lit);
  }
  mm = { x0: 0, z0: 0, s: 1, ox: 0, oy: 0 };
  buildMinimap() {
    const T = this.T; let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (let i = 0; i < T.n; i++) { x0 = Math.min(x0, T.px[i]); x1 = Math.max(x1, T.px[i]); z0 = Math.min(z0, -T.pz[i]); z1 = Math.max(z1, -T.pz[i]); }
    const s = 90 / Math.max(x1 - x0, z1 - z0);
    this.mm = { x0, z0, s, ox: 5 + (90 - (x1 - x0) * s) / 2, oy: 5 + (90 - (z1 - z0) * s) / 2 };
    let d = '';
    for (let i = 0; i < T.n; i += 4) d += `${i ? 'L' : 'M'}${((T.px[i] - x0) * s + this.mm.ox).toFixed(1)} ${((-T.pz[i] - z0) * s + this.mm.oy).toFixed(1)} `;
    $('mmPath').setAttribute('d', d + 'Z'); $('mmPathBg').setAttribute('d', d + 'Z');
  }
  flash(text: string, t = 2.5) { $('msg').textContent = text; this.msgTimer = t; }

  // ---------------- modes
  /** Circuit picker. Picking another circuit saves it and reloads the page, like a graphics change. */
  openCircuits() {
    const list = $('circList'); list.innerHTML = '';
    for (const c of CIRCUITS) {
      const b = document.createElement('button');
      b.className = 'btn' + (c.id === this.T.id ? ' primary' : '');
      b.innerHTML = `${outlineSvg(c.id, 'mini')}<span class="txt">${c.name} <span class="sub">${(c.length / 1000).toFixed(2)} km${c.id === 'marrowdale' ? ', made up' : ', real layout'}</span></span>`;
      b.onclick = () => {
        if (c.id === this.T.id) { show('circuits', false); return; }
        settings.circuit = c.id; saveSettings(settings);
        $('circNote').textContent = `Loading ${c.name}…`;
        showForReload(c.id, 'Loading the circuit');
        const u = new URL(location.href); u.searchParams.delete('circuit');
        setTimeout(() => location.replace(u.toString()), 300);
      };
      list.appendChild(b);
    }
    $('circNote').textContent = '';
    show('circuits');
    (list.querySelector('.primary') as HTMLButtonElement | null)?.focus();
  }

  hideAll() { for (const id of ['menu', 'circuits', 'hud', 'lapResult', 'settings', 'credits', 'pause', 'raceResult', 'tower', 'lights', 'posBox', 'gp', 'gpShop', 'gpEnd']) show(id, false); $('mmCars').innerHTML = ''; }

  enterMenu() {
    mode = 'menu'; paused = false; timeScale = 1; this.autoOn = false;
    this.parkAi();
    this.hideAll(); show('menu');
    this.env.setDof(false);
    this.camMode = 'chase';
    const s = this.T.sample(this.T.length - 10);
    this.vehicle.reset(new Vector3(s.x, 0.03, s.z), Math.atan2(s.tx, s.tz));
    this.fx.clearSkids();
    this.cam.orbit = true; this.cam.orbitAngle = Math.atan2(s.tx, s.tz) + 0.55;
    this.cam.snap(this.car.root);
    $('bestLine').innerHTML = isFinite(this.best) ? `<span class="lbl">Best lap</span> <span class="num">${fmt(this.best)}</span>` : '';
    this.setWetness('dry');
    const g = this.gp;
    $('gpSub').textContent = g && g.round < g.calendar.length ? `Round ${g.round + 1} of ${g.calendar.length}: ${circuitName(g.calendar[g.round].circuit)}` : '20 real circuits, 2 laps each';
    ($('gpBtn') as HTMLButtonElement).focus();
  }

  startTimeTrial() {
    this.sound.start();
    mode = 'tt'; paused = false; timeScale = 1; this.autoOn = false;
    this.parkAi();
    this.hideAll(); show('hud'); $('keysHint').style.opacity = '1'; setTimeout(() => { $('keysHint').style.opacity = '0'; }, 6000);
    show('deltaBox');
    this.fitCar(null, PLAIN, null); this.gpRace = false;
    const s = this.T.sample(this.T.length - 10);
    this.vehicle.reset(new Vector3(s.x, 0.03, s.z), Math.atan2(s.tx, s.tz));
    this.hint = s.i; this.lastD = this.T.length - 10;
    this.lapRunning = false; this.lapTime = 0; this.lapDist = 0; this.lapValid = true; this.curSplits = []; this.lastLap = Infinity;
    this.fx.clearSkids();
    this.cam.orbit = false; this.camMode = settings.camera; this.cam.mode = this.camMode as any; this.dnf = false; this.dnfWatch.reset();
    this.cam.snap(this.car.root);
    this.input.reset();
    canvas.focus();
    this.flash('Go', 1.5);
  }

  lapStep(dt: number) {
    const p = this.car.root.position;
    const q = this.T.query(p.x, p.z, this.hint); this.hint = q.i;
    let dd = q.d - this.lastD; const L = this.T.length;
    if (dd < -L / 2) dd += L; if (dd > L / 2) dd -= L;
    const crossed = this.lastD > L - 60 && q.d < 60 && dd > 0;
    this.lastD = q.d;
    if (crossed) {
      if (this.lapRunning && this.lapDist > L * 0.8) this.finishLap();
      this.lapRunning = true; this.lapTime = 0; this.lapDist = 0; this.lapValid = true; this.curSplits = [0];
      return;
    }
    if (!this.lapRunning) return;
    this.lapTime += dt;
    if (dd > -5) this.lapDist = Math.max(0, this.lapDist + dd);
    const k = Math.floor(this.lapDist / 10);
    while (this.curSplits.length <= k) this.curSplits.push(this.lapTime);
    if (this.lapValid && Math.abs(q.lat) > ROAD_HALF + KERB_W + 1.1) { this.lapValid = false; this.flash('Track limits. This lap won’t count.', 3); }
  }

  finishLap() {
    const t = this.lapTime; const valid = this.lapValid && this.vehicle.detached.size === 0;
    this.lapCount++; this.lastLap = t;
    let note = '';
    if (!valid) note = this.vehicle.detached.size ? 'Car damaged, so it’s not saved' : 'Off the track, so it’s not saved';
    else if (t < this.best) {
      note = isFinite(this.best) ? `New best, ${(t - this.best).toFixed(3)}` : 'First best lap saved';
      this.best = t; this.bestSplits = this.curSplits.slice(); this.saveBest();
    } else note = `+${(t - this.best).toFixed(3)} to best`;
    $('lapResTitle').textContent = valid ? 'Lap complete' : 'Lap complete, not counted';
    $('lapResTime').textContent = fmt(t); $('lapResNote').textContent = note;
    show('lapResult'); setTimeout(() => { if (mode === 'tt') show('lapResult', false); }, 4500);
  }

  /** Best laps are kept per circuit; the made-up circuit keeps the old key so earlier best laps stay. */
  bestKey() { return this.T.id === 'marrowdale' ? 'slipangle.best.v1' : `slipangle.best.v1.${this.T.id}`; }
  loadBest() {
    try {
      const b = JSON.parse(localStorage.getItem(this.bestKey()) || 'null');
      if (b && typeof b.t === 'number') { this.best = b.t; this.bestSplits = b.s || []; }
    } catch { /* ignore */ }
  }
  saveBest() { try { localStorage.setItem(this.bestKey(), JSON.stringify({ t: this.best, s: this.bestSplits })); } catch { /* ignore */ } }

  // ---------------- UI
  hookUI() {
    // before the game has loaded the loading screen covers the menu; a choice made anyway (a key) starts once it has
    const startTT = () => { if (!ready) { pendingStart = () => this.startTimeTrial(); return; } this.startTimeTrial(); };
    const startRace = () => { if (!ready) { pendingStart = () => this.startRace(false); return; } this.startRace(false); };
    $('raceBtn').onclick = startRace;
    $('raceAgain').onclick = () => this.startRace(false);
    $('raceMenu').onclick = () => { if (this.gpRace) this.openGP(); else this.enterMenu(); };
    $('gpBtn').onclick = () => { if (!ready) { pendingStart = () => this.openGP(); return; } this.openGP(); };
    $('gpNext').onclick = () => this.gpFinish();
    $('gpGo').onclick = () => this.gpStart();
    $('gpShopBtn').onclick = () => this.openShop();
    $('gpBack').onclick = () => this.enterMenu();
    $('shopClose').onclick = () => this.openGP();
    $('gpNew').onclick = () => { if (confirm('Start a new Grand Prix? Your points, money, tyres and upgrades go back to the start.')) { this.gp = newGP(); saveGP(this.gp); this.gpTyreRound = -1; this.openGP(); } };
    $('gpEndNew').onclick = () => { this.gp = newGP(); saveGP(this.gp); this.gpTyreRound = -1; this.openGP(); };
    $('gpEndMenu').onclick = () => this.enterMenu();
    $('ttBtn').onclick = startTT;
    $('setBtn').onclick = () => this.openSettings();
    $('credBtn').onclick = () => { $('creditsBody').innerHTML = CREDITS_HTML; show('credits'); };
    $('credClose').onclick = () => show('credits', false);
    $('circBtn').onclick = () => this.openCircuits();
    $('circClose').onclick = () => { show('circuits', false); ($('circBtn') as HTMLButtonElement).focus(); };
    $('setClose').onclick = () => { show('settings', false); if (mode !== 'menu') this.resume(); };
    $('resumeBtn').onclick = () => this.resume();
    $('restartBtn').onclick = () => this.restart();
    $('pauseSet').onclick = () => this.openSettings();
    $('quitBtn').onclick = () => { if (mode === 'race' && this.gpRace) { this.gpRace = false; this.openGP(); } else this.enterMenu(); };
    this.input.onPress = code => {
      if (code === 'Escape') { if (mode === 'tt' || mode === 'race') this.togglePause(); }
      else if (code === 'KeyC') this.cycleCam();
      else if (code === 'KeyM') { // mute or unmute, kept for next time like the Sound switch in Settings
        this.sound.muted = !this.sound.muted;
        try { localStorage.setItem('slipangle.mute', this.sound.muted ? '1' : '0'); } catch { /* storage blocked */ }
        const snd = document.getElementById('optSound') as HTMLInputElement | null; if (snd) snd.checked = !this.sound.muted;
        this.flash(this.sound.muted ? 'Sound off. Press M to turn it back on.' : 'Sound on', 2);
      }
    };
    setupTouch(this.input);
    // turning a phone upright while driving pauses the game
    matchMedia('(orientation: portrait)').addEventListener('change', e => {
      if (e.matches && document.body.classList.contains('touch') && !paused && (mode === 'tt' || mode === 'race')) this.togglePause();
    });
  }
  cycleCam() {
    const order: ('cockpit' | 'chase' | 'far' | 'tcam')[] = ['cockpit', 'tcam', 'chase', 'far'];
    const i = order.indexOf(this.camMode as any);
    this.camMode = order[(i + 1) % order.length];
    const names = { cockpit: 'Cockpit view (driver’s eyes)', chase: 'Chase view', far: 'Far chase view', tcam: 'T-cam (on top of the car)' };
    this.flash(names[this.camMode], 1.2);
    this.cam.mode = this.camMode; this.cam.snap(this.car.root);
    settings.camera = this.camMode; saveSettings(settings); // remember the player's pick
  }
  /** DNF: out of the race (or the time-trial run) when the car is wrecked, lost two wheels, has been upside down or
   *  on its side for 3 s, or cannot move for 12 s while you press gas or brake. There is no reset. */
  checkDnf(dt: number) {
    if (this.dnf || paused || this.pendingRepair) return;
    const r = this.race;
    if (mode === 'race') { if (!r || r.phase === 'grid' || r.phase === 'lights' || r.player!.finished) return; }
    else if (mode !== 'tt') return;
    // the same rules as the AI cars (race.ts)
    const why = this.dnfWatch.check(this.vehicle, dt, this.inputs.throttle > 0.3 || this.inputs.brake > 0.3);
    if (why) this.retire(why);
  }
  retire(why: string) {
    this.dnf = true;
    if (mode === 'race' && this.race) {
      const me = this.race.player!; me.out = true; me.outT = this.race.time;
      this.flash(`DNF: ${why}. You are out of this race.`, 5);
    } else {
      this.flash(`DNF: ${why}. Starting a new run.`, 3);
      setTimeout(() => { if (mode === 'tt' && this.dnf) this.startTimeTrial(); }, 3000);
    }
  }
  restart() {
    if (mode === 'tt') this.startTimeTrial();
    else if (mode === 'race') this.startRace();
  }
  togglePause() { if (paused) this.resume(); else { paused = true; show('pause'); } }
  resume() { paused = false; show('pause', false); show('settings', false); canvas.focus(); }
  openSettings() {
    if (mode === 'tt' || mode === 'race') paused = true;
    show('pause', false); show('settings');
    const seg = $('qSeg');
    for (const b of Array.from(seg.querySelectorAll('button'))) {
      const btn = b as HTMLButtonElement;
      btn.classList.toggle('on', btn.dataset.q === settings.quality);
      btn.onclick = () => {
        settings.quality = btn.dataset.q as Settings['quality']; saveSettings(settings);
        for (const c of Array.from(seg.children)) c.classList.toggle('on', c === btn);
        $('qNote').textContent = 'Graphics change applies after a reload. Reloading…';
        setTimeout(() => { showForReload(this.T.id, 'Changing the graphics'); setTimeout(() => location.reload(), 300); }, 300);
      };
    }
    $('qNote').textContent = `Now on ${quality}. Graphics chip: ${det.gpu.slice(0, 60)}`;
    // the view: on phones this is the only place to change it
    const cseg = $('camSeg');
    for (const b of Array.from(cseg.querySelectorAll('button'))) {
      const btn = b as HTMLButtonElement;
      btn.classList.toggle('on', btn.dataset.c === settings.camera);
      btn.onclick = () => {
        const c = btn.dataset.c as Settings['camera']; settings.camera = c; saveSettings(settings);
        for (const x of Array.from(cseg.children)) x.classList.toggle('on', x === btn);
        if (mode === 'tt' || mode === 'race') { this.camMode = c; this.cam.mode = c; this.cam.snap(this.car.root); }
      };
    }
    const shk = $<HTMLInputElement>('optShake'); shk.checked = settings.cameraShake;
    shk.onchange = () => { settings.cameraShake = shk.checked; saveSettings(settings); this.cam.shakeScale = shk.checked ? 1 : 0; };
    const hd = $<HTMLInputElement>('optHead'); hd.checked = settings.headMovement;
    hd.onchange = () => { settings.headMovement = hd.checked; saveSettings(settings); this.cam.headScale = hd.checked ? 1 : 0; };
    const snd = $<HTMLInputElement>('optSound'); snd.checked = !this.sound.muted;
    snd.onchange = () => { this.sound.muted = !snd.checked; try { localStorage.setItem('slipangle.mute', this.sound.muted ? '1' : '0'); } catch { /* storage blocked */ } };
  }

  // ---------------- race: you against 19 AI drivers
  /** Build the 19 AI cars the first time a race starts: one full car per team, the team-mate is an instance of it. */
  buildAiCars(onTeam?: () => void) {
    if (this.aiCars.length) return;
    const tex = { carbonAlb: this.car.mats.carbon.albedoTexture as Texture, carbonNrm: this.car.mats.carbon.bumpTexture as Texture };
    const team = new Map<number, CarVisual>();
    DRIVERS.forEach((d, i) => {
      if (i === 0) return; // the player
      let vis = team.get(d.team);
      if (!vis) {
        const t = TEAMS[d.team];
        const lv: Livery = { primary: t.primary, secondary: t.secondary, accent: '#f4f6f8', name: t.name.toUpperCase(), sponsor: '', number: '', helmet: t.secondary, size: 512 };
        vis = buildCar(this.scene, tex, lv);
        addCarLods(this.scene, vis);
        for (const m of vis.allMeshes) m.receiveShadows = quality !== 'low';
        team.set(d.team, vis);
        onTeam?.();
      } else vis = instanceCar(vis, 'ai' + i);
      if (quality !== 'low') for (const m of vis.allMeshes) this.env.addCaster(m);   // no AI shadows on Low
      vis.root.metadata = { carIdx: i };
      const v = new Vehicle(this.scene, vis, this.T, { steering: true, abs: true, tc: true });
      v.damage = true;   // the AI cars break and retire like the player's
      this.lerp.add(vis.root, () => v.body);
      this.hookAi(v);
      this.aiCars.push({ vis, v });
      this.park(v, i);
    });
  }
  hookAi(v: Vehicle) {
    // effects only for cars near the camera, so a busy pack does not cost frames
    const near = (p: Vector3, r: number) => Vector3.DistanceSquared(p, this.scene.activeCamera!.globalPosition) < r * r;
    v.onImpact = e => { if (near(e.point, 90)) { if (e.dv > 2.5) this.fx.impact(e.point, e.dv, v.body.getLinearVelocity()); else this.fx.sparkAt(e.point, 8, v.body.getLinearVelocity().scale(0.4)); } };
    v.onScrape = (p, k) => { if (near(p, 60)) this.fx.floorSparks(p, v.body.getLinearVelocity(), k * 0.8); };
  }
  park(v: Vehicle, i: number) {
    v.reset(new Vector3(6000 + i * 40, 2, 6000), 0);
    v.body.setMotionType(PhysicsMotionType.STATIC);
    v.vis.root.setEnabled(false);
  }
  parkAi() {
    if (this.race) { this.race = null; this.aiCars.forEach((c, k) => this.park(c.v, k + 1)); }
  }
  /** The first race builds the 19 other cars and readies their graphics, which takes a few seconds. The loading
   *  screen shows while that happens, then the race starts as it fades. */
  private preparing = false;
  startRace(gp?: boolean) {
    if (this.aiCars.length) { this.startRaceNow(gp); return; }
    if (this.preparing) return;
    this.preparing = true;
    this.prepareGrid(gp).then(() => LD.done(() => { this.preparing = false; this.startRaceNow(gp); }))
      .catch(err => { console.error(err); this.preparing = false; LD.fail('The race could not load: ' + (err?.message ?? err)); });
  }
  private async prepareGrid(gp?: boolean) {
    const g = this.gp; const gpOn = (gp ?? this.gpRace) && !!g && !!g.pick && g.round < g.calendar.length;
    LD.show({ ...loadInfo(this.T.id, this.T), kick: gpOn ? `Grand Prix, round ${g!.round + 1} of ${g!.calendar.length}` : 'Race, 3 laps' }, 'Getting the grid ready');
    await paint();
    // one team at a time, so the bar moves while the cars are built
    const teams = new Set(DRIVERS.slice(1).map(d => d.team)).size;
    let done = 0;
    this.buildAiCars(() => { done++; LD.set(0.1 + 0.5 * done / teams, `Building the cars, ${done} of ${teams} teams`, true); });
    // ready every car's graphics now (they are parked far away), so the start does not stall
    LD.set(0.6, 'Getting the graphics ready', true);
    await paint();
    for (const c of this.aiCars) c.vis.root.setEnabled(true);
    const parts = this.scene.meshes.filter(m => m.isEnabled() && m.subMeshes?.length);
    const t0 = performance.now();
    while (performance.now() - t0 < 12000) {
      const ok = parts.filter(m => m.isReady(true)).length;
      LD.set(0.6 + 0.38 * ok / Math.max(1, parts.length));
      if (ok === parts.length && this.scene.isReady()) break;
      await new Promise(r => setTimeout(r, 120));
    }
    this.aiCars.forEach((c, k) => this.park(c.v, k + 1));
  }
  startRaceNow(gp?: boolean) {
    if (gp !== undefined) this.gpRace = gp;
    const g = this.gp; const gpOn = this.gpRace && !!g && !!g.pick && g.round < g.calendar.length;
    if (!gpOn) this.gpRace = false;
    this.sound.start();
    this.buildAiCars();
    if (!this.raceLine) this.raceLine = new RacingLine(this.T);
    mode = 'race'; paused = false; timeScale = 1; this.autoOn = false;
    this.hideAll(); show('hud'); show('deltaBox', false); show('posBox'); show('tower'); show('lights');
    $('keysHint').style.opacity = '1'; setTimeout(() => { $('keysHint').style.opacity = '0'; }, 6000);
    const cond: Conditions = gpOn ? g!.calendar[g!.round] : PLAIN;
    this.fitCar(gpOn ? g!.pick!.tyre : null, cond, gpOn ? g : null);
    this.raceLaps = gpOn ? GP_LAPS : 3;
    this.repairArmed = gpOn && g!.pick!.repair && g!.repairs > 0; this.repairUsed = false; this.pendingRepair = false; this.gpDone = false;
    const race = new Race(this.T, this.raceLaps, this.raceLine);
    race.keepDamage = gpOn;   // in a Grand Prix only a repair fixes the car
    race.wet = WETNESS.indexOf(cond.wet) / 4;
    race.add(DRIVERS[0], this.vehicle, false, 0);
    if (gpOn) planRound(g!);   // the AI drivers' picks for this round (already made when the round was shown)
    this.aiCars.forEach((c, k) => {
      c.v.body.setMotionType(PhysicsMotionType.DYNAMIC);
      c.vis.root.setEnabled(true);
      const d = k + 1;
      const rc = race.add(DRIVERS[d], c.v, true, d + Math.floor(Math.random() * 1000));
      // each AI car on the tyre and upgrades its own championship bought, with the same grip sums as yours
      const pick = gpOn ? pickOf(g!, d) : null;
      if (gpOn && pick) {
        const res = resOf(g!, d);
        race.fit(rc, { gripMul: tyreGrip(pick.tyre, cond), ...upgradeEffect(res.upgrades) });
        rc.repairArmed = pick.repair && res.repairs > 0;
      } else race.fit(rc, { gripMul: 1 });
    });
    race.onRetire = c => { if (mode === 'race' && !this.dnf) this.flash(`${c.driver.name} is out: ${c.why}.`, 2.5); };
    let order: number[];
    if (gpOn && g!.round > 0) order = standings(g!);   // later rounds: the grid lines up in championship order
    else {
      // a short "qualifying": the better fitted cars mostly start further up, you start tenth
      order = race.qualifying().filter(i => i !== 0); order.splice(9, 0, 0);
    }
    race.start(order);
    if (gpOn) setTimeout(() => { if (mode === 'race') this.flash(`${tyre(g!.pick!.tyre).name} tyres, ${cond.temp}°C, ${WET_NAME[cond.wet].toLowerCase()} track. ${this.repairArmed ? 'One repair on board.' : 'No repair on board.'}`, 4); }, 300);
    for (const c of race.cars) c.v.syncVisuals();
    race.onContact = null;
    this.race = race; this.raceEndT = -1; this.resultT = 0; this.towerT = 0;
    this.hint = race.cars[0].hint;
    this.fx.clearSkids();
    this.cam.orbit = false; this.camMode = settings.camera; this.cam.mode = this.camMode as any; this.dnf = false; this.dnfWatch.reset();
    this.cam.snap(this.car.root);
    this.input.reset();
    // minimap dots for the other cars
    const mmc = $('mmCars'); mmc.innerHTML = '';
    for (const c of race.cars) {
      if (!c.ai) continue;
      const el = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      el.setAttribute('r', '1.9'); el.setAttribute('fill', TEAMS[c.driver.team].secondary); el.id = 'mmc' + c.idx;
      mmc.appendChild(el);
    }
    canvas.focus();
  }
  syncAi() {
    const cam = this.scene.activeCamera; if (!cam || !this.race) return;
    for (const c of this.race.cars) if (c.ai && Vector3.DistanceSquared(c.v.vis.root.position, cam.globalPosition) < 150 * 150) c.v.syncVisuals();
  }
  raceStep() {
    const r = this.race!; const me = r.player!;
    this.hint = me.hint;
    if (me.finished && this.raceEndT < 0) {
      this.raceEndT = r.time; this.autoOn = true;
      this.flash(`Finished P${me.pos} of 20`, 4);
    }
    if (me.out && this.raceEndT < 0) this.raceEndT = r.time;
  }
  raceHud(dt: number) {
    const r = this.race; if (!r) return; const me = r.player!;
    // start lights
    const lights = $('lights').children;
    if (r.phase === 'grid' || r.phase === 'lights') { for (let i = 0; i < 5; i++) lights[i].classList.toggle('on', i < r.lightsOn); show('lights'); this.lightsT = 0; }
    else if (this.lightsT < 1) { this.lightsT += dt; for (let i = 0; i < 5; i++) lights[i].classList.remove('on'); if (this.lightsT < dt * 1.5) this.flash('Go', 1.2); if (this.lightsT >= 1) show('lights', false); }
    const lap = Math.min(r.laps, me.lapsDone + 1);
    $('lapLbl').textContent = me.out ? 'DNF' : me.finished ? 'Finished' : `Lap ${lap} of ${r.laps}`;
    $('lapTime').textContent = fmt(me.finished ? me.finishT : r.time);
    $('bestLbl').textContent = 'Best'; $('bestTime').textContent = fmt(me.bestLap);
    $('posVal').textContent = `P${me.pos}`; $('posOf').textContent = `of ${r.cars.length} cars`;
    const ahead = r.cars.find(c => c.pos === me.pos - 1);
    const tm = this.cockpit.timing;
    const racing = r.phase !== 'grid' && r.phase !== 'lights' && !me.finished && !me.out;
    tm.lapTime = racing ? r.time - me.lapStart : me.finished ? null : 0;
    tm.deltaLabel = 'GAP TO CAR AHEAD'; tm.delta = ahead && racing ? r.gap(ahead, me) : null;
    tm.lastLap = isFinite(me.lastLap) ? me.lastLap : null; tm.bestLap = isFinite(me.bestLap) ? me.bestLap : null;
    tm.pos = me.pos; tm.cars = r.cars.length; tm.lap = lap; tm.laps = r.laps;
    $('gapVal').textContent = ahead ? `${ahead.driver.code} ${r.gap(ahead, me).toFixed(1)}s` : 'Leading';
    // minimap dots
    for (const c of r.cars) {
      if (!c.ai) continue; const p = c.v.vis.root.position; const el = document.getElementById('mmc' + c.idx); if (!el) continue;
      el.setAttribute('cx', ((p.x - this.mm.x0) * this.mm.s + this.mm.ox).toFixed(1)); el.setAttribute('cy', ((-p.z - this.mm.z0) * this.mm.s + this.mm.oy).toFixed(1));
    }
    // timing tower: top three, then the cars around you
    this.towerT -= dt;
    if (this.towerT <= 0) {
      this.towerT = 0.25;
      const sorted = r.cars.slice().sort((a, b) => a.pos - b.pos);
      const lead = sorted[0];
      const show_ = new Set<number>([0, 1, 2]);
      const mi = me.pos - 1; for (let k = mi - 2; k <= mi + 2; k++) if (k >= 0 && k < sorted.length) show_.add(k);
      let html = '', last = -1;
      for (const k of Array.from(show_).sort((a, b) => a - b)) {
        const c = sorted[k];
        if (last >= 0 && k > last + 1) html += '<div class="r sep"></div>';
        const gap = k === 0 ? 'Leader' : c.finished && lead.finished ? `+${(c.finishT - lead.finishT).toFixed(1)}` : `+${r.gap(lead, c).toFixed(1)}`;
        html += `<div class="r${c === me ? ' me' : ''}"><span class="p">${k + 1}</span><span class="bar" style="background:${TEAMS[c.driver.team].secondary}"></span><span class="c">${c.driver.code}</span><span class="g">${gap}</span></div>`;
        last = k;
      }
      $('tower').innerHTML = html;
    }
    // results, a few seconds after you finish; the table fills in as the others cross the line
    if (this.raceEndT >= 0 && r.time - this.raceEndT > 3) {
      if ($('raceResult').classList.contains('hidden')) { show('raceResult'); show('tower', false); this.resultT = 0; }
      this.resultT -= dt;
      if (this.resultT <= 0) { this.resultT = 0.5; this.fillResults(); }
    }
  }
  fillResults() {
    const r = this.race!; const me = r.player!;
    const sorted = r.cars.slice().sort((a, b) => a.pos - b.pos);
    const lead = sorted[0];
    const fastest = sorted.reduce((m, c) => (c.bestLap < m.bestLap ? c : m), sorted[0]);
    $('raceResTitle').textContent = me.out ? 'You did not finish (DNF)' : me.pos === 1 ? 'You won!' : `You finished P${me.pos}`;
    $('raceResNote').textContent = `${r.laps} laps of ${this.T.name}. Fastest lap: ${fastest.driver.name}, ${fmt(fastest.bestLap)}.` +
      (this.gpRace ? (me.out ? ' A DNF earns no points and no prize money.' : ` You earn ${POINTS[me.pos - 1] ?? 0} points and ${money(RACE_MONEY[me.pos - 1])}.`) : '');
    show('raceAgain', !this.gpRace); show('gpNext', this.gpRace);
    let html = '';
    for (const c of sorted) {
      const time = c.out ? 'DNF' : c === lead ? fmt(c.finishT) : c.finished ? `+${(c.finishT - lead.finishT).toFixed(3)}` : 'running';
      html += `<tr class="${c === me ? 'me' : ''}"><td class="n">${c.pos}</td><td><span class="bar" style="background:${TEAMS[c.driver.team].secondary}"></span>${c.driver.name}</td><td>${TEAMS[c.driver.team].name}</td><td class="n">${time}</td><td class="n">${fmt(c.bestLap)}</td></tr>`;
    }
    $('raceTable').innerHTML = html;
  }

  // ---------------- Grand Prix
  /** Fit the player's car: tyre grip for the track temperature and wetness, and the Grand Prix upgrades. Outside a
   *  Grand Prix the car keeps its plain grip, so lap records stay comparable. */
  fitCar(t: TyreId | null, c: Conditions, g: GPState | null) {
    this.setWetness(c.wet);
    this.vehicle.gripMul = t ? tyreGrip(t, c) : 1;
    Object.assign(this.vehicle, upgradeEffect(g ? g.upgrades : NO_UPGRADES()));
  }
  /** Light, sky and road for the wetness: a wet road is darker and shinier. */
  setWetness(w: Wetness) {
    this.wetness = w; const look = wetLook(w); this.env.setWeather(look.sky);
    const road = this.scene.getMaterialByName('asphalt') as PBRMaterial | null;
    if (road) {
      const k = look.road;
      road.albedoColor = new Color3(1 - 0.38 * k, 1 - 0.38 * k, 1 - 0.34 * k);
      road.roughness = 1 - 0.42 * k; road.metallicF0Factor = 0.55 + 0.3 * k;
    }
  }
  openGP() {
    if (!this.gp) { this.gp = newGP(); saveGP(this.gp); }
    const g = this.gp;
    if (g.round >= g.calendar.length) { this.showGPEnd(); return; }
    if (mode !== 'menu') this.enterMenu();
    this.parkAi();
    show('menu', false); show('gpShop', false); show('gpEnd', false); show('gp');
    const next = g.calendar[g.round];
    this.setWetness(next.wet);
    // the AI drivers make their own plans for this round (tyre, repair, upgrades) under the same rules as you
    planRound(g); saveGP(g);
    // you pick your tyre yourself: the best one is marked, nothing is chosen or used up for you
    if (this.gpTyreRound !== g.round) { this.gpTyre = null; this.gpRepair = false; this.gpTyreRound = g.round; }
    if (this.gpTyre && g.tyres[this.gpTyre] <= 0) this.gpTyre = null;
    this.renderGP();
  }
  private gpTyreRound = -1;
  renderGP() {
    const g = this.gp!; const next = g.calendar[g.round]; const w = next.wet;
    const best = bestTyre(next, g.tyres);
    $('gpRound').textContent = `Round ${g.round + 1} of ${g.calendar.length}`;
    $('gpCountry').textContent = circuitName(next.circuit);
    $('gpWeather').textContent = WET_NAME[w]; $('gpWeather').className = 'wx ' + w;
    $('gpTemp').textContent = `${next.temp}°C track`; $('gpTemp').className = 'wx tc ' + next.band;
    $('gpTemp').title = `${TEMP_NAME[next.band]} track temperature`;
    // the next round is drawn as its race poster: the host country's colour and the circuit as one thick line
    const [bg, ink] = roundColour(next.circuit);
    const gpEl = $('gp'); gpEl.style.setProperty('--round', bg); gpEl.style.setProperty('--round-ink', ink);
    const ol = circuitOutline(next.circuit);
    $('gpMapPath').setAttribute('d', ol ? ol.d : '');
    $('gpMapStart').setAttribute('cx', String(ol ? ol.sx : -10)); $('gpMapStart').setAttribute('cy', String(ol ? ol.sy : -10));
    const info = CIRCUITS.find(c => c.id === next.circuit);
    $('gpMeta').textContent = `2 laps, ${info ? (info.length / 1000).toFixed(2) : '?'} km`;
    $('gpMoney').textContent = money(g.money);
    const tb = $('gpTyres'); tb.innerHTML = '';
    for (const t of TYRES) {
      const b = document.createElement('button');
      const grip = tyreGrip(t.id, next);
      b.className = 'tyre' + (t.id === this.gpTyre ? ' on' : '') + (t.id === best ? ' best' : '');
      b.disabled = g.tyres[t.id] <= 0;
      b.innerHTML = `${t.id === best ? '<em>Best</em>' : ''}<i style="border-color:${t.colour}">${t.short}</i><span>${t.name}</span>` +
        `<b class="grip num">${gripPct(grip).toFixed(1)}%</b><b class="num">${g.tyres[t.id]} ${g.tyres[t.id] === 1 ? 'set' : 'sets'} left</b>`;
      b.setAttribute('aria-label', `${t.name}: ${gripPct(grip).toFixed(1)}% grip, ${g.tyres[t.id]} sets left${t.id === best ? ', best available' : ''}`);
      b.onclick = () => { this.gpTyre = t.id; this.renderGP(); };
      tb.appendChild(b);
    }
    const bestName = best ? tyre(best).name : 'none';
    if (!this.gpTyre) $('gpTyreNote').textContent = `Pick a tyre to start. Best available here: ${bestName}.`;
    else {
      const pct = best ? Math.round((1 - tyreGrip(this.gpTyre, next) / tyreGrip(best, next)) * 1000) / 10 : 0;
      $('gpTyreNote').textContent = pct <= 0 ? `${tyre(this.gpTyre).name} is the best tyre you have for these conditions.` :
        `${tyre(this.gpTyre).name} has ${pct}% less grip here than your best available tyre, ${bestName}.`;
    }
    $<HTMLButtonElement>('gpGo').disabled = !this.gpTyre;
    const rp = $<HTMLInputElement>('gpRepair');
    rp.checked = this.gpRepair && g.repairs > 0; rp.disabled = g.repairs <= 0;
    rp.onchange = () => { this.gpRepair = rp.checked; };
    $('gpRepairLbl').textContent = g.repairs > 0 ? `Bring a repair (${g.repairs} of 4 left). If a part breaks, it fixes the car at once. Not used, you keep it.` : 'No repairs left.';
    // standings: top ten, and you if you are further back
    const st = standings(g); let html = '';
    st.forEach((d, k) => {
      if (k >= 10 && d !== 0) return;
      html += `<tr class="${d === 0 ? 'me' : ''}"><td class="n">${k + 1}</td><td><span class="bar" style="background:${TEAMS[DRIVERS[d].team].secondary}"></span>${DRIVERS[d].name}</td><td class="n">${g.points[d]}</td></tr>`;
    });
    $('gpStand').innerHTML = html;
    // the season as a strip of 20 small posters, in race order
    html = '';
    g.calendar.forEach((c, k) => {
      const res = g.results[k]; const [cb, ci] = roundColour(c.circuit); const nm = circuitName(c.circuit);
      const tip = `Round ${k + 1}, ${nm}, ${c.temp}°C, ${WET_NAME[c.wet].toLowerCase()}${res ? `, you were ${res.out?.includes(0) ? 'out (DNF)' : `P${res.myPos}`} on ${tyre(res.tyre).name.toLowerCase()}` : ''}`;
      html += `<div class="cal ${c.wet}${k === g.round ? ' next' : ''}${res ? ' done' : ''}" style="--c:${cb};--ci:${ci}" title="${tip}" aria-label="${tip}">` +
        `<span class="k">${k + 1}</span>${outlineSvg(c.circuit, 'mini')}<span class="r">${res ? (res.out?.includes(0) ? 'DNF' : `P${res.myPos}`) : countryCode(c.circuit)}</span>` +
        `<span class="t ${c.band}">${c.temp}°</span></div>`;
    });
    $('gpCal').innerHTML = html;
    $('gpLoadNote').textContent = next.circuit !== this.T.id ? `${circuitName(next.circuit)} loads when you start.` : '';
  }
  gpStart() {
    const g = this.gp!; const next = g.calendar[g.round];
    if (!this.gpTyre || g.tyres[this.gpTyre] <= 0) { this.renderGP(); return; }   // pick a tyre first
    g.pick = { tyre: this.gpTyre, repair: this.gpRepair && g.repairs > 0 }; saveGP(g);
    if (next.circuit !== this.T.id) {
      settings.circuit = next.circuit; saveSettings(settings);
      try { sessionStorage.setItem('slipangle.gpgo', '1'); } catch { /* storage blocked */ }
      $('gpLoadNote').textContent = `Loading ${circuitName(next.circuit)}…`;
      showForReload(next.circuit, 'Loading the circuit', `Grand Prix, round ${g.round + 1} of ${g.calendar.length}`);
      const u = new URL(location.href); u.searchParams.delete('circuit');
      setTimeout(() => location.replace(u.toString()), 200);
      return;
    }
    this.startRace(true);
  }
  /** After a Grand Prix race: count the points, pay the prize money, use up the tyre set (and the repair if it was
   *  used), then go on to the next round. */
  gpFinish() {
    const r = this.race; const g = this.gp;
    if (!r || !g || !g.pick || this.gpDone) { this.openGP(); return; }
    this.gpDone = true;
    // car index = driver index (the player is 0); every driver gets points and money, and uses up a tyre set and a
    // repair if it was used, under the same rules
    const order = r.cars.slice().sort((a, b) => a.pos - b.pos).map(c => c.idx);
    const out = new Set(r.cars.filter(c => c.out).map(c => c.idx));
    const used = r.cars.map(c => c.ai ? c.repairUsed : this.repairUsed);
    finishRound(g, order, out, used);
    saveGP(g);
    this.gpRace = false;
    this.openGP();
  }
  showGPEnd() {
    const g = this.gp!;
    if (mode !== 'menu') this.enterMenu();
    this.parkAi();
    const st = standings(g); const place = st.indexOf(0) + 1;
    if (!g.finalPaid) { payFinal(g); saveGP(g); }   // every driver's season prize
    show('menu', false); show('gp', false); show('gpShop', false); show('gpEnd');
    $('gpEndPos').textContent = `P${place}`;
    $('gpEndNote').textContent = `${g.points[0]} points over ${g.calendar.length} races. Your prize for P${place}: ${money(FINAL_PRIZE[place - 1])}. You finish with ${money(g.money)}.`;
    let html = '';
    st.slice(0, 10).forEach((d, k) => { html += `<tr class="${d === 0 ? 'me' : ''}"><td class="n">${k + 1}</td><td><span class="bar" style="background:${TEAMS[DRIVERS[d].team].secondary}"></span>${DRIVERS[d].name}</td><td class="n">${g.points[d]}</td></tr>`; });
    if (place > 10) html += `<tr class="me"><td class="n">${place}</td><td>You</td><td class="n">${g.points[0]}</td></tr>`;
    $('gpEndTable').innerHTML = html;
  }
  openShop() {
    const g = this.gp!;
    show('gp', false); show('gpShop');
    $('shopMoney').textContent = money(g.money);
    const list = $('shopList'); list.innerHTML = '';
    for (const u of UPGRADES) {
      const lvl = g.upgrades[u.id]; const cost = upgradeCost(g, u.id);
      const row = document.createElement('div'); row.className = 'shoprow';
      row.innerHTML = `<div class="sh"><b>${u.name}</b><span class="pips">${[0, 1, 2].map(k => `<i class="${k < lvl ? 'on' : ''}"></i>`).join('')}</span></div><div class="note">${u.what}</div>`;
      const b = document.createElement('button'); b.className = 'btn' + (cost !== undefined && g.money >= cost ? ' primary' : '');
      b.textContent = cost === undefined ? 'Fully upgraded' : `Buy level ${lvl + 1} for ${money(cost)}`;
      b.disabled = cost === undefined || g.money < cost;
      b.onclick = () => { if (buyUpgrade(g, u.id)) { saveGP(g); this.openShop(); } };
      row.appendChild(b); list.appendChild(row);
    }
  }

  // ---------------- test helpers (used by the automated screenshot script)
  stats() {
    const h = this.fpsHist.slice(-240);
    const avg = h.reduce((a, b) => a + b, 0) / Math.max(1, h.length);
    return { quality, gpu: det.gpu, fps: avg, minFps: Math.min(...h), drawCalls: (engine as any)._drawCalls?.current ?? -1, activeMeshes: this.scene.getActiveMeshes().length, tris: this.scene.getActiveIndices() / 3 };
  }
  teleport(d: number, kmh: number, lat = 0) {
    const s = this.T.sample(d);
    this.vehicle.reset(new Vector3(s.x - s.tz * lat, 0.03, s.z + s.tx * lat), Math.atan2(s.tx, s.tz), kmh / 3.6);
    this.hint = s.i; this.lastD = d; this.cam.snap(this.car.root);
  }
  /** Run the simulation as fast as possible without rendering (tests). */
  simulate(seconds: number) {
    const sc = this.scene as any; const pe = sc._physicsEngine;
    const n = Math.round(seconds / FIXED);
    for (let k = 0; k < n; k++) { sc.onBeforePhysicsObservable.notifyObservers(sc); pe._step(FIXED); sc.onAfterPhysicsObservable.notifyObservers(sc); }
    this.vehicle.syncVisuals();
  }
  setMode(m: Mode) { mode = m; }
  get mode() { return mode; }
  setTimeScale(s: number) { timeScale = s; }
  setPaused(p: boolean) { paused = p; }
}

// keep the canvas focused for keyboard input
canvas.addEventListener('pointerdown', () => canvas.focus());
engine.runRenderLoop(() => { if (scene.activeCamera) scene.render(); });
boot().catch(err => { console.error(err); LD.fail('The game could not load: ' + (err?.message ?? err)); });
export { InstancedMesh };
