// Each AI driver's character: three fixed values from 0 to 100 that shape decisions, never raw pace.
//   aggression     how willing the driver is to try a risky pass
//   defensiveness  how willing the driver is to defend a position
//   consistency    how well the driver avoids mistakes
// Balancing values: tune them freely, but keep every driver's mix different.

export interface Personality { aggression: number; defensiveness: number; consistency: number; }

export const PERSONALITIES: Record<string, Personality> = {
  VAR: { aggression: 62, defensiveness: 55, consistency: 78 },   // Ilse Varga: steady all-rounder
  LIN: { aggression: 85, defensiveness: 70, consistency: 66 },   // Tomas Lindqvist: hard charger
  OKA: { aggression: 40, defensiveness: 82, consistency: 85 },   // Ade Okafor: hard to pass, rarely wrong
  MOR: { aggression: 74, defensiveness: 45, consistency: 72 },   // Remy Moreau: attacks, lets faster cars go
  TAK: { aggression: 92, defensiveness: 88, consistency: 44 },   // Kai Takeda: wild in both directions
  BRA: { aggression: 70, defensiveness: 62, consistency: 92 },   // Lena Brandt: the complete driver
  CAS: { aggression: 35, defensiveness: 40, consistency: 90 },   // Marco Castell: clean and cautious
  SAA: { aggression: 58, defensiveness: 92, consistency: 60 },   // Niko Saari: a wall in defence
  HAL: { aggression: 80, defensiveness: 30, consistency: 55 },   // Jonah Haldane: all attack
  QUI: { aggression: 50, defensiveness: 68, consistency: 82 },   // Sofia Quintero: calm and tidy
  IVA: { aggression: 66, defensiveness: 76, consistency: 50 },   // Pavel Ivanic: fierce, makes errors
  FER: { aggression: 28, defensiveness: 58, consistency: 70 },   // Hugo Ferrant: patient
  ARA: { aggression: 77, defensiveness: 52, consistency: 80 },   // Mei Arakawa: sharp opportunist
  ALB: { aggression: 95, defensiveness: 60, consistency: 38 },   // Diego Albarran: dives at every gap
  HOL: { aggression: 45, defensiveness: 35, consistency: 64 },   // Erik Holm: easy-going
  WEI: { aggression: 60, defensiveness: 80, consistency: 88 },   // Clara Weiss: smart racer
  NAD: { aggression: 52, defensiveness: 48, consistency: 46 },   // Samir Nadeau: unpredictable
  CAL: { aggression: 68, defensiveness: 72, consistency: 74 },   // Ruby Calloway: solid fighter
  LGR: { aggression: 32, defensiveness: 86, consistency: 58 },   // Otto Lindgren: defends, rarely attacks
};
export const DEFAULT_PERSONALITY: Personality = { aggression: 60, defensiveness: 60, consistency: 70 };

/** A driver's traits scaled to 0..1. */
export function traits(code: string): { agg: number; def: number; con: number } {
  const p = PERSONALITIES[code] ?? DEFAULT_PERSONALITY;
  const f = (x: number) => Math.max(0, Math.min(100, x)) / 100;
  return { agg: f(p.aggression), def: f(p.defensiveness), con: f(p.consistency) };
}

/** How mistakes are made (per corner, before the driver's consistency and the pressure are taken into account). */
export const MISTAKES = {
  /** chance of each kind of mistake at one corner for a driver with 0 consistency, no pressure, dry track */
  lateBrake: 0.035, missApex: 0.035, loseControl: 0.012,
  /** a driver with 100 consistency still makes this share of those mistakes */
  floor: 0.06,
  /** extra chance under pressure (a car within a second, side by side, or attacking), on a wet track, with damage */
  pressure: 1.8, wet: 1.6, damage: 1.4,
  /** how much later a late braker brakes (share of speed carried into the corner) */
  lateBrakeSpeed: 0.07,
  /** how far a missed apex runs wide (m) */
  missApexOff: 1.6,
};
