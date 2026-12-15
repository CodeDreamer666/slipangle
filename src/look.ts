// The race-programme look: each Grand Prix round has its host country's colour, and every real circuit can be
// drawn as one thick line, like the poster for that race.
import { REAL_CIRCUITS } from './circuitData';

/** Poster colour for each round, taken from the host country's flag, and the ink that reads on it. */
export const ROUND_COLOUR: Record<string, [string, string]> = {
  australia: ['#00843d', '#ffffff'],
  china: ['#de2910', '#ffffff'],
  bahrain: ['#a6192e', '#ffffff'],
  saudi: ['#006c35', '#ffffff'],
  monaco: ['#ce1126', '#ffffff'],
  spain: ['#f1bf00', '#14213d'],
  canada: ['#d52b1e', '#ffffff'],
  austria: ['#c8102e', '#ffffff'],
  britain: ['#012169', '#ffffff'],
  belgium: ['#fdda24', '#14213d'],
  hungary: ['#477050', '#ffffff'],
  netherlands: ['#f36c21', '#14213d'],
  italy: ['#009246', '#ffffff'],
  azerbaijan: ['#00b5e2', '#14213d'],
  singapore: ['#ef3340', '#ffffff'],
  usa: ['#3c3b6e', '#ffffff'],
  mexico: ['#006847', '#ffffff'],
  brazil: ['#009c3b', '#ffffff'],
  qatar: ['#8a1538', '#ffffff'],
  uae: ['#00732f', '#ffffff'],
};
export const roundColour = (id: string): [string, string] => ROUND_COLOUR[id] ?? ['#14213d', '#ffffff'];

const cache = new Map<string, { d: string; sx: number; sy: number } | null>();
/** The circuit's centre line as an SVG path in a 100 x 100 box (north up), with the start line point.
 *  Returns null for a circuit with no real layout. */
export function circuitOutline(id: string): { d: string; sx: number; sy: number } | null {
  if (cache.has(id)) return cache.get(id)!;
  const c = REAL_CIRCUITS.find(r => r.id === id);
  if (!c) { cache.set(id, null); return null; }
  const p = c.pts; let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < p.length; i += 2) {
    const x = p[i], y = -p[i + 1];
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const s = 92 / Math.max(x1 - x0, y1 - y0), ox = (100 - (x1 - x0) * s) / 2, oy = (100 - (y1 - y0) * s) / 2;
  const X = (x: number) => ((x - x0) * s + ox).toFixed(1), Y = (y: number) => ((-y - y0) * s + oy).toFixed(1);
  let d = '';
  for (let i = 0; i < p.length; i += 2) d += (i ? 'L' : 'M') + X(p[i]) + ' ' + Y(p[i + 1]);
  const out = { d: d + 'Z', sx: +X(p[0]), sy: +Y(p[1]) };
  cache.set(id, out);
  return out;
}

/** A small inline SVG of the circuit for lists and buttons. */
export function outlineSvg(id: string, cls = 'outline'): string {
  const o = circuitOutline(id);
  if (!o) return '';
  return `<svg class="${cls}" viewBox="0 0 100 100" aria-hidden="true"><path d="${o.d}"/><circle cx="${o.sx}" cy="${o.sy}" r="3.5"/></svg>`;
}

/** Three-letter country codes, as on a timing screen. */
const CODE: Record<string, string> = {
  australia: 'AUS', china: 'CHN', bahrain: 'BHR', saudi: 'KSA', monaco: 'MON', spain: 'ESP', canada: 'CAN', austria: 'AUT',
  britain: 'GBR', belgium: 'BEL', hungary: 'HUN', netherlands: 'NED', italy: 'ITA', azerbaijan: 'AZE', singapore: 'SGP',
  usa: 'USA', mexico: 'MEX', brazil: 'BRA', qatar: 'QAT', uae: 'UAE',
};
export const countryCode = (id: string) => CODE[id] ?? id.slice(0, 3).toUpperCase();
