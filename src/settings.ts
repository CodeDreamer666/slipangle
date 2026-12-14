// Player settings (graphics quality and driving aids), saved in localStorage.
export type Quality = 'low' | 'medium' | 'high';

export interface Settings {
  quality: Quality | 'auto';
  steeringHelp: boolean;
  brakingAssist: boolean;
  tractionControl: boolean;
  /** Camera shake on kerbs and impacts. Off by default, since it can make some players dizzy. */
  cameraShake: boolean;
  /** In the cockpit view, let cornering, braking and acceleration move the driver's head a little. */
  headMovement: boolean;
  /** Last camera the player picked with C. */
  camera: 'cockpit' | 'chase' | 'far' | 'tcam';
  /** Brake bias the player set with the wheel's BB buttons (front share). */
  brakeBias: number;
  /** Circuit id (see CIRCUITS in track.ts). */
  circuit: string;
}

const KEY = 'slipangle.settings.v1';

export function loadSettings(): Settings {
  const def: Settings = { quality: 'auto', steeringHelp: true, brakingAssist: true, tractionControl: true, cameraShake: false, headMovement: true, camera: 'cockpit', brakeBias: 0.58, circuit: 'marrowdale' };
  try { return { ...def, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return def; }
}
export function saveSettings(s: Settings) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* ignore */ } }

/** Guess a quality level from the GPU name. Integrated GPUs and software renderers get Low. */
export function detectQuality(gl: WebGLRenderingContext | WebGL2RenderingContext | null): { q: Quality; gpu: string } {
  let gpu = 'unknown';
  try {
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    gpu = ext ? String(gl!.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl?.getParameter(gl!.RENDERER));
  } catch { /* ignore */ }
  const g = gpu.toLowerCase();
  const mobile = /android|iphone|ipad|mobile/i.test(navigator.userAgent);
  let q: Quality = 'medium';
  if (mobile || /swiftshader|llvmpipe|software|mali|adreno|powervr/.test(g)) q = 'low';
  else if (/intel|uhd|hd graphics|iris/.test(g)) q = /arc/.test(g) ? 'medium' : 'low';
  else if (/radeon\(tm\) graphics|vega \d|radeon graphics/.test(g)) q = 'low';
  else if (/apple m1|apple gpu/.test(g)) q = 'medium';
  else if (/apple m[2-9]|nvidia|geforce|rtx|gtx|radeon rx|radeon pro/.test(g)) q = 'high';
  const forced = new URLSearchParams(location.search).get('q');
  if (forced === 'low' || forced === 'medium' || forced === 'high') q = forced;
  return { q, gpu };
}
