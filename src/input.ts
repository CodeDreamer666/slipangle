// Keyboard (WASD + arrows) and Gamepad API input with smoothing for keyboard steering.
/** Seconds a held steering key takes to reach full lock at low speed, the extra time it takes at 250 km/h and above,
 *  the seconds to come back to straight, and the curve that keeps the start of a press gentle. */
export const STEER_IN = 0.12, STEER_IN_FAST = 0.16, STEER_OUT = 0.08, STEER_CURVE = 1.4;
/** Seconds W and S must be held together before it counts as a drift instead of braking. */
export const BOTH_HOLD = 0.25;
const ramp = (v: number, to: number, dt: number, tUp: number, tDown: number) =>
  to > v ? Math.min(to, v + dt / tUp) : Math.max(to, v - dt / tDown);

export interface InputState { throttle: number; brake: number; steer: number; drift?: boolean; }

export class Input {
  private keys = new Set<string>();
  /** Keys held through the on-screen touch buttons, kept apart so a lost keyup can't get stuck. */
  private touchKeys = new Set<string>();
  private kbSteer = 0; private kbThr = 0; private kbBrk = 0;
  /** How long W and S (or both triggers) have been held together. */
  private bothT = 0; private padBothT = 0;
  state: InputState = { throttle: 0, brake: 0, steer: 0 };
  usingPad = false;
  /** True while the look-back key (B) or the gamepad's left bumper is held. */
  lookBack = false;
  onPress: ((code: string) => void) | null = null;
  private padPrev: boolean[] = [];

  constructor() {
    addEventListener('keydown', e => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
      if (!this.keys.has(e.code)) this.onPress?.(e.code);
      this.keys.add(e.code); this.usingPad = false;
    });
    addEventListener('keyup', e => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
  }

  private k(...codes: string[]) { return codes.some(c => this.keys.has(c) || this.touchKeys.has(c)); }

  /** An on-screen button went down or up: it acts like holding that key. */
  touch(code: string, down: boolean) {
    if (down) { if (!this.touchKeys.has(code)) this.onPress?.(code); this.touchKeys.add(code); this.usingPad = false; }
    else this.touchKeys.delete(code);
  }

  update(dt: number, speedKmh: number) {
    const gas = this.k('KeyW', 'ArrowUp'), brakeKey = this.k('KeyS', 'ArrowDown');
    const left = this.k('KeyA', 'ArrowLeft'), right = this.k('KeyD', 'ArrowRight');
    const target = (right ? 1 : 0) - (left ? 1 : 0);
    // Keyboard steering works like turning a real wheel, not a switch. A held key turns the wheel in over STEER_IN
    // seconds (longer at high speed, where a small input already moves the car a lot), so a quick tap is a small
    // correction and a long press is a full turn. Letting go, or pressing the other way, brings it back fast.
    const hi = Math.min(1, Math.max(0, speedKmh) / 250);
    const tIn = STEER_IN + STEER_IN_FAST * hi;
    const x = this.kbSteer;
    if (target !== 0 && (x === 0 || Math.sign(target) === Math.sign(x))) this.kbSteer = target * Math.min(1, Math.abs(x) + dt / tIn);
    else {
      const back = Math.max(0, Math.abs(x) - dt / STEER_OUT);
      // pressing the other way: once the wheel is straight, the rest of this step already turns it the new way
      this.kbSteer = back > 0 || target === 0 ? Math.sign(x) * back : target * Math.min(1, (dt - Math.abs(x) * STEER_OUT) / tIn);
    }
    // the first part of a press turns gently and the last part turns hard (fine corrections, full lock still there)
    let steer = Math.sign(this.kbSteer) * Math.pow(Math.abs(this.kbSteer), STEER_CURVE);
    // gas and brake come in over a few hundredths of a second instead of jumping, so a press never jolts the car
    this.kbThr = ramp(this.kbThr, gas ? 1 : 0, dt, 0.12, 0.06);
    this.kbBrk = ramp(this.kbBrk, brakeKey ? 1 : 0, dt, 0.08, 0.05);
    let thr = this.kbThr, brk = this.kbBrk;
    // Drift: hold Space while steering, or hold W and S together for a moment. A short overlap of W and S (moving
    // from gas to brake) is just braking, so the car never slides by surprise at the end of a straight.
    let driftKey = this.k('Space');
    this.bothT = gas && brakeKey ? this.bothT + dt : 0;
    let bothHeld = this.bothT >= BOTH_HOLD;
    let back = this.k('KeyB');
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) {
      if (!p || !p.connected) continue;
      const ax = p.axes[0] ?? 0;
      const dz = 0.08;
      const sx = Math.abs(ax) < dz ? 0 : Math.sign(ax) * ((Math.abs(ax) - dz) / (1 - dz));
      const rt = p.buttons[7]?.value ?? 0, lt = p.buttons[6]?.value ?? 0;
      if (p.buttons[5]?.pressed) driftKey = true; // RB held: drift
      const a = p.buttons[0]?.pressed ? 1 : 0, x = p.buttons[2]?.pressed ? 1 : 0;
      if (Math.abs(sx) > 0.02 || rt > 0.02 || lt > 0.02 || a || x) this.usingPad = true;
      if (this.usingPad) {
        steer = Math.sign(sx) * Math.pow(Math.abs(sx), 1.6);
        thr = Math.max(thr, rt, a); brk = Math.max(brk, lt, x);
        this.padBothT = rt > 0.5 && lt > 0.5 ? this.padBothT + dt : 0;
        if (this.padBothT >= BOTH_HOLD) bothHeld = true;
      }
      if (p.buttons[4]?.pressed) back = true; // LB held: look behind
      // buttons: 3 (Y) = restart, 9 (Start) = pause, 1 (B) = camera
      const map: Record<number, string> = { 3: 'KeyR', 9: 'Escape', 1: 'KeyC' };
      for (const bi of Object.keys(map).map(Number)) {
        const pr = !!p.buttons[bi]?.pressed;
        if (pr && !this.padPrev[bi]) this.onPress?.(map[bi]);
        this.padPrev[bi] = pr;
      }
      break;
    }
    this.lookBack = back;
    this.state.drift = (driftKey || bothHeld) && Math.abs(steer) > 0.2;
    // Space drifts with or without gas; it never brakes
    if (driftKey && !bothHeld && !brakeKey) brk = 0;
    this.state.throttle = thr; this.state.brake = brk; this.state.steer = Math.max(-1, Math.min(1, steer));
  }
  reset() { this.kbSteer = this.kbThr = this.kbBrk = this.bothT = this.padBothT = 0; this.keys.clear(); }
}
