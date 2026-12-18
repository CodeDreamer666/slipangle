// Grand Prix rules test (no physics): tyre grip sums, the season's conditions, every driver's resources, the AI's
// tyre, repair and upgrade plans, old saves and a whole simulated season. Usage: npm run gp-test
import {
  TYRES, TyreId, tyreGrip, bestTyre, rollCalendar, CIRCUIT_PROFILE, TEMP_RANGE, NON_DRY_RACES, WETNESS, fullStock, seeded,
  DRY_TEMP_GRIP, WET_GRIP, Conditions,
} from '../src/tyres';
import { planTyres, planRepair, planUpgrades, buyUpgrade, UPGRADES, Resources } from '../src/aiStrategy';
import {
  newGP, migrateGP, loadGP, saveGP, planRound, finishRound, payFinal, standings, resOf, pickOf, START_MONEY, GP_REPAIRS,
  POINTS, RACE_MONEY, FINAL_PRIZE, GPState,
} from '../src/grandprix';
import { PERSONALITIES } from '../src/personality';
import { DRIVERS } from '../src/teams';

let fails = 0, passes = 0;
const ok = (cond: boolean, what: string) => { if (cond) passes++; else { fails++; console.log('  FAIL ' + what); } };
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) < eps;
const section = (s: string) => console.log(s);

// localStorage for loadGP/saveGP
const store = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };

section('tyre grip');
{
  const temp: Record<string, [number, number, number]> = { soft: [1.05, 1.02, 0.96], medium: [1.00, 1.04, 1.01], hard: [0.96, 1.00, 1.05] };
  const bands = ['cold', 'moderate', 'hot'] as const;
  for (const id of ['soft', 'medium', 'hard'] as const) bands.forEach((b, k) => ok(near(tyreGrip(id, { band: b, wet: 'dry' }), temp[id][k]), `${id} ${b} dry = ${temp[id][k]}`));
  const wet = { dry: [1.00, 0.93, 0.78, 0.62, 0.45], inter: [0.88, 0.92, 0.95, 0.84, 0.70], wet: [0.80, 0.85, 0.89, 0.92, 0.90] };
  WETNESS.forEach((w, k) => {
    ok(near(tyreGrip('inter', { band: 'hot', wet: w }), wet.inter[k]), `inter ${w} = ${wet.inter[k]} (no temperature effect)`);
    ok(near(tyreGrip('wet', { band: 'cold', wet: w }), wet.wet[k]), `full wet ${w} = ${wet.wet[k]}`);
    for (const id of ['soft', 'medium', 'hard'] as const) for (const b of bands)
      ok(near(tyreGrip(id, { band: b, wet: w }), DRY_TEMP_GRIP[id][b] * WET_GRIP.dry[w]), `${id} ${b} ${w} = temperature x wetness`);
  });
  ok(near(tyreGrip('medium', { band: 'moderate', wet: 'damp' }), 1.04 * 0.78), 'medium moderate damp = 0.8112');
  ok(bestTyre({ band: 'cold', wet: 'dry' }) === 'soft', 'best dry cold: soft');
  ok(bestTyre({ band: 'moderate', wet: 'dry' }) === 'medium', 'best dry moderate: medium');
  ok(bestTyre({ band: 'hot', wet: 'dry' }) === 'hard', 'best dry hot: hard');
  ok(bestTyre({ band: 'moderate', wet: 'slight' }) === 'medium', 'best slightly wet moderate: medium (0.967 vs inter 0.92)');
  ok(bestTyre({ band: 'cold', wet: 'damp' }) === 'inter', 'best damp: inter');
  ok(bestTyre({ band: 'hot', wet: 'wet' }) === 'wet', 'best wet: full wet');
  ok(bestTyre({ band: 'hot', wet: 'vwet' }) === 'wet', 'best very wet: full wet');
  const noHard = { ...fullStock(), hard: 0 };
  ok(bestTyre({ band: 'hot', wet: 'dry' }, noHard) === 'medium', 'best available skips a compound with no sets left');
  ok(bestTyre({ band: 'hot', wet: 'dry' }, { soft: 0, medium: 0, hard: 0, inter: 0, wet: 0 }) === null, 'no sets: no tyre');
  const stock = fullStock();
  ok(TYRES.reduce((a, t) => a + stock[t.id], 0) === 20, '20 tyre sets per driver');
}

