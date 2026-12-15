// What surrounds each circuit and what its run-off is made of, set per venue from what each real circuit is like:
// the ground (green grass, dry grass, desert sand or city pavement), the run-off (gravel traps, painted tarmac or grass),
// whether walls line the road (street circuits), trees, city buildings, a sea or lake, and the hills around.
// Directions are compass bearings (0 = north, 90 = east), matching the circuit data (x = east, z = north).
// No map imagery or map data is copied into the game: these are a handful of hand-set numbers per circuit.

export type Ground = 'grass' | 'dry' | 'sand' | 'urban';
export type RunoffKind = 'tarmac' | 'gravel' | 'grass';

export interface VenueStyle {
  ground: Ground;
  /** Run-off at corners that don't get a gravel trap. */
  runoff: RunoffKind;
  /** Share of the corners whose run-off is a gravel trap (the fastest corners first). */
  traps: number;
  /** Painted run-off: plain grey tarmac, muted red and white stripes, or a green strip. */
  paint: 'plain' | 'stripes' | 'green';
  /** Gravel traps of pale sand (dune and desert circuits) instead of grey gravel. */
  sandTraps?: boolean;
  /** Street circuit: concrete walls a few metres from the road, escape roads only at the tightest corners. */
  street?: boolean;
  /** Metres from the end of the run-off to the barrier (default 15). */
  margin?: number;
  /** Run-off depth, as a share of the usual 30 m (default 1). */
  runoffScale?: number;
  /** Tree mix and how many (1 = the usual amount). */
  trees: { broad: number; pine: number; palm: number; density: number };
  /** Buildings around the circuit: how many (0 to 1) and how tall at most, in metres. */
  city: number; tall: number;
  /** A far cluster of tall buildings in one direction (a city skyline seen from the track). */
  skyline?: { bearing: number; tall: number };
  /** Sea or river on one side, beyond the circuit. */
  sea?: number;
  /** A lake filling the infield. */
  lake?: boolean;
  /** Height of the surrounding hills (1 = rolling hills, 0 = flat, 2.5+ = mountains). */
  hills: number;
}

const D: VenueStyle = {
  ground: 'grass', runoff: 'tarmac', traps: 0.35, paint: 'plain',
  trees: { broad: 1, pine: 0.5, palm: 0, density: 1 }, city: 0, tall: 0, hills: 1,
};
const v = (o: Partial<VenueStyle>): VenueStyle => ({ ...D, ...o, trees: { ...D.trees, ...(o.trees || {}) } });

