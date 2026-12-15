"""Turn the real-circuit centre lines in tools/circuits/*.geojson into src/circuitData.ts.

Source: https://github.com/bacinger/f1-circuits (MIT licence, see tools/circuits/LICENSE.md). Each file is one closed
GeoJSON LineString that starts at the start/finish line and runs in the racing direction. The points are turned into
metres on a flat local map (x = east, z = north, start line at 0,0). Only the shape is kept: no names, logos or other
data from the files go into the game. Circuits are named by country.

Run: python3 tools/import-circuits.py
"""
import json, math, os

HERE = os.path.dirname(os.path.abspath(__file__))
CIRCUITS = [  # (file, game id, name shown in the game), in Grand Prix order
    ('au-1953', 'australia', 'Australia'),
    ('cn-2004', 'china', 'China'),
    ('bh-2002', 'bahrain', 'Bahrain'),
    ('sa-2021', 'saudi', 'Saudi Arabia'),
    ('mc-1929', 'monaco', 'Monaco'),
    ('es-1991', 'spain', 'Spain'),
    ('ca-1978', 'canada', 'Canada'),
    ('at-1969', 'austria', 'Austria'),
    ('gb-1948', 'britain', 'Great Britain'),
    ('be-1925', 'belgium', 'Belgium'),
    ('hu-1986', 'hungary', 'Hungary'),
    ('nl-1948', 'netherlands', 'Netherlands'),
    ('it-1922', 'italy', 'Italy'),
    ('az-2016', 'azerbaijan', 'Azerbaijan'),
    ('sg-2008', 'singapore', 'Singapore'),
    ('us-2012', 'usa', 'United States'),
    ('mx-1962', 'mexico', 'Mexico'),
    ('br-1940', 'brazil', 'Brazil'),
    ('qa-2004', 'qatar', 'Qatar'),
    ('ae-2009', 'uae', 'United Arab Emirates'),
]
R = 6371008.8

out = ['// Made by tools/import-circuits.py from the MIT-licensed bacinger/f1-circuits data. Do not edit by hand.',
       '// Centre lines in metres (x = east, z = north), starting at the start/finish line, in racing order.',
       'export const REAL_CIRCUITS: { id: string; name: string; length: number; pts: number[] }[] = [']
for f, cid, name in CIRCUITS:
    g = json.load(open(os.path.join(HERE, 'circuits', f + '.geojson')))
    co = g['features'][0]['geometry']['coordinates']
    if co[-1] == co[0]: co = co[:-1]
    lon0, lat0 = co[0]
    pts = [((lo - lon0) * math.cos(math.radians(lat0)) * math.pi / 180 * R, (la - lat0) * math.pi / 180 * R) for lo, la in co]
    L = sum(math.hypot(pts[(i + 1) % len(pts)][0] - pts[i][0], pts[(i + 1) % len(pts)][1] - pts[i][1]) for i in range(len(pts)))
    flat = ','.join(f'{x:.1f},{z:.1f}' for x, z in pts)
    out.append(f"  {{ id: '{cid}', name: '{name}', length: {round(L)}, pts: [{flat}] }},")
    print(f'{name}: {len(pts)} points, {L:.0f} m')
out.append('];')
open(os.path.join(HERE, '..', 'src', 'circuitData.ts'), 'w').write('\n'.join(out) + '\n')