section('season conditions');
{
  const ids = Object.keys(CIRCUIT_PROFILE);
  ok(ids.length === 20, '20 circuits have a temperature profile');
  let bad = 0; const cnt: Record<string, Record<string, number>> = { cold: {}, moderate: {}, hot: {} };
  for (let s = 0; s < 3000; s++) {
    const cal = rollCalendar(ids, seeded(s));
    const dry = cal.filter(c => c.wet === 'dry').length;
    if (dry !== 20 - NON_DRY_RACES) bad++;
    if (cal[0].wet !== 'dry') bad++;
    for (const w of WETNESS.slice(1)) if (!cal.some(c => c.wet === w)) bad++;
    cal.forEach((c, k) => {
      const [lo, hi] = TEMP_RANGE[c.band];
      if (c.temp < lo || c.temp > hi || Math.round(c.temp) !== c.temp) bad++;
      const prof = CIRCUIT_PROFILE[ids[k]]; cnt[prof][c.band] = (cnt[prof][c.band] ?? 0) + 1;
    });
  }
  ok(bad === 0, `every season: 15 dry rounds and 5 not, first round dry, each wet level at least once, temperatures in range (${bad} problems)`);
  const share = (p: string, b: string) => (cnt[p][b] ?? 0) / Object.values(cnt[p]).reduce((a, x) => a + x, 0);
  const want = { cold: [0.6, 0.3, 0.1], moderate: [0.2, 0.5, 0.3], hot: [0.05, 0.25, 0.7] } as const;
  for (const p of ['cold', 'moderate', 'hot'] as const) (['cold', 'moderate', 'hot'] as const).forEach((b, k) =>
    ok(Math.abs(share(p, b) - want[p][k]) < 0.02, `${p} circuits roll ${b} about ${want[p][k] * 100}% of the time (got ${(share(p, b) * 100).toFixed(1)}%)`));
  const a = rollCalendar(ids, seeded(7)), b = rollCalendar(ids, seeded(8));
  ok(JSON.stringify(a) !== JSON.stringify(b), 'different seasons get different conditions');
}

section('new Grand Prix and saving');
{
  const g = newGP(seeded(42));
  ok(g.ai.length === DRIVERS.length && g.ai[0] === null, 'one resource record per AI driver (the player uses the top-level one)');
  ok(g.ai.slice(1).every(a => a!.money === START_MONEY && a!.repairs === GP_REPAIRS && JSON.stringify(a!.tyres) === JSON.stringify(fullStock()) && Object.values(a!.upgrades).every(x => x === 0)),
    'every AI starts like the player: $1.5M, 20 sets, 4 repairs, no upgrades');
  ok(g.money === START_MONEY && g.repairs === GP_REPAIRS, 'the player starts with $1.5M and 4 repairs');
  ok(DRIVERS.slice(1).every(d => PERSONALITIES[d.code]), 'every AI driver has a personality');
  const traitsSet = new Set(DRIVERS.slice(1).map(d => { const p = PERSONALITIES[d.code]; return `${p.aggression}/${p.defensiveness}/${p.consistency}`; }));
  ok(traitsSet.size === DRIVERS.length - 1, 'every AI personality is different');
  saveGP(g); const back = loadGP()!;
  ok(JSON.stringify(back.calendar) === JSON.stringify(g.calendar), 'conditions are saved: a reload does not roll them again');
  planRound(g); saveGP(g); const back2 = loadGP()!;
  ok(back2.ai.slice(1).every((a, k) => JSON.stringify(a!.pick) === JSON.stringify(g.ai[k + 1]!.pick)), 'AI picks are saved with the Grand Prix');
  const before = JSON.stringify(g); planRound(g);
  ok(JSON.stringify(g) === before, 'planning the same round again changes nothing');
}

