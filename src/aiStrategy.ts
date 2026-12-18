// AI championship management: before each race every AI driver picks its tyre, decides whether to bring a repair and
// spends its money on upgrades, from its own resources. Same tyres, repairs, prices and rewards as the player. No DOM
// and no Babylon here, so the tests run it directly.
import { Conditions, TyreId, TYRES, tyreGrip, WETNESS } from './tyres';

export type UpgradeId = 'engine' | 'aero' | 'brakes' | 'gearbox';

/** What a driver owns in a Grand Prix (the player's GPState has the same fields). */
export interface Resources {
  money: number;                       // thousands of dollars
  tyres: Record<TyreId, number>;       // sets left
  repairs: number;                     // repairs left
  upgrades: Record<UpgradeId, number>; // level 0..3
}

export interface UpgradeInfo { id: UpgradeId; name: string; what: string; cost: number[]; }
export const UPGRADES: UpgradeInfo[] = [
  { id: 'engine', name: 'Engine', what: 'More power: quicker out of corners and down the straights.', cost: [1200, 2400, 4200] },
  { id: 'aero', name: 'Aero', what: 'More downforce and a little less drag: faster through fast corners.', cost: [1200, 2400, 4200] },
  { id: 'brakes', name: 'Brakes', what: 'Stronger brakes: stop later into slow corners.', cost: [800, 1600, 3000] },
  { id: 'gearbox', name: 'Gearbox', what: 'Quicker gear changes: less drive lost on each shift.', cost: [600, 1200, 2200] },
];
export const upgradeCost = (r: Resources, id: UpgradeId): number | undefined => UPGRADES.find(u => u.id === id)!.cost[r.upgrades[id]];

/** Buy the next level of an upgrade if there is one and the money is there. Same rule for the player and the AI. */
export function buyUpgrade(r: Resources, id: UpgradeId): boolean {
  const cost = upgradeCost(r, id);
  if (cost === undefined || r.money < cost) return false;
  r.money -= cost; r.upgrades[id]++;
  return true;
}

/** Use up what a race took: one set of the tyre raced on, and the repair if it was used. */
export function useRaceResources(r: Resources, t: TyreId, repairUsed: boolean) {
  r.tyres[t] = Math.max(0, (r.tyres[t] ?? 0) - 1);
  if (repairUsed) r.repairs = Math.max(0, r.repairs - 1);
}

/** Balancing values for the AI's planning. */
export const STRATEGY = {
  /** how much more the race in front of it counts than a later one, per point of urgency */
  urgencyWeight: 0.6,
  /** rough lap-time value of one level of each upgrade (relative), before the circuit is taken into account */
  upgradeValue: { engine: 1.0, aero: 0.9, brakes: 0.5, gearbox: 0.3 } as Record<UpgradeId, number>,
  /** bring a repair when this score is reached (see planRepair) */
  repairScore: 0.7,
};

export interface ChampContext {
  /** races left including the one about to run */
  racesLeft: number;
  /** championship position (1 = leader) and points gap to the driver ahead and behind */
  pos: number; gapAhead: number; gapBehind: number;
  /** points still on offer after this race */
  pointsLeft: number;
}
export interface Traits { agg: number; def: number; con: number; }

/** How much this race matters more than later ones: a title or place fight late in the season, an aggressive driver. */
export function urgency(ch: ChampContext, t: Traits): number {
  const late = ch.racesLeft <= 5 ? 1 - (ch.racesLeft - 1) / 5 : 0;
  const fight = ch.gapAhead <= 25 || ch.gapBehind <= 25 ? 1 : 0;
  // a driver whose place can no longer change has nothing to gain by spending now
  const settled = ch.gapAhead > ch.pointsLeft + 25 && ch.gapBehind > ch.pointsLeft + 25 ? 1 : 0;
  return Math.max(0, 0.15 + 0.5 * late * fight + 0.25 * t.agg - 0.4 * settled);
}

