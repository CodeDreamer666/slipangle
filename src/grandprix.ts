// The Grand Prix: 20 real circuits in a row, 2 laps each. You have 20 tyre sets for the whole Grand Prix (one per
// race) and 4 repairs. Every race pays points and money; at the end, total points decide your place, which pays a
// prize. Money buys upgrades. Everything here is saved in localStorage, so a Grand Prix can go on another day.
import { REAL_CIRCUITS } from './circuitData';
import { DRIVERS } from './teams';

export type Weather = 'dry' | 'damp' | 'wet';
export type TyreId = 'soft' | 'medium' | 'hard' | 'inter' | 'wet';
export type UpgradeId = 'engine' | 'aero' | 'brakes' | 'gearbox';

export const GP_LAPS = 2;
export const GP_REPAIRS = 4;

/** Grip of each tyre in each weather, against a medium tyre on a dry track (1). As in F1: the soft is the fastest
 *  dry tyre and the hard the slowest; the intermediate is best on a damp track and the full wet in heavy rain.
 *  A slick in the rain, or a rain tyre in the dry, is a big loss. */
export const TYRES: { id: TyreId; name: string; short: string; colour: string; stock: number; grip: Record<Weather, number> }[] = [
  { id: 'soft', name: 'Soft', short: 'S', colour: '#e3241b', stock: 4, grip: { dry: 1.045, damp: 0.80, wet: 0.64 } },
  { id: 'medium', name: 'Medium', short: 'M', colour: '#ffc20e', stock: 6, grip: { dry: 1.0, damp: 0.78, wet: 0.62 } },
  { id: 'hard', name: 'Hard', short: 'H', colour: '#f4f4f2', stock: 6, grip: { dry: 0.965, damp: 0.76, wet: 0.60 } },
  { id: 'inter', name: 'Intermediate', short: 'I', colour: '#1a9e50', stock: 2, grip: { dry: 0.88, damp: 0.95, wet: 0.84 } },
  { id: 'wet', name: 'Full wet', short: 'W', colour: '#2f6fe4', stock: 2, grip: { dry: 0.80, damp: 0.89, wet: 0.92 } },
];
export const tyre = (id: TyreId) => TYRES.find(t => t.id === id)!;
export const WEATHER_NAME: Record<Weather, string> = { dry: 'Dry', damp: 'Damp', wet: 'Rain' };

export const POINTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];
/** Prize money per race by finishing place, in thousands of dollars. */
export const RACE_MONEY = [1000, 800, 680, 580, 500, 440, 390, 350, 310, 280, 250, 230, 210, 190, 170, 150, 130, 110, 90, 70];
/** Prize at the end of the Grand Prix by final place, in thousands of dollars. */
export const FINAL_PRIZE = [10000, 7000, 5200, 4200, 3400, 2800, 2300, 1900, 1600, 1350, 1150, 1000, 850, 720, 600, 500, 400, 300, 200, 100];
export const START_MONEY = 1500;

export const UPGRADES: { id: UpgradeId; name: string; what: string; cost: number[] }[] = [
  { id: 'engine', name: 'Engine', what: 'More power: quicker out of corners and down the straights.', cost: [1200, 2400, 4200] },
  { id: 'aero', name: 'Aero', what: 'More downforce and a little less drag: faster through fast corners.', cost: [1200, 2400, 4200] },
  { id: 'brakes', name: 'Brakes', what: 'Stronger brakes: stop later into slow corners.', cost: [800, 1600, 3000] },
  { id: 'gearbox', name: 'Gearbox', what: 'Quicker gear changes: less drive lost on each shift.', cost: [600, 1200, 2200] },
];
/** What each upgrade level does to the car. */
export function upgradeEffect(u: Record<UpgradeId, number>) {
  return {
    powerMul: 1 + 0.035 * u.engine,
    downMul: 1 + 0.04 * u.aero, dragUp: 1 - 0.015 * u.aero,
    brakeMul: 1 + 0.10 * u.brakes,
    shiftDip: 0.7 + 0.09 * u.gearbox,
  };
}

export interface RoundResult { order: number[]; myPos: number; tyre: TyreId; points: number; money: number; }
export interface GPState {
  v: 1;
  round: number;                       // 0..19, the next race to run (20 = finished)
  calendar: { circuit: string; weather: Weather }[];
  points: number[];                    // per driver (DRIVERS index)
  money: number;                       // thousands of dollars
  tyres: Record<TyreId, number>;       // sets left
  repairs: number;                     // repairs left
  upgrades: Record<UpgradeId, number>; // level 0..3
  results: RoundResult[];
  pick: { tyre: TyreId; repair: boolean } | null;   // chosen for the next race
  finalPaid: boolean;
}

const KEY = 'slipangle.gp.v1';

/** A new Grand Prix: the 20 real circuits in calendar order, each with its weather fixed from the start. 3 damp and
 *  2 rain rounds, so there are more wet rounds than wet-weather tyres, and the soft tyres must be saved for the
 *  races where they count most. */
export function newGP(): GPState {
  const n = REAL_CIRCUITS.length;
  const weather: Weather[] = Array(n).fill('dry');
  const slots = [...Array(n).keys()].slice(1);     // the first round is always dry
  for (let i = slots.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [slots[i], slots[j]] = [slots[j], slots[i]]; }
  slots.slice(0, 3).forEach(k => { weather[k] = 'damp'; });
  slots.slice(3, 5).forEach(k => { weather[k] = 'wet'; });
  const tyres = {} as Record<TyreId, number>; for (const t of TYRES) tyres[t.id] = t.stock;
  return {
    v: 1, round: 0, calendar: REAL_CIRCUITS.map((c, k) => ({ circuit: c.id, weather: weather[k] })),
    points: DRIVERS.map(() => 0), money: START_MONEY, tyres, repairs: GP_REPAIRS,
    upgrades: { engine: 0, aero: 0, brakes: 0, gearbox: 0 }, results: [], pick: null, finalPaid: false,
  };
}
export function loadGP(): GPState | null {
  try { const g = JSON.parse(localStorage.getItem(KEY) || 'null'); return g && g.v === 1 && Array.isArray(g.calendar) ? g : null; } catch { return null; }
}
export function saveGP(g: GPState) { try { localStorage.setItem(KEY, JSON.stringify(g)); } catch { /* storage blocked */ } }

/** Championship order: most points first; on equal points, more wins, then more second places, and so on. */
export function standings(g: GPState): number[] {
  const count = (d: number, p: number) => g.results.filter(r => r.order[p] === d).length;
  return DRIVERS.map((_, i) => i).sort((a, b) => {
    if (g.points[b] !== g.points[a]) return g.points[b] - g.points[a];
    for (let p = 0; p < 20; p++) { const d = count(b, p) - count(a, p); if (d) return d; }
    return a - b;
  });
}

/** The tyre an AI driver fits: the best one for the weather, with some drivers on a slower dry tyre. */
export function aiTyre(w: Weather, seed: number): TyreId {
  if (w === 'damp') return 'inter';
  if (w === 'wet') return 'wet';
  const f = Math.abs((Math.sin(seed * 78.233) * 43758.5453) % 1);
  return f < 0.45 ? 'soft' : f < 0.85 ? 'medium' : 'hard';
}

export const money = (k: number) => k >= 1000 ? `$${(k / 1000).toFixed(2)}M` : `$${Math.round(k)}k`;