section('AI planning');
{
  const D: Conditions = { temp: 30, band: 'moderate', wet: 'dry' };
  const damp: Conditions = { temp: 20, band: 'cold', wet: 'damp' }, wet: Conditions = { temp: 20, band: 'cold', wet: 'wet' }, vwet: Conditions = { temp: 20, band: 'cold', wet: 'vwet' };
  const s1 = { soft: 0, medium: 0, hard: 0, inter: 1, wet: 2 };
  ok(planTyres([damp, wet, vwet], s1).now === 'inter', 'damp now with wet races to come: inter now, wets saved');
  const s2 = { soft: 1, medium: 1, hard: 1, inter: 0, wet: 1 };
  const p2 = planTyres([D, wet, D, D], s2);
  ok(p2.now === 'medium' && p2.plan[1] === 'wet', 'keeps the only full wet for the wet race');
  const hotLater: Conditions = { temp: 45, band: 'hot', wet: 'dry' };
  const p3 = planTyres([D, hotLater], { soft: 1, medium: 0, hard: 1, inter: 0, wet: 0 });
  ok(p3.now === 'soft' && p3.plan[1] === 'hard', 'saves the hard for the hot race');
  ok(planTyres([D], { soft: 0, medium: 0, hard: 0, inter: 0, wet: 0 }).now === null, 'no sets left: no plan');
  const t = { agg: 0.5, def: 0.5, con: 0.5 };
  const ch = (racesLeft: number) => ({ racesLeft, pos: 10, gapAhead: 50, gapBehind: 50, pointsLeft: (racesLeft - 1) * 25 });
  const r = (repairs: number, money = 0): Resources => ({ money, tyres: fullStock(), repairs, upgrades: { engine: 0, aero: 0, brakes: 0, gearbox: 0 } });
  ok(planRepair(r(0), D, ch(5), t) === false, 'no repairs left: none brought');
  ok(planRepair(r(3), D, ch(3), t) === true, 'as many repairs as races left: always bring one');
  ok(planRepair(r(1), vwet, ch(19), { agg: 0.9, def: 0.5, con: 0.3 }) || !planRepair(r(1), D, ch(19), { agg: 0.2, def: 0.5, con: 0.95 }),
    'a reckless driver in the rain is likelier to bring one than a steady one in the dry');
  const rich = r(4, 30000); planUpgrades(rich, ch(15), D, 500, t);
  ok(rich.money >= 0 && Object.values(rich.upgrades).every(x => x === 3), 'with money to spare the AI buys everything, never below $0');
  const poor = r(4, 500); const got = planUpgrades(poor, ch(15), D, 500, t);
  ok(got.length === 0 && poor.money === 500, 'cannot afford anything: buys nothing');
  const a = r(4, 1300), b = r(4, 1300);
  ok(buyUpgrade(a, 'engine') && a.money === 100 && a.upgrades.engine === 1, 'upgrade prices are the shared table (engine level 1 = $1.2M)');
  ok(!buyUpgrade(a, 'aero') && a.upgrades.aero === 0, 'not enough money: no upgrade');
  ok(UPGRADES.find(u => u.id === 'engine')!.cost[0] === 1200 && buyUpgrade(b, 'engine') && b.money === a.money, 'the AI and the player pay the same');
}

section('finishing a round');
{
  const g = newGP(seeded(5)); planRound(g);
  g.pick = { tyre: 'medium', repair: true };
  const order = DRIVERS.map((_, i) => i);           // driver i finishes P(i+1)
  const out = new Set([3, 15]);
  const used = DRIVERS.map((_, i) => i === 0 || i === 7);
  const picks = DRIVERS.map((_, d) => ({ ...pickOf(g, d)! }));
  const before = DRIVERS.map((_, d) => JSON.parse(JSON.stringify(resOf(g, d))) as Resources);
  finishRound(g, order, out, used);
  let pts = true, cash = true, tyres = true, reps = true;
  order.forEach((d, k) => {
    const want = out.has(d) ? 0 : POINTS[k] ?? 0; if (g.points[d] !== want) pts = false;
    const r = resOf(g, d);
    if (r.money - before[d].money !== (out.has(d) ? 0 : RACE_MONEY[k])) cash = false;
    if (r.tyres[picks[d].tyre] !== before[d].tyres[picks[d].tyre] - 1) tyres = false;
    if (r.repairs !== before[d].repairs - (used[d] ? 1 : 0)) reps = false;
  });
  ok(pts, 'points for the top ten, none for a DNF');
  ok(cash, 'prize money for every finisher, none for a DNF');
  ok(tyres, 'every driver uses up one set of the tyre it raced on (a DNF too)');
  ok(reps, 'a repair is used up only when it was used');
  ok(g.round === 1 && g.pick === null && g.ai.every(a => !a || a.pick === null), 'next round, picks cleared');
  ok(standings(g)[0] === 0, 'the winner leads the championship');
}

