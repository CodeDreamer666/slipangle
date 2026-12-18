// Tyres and track conditions: the one place where tyre grip is worked out, for the player and the AI alike.
// There is no tyre wear, no pit stop and no tyre temperature model: grip depends only on the compound, the track
// temperature and how wet the track is. Every number here is a balancing value, kept in one table so it can be tuned
// after playtesting. No DOM and no Babylon here, so the tests run it directly.

export type TyreId = 'soft' | 'medium' | 'hard' | 'inter' | 'wet';
export type TempBand = 'cold' | 'moderate' | 'hot';
export type Wetness = 'dry' | 'slight' | 'damp' | 'wet' | 'vwet';

export interface Conditions { temp: number; band: TempBand; wet: Wetness; }

export const TEMP_BANDS: TempBand[] = ['cold', 'moderate', 'hot'];
export const WETNESS: Wetness[] = ['dry', 'slight', 'damp', 'wet', 'vwet'];

export const TEMP_NAME: Record<TempBand, string> = { cold: 'Cold', moderate: 'Moderate', hot: 'Hot' };
export const WET_NAME: Record<Wetness, string> = { dry: 'Dry', slight: 'Slightly wet', damp: 'Damp', wet: 'Wet', vwet: 'Very wet' };

/** Grip of a dry compound (soft, medium, hard) at each track temperature, on a dry track. */
export const DRY_TEMP_GRIP: Record<'soft' | 'medium' | 'hard', Record<TempBand, number>> = {
  soft: { cold: 1.05, moderate: 1.02, hot: 0.96 },
  medium: { cold: 1.00, moderate: 1.04, hot: 1.01 },
  hard: { cold: 0.96, moderate: 1.00, hot: 1.05 },
};
/** Grip on each wetness level. The dry compounds share one row and multiply it by their temperature grip; the
 *  intermediate and the full wet use their row as it is. */
export const WET_GRIP: Record<'dry' | 'inter' | 'wet', Record<Wetness, number>> = {
  dry: { dry: 1.00, slight: 0.93, damp: 0.78, wet: 0.62, vwet: 0.45 },
  inter: { dry: 0.88, slight: 0.92, damp: 0.95, wet: 0.84, vwet: 0.70 },
  wet: { dry: 0.80, slight: 0.85, damp: 0.89, wet: 0.92, vwet: 0.90 },
};

export interface TyreInfo { id: TyreId; name: string; short: string; colour: string; stock: number; dry: boolean; }
/** The compounds, with the sets each driver gets for a whole Grand Prix (20 in all, one per race). */
export const TYRES: TyreInfo[] = [
  { id: 'soft', name: 'Soft', short: 'S', colour: '#e3241b', stock: 4, dry: true },
  { id: 'medium', name: 'Medium', short: 'M', colour: '#ffc20e', stock: 6, dry: true },
  { id: 'hard', name: 'Hard', short: 'H', colour: '#f4f4f2', stock: 6, dry: true },
  { id: 'inter', name: 'Intermediate', short: 'I', colour: '#1a9e50', stock: 2, dry: false },
  { id: 'wet', name: 'Full wet', short: 'W', colour: '#2f6fe4', stock: 2, dry: false },
];
export const TYRE_IDS = TYRES.map(t => t.id);
export const tyre = (id: TyreId) => TYRES.find(t => t.id === id)!;

/** Grip multiplier of a compound in these conditions (1 = the car's normal grip). Used for every car. */
export function tyreGrip(id: TyreId, c: Pick<Conditions, 'band' | 'wet'>): number {
  if (id === 'inter' || id === 'wet') return WET_GRIP[id][c.wet];
  return DRY_TEMP_GRIP[id][c.band] * WET_GRIP.dry[c.wet];
}

/** The compound with the most grip in these conditions, out of the ones with sets left (all of them if no stock is
 *  given). On equal grip the one with more sets left wins. null when no sets are left at all. */
export function bestTyre(c: Pick<Conditions, 'band' | 'wet'>, stock?: Record<TyreId, number>): TyreId | null {
  let best: TyreId | null = null, bg = -1;
  for (const t of TYRES) {
    if (stock && !(stock[t.id] > 0)) continue;
    const g = tyreGrip(t.id, c);
    if (g > bg + 1e-9 || (Math.abs(g - bg) < 1e-9 && stock && best && stock[t.id] > stock[best])) { best = t.id; bg = g; }
  }
  return best;
}

