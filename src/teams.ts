// Made-up teams and drivers for race mode. None of these are real teams, sponsors or people.
export interface Team { name: string; primary: string; secondary: string; }
export interface Driver { name: string; code: string; num: number; team: number; pace: number; }

export const TEAMS: Team[] = [
  { name: 'Kestrel', primary: '#e5202b', secondary: '#f4f6f8' },   // the player's team (same livery as the player car)
  { name: 'Halvorsen', primary: '#0f5a3c', secondary: '#b8f23a' },
  { name: 'Orbita', primary: '#5b2bd6', secondary: '#f2f2f5' },
  { name: 'Meridian', primary: '#0b1630', secondary: '#19d3e8' },
  { name: 'Northwind', primary: '#e9eef3', secondary: '#2d6fb8' },
  { name: 'Cascade', primary: '#0e8f8a', secondary: '#ff7a59' },
  { name: 'Talvik', primary: '#15171b', secondary: '#f2d200' },
  { name: 'Aurelio', primary: '#c9962a', secondary: '#1a1a1a' },
  { name: 'Rhone', primary: '#6e1630', secondary: '#c9ccd2' },
  { name: 'Solenne', primary: '#63e6be', secondary: '#3c1a6e' },
];

// pace: share of the full grip limit the driver dares to use (1.0 = on the limit). Spread so the field strings out.
export const DRIVERS: Driver[] = [
  { name: 'You', code: 'YOU', num: 27, team: 0, pace: 1 },
  { name: 'Ilse Varga', code: 'VAR', num: 28, team: 0, pace: 0.975 },
  { name: 'Tomas Lindqvist', code: 'LIN', num: 4, team: 1, pace: 0.995 },
  { name: 'Ade Okafor', code: 'OKA', num: 15, team: 1, pace: 0.98 },
  { name: 'Remy Moreau', code: 'MOR', num: 8, team: 2, pace: 0.99 },
  { name: 'Kai Takeda', code: 'TAK', num: 21, team: 2, pace: 0.972 },
  { name: 'Lena Brandt', code: 'BRA', num: 3, team: 3, pace: 1.0 },
  { name: 'Marco Castell', code: 'CAS', num: 19, team: 3, pace: 0.985 },
  { name: 'Niko Saari', code: 'SAA', num: 6, team: 4, pace: 0.978 },
  { name: 'Jonah Haldane', code: 'HAL', num: 30, team: 4, pace: 0.968 },
  { name: 'Sofia Quintero', code: 'QUI', num: 11, team: 5, pace: 0.988 },
  { name: 'Pavel Ivanic', code: 'IVA', num: 23, team: 5, pace: 0.965 },
  { name: 'Hugo Ferrant', code: 'FER', num: 9, team: 6, pace: 0.96 },
  { name: 'Mei Arakawa', code: 'ARA', num: 17, team: 6, pace: 0.97 },
  { name: 'Diego Albarran', code: 'ALB', num: 12, team: 7, pace: 0.982 },
  { name: 'Erik Holm', code: 'HOL', num: 25, team: 7, pace: 0.962 },
  { name: 'Clara Weiss', code: 'WEI', num: 7, team: 8, pace: 0.992 },
  { name: 'Samir Nadeau', code: 'NAD', num: 33, team: 8, pace: 0.958 },
  { name: 'Ruby Calloway', code: 'CAL', num: 14, team: 9, pace: 0.976 },
  { name: 'Otto Lindgren', code: 'LGR', num: 41, team: 9, pace: 0.955 },
];
