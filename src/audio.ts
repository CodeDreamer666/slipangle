// Synthesized engine, tyre squeal and impact sounds (WebAudio, no audio files).
export class Sound {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private oscs: OscillatorNode[] = [];
  private engGain!: GainNode;
  private filt!: BiquadFilterNode;
  private squealGain!: GainNode; private squealOsc!: OscillatorNode;
  private noiseBuf!: AudioBuffer;
  muted = false;
  start() {
    if (this.ctx) { this.ctx.resume().catch(() => { /* audio blocked */ }); return; }
    // iPhone: play as game sound, so the ring/silent switch doesn't mute it (Safari 17 and later)
    try { const as = (navigator as any).audioSession; if (as) as.type = 'playback'; } catch { /* older browser */ }
    try { this.ctx = new AudioContext(); } catch { return; }
    const c = this.ctx;
    // loud enough at normal device volume: a high master gain into a compressor/limiter, so crashes don't clip
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -10; comp.knee.value = 6; comp.ratio.value = 12; comp.attack.value = 0.003; comp.release.value = 0.15;
    comp.connect(c.destination);
    this.master = c.createGain(); this.master.gain.value = 1.6; this.master.connect(comp);
    this.filt = c.createBiquadFilter(); this.filt.type = 'lowpass'; this.filt.frequency.value = 1800; this.filt.Q.value = 2;
    this.engGain = c.createGain(); this.engGain.gain.value = 0.0;
    this.filt.connect(this.engGain); this.engGain.connect(this.master);
    const mix: [OscillatorType, number, number][] = [['sawtooth', 1, 0.35], ['sawtooth', 2, 0.18], ['square', 0.5, 0.12], ['triangle', 4, 0.06]];
    for (const [type, mul, g] of mix) {
      const o = c.createOscillator(); o.type = type; o.frequency.value = 100 * mul;
      const gg = c.createGain(); gg.gain.value = g; o.connect(gg); gg.connect(this.filt); o.start();
      (o as any)._mul = mul; this.oscs.push(o);
    }
    this.squealOsc = c.createOscillator(); this.squealOsc.type = 'triangle'; this.squealOsc.frequency.value = 900;
    const sf = c.createBiquadFilter(); sf.type = 'bandpass'; sf.frequency.value = 1100; sf.Q.value = 6;
    this.squealGain = c.createGain(); this.squealGain.gain.value = 0;
    this.squealOsc.connect(sf); sf.connect(this.squealGain); this.squealGain.connect(this.master); this.squealOsc.start();
    this.noiseBuf = c.createBuffer(1, c.sampleRate, c.sampleRate);
    const d = this.noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  update(rpm: number, throttle: number, squeal: number, active: boolean) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    // 4-stroke V6-ish: firing frequency = rpm/60 * 3
    const f = Math.max(30, rpm / 60 * 3);
    for (const o of this.oscs) o.frequency.setTargetAtTime(f * (o as any)._mul * 0.5, t, 0.02);
    this.filt.frequency.setTargetAtTime(600 + throttle * 2600 + rpm * 0.12, t, 0.05);
    this.engGain.gain.setTargetAtTime(active && !this.muted ? 0.22 + throttle * 0.38 : 0, t, 0.08);
    this.squealGain.gain.setTargetAtTime(active && !this.muted ? Math.min(0.2, squeal * 0.2) : 0, t, 0.05);
    this.squealOsc.frequency.setTargetAtTime(850 + squeal * 250, t, 0.1);
  }
  crash(strength: number) {
    if (!this.ctx || this.muted) return;
    const c = this.ctx; const src = c.createBufferSource(); src.buffer = this.noiseBuf;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 700 + Math.min(3000, strength * 150);
    const g = c.createGain(); const t = c.currentTime;
    g.gain.setValueAtTime(Math.min(1.2, 0.25 + strength * 0.05), t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.6 + Math.min(0.8, strength * 0.03));
    src.connect(lp); lp.connect(g); g.connect(this.master); src.start(); src.stop(t + 1.6);
  }
  scrape(level: number) {
    if (!this.ctx || this.muted || level <= 0 || Math.random() > 0.25) return;
    const c = this.ctx; const src = c.createBufferSource(); src.buffer = this.noiseBuf;
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2500;
    const g = c.createGain(); const t = c.currentTime; g.gain.setValueAtTime(0.1 * level, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    src.connect(hp); hp.connect(g); g.connect(this.master); src.start(t, Math.random() * 0.5); src.stop(t + 0.15);
  }
}