export const fullStock = (): Record<TyreId, number> => {
  const s = {} as Record<TyreId, number>; for (const t of TYRES) s[t.id] = t.stock; return s;
};

// ---------------- track temperature

/** Each circuit has a temperature profile: the chance of a cold, moderate or hot race there. A gameplay setting, not
 *  real weather data. */
export const TEMP_PROFILES: Record<TempBand, Record<TempBand, number>> = {
  cold: { cold: 0.60, moderate: 0.30, hot: 0.10 },
  moderate: { cold: 0.20, moderate: 0.50, hot: 0.30 },
  hot: { cold: 0.05, moderate: 0.25, hot: 0.70 },
};
export const CIRCUIT_PROFILE: Record<string, TempBand> = {
  britain: 'cold', belgium: 'cold', austria: 'cold', canada: 'cold', netherlands: 'cold', china: 'cold',
  australia: 'moderate', monaco: 'moderate', spain: 'moderate', hungary: 'moderate', italy: 'moderate', azerbaijan: 'moderate', brazil: 'moderate',
  bahrain: 'hot', saudi: 'hot', singapore: 'hot', qatar: 'hot', uae: 'hot', mexico: 'hot', usa: 'hot',
};
/** Track temperature range of each band, in °C (inclusive). */
export const TEMP_RANGE: Record<TempBand, [number, number]> = { cold: [15, 24], moderate: [25, 34], hot: [35, 49] };

export function bandOf(temp: number): TempBand {
  return temp < TEMP_RANGE.moderate[0] ? 'cold' : temp < TEMP_RANGE.hot[0] ? 'moderate' : 'hot';
}

/** Draws a track temperature for a circuit from its profile. rnd gives numbers in [0, 1). */
export function rollTemp(circuit: string, rnd: () => number): { temp: number; band: TempBand } {
  const p = TEMP_PROFILES[CIRCUIT_PROFILE[circuit] ?? 'moderate'];
  const r = rnd();
  const band: TempBand = r < p.cold ? 'cold' : r < p.cold + p.moderate ? 'moderate' : 'hot';
  const [lo, hi] = TEMP_RANGE[band];
  return { temp: lo + Math.floor(rnd() * (hi - lo + 1)), band };
}

// ---------------- track wetness

/** How many races of a 20-race Grand Prix are not dry. */
export const NON_DRY_RACES = 5;

/** Wetness for a whole calendar: NON_DRY_RACES non-dry races (never the first one), using every non-dry level at least
 *  once when there is room, the rest dry. */
export function rollWetness(n: number, rnd: () => number): Wetness[] {
  const out: Wetness[] = Array(n).fill('dry');
  const slots = [...Array(n).keys()].slice(1);
  for (let i = slots.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [slots[i], slots[j]] = [slots[j], slots[i]]; }
  const levels: Wetness[] = ['slight', 'damp', 'wet', 'vwet'];
  const pick: Wetness[] = [];
  for (let k = 0; k < Math.min(NON_DRY_RACES, slots.length); k++) pick.push(k < levels.length ? levels[k] : levels[Math.floor(rnd() * levels.length)]);
  pick.forEach((w, k) => { out[slots[k]] = w; });
  return out;
}

/** Conditions for every round of a new Grand Prix. They are saved with it, so they never change on a reload. */
export function rollCalendar(circuits: string[], rnd: () => number = Math.random): Conditions[] {
  const wet = rollWetness(circuits.length, rnd);
  return circuits.map((c, k) => ({ ...rollTemp(c, rnd), wet: wet[k] }));
}

/** A seeded random source (mulberry32), for repeatable tests and for upgrading old saves. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** The look of the sky and road for a wetness level: the sky preset (3 kinds) and how wet the road looks (0 to 1). */
export function wetLook(w: Wetness): { sky: 'dry' | 'damp' | 'wet'; road: number } {
  return { dry: { sky: 'dry', road: 0 }, slight: { sky: 'damp', road: 0.25 }, damp: { sky: 'damp', road: 0.5 }, wet: { sky: 'wet', road: 0.8 }, vwet: { sky: 'wet', road: 1 } }[w] as any;
}

/** Old saves had three kinds of weather. */
export function wetFromOld(w: string): Wetness { return w === 'wet' ? 'wet' : w === 'damp' ? 'damp' : 'dry'; }

/** Grip as a percentage for the screen. */
export const gripPct = (g: number) => Math.round(g * 1000) / 10;