/** Tyre plan for the rest of the season: give each race a compound from the sets left so that the grip over all the
 *  races is as high as possible, handing out first the races where a wrong tyre costs the most. Returns the tyre for
 *  the first race (conds[0]), or null when no sets are left. `nowWeight` makes the first race count more. */
export function planTyres(conds: Conditions[], stock: Record<TyreId, number>, nowWeight = 1): { now: TyreId | null; plan: (TyreId | null)[] } {
  const left = { ...stock };
  const plan: (TyreId | null)[] = conds.map(() => null);
  const open = new Set(conds.map((_, k) => k));
  while (open.size) {
    let pickR = -1, pickT: TyreId | null = null, worst = -Infinity;
    for (const r of open) {
      const ranked = TYRES.filter(t => left[t.id] > 0).map(t => ({ id: t.id, g: tyreGrip(t.id, conds[r]) })).sort((a, b) => b.g - a.g);
      if (!ranked.length) continue;
      const second = ranked[1]?.g ?? ranked[0].g - 1;
      const regret = (ranked[0].g - second) * (r === 0 ? nowWeight : 1) + (r === 0 ? 1e-6 : 0);
      if (regret > worst) { worst = regret; pickR = r; pickT = ranked[0].id; }
    }
    if (pickR < 0) break;      // no sets left for the races still open
    plan[pickR] = pickT; left[pickT!]--; open.delete(pickR);
  }
  return { now: plan[0], plan };
}

/** Bring a repair? An unused repair is kept, so the question is only how freely to spend them: more readily on a wet
 *  track, for a driver who makes contact or mistakes, late in the season for a driver in a fight, and when there are
 *  plenty left for the races to come. */
export function planRepair(r: Resources, cond: Conditions, ch: ChampContext, t: Traits): boolean {
  if (r.repairs <= 0) return false;
  if (r.repairs >= ch.racesLeft) return true;
  const wet = WETNESS.indexOf(cond.wet) / (WETNESS.length - 1);
  const risk = 0.3 * wet + 0.2 * t.agg + 0.2 * (1 - t.con);
  const spare = r.repairs / Math.max(1, ch.racesLeft);       // 4 for 20 races = 0.2
  const late = ch.racesLeft <= 6 && (ch.gapAhead <= 25 || ch.gapBehind <= 25) ? 0.3 : 0;
  return risk + spare * 1.6 + late >= STRATEGY.repairScore;
}

/** Spend money on upgrades: the best lap time per dollar first, saving up for a better buy when it is close and the
 *  season is long enough for it to pay back. Returns what was bought. `income` is a rough guess of the next race's
 *  prize money. */
export function planUpgrades(r: Resources, ch: ChampContext, next: Conditions | null, income: number, t: Traits): UpgradeId[] {
  const bought: UpgradeId[] = [];
  const wet = next ? WETNESS.indexOf(next.wet) / (WETNESS.length - 1) : 0;
  const value = (id: UpgradeId) => {
    let v = STRATEGY.upgradeValue[id];
    if (id === 'engine') v *= 1 - 0.25 * wet;       // power counts less in the rain
    if (id === 'aero') v *= 1 + 0.2 * wet;          // downforce counts more
    return v * Math.max(1, ch.racesLeft);           // more races left, more payback
  };
  for (let guard = 0; guard < 12; guard++) {
    const options = UPGRADES.map(u => ({ id: u.id, cost: upgradeCost(r, u.id) })).filter(o => o.cost !== undefined) as { id: UpgradeId; cost: number }[];
    if (!options.length) break;
    options.sort((a, b) => value(b.id) / b.cost - value(a.id) / a.cost);
    const top = options[0];
    if (r.money >= top.cost) { buyUpgrade(r, top.id); bought.push(top.id); continue; }
    // the best buy is out of reach: wait for it if one more race should pay for it (a patient driver waits longer),
    // otherwise take the best one that is affordable now
    const patience = 1 + (1 - t.agg);
    if (ch.racesLeft > 3 && r.money + income * patience >= top.cost) break;
    const now = options.find(o => o.cost <= r.money);
    if (!now) break;
    buyUpgrade(r, now.id); bought.push(now.id);
  }
  return bought;
}
