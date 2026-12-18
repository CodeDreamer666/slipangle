// The Grand Prix: 20 real circuits in a row, 2 laps each. Every driver, you and the 19 AI drivers alike, has 20 tyre
// sets for the whole Grand Prix (one per race), 4 repairs, $1.5M to start with, and buys upgrades with the prize
// money. Each round has a track temperature and a wetness, rolled when the Grand Prix starts and saved with it.
// Total points decide the final places, which pay a prize. Everything is saved in localStorage, so a Grand Prix can
// go on another day.
import { REAL_CIRCUITS } from './circuitData';
import { DRIVERS } from './teams';
import { traits } from './personality';
import { Conditions, TyreId, fullStock, rollCalendar, seeded, rollTemp, wetFromOld, bestTyre, TYRES } from './tyres';
import { Resources, UpgradeId, UPGRADES, planTyres, planRepair, planUpgrades, urgency, useRaceResources, ChampContext } from './aiStrategy';

export type { TyreId } from './tyres';
export type { UpgradeId } from './aiStrategy';
export { UPGRADES } from './aiStrategy';

export const GP_LAPS = 2;
export const GP_REPAIRS = 4;

export const POINTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];
/** Prize money per race by finishing place, in thousands of dollars. */
export const RACE_MONEY = [1000, 800, 680, 580, 500, 440, 390, 350, 310, 280, 250, 230, 210, 190, 170, 150, 130, 110, 90, 70];
/** Prize at the end of the Grand Prix by final place, in thousands of dollars. */
export const FINAL_PRIZE = [10000, 7000, 5200, 4200, 3400, 2800, 2300, 1900, 1600, 1350, 1150, 1000, 850, 720, 600, 500, 400, 300, 200, 100];
export const START_MONEY = 1500;

/** What each upgrade level does to the car. */
export function upgradeEffect(u: Record<UpgradeId, number>) {
  return {
    powerMul: 1 + 0.035 * u.engine,
    downMul: 1 + 0.04 * u.aero, dragUp: 1 - 0.015 * u.aero,
    brakeMul: 1 + 0.10 * u.brakes,
    shiftDip: 0.7 + 0.09 * u.gearbox,
  };
}
export const NO_UPGRADES = (): Record<UpgradeId, number> => ({ engine: 0, aero: 0, brakes: 0, gearbox: 0 });

export interface RacePick { tyre: TyreId; repair: boolean; }
export interface RoundResult { order: number[]; myPos: number; tyre: TyreId; points: number; money: number; out?: number[]; }
export interface Round extends Conditions { circuit: string; }
/** One AI driver's own championship: the same resources as the player, plus what it earned and its pick. */
export interface AIRes extends Resources { earnings: number; pick: RacePick | null; }
export interface GPState extends Resources {
  v: 2;
  round: number;                       // 0..19, the next race to run (20 = finished)
  calendar: Round[];
  points: number[];                    // per driver (DRIVERS index)
  results: RoundResult[];
  pick: RacePick | null;                   // the player's choice for the next race
  finalPaid: boolean;
  /** per driver (DRIVERS index); index 0 is the player, whose resources are the top-level fields */
  ai: (AIRes | null)[];
}

const KEY = 'slipangle.gp.v1';

const freshAI = (): AIRes => ({ money: START_MONEY, tyres: fullStock(), repairs: GP_REPAIRS, upgrades: NO_UPGRADES(), earnings: 0, pick: null });

/** A new Grand Prix: the 20 real circuits in calendar order, each with its track temperature and wetness fixed from
 *  the start (15 dry rounds and 5 that are not). */
export function newGP(rnd: () => number = Math.random): GPState {
  const ids = REAL_CIRCUITS.map(c => c.id);
  const cond = rollCalendar(ids, rnd);
  return {
    v: 2, round: 0, calendar: ids.map((circuit, k) => ({ circuit, ...cond[k] })),
    points: DRIVERS.map(() => 0), money: START_MONEY, tyres: fullStock(), repairs: GP_REPAIRS,
    upgrades: NO_UPGRADES(), results: [], pick: null, finalPaid: false,
    ai: DRIVERS.map((_, i) => (i === 0 ? null : freshAI())),
  };
}

/** Bring a saved Grand Prix up to date. Saves from before the tyre redesign had three kinds of weather and no AI
 *  resources: the wetness is kept, a temperature is rolled once (from the circuit, so it is the same every time) and
 *  each AI driver gets the money its past results paid, the tyre sets those rounds used and upgrades bought with it. */
export function migrateGP(g: any): GPState | null {
  if (!g || !Array.isArray(g.calendar)) return null;
  if (g.v === 2) {
    if (!Array.isArray(g.ai) || g.ai.length !== DRIVERS.length) g.ai = DRIVERS.map((_, i) => (i === 0 ? null : freshAI()));
    return g as GPState;
  }
  if (g.v !== 1) return null;
  const out = g as any;
  out.v = 2;
  out.calendar = g.calendar.map((c: any, k: number) => ({ circuit: c.circuit, ...rollTemp(c.circuit, seeded(1000 + k * 7919 + c.circuit.length)), wet: wetFromOld(c.weather) }));
  for (const t of TYRES) if (typeof out.tyres[t.id] !== 'number') out.tyres[t.id] = 0;
  out.ai = DRIVERS.map((_, i) => (i === 0 ? null : freshAI()));
  (g.results as RoundResult[]).forEach((res, k) => {
    const cond = out.calendar[k];
    res.order.forEach((d, p) => {
      const a = out.ai[d] as AIRes | null; if (!a) return;
      a.money += RACE_MONEY[p] ?? 0; a.earnings += RACE_MONEY[p] ?? 0;
      const t = bestTyre(cond, a.tyres); if (t) useRaceResources(a, t, false);
    });
  });
  if (out.round < out.calendar.length) for (let d = 1; d < DRIVERS.length; d++) {
    const a = out.ai[d] as AIRes; const ch = champContext(out, d);
    planUpgrades(a, ch, out.calendar[out.round], RACE_MONEY[ch.pos - 1] ?? 70, traits(DRIVERS[d].code));
  }
  if (out.pick && !out.tyres[out.pick.tyre]) out.pick = null;
  return out as GPState;
}

