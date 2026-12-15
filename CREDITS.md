# Slipangle – credits and asset list

Slipangle is an original game. The game name, the Marrowdale Ring circuit, the teams (Kestrel, Halvorsen, Orbita, Meridian, Vanta Labs, Northwind, Cascade, Talvik, Aurelio, Rhone) and the sponsor names on the cars, garages and billboards (Kestrel, Vanta Labs, Northwind, Halcyon Oil, Orbital) are all made up. No real series, team, driver, sponsor or logo is used. Five real circuit layouts are used (below); they are named only by country, with no circuit names, logos or marks. No model, texture, sound or UI from any commercial racing game is used.

## Third-party assets (shipped in the game)

| Asset | File in build | Source | Author | Licence |
|---|---|---|---|---|
| "Spruit Sunrise" HDRI, 1K (sky lighting and reflections) | `assets/skyHdr-*.js` (the HDR file embedded as base64; source copy in `assets/spruit_sunrise_1k.hdr`) | https://polyhaven.com/a/spruit_sunrise (downloaded from the identical copy in the three.js repository: https://github.com/mrdoob/three.js/blob/dev/examples/textures/equirectangular/spruit_sunrise_1k.hdr) | Greg Zaal | CC0 1.0 (public domain) |

CC0 needs no credit; the author is still named in the in-game Credits screen.

| Real circuit centre lines: Australia, China, Bahrain, Saudi Arabia, Monaco, Spain, Canada, Austria, Great Britain, Belgium, Hungary, Netherlands, Italy, Azerbaijan, Singapore, United States, Mexico, Brazil, Qatar, United Arab Emirates (commit fda4a2f) | `src/circuitData.ts` (made from `tools/circuits/*.geojson` by `tools/import-circuits.py`) | https://github.com/bacinger/f1-circuits | Tomislav Bacinger | MIT (`tools/circuits/LICENSE.md`) |

MIT needs its copyright notice and licence text kept with copies. Both are in `tools/circuits/LICENSE.md` and in the in-game Credits screen. Only the shape of each circuit is used. The data's README says the first lines were traced on a public Google My Maps map; that source cannot be checked here. Elevation, track width, kerbs, run-off, barriers and buildings are not from the data and are not real.

## Made for this game (no third-party source)

All of these were generated in code for this project, so there is no outside licence:

| Asset | Where it is made |
|---|---|
| Open-wheel car model (about 31,000 triangles), livery "Kestrel #27", tyres with sidewall lettering, rims, driver and helmet | `src/carModel.ts`, `src/driver.ts`, `src/geom.ts` |
| Circuit, kerbs, white lines, run-off, tyre walls, metal barriers, grandstands, pit building, start/finish gantry, billboards, trees | `src/track.ts` |
| Crash props: wall, ramp, concrete blocks, tyre stacks | `src/crash.ts` |
| Textures: asphalt (albedo, normal, ORM), grass, gravel, concrete, carbon fibre, crowd, tree sprites, smoke and spark sprites | `tools/gentex.py` → `public/tex/` |
| Sky dome shader, post-processing setup | `src/sky.ts`, `src/env.ts` |
| Engine, tyre and impact sounds (synthesised with Web Audio) | `src/audio.ts` |
| HUD and menus | `index.html`, `src/style.css` |

## Software libraries (bundled)

| Library | Licence | Link |
|---|---|---|
| Babylon.js (`@babylonjs/core` 9.39) | Apache-2.0 | https://github.com/BabylonJS/Babylon.js |
| Havok Physics for Babylon.js (`@babylonjs/havok` 1.3) | MIT | https://www.npmjs.com/package/@babylonjs/havok |

Build tools only (not shipped): Vite (MIT), TypeScript (Apache-2.0), Playwright (Apache-2.0, used for screenshots and tests).

## Not used

- No car model: no free CC0 or CC-BY open-wheel car model could be downloaded from this build machine (Sketchfab, Poly Haven and Kenney sites were blocked), so the car was built in code. Paid models that could replace it later are listed in the report; none was bought.
- No fonts are bundled (the HUD uses the player's system font).
