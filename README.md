# Slipangle (first playable)

Browser open-wheel racing game: Vite + TypeScript + Babylon.js 9 + Havok physics. Static build, no backend.

## Run
```
npm install
npm run dev        # http://localhost:5173
npm run build      # static game in dist/ (upload the contents of dist/ to CrazyGames)
```
`dist/` in this folder is a ready build.

## Play
- Circuits: the made-up Marrowdale Ring plus five real layouts named by country (Circuit button in the menu, or `?circuit=italy|belgium|britain|austria|bahrain`).
- Time Trial: one lap of the chosen circuit, best lap saved in the browser. R restarts instantly.
- Crash Test: pick wall, tyre barrier or ramp and a speed, then watch the crash (impact speed and peak G shown).
- Keys: W/S or arrows, A/D steer, R restart, C camera, M mute, F fps counter, Esc menu. Gamepad supported.
- Graphics Low / Medium / High are picked from the GPU; change them in Settings. Add `?q=low|medium|high` to force one and `?fps` to show the fps counter.

## Files
- `src/vehicle.ts` driving and crash physics (tyre model, aero, gearbox, aids, part detachment)
- `src/carModel.ts` car model and livery, `src/track.ts` circuit and scenery, `src/crash.ts` crash props
- `src/env.ts` lighting, shadows and post-processing, `src/effects.ts` smoke, sparks, skid marks, heat haze
- `tools/gentex.py` makes all textures, `tools/play.mjs` + `tools/measure.mjs` Playwright checks
- `CREDITS.md` every asset with source, author and licence