export function loadGP(): GPState | null {
  try { return migrateGP(JSON.parse(localStorage.getItem(KEY) || 'null')); } catch { return null; }
}
export function saveGP(g: GPState) { try { localStorage.setItem(KEY, JSON.stringify(g)); } catch { /* storage blocked */ } }

/** Championship order: most points first; on equal points, more wins, then more second places, and so on. */
export function standings(g: Pick<GPState, 'points' | 'results'>): number[] {
  const count = (d: number, p: number) => g.results.filter(r => r.order[p] === d).length;
  return DRIVERS.map((_, i) => i).sort((a, b) => {
    if (g.points[b] !== g.points[a]) return g.points[b] - g.points[a];
    for (let p = 0; p < 20; p++) { const d = count(b, p) - count(a, p); if (d) return d; }
    return a - b;
  });
}
type Pick<T, K extends keyof T> = { [P in K]: T[P] };

/** Where a driver stands in the championship, for its planning. */
export function champContext(g: GPState, d: number): ChampContext {
  const st = standings(g); const k = st.indexOf(d);
  const racesLeft = Math.max(1, g.calendar.length - g.round);
  return {
    racesLeft, pos: k + 1,
    gapAhead: k > 0 ? g.points[st[k - 1]] - g.points[d] : 999,
    gapBehind: k < st.length - 1 ? g.points[d] - g.points[st[k + 1]] : 999,
    pointsLeft: (racesLeft - 1) * POINTS[0],
  };
}

/** Before a race: every AI driver looks at the next circuit's temperature and wetness, the rounds still to come, its
 *  tyres, repairs, money and championship place, then buys upgrades, picks a tyre and decides on a repair. Done once
 *  per round (the picks are saved, so a reload does not change them). */
export function planRound(g: GPState) {
  if (g.round >= g.calendar.length) return;
  const conds = g.calendar.slice(g.round);
  for (let d = 1; d < DRIVERS.length; d++) {
    const a = g.ai[d]; if (!a || a.pick) continue;
    const t = traits(DRIVERS[d].code); const ch = champContext(g, d);
    planUpgrades(a, ch, conds[0], RACE_MONEY[ch.pos - 1] ?? 70, t);
    const plan = planTyres(conds, a.tyres, 1 + 0.6 * urgency(ch, t));
    // out of sets (cannot happen with one set per race, but old saves are old saves): race on the best compound anyway
    const tyre = plan.now ?? bestTyre(conds[0]) ?? 'medium';
    a.pick = { tyre, repair: planRepair(a, conds[0], ch, t) };
  }
}

/** What a driver races with this round. */
export function resOf(g: GPState, d: number): Resources { return d === 0 ? g : g.ai[d]!; }
export function pickOf(g: GPState, d: number): RacePick | null { return d === 0 ? g.pick : g.ai[d]?.pick ?? null; }

/** After a race: points and prize money by finishing place (nothing for a DNF), every driver's tyre set and any repair
 *  used are taken off, and the Grand Prix moves on to the next round. `order` is car indexes (= DRIVERS indexes) in
 *  finishing order; `out` the drivers who retired; `repairUsed` per driver. Returns the player's result. */
export function finishRound(g: GPState, order: number[], out: Set<number>, repairUsed: boolean[]): RoundResult {
  order.forEach((d, k) => {
    const pts = out.has(d) ? 0 : POINTS[k] ?? 0;
    const cash = out.has(d) ? 0 : RACE_MONEY[k] ?? 0;
    g.points[d] += pts;
    const r = resOf(g, d); const p = pickOf(g, d);
    r.money += cash;
    if (d !== 0) g.ai[d]!.earnings += cash;
    if (p) useRaceResources(r, p.tyre, !!repairUsed[d]);
  });
  const myPos = order.indexOf(0) + 1;
  const res: RoundResult = { order, myPos, tyre: g.pick?.tyre ?? 'medium', points: out.has(0) ? 0 : POINTS[myPos - 1] ?? 0, money: out.has(0) ? 0 : RACE_MONEY[myPos - 1] ?? 0, out: [...out] };
  g.results.push(res);
  g.round++; g.pick = null;
  for (const a of g.ai) if (a) a.pick = null;
  return res;
}

/** End of the Grand Prix: the final prize by championship place, for every driver. */
export function payFinal(g: GPState) {
  if (g.finalPaid) return;
  g.finalPaid = true;
  standings(g).forEach((d, k) => { const r = resOf(g, d); r.money += FINAL_PRIZE[k] ?? 0; if (d !== 0) g.ai[d]!.earnings += FINAL_PRIZE[k] ?? 0; });
}

export const money = (k: number) => k >= 1000 ? `$${(k / 1000).toFixed(2)}M` : `$${Math.round(k)}k`;
