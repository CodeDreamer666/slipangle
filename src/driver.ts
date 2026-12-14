// Simple autopilot used for the attract camera and for automated tests: follows the centre line with a speed profile.
import { Vector3 } from '@babylonjs/core';
import { Track } from './track';
import { Inputs } from './vehicle';

export class AutoDriver {
  vmax: Float32Array;
  constructor(public T: Track, public pace = 0.92) {
    const n = T.n, g = 9.81, mu = 1.55 * pace;
    const kA = 1.225 * 4.6 / (2 * 800);
    const v = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let k = 0; for (let j = -4; j <= 4; j++) k = Math.max(k, Math.abs(T.curv[(i + j + n) % n]));
      const den = k - mu * kA;
      v[i] = Math.min(den <= 1e-5 ? 95 : Math.min(95, Math.sqrt(mu * g / den)), Math.sqrt(32 * pace / Math.max(k, 1e-6)));
    }
    // braking (backwards) and acceleration (forwards) passes, two laps to wrap around
    for (let pass = 0; pass < 2; pass++) for (let s = 2 * n - 1; s >= 0; s--) {
      const i = s % n, j = (i + 1) % n; const ds = 2.0;
      const dec = (mu * (g + kA * v[j] * v[j] * 1.0) * 0.82) + 0.0008 * v[j] * v[j];
      v[i] = Math.min(v[i], Math.sqrt(v[j] * v[j] + 2 * dec * ds));
    }
    for (let pass = 0; pass < 2; pass++) for (let s = 0; s < 2 * n; s++) {
      const i = s % n, j = (i + 1) % n; const ds = 2.0;
      const acc = Math.min(mu * g * 0.6, 700000 / (800 * Math.max(v[i], 5))) - 0.0008 * v[i] * v[i];
      v[j] = Math.min(v[j], Math.sqrt(v[i] * v[i] + 2 * Math.max(0.3, acc) * ds));
    }
    this.vmax = v;
  }
  drive(pos: Vector3, fwd: Vector3, speed: number, hint: number, out: Inputs): number {
    const T = this.T;
    const q = T.query(pos.x, pos.z, hint);
    const L = 9 + speed * 0.42;
    const s = T.sample(q.d + L);
    const ci = s.i;
    const lat = Math.max(-3.8, Math.min(3.8, T.curv[(ci + 4) % T.n] * 700));
    const tx = s.x - s.tz * lat, tz = s.z + s.tx * lat;
    const dx = tx - pos.x, dz = tz - pos.z;
    const fh = Math.atan2(fwd.x, fwd.z), th = Math.atan2(dx, dz);
    let a = th - fh; a = Math.atan2(Math.sin(a), Math.cos(a));
    out.steer = Math.max(-1, Math.min(1, a * 3.2 * (1 + speed / 60)));
    const target = this.vmax[(q.i + Math.round(speed * 0.12)) % T.n];
    const e = target - speed;
    out.throttle = e > 0 ? Math.min(1, e * 0.5 + 0.3) : 0;
    out.brake = e < -1.5 ? Math.min(1, -e * 0.12) : 0;
    return q.i;
  }
}