section('a whole season');
{
  const rnd = seeded(99);
  const g: GPState = newGP(rnd);
  let wetRight = 0, wetRaces = 0, noSet = 0;
  while (g.round < g.calendar.length) {
    planRound(g);
    const cond = g.calendar[g.round];
    // the player: best set left; results: random order with a few DNFs, repairs used at random
    g.pick = { tyre: bestTyre(cond, g.tyres) ?? 'medium', repair: g.repairs > 0 && rnd() < 0.3 };
    for (let d = 0; d < DRIVERS.length; d++) {
      const p = pickOf(g, d)!; const r = resOf(g, d);
      if (r.tyres[p.tyre] <= 0) noSet++;
      if (d > 0 && (cond.wet === 'wet' || cond.wet === 'vwet')) { wetRaces++; if (p.tyre === 'wet' || p.tyre === 'inter') wetRight++; }
    }
    const order = DRIVERS.map((_, i) => i).sort(() => rnd() - 0.5);
    const out = new Set(order.filter(() => rnd() < 0.08));
    const used = DRIVERS.map((_, d) => !!pickOf(g, d)!.repair && rnd() < 0.5);
    finishRound(g, order, out, used);
  }
  payFinal(g); const once = JSON.stringify(g); payFinal(g);
  ok(JSON.stringify(g) === once, 'the season prize is paid once');
  ok(noSet === 0, 'nobody ever raced on a set they did not have');
  ok(DRIVERS.every((_, d) => { const r = resOf(g, d); return TYRES.every(t => r.tyres[t.id] === 0); }), 'all 20 sets used by the end, one per race');
  ok(DRIVERS.every((_, d) => { const r = resOf(g, d); return r.money >= 0 && r.repairs >= 0 && r.repairs <= GP_REPAIRS; }), 'nobody below $0 or below zero repairs');
  ok(wetRaces > 0 && wetRight / wetRaces > 0.9, `AI on wet or intermediate tyres in wet races (${wetRight}/${wetRaces})`);
  const st = standings(g);
  ok(st.every((d, k) => d === 0 || g.ai[d]!.earnings >= FINAL_PRIZE[k]), 'every AI driver got its season prize');
  const spent = g.ai.slice(1).map(a => Object.values(a!.upgrades).reduce((x, y) => x + y, 0));
  ok(spent.every(x => x > 0), 'every AI driver bought upgrades with its winnings');
}

section('old saves');
{
  const g1 = newGP(seeded(3)) as any;
  const v1: any = {
    v: 1, round: 2, points: g1.points.map((_: number, i: number) => (i < 3 ? 30 - i : 0)), money: 2400, repairs: 3, finalPaid: false,
    tyres: { soft: 3, medium: 5, hard: 6, inter: 2, wet: 2 }, upgrades: { engine: 1, aero: 0, brakes: 0, gearbox: 0 },
    calendar: g1.calendar.map((c: any, k: number) => ({ circuit: c.circuit, weather: k === 1 ? 'wet' : k === 4 ? 'damp' : 'dry' })),
    results: [0, 1].map(() => ({ order: DRIVERS.map((_, i) => i), myPos: 1, tyre: 'medium', points: 25, money: 1000 })), pick: null,
  };
  const m = migrateGP(JSON.parse(JSON.stringify(v1)))!;
  ok(m && m.v === 2, 'an old save loads');
  ok(m.calendar[1].wet === 'wet' && m.calendar[4].wet === 'damp' && m.calendar[0].wet === 'dry', 'old weather kept as wetness');
  ok(m.calendar.every(c => c.temp >= TEMP_RANGE[c.band][0] && c.temp <= TEMP_RANGE[c.band][1]), 'temperatures added in range');
  ok(m.round === 2 && m.money === 2400 && m.points[0] === 30 && m.upgrades.engine === 1, 'the player keeps round, money, points and upgrades');
  ok(m.ai.slice(1).every(a => a && TYRES.reduce((x, t) => x + a.tyres[t.id], 0) === 18), 'each AI used two tyre sets for the two rounds raced');
  const m2 = migrateGP(JSON.parse(JSON.stringify(v1)))!;
  ok(JSON.stringify(m.calendar) === JSON.stringify(m2.calendar), 'loading the same old save twice gives the same conditions');
  ok(migrateGP(null) === null && migrateGP({ v: 9, calendar: [] }) === null, 'missing or unknown saves are ignored');
}

console.log(`\n${passes} passed, ${fails} failed`);
if (fails) process.exit(1);
