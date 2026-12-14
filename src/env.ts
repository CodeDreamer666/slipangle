// Lighting, sky, shadows and post-processing.
import {
  Scene, Vector3, Color3, Color4, DirectionalLight, HemisphericLight, HDRCubeTexture, CascadedShadowGenerator,
  DefaultRenderingPipeline, ImageProcessingConfiguration, Camera, SSAO2RenderingPipeline, SSRRenderingPipeline,
  MeshBuilder, BackgroundMaterial, Mesh, ColorCurves, AbstractMesh,
} from '@babylonjs/core';
import { Quality } from './settings';
import { createSky } from './sky';

export interface Env {
  sun: DirectionalLight;
  shadows: CascadedShadowGenerator;
  pipeline?: DefaultRenderingPipeline;
  ssao?: SSAO2RenderingPipeline;
  ssr?: SSRRenderingPipeline;
  addCaster(m: AbstractMesh): void;
  setCameras(cams: Camera[]): void;
  setDof(on: boolean, focus?: number): void;
}

// Sun direction chosen to match the warm low sun in the HDRI (azimuth), raised a bit for nicer shading.
export const SUN_AZIMUTH = 2.35; // radians, rotation of the sky
export const SUN_ELEV = 0.40;

export async function createEnv(scene: Scene, q: Quality, hdrUrl: string): Promise<Env> {
  scene.clearColor = new Color4(0.62, 0.70, 0.80, 1);
  scene.ambientColor = new Color3(0, 0, 0);
  const hdr = new HDRCubeTexture(hdrUrl, scene, 128, false, true, false, true);
  hdr.rotationY = SUN_AZIMUTH;
  scene.environmentTexture = hdr;
  scene.environmentIntensity = 1.5;   // sky light without its sun is dimmer: lift it so shadows are dark but not black
  await new Promise<void>(res => { if (hdr.isReady()) res(); else hdr.onLoadObservable.addOnce(() => res()); });

  // Sun: direction from azimuth (rotation of the HDR) and elevation
  const dir = new Vector3(-Math.sin(SUN_AZIMUTH + 0.0) * Math.cos(SUN_ELEV), -Math.sin(SUN_ELEV), -Math.cos(SUN_AZIMUTH + 0.0) * Math.cos(SUN_ELEV));
  const sun = new DirectionalLight('sun', dir, scene);
  sun.intensity = 4.4;   // the sky light no longer carries its own sun (see tools/embed-hdr.mjs)
  sun.diffuse = new Color3(1.0, 0.86, 0.70);
  sun.position = dir.scale(-300);
  createSky(scene, dir);
  const hemi = new HemisphericLight('fill', new Vector3(0, 1, 0), scene);
  hemi.intensity = 0.05; hemi.groundColor = new Color3(0.2, 0.25, 0.15);

  const shadows = new CascadedShadowGenerator(q === 'high' ? 2048 : 1024, sun);
  shadows.numCascades = q === 'high' ? 4 : q === 'medium' ? 3 : 2;
  shadows.shadowMaxZ = q === 'high' ? 260 : 160;
  shadows.lambda = 0.85;
  shadows.stabilizeCascades = true;
  shadows.filter = CascadedShadowGenerator.FILTER_PCF;
  shadows.filteringQuality = q === 'low' ? CascadedShadowGenerator.QUALITY_LOW : CascadedShadowGenerator.QUALITY_MEDIUM;
  shadows.bias = 0.004; shadows.normalBias = 0.02;
  shadows.depthClamp = true;
  shadows.cascadeBlendPercentage = 0.08;
  shadows.darkness = 0.0;
  shadows.transparencyShadow = true;

  // a light fog only far away, to blend the ground into the horizon (about 5% at 1 km)
  scene.fogMode = Scene.FOGMODE_EXP2;
  scene.fogDensity = 0.00022;
  scene.fogColor = new Color3(0.66, 0.72, 0.80);

  const env: Env = {
    sun, shadows,
    addCaster(m) { shadows.addShadowCaster(m, true); },
    setCameras(cams) {
      env.pipeline?.dispose(); env.ssao?.dispose(); env.ssr?.dispose();
      // screen-space effects first, so tone mapping and grading run on top of them
      if (q === 'high') {
        const ssao = new SSAO2RenderingPipeline('ssao', scene, { ssaoRatio: 0.5, blurRatio: 0.5 }, cams, false);
        ssao.radius = 0.6; ssao.totalStrength = 0.8; ssao.samples = 8; ssao.maxZ = 80; ssao.minZAspect = 0.5; ssao.expensiveBlur = true;
        env.ssao = ssao;
        const ssr = new SSRRenderingPipeline('ssr', scene, cams, false);
        ssr.strength = 0.6; ssr.reflectionSpecularFalloffExponent = 2; ssr.maxDistance = 60; ssr.step = 1.5;
        ssr.thickness = 0.5; ssr.blurDispersionStrength = 0.03; ssr.roughnessFactor = 0.1; ssr.maxSteps = 60;
        ssr.selfCollisionNumSkip = 2; ssr.enableAutomaticThicknessComputation = false;
        // only clearly reflective (metal) surfaces: on the normal-mapped carbon and paint SSR gave streaky noise
        ssr.reflectivityThreshold = 0.1; ssr.enableSmoothReflections = true;
        env.ssr = ssr;
        // the sky shader writes nothing useful into the G-buffer: keep it out so SSAO/SSR leave the sky alone
        const skyMat = scene.getMaterialByName('skyMat');
        if (skyMat && scene.prePassRenderer && !scene.prePassRenderer.excludedMaterials.includes(skyMat)) scene.prePassRenderer.excludedMaterials.push(skyMat);
      }
      const p = new DefaultRenderingPipeline('pp', true, scene, cams);
      p.samples = 1;
      p.fxaaEnabled = true;
      p.imageProcessingEnabled = true;
      const ip = p.imageProcessing;
      ip.toneMappingEnabled = true;
      ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
      ip.exposure = 1.45;
      ip.contrast = 1.15;
      ip.vignetteEnabled = true; ip.vignetteWeight = 1.4; ip.vignetteStretch = 0.3;
      ip.vignetteColor = new Color4(0.0, 0.0, 0.0, 0);
      const curves = new ColorCurves();
      // a little extra colour and warm highlights; no blue tint in the darks (it turned shadows grey)
      curves.globalSaturation = 15;
      curves.highlightsHue = 35; curves.highlightsDensity = 10; curves.highlightsSaturation = 10;
      ip.colorCurvesEnabled = true; ip.colorCurves = curves;
      // glow only on really bright things (sun glints on paint and metal), not on sunlit grass, kerbs and sky,
      // where it laid a soft milky layer over the whole picture
      p.bloomEnabled = q !== 'low';
      if (p.bloomEnabled) { p.bloomThreshold = 1.5; p.bloomWeight = 0.18; p.bloomKernel = 48; p.bloomScale = 0.5; }
      p.sharpenEnabled = q !== 'low';
      if (p.sharpenEnabled) { p.sharpen.edgeAmount = 0.25; p.sharpen.colorAmount = 1.0; }
      p.depthOfFieldEnabled = false;
      // no film grain or colour fringes: both soften a clean picture
      p.chromaticAberrationEnabled = false;
      p.grainEnabled = false;
      env.pipeline = p;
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
