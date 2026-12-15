// Crisp procedural sky dome: atmospheric gradient, sun disc and soft fbm clouds (original shader).
import { Scene, Effect, ShaderMaterial, MeshBuilder, Vector3, Mesh, Color3 } from '@babylonjs/core';

Effect.ShadersStore['skyVertexShader'] = `
precision highp float;
attribute vec3 position;
uniform mat4 worldViewProjection;
varying vec3 vDir;
void main(){ vDir = position; vec4 p = worldViewProjection * vec4(position,1.0); gl_Position = p.xyww; }`;

Effect.ShadersStore['skyFragmentShader'] = `
precision highp float;
varying vec3 vDir;
uniform vec3 sunDir;
uniform vec3 zenith;
uniform vec3 horizon;
uniform vec3 sunCol;
uniform float time;
uniform float cover;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); }
float noise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x), f.y); }
float fbm(vec2 p){ float a=0.5, s=0.0; for(int i=0;i<6;i++){ s+=a*noise(p); p=p*2.03+vec2(1.7,9.2); a*=0.5;} return s; }
void main(){
  vec3 d = normalize(vDir);
  float h = max(d.y, 0.0);
  vec3 col = mix(horizon, zenith, pow(h, 0.35));
  float sd = max(dot(d, sunDir), 0.0);
  // warm glow around the sun, stronger near the horizon
  // a small, clean sun with only a faint ring round it (no big glow); hidden behind cloud on grey days
  col += sunCol * pow(sd, 160.0) * 0.25 * (1.0 - cover);
  col += sunCol * smoothstep(0.9993, 0.99965, sd) * 18.0 * (1.0 - cover);
  // clouds on a virtual plane
  if (d.y > 0.0) {
    vec2 uv = d.xz / (d.y + 0.08) * 1.4 + vec2(time * 0.004, 0.0);
    float c = fbm(uv * 0.9);
    c = smoothstep(0.58 - cover * 0.5, 0.92 - cover * 0.3, c) * smoothstep(0.02, 0.25, d.y);
    vec3 cloudLit = mix(vec3(0.72,0.74,0.80), sunCol * 1.25, (pow(sd, 4.0) * 0.8 + 0.25) * (1.0 - cover));
    cloudLit = mix(cloudLit, vec3(0.55,0.57,0.61), cover * 0.7);
    col = mix(col, cloudLit, c * (0.6 + cover * 0.38));
  }
  // below horizon: hazy ground colour (mostly hidden by terrain)
  if (d.y < 0.0) col = mix(horizon * 0.9, vec3(0.32,0.34,0.26), smoothstep(0.0, -0.08, d.y));
  gl_FragColor = vec4(col, 1.0);
}`;

export function createSky(scene: Scene, sunDir: Vector3): Mesh {
  const sky = MeshBuilder.CreateSphere('skyDome', { diameter: 5000, segments: 24, sideOrientation: Mesh.BACKSIDE }, scene);
  const mat = new ShaderMaterial('skyMat', scene, { vertex: 'sky', fragment: 'sky' }, {
    attributes: ['position'], uniforms: ['worldViewProjection', 'sunDir', 'zenith', 'horizon', 'sunCol', 'time', 'cover'],
  });
  const toSun = sunDir.scale(-1).normalize();
  mat.setVector3('sunDir', toSun);
  mat.setColor3('zenith', new Color3(0.16, 0.36, 0.68));
  mat.setColor3('horizon', new Color3(0.68, 0.75, 0.83));
  mat.setColor3('sunCol', new Color3(1.0, 0.92, 0.80));
  mat.setFloat('cover', 0);
  mat.backFaceCulling = false;
  mat.disableDepthWrite = true;
  let t = 0;
  scene.onBeforeRenderObservable.add(() => { t += scene.getEngine().getDeltaTime() / 1000; mat.setFloat('time', t); });
  sky.material = mat;
  sky.infiniteDistance = true;
  sky.isPickable = false;
  sky.applyFog = false;
  sky.renderingGroupId = 0;
  return sky;
}