export const VENUES: Record<string, VenueStyle> = {
  marrowdale: v({}),
  // Albert Park, Melbourne: a parkland circuit round a lake, gravel at most corners, the city skyline to the north
  australia: v({ traps: 0.75, runoff: 'grass', margin: 8, runoffScale: 0.8, lake: true,
    trees: { broad: 1, pine: 0, palm: 0.15, density: 1.1 }, city: 0.15, tall: 25, skyline: { bearing: 0, tall: 160 }, hills: 0 }),
  // Shanghai: flat, wide painted run-off, a few gravel traps, open ground and low buildings far off
  china: v({ traps: 0.3, paint: 'stripes', trees: { broad: 1, pine: 0, palm: 0, density: 0.3 }, city: 0.2, tall: 60, hills: 0 }),
  // Sakhir: desert; wide tarmac run-off with sand beyond, a few palms, low rocky hills
  bahrain: v({ ground: 'sand', traps: 0.1, sandTraps: true, paint: 'stripes',
    trees: { broad: 0, pine: 0, palm: 1, density: 0.12 }, city: 0, tall: 0, hills: 0.5 }),
  // Jeddah Corniche: a fast street circuit by the Red Sea (west), walls all round, palms
  saudi: v({ ground: 'urban', street: true, traps: 0, paint: 'plain', sea: 270,
    trees: { broad: 0, pine: 0, palm: 1, density: 0.5 }, city: 0.45, tall: 45, hills: 0 }),
  // Monaco: walls everywhere, tall buildings on the hillside, the harbour and the sea to the south-east, mountains behind
  monaco: v({ ground: 'urban', street: true, traps: 0, sea: 135,
    trees: { broad: 0.3, pine: 0, palm: 1, density: 0.35 }, city: 1, tall: 70, hills: 3 }),
  // Barcelona-Catalunya: dry grass, gravel at the fast corners, pines and hills
  spain: v({ ground: 'dry', traps: 0.5, trees: { broad: 0.4, pine: 1, palm: 0, density: 0.7 }, city: 0.05, tall: 20, hills: 1.4 }),
  // Montreal, on an island: grass run-off, walls close to the road, the rowing basin in the infield, the river and city
  canada: v({ runoff: 'grass', traps: 0.15, margin: 3, runoffScale: 0.45, lake: true, sea: 315,
    trees: { broad: 1, pine: 0.2, palm: 0, density: 1.2 }, city: 0, tall: 0, skyline: { bearing: 300, tall: 180 }, hills: 0.3 }),
  // Red Bull Ring: on a mountainside in Styria, pines, painted run-off with gravel at some corners
  austria: v({ traps: 0.4, paint: 'stripes', trees: { broad: 0.3, pine: 1, palm: 0, density: 1.1 }, hills: 3.2 }),
  // Silverstone: flat former airfield, green-painted run-off, a few gravel traps, few trees
  britain: v({ traps: 0.3, paint: 'green', trees: { broad: 1, pine: 0.2, palm: 0, density: 0.45 }, hills: 0.2 }),
  // Spa: in the Ardennes forest, steep hills, gravel back at several corners
  belgium: v({ traps: 0.45, paint: 'green', trees: { broad: 0.4, pine: 1, palm: 0, density: 1.7 }, hills: 2.6 }),
  // Hungaroring: dry grass in a valley, gravel at many corners
  hungary: v({ ground: 'dry', traps: 0.6, trees: { broad: 1, pine: 0.2, palm: 0, density: 0.5 }, hills: 1.3 }),
  // Zandvoort: in the dunes by the North Sea (west), sand traps everywhere
  netherlands: v({ ground: 'sand', traps: 1, sandTraps: true, margin: 10, sea: 285,
    trees: { broad: 0.2, pine: 1, palm: 0, density: 0.35 }, city: 0.1, tall: 15, hills: 0.7 }),
  // Monza: in a royal park, thick woods all round, gravel at the fast corners
  italy: v({ traps: 0.5, trees: { broad: 1, pine: 0.15, palm: 0, density: 2 }, hills: 0 }),
  // Baku: a street circuit through the city and the old town, the Caspian Sea to the south-east
  azerbaijan: v({ ground: 'urban', street: true, traps: 0, sea: 150,
    trees: { broad: 0.3, pine: 0, palm: 0.6, density: 0.25 }, city: 1, tall: 55, skyline: { bearing: 20, tall: 190 }, hills: 0.6 }),
  // Marina Bay: a street circuit among skyscrapers, the bay to the east
  singapore: v({ ground: 'urban', street: true, traps: 0, sea: 105,
    trees: { broad: 0.6, pine: 0, palm: 1, density: 0.45 }, city: 1, tall: 120, skyline: { bearing: 200, tall: 250 }, hills: 0 }),
  // Circuit of the Americas: dry Texas grass, red, white and blue painted run-off, open land
  usa: v({ ground: 'dry', traps: 0.2, paint: 'stripes', trees: { broad: 1, pine: 0, palm: 0, density: 0.3 }, hills: 0.4 }),
  // Mexico City: a park circuit inside the city, the stadium section, mountains far off
  mexico: v({ ground: 'dry', runoff: 'grass', traps: 0.1, margin: 8, runoffScale: 0.7,
    trees: { broad: 1, pine: 0.3, palm: 0.2, density: 0.7 }, city: 0.6, tall: 30, hills: 2 }),
  // Interlagos: in a bowl in São Paulo, city all round, lakes in the infield
  brazil: v({ runoff: 'grass', traps: 0.2, margin: 10, lake: true,
    trees: { broad: 1, pine: 0, palm: 0.3, density: 0.6 }, city: 0.65, tall: 40, hills: 1.2 }),
  // Lusail: in the desert north of Doha, big gravel traps, the city skyline to the south
  qatar: v({ ground: 'sand', traps: 0.6, sandTraps: true, paint: 'stripes',
    trees: { broad: 0, pine: 0, palm: 1, density: 0.15 }, city: 0, tall: 0, skyline: { bearing: 180, tall: 200 }, hills: 0.2 }),
  // Yas Marina: painted tarmac run-off, the marina in the middle, palms, desert beyond
  uae: v({ ground: 'sand', traps: 0.05, paint: 'stripes', lake: true,
    trees: { broad: 0, pine: 0, palm: 1, density: 0.4 }, city: 0.2, tall: 35, hills: 0 }),
};

export function venueStyle(id: string): VenueStyle { return VENUES[id] || VENUES.marrowdale; }
