// Lighting, sky, shadows and post-processing. The look is kept plain and light on purpose: soft shadows that are never
// black, true colours (neutral tone mapping, no grading), and no screen effects that darken or blur the picture
// (no ambient occlusion, screen reflections, vignette, bloom or sharpening). It is also cheaper on weak devices.
import {
  Scene, Vector3, Color3, Color4, DirectionalLight, HemisphericLight, HDRCubeTexture, CascadedShadowGenerator,
  DefaultRenderingPipeline, ImageProcessingConfiguration, Camera, AbstractMesh,
} from '@babylonjs/core';
import { Quality } from './settings';
import { createSky } from './sky';

export interface Env {
  sun: DirectionalLight;
  shadows: CascadedShadowGenerator;
  pipeline?: DefaultRenderingPipeline;
  addCaster(m: AbstractMesh): void;
  setCameras(cams: Camera[]): void;
  setDof(on: boolean, focus?: number): void;
  /** Light and sky for the race weather: clear sun, a damp grey day, or rain cloud. */
  setWeather(w: 'dry' | 'damp' | 'wet'): void;
}

// Sun direction chosen to match the warm low sun in the HDRI (azimuth), raised a bit for nicer shading.
export const SUN_AZIMUTH = 2.35; // radians, rotation of the sky
export const SUN_ELEV = 0.80;   // a high afternoon sun, as in most onboard race footage: short, soft shadows

export async function createEnv(scene: Scene, q: Quality, hdrUrl: string): Promise<Env> {
  scene.clearColor = new Color4(0.62, 0.70, 0.80, 1);
  scene.ambientColor = new Color3(0, 0, 0);
  const hdr = new HDRCubeTexture(hdrUrl, scene, 128, false, true, false, true);
  hdr.rotationY = SUN_AZIMUTH;
  scene.environmentTexture = hdr;
  scene.environmentIntensity = 1.4;   // sky light without its sun is dimmer: lift it so shadows are dark but not black
  await new Promise<void>(res => { if (hdr.isReady()) res(); else hdr.onLoadObservable.addOnce(() => res()); });

  // Sun: direction from azimuth (rotation of the HDR) and elevation
  const dir = new Vector3(-Math.sin(SUN_AZIMUTH + 0.0) * Math.cos(SUN_ELEV), -Math.sin(SUN_ELEV), -Math.cos(SUN_AZIMUTH + 0.0) * Math.cos(SUN_ELEV));
  const sun = new DirectionalLight('sun', dir, scene);
  sun.intensity = 4.2;   // the sky light no longer carries its own sun (see tools/embed-hdr.mjs)
  sun.diffuse = new Color3(1.0, 0.95, 0.88);   // near-white daylight, not a warm sunset
  sun.position = dir.scale(-300);
  const sky = createSky(scene, dir);
  // a soft fill from the sky, so the shaded side of things keeps its colour
  const hemi = new HemisphericLight('fill', new Vector3(0, 1, 0), scene);
  hemi.intensity = 0.18; hemi.diffuse = new Color3(0.85, 0.9, 1.0); hemi.groundColor = new Color3(0.35, 0.38, 0.3);

  const shadows = new CascadedShadowGenerator(q === 'high' ? 2048 : 1024, sun);
  shadows.numCascades = q === 'high' ? 3 : 2;
  shadows.shadowMaxZ = q === 'high' ? 260 : 160;
  shadows.lambda = 0.85;
  shadows.stabilizeCascades = true;
  shadows.filter = CascadedShadowGenerator.FILTER_PCF;
  shadows.filteringQuality = q === 'low' ? CascadedShadowGenerator.QUALITY_LOW : CascadedShadowGenerator.QUALITY_MEDIUM;
  shadows.bias = 0.004; shadows.normalBias = 0.02;
  shadows.depthClamp = true;
  shadows.cascadeBlendPercentage = 0.08;
  shadows.darkness = 0.4;   // shadows keep 40% of the sunlight: clearly there, never heavy
  shadows.transparencyShadow = true;

  // a light fog only far away, to blend the ground into the horizon (about 5% at 1 km)
  scene.fogMode = Scene.FOGMODE_EXP2;
  scene.fogDensity = 0.00012;
  scene.fogColor = new Color3(0.66, 0.72, 0.80);

  const env: Env = {
    sun, shadows,
    addCaster(m) { shadows.addShadowCaster(m, true); },
    setCameras(cams) {
      env.pipeline?.dispose();
      const p = new DefaultRenderingPipeline('pp', true, scene, cams);
      p.samples = 1;
      p.fxaaEnabled = true;
      p.imageProcessingEnabled = true;
      const ip = p.imageProcessing;
      ip.toneMappingEnabled = true;
      // neutral tone mapping keeps colours as they are; ACES with extra contrast and a vignette made it dark and heavy
      ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_KHR_PBR_NEUTRAL;
      ip.exposure = 1.0;
      ip.contrast = 1.0;
      ip.vignetteEnabled = false;
      ip.colorCurvesEnabled = false;
      p.bloomEnabled = false;
      p.sharpenEnabled = false;
      p.depthOfFieldEnabled = false;
      // no film grain or colour fringes: both soften a clean picture
      p.chromaticAberrationEnabled = false;
      p.grainEnabled = false;
      env.pipeline = p;
    },
    setWeather(w) {
      const W = {
        dry: { sun: 4.2, env: 1.4, dark: 0.4, zen: [0.16, 0.36, 0.68], hor: [0.68, 0.75, 0.83], cover: 0 },
        damp: { sun: 2.4, env: 1.3, dark: 0.62, zen: [0.36, 0.43, 0.53], hor: [0.71, 0.74, 0.78], cover: 0.6 },
        wet: { sun: 1.3, env: 1.12, dark: 0.85, zen: [0.40, 0.43, 0.48], hor: [0.60, 0.62, 0.65], cover: 1 },
      }[w];
      sun.intensity = W.sun; scene.environmentIntensity = W.env; shadows.darkness = W.dark;
      const m = sky.material as any;
      m.setColor3('zenith', new Color3(...W.zen as [number, number, number]));
      m.setColor3('horizon', new Color3(...W.hor as [number, number, number]));
      m.setFloat('cover', W.cover);
      scene.fogColor = new Color3(...W.hor as [number, number, number]);
      scene.clearColor = new Color4(W.hor[0], W.hor[1], W.hor[2], 1);
    },
    setDof(on, focus = 8000) {
      if (!env.pipeline) return;
      env.pipeline.depthOfFieldEnabled = on;
      if (on) {
        env.pipeline.depthOfField.focalLength = 120;
        env.pipeline.depthOfField.fStop = 2.0;
        env.pipeline.depthOfField.focusDistance = focus;
      }
    },
  };
  return env;
}
