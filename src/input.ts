// Keyboard (WASD + arrows) and Gamepad API input with smoothing for keyboard steering.
export interface InputState { throttle: number; brake: number; steer: number; }

export class Input {
  private keys = new Set<string>();
  /** Keys held through the on-screen touch buttons, kept apart so a lost keyup can't get stuck. */
  private touchKeys = new Set<string>();
  private kbSteer = 0;
  state: InputState = { throttle: 0, brake: 0, steer: 0 };
  usingPad = false;
  /** True while the look-back key (B) or the gamepad's left bumper is held. */
  lookBack = false;
  /** True while the overtake boost is held: E or Shift, or the gamepad's right bumper. */
  boost = false;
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
    let thr = this.k('KeyW', 'ArrowUp') ? 1 : 0;
    let brk = this.k('KeyS', 'ArrowDown', 'Space') ? 1 : 0;
    const left = this.k('KeyA', 'ArrowLeft'), right = this.k('KeyD', 'ArrowRight');
    const target = (right ? 1 : 0) - (left ? 1 : 0);
    // keyboard steering reaches full lock in under 0.1 s (a little gentler at high speed so it stays drivable),
    // and returns to centre even faster
    const rate = (target === 0 || Math.sign(target) !== Math.sign(this.kbSteer) ? 20 : 14) / (1 + speedKmh / 600);
    this.kbSteer += Math.max(-rate * dt, Math.min(rate * dt, target - this.kbSteer));
    // on the keyboard the brake wins: holding W and S together brakes cleanly instead of fighting the engine
    if (brk && thr) thr = 0;
    let steer = this.kbSteer;
    let back = this.k('KeyB');
    let boost = this.k('KeyE', 'ShiftLeft', 'ShiftRight');
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) {
      if (!p || !p.connected) continue;
      const ax = p.axes[0] ?? 0;
      const dz = 0.08;
      const sx = Math.abs(ax) < dz ? 0 : Math.sign(ax) * ((Math.abs(ax) - dz) / (1 - dz));
      const rt = p.buttons[7]?.value ?? 0, lt = p.buttons[6]?.value ?? 0;
      const a = p.buttons[0]?.pressed ? 1 : 0, x = p.buttons[2]?.pressed ? 1 : 0;
      if (Math.abs(sx) > 0.02 || rt > 0.02 || lt > 0.02 || a || x) this.usingPad = true;
      if (this.usingPad) {
        steer = Math.sign(sx) * Math.pow(Math.abs(sx), 1.6);
        thr = Math.max(thr, rt, a); brk = Math.max(brk, lt, x);
      }
      if (p.buttons[4]?.pressed) back = true; // LB held: look behind
      if (p.buttons[5]?.pressed) boost = true; // RB held: overtake boost
      // buttons: 3 (Y) = restart, 9 (Start) = pause, 1 (B) = camera
      const map: Record<number, string> = { 3: 'KeyR', 9: 'Escape', 1: 'KeyC' };
      for (const bi of Object.keys(map).map(Number)) {
        const pr = !!p.buttons[bi]?.pressed;
        if (pr && !this.padPrev[bi]) this.onPress?.(map[bi]);
        this.padPrev[bi] = pr;
      }
      break;
    }
    this.lookBack = back; this.boost = boost;
    this.state.throttle = thr; this.state.brake = brk; this.state.steer = Math.max(-1, Math.min(1, steer));
  }
  reset() { this.kbSteer = 0; this.keys.clear(); }
}
