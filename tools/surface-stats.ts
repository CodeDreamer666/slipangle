// Prints, per circuit, how much of the lap has kerbs, painted run-off and gravel (npx rolldown + node).
import { buildTrackData, CIRCUITS } from '../src/track';
for (const c of CIRCUITS) {
  const T = buildTrackData(c.id);
  let kerb = 0, ro = 0, gr = 0, traps = 0, prev = 0;
  for (let i = 0; i < T.n; i++) {
    kerb += T.kerbL[i] + T.kerbR[i];
    for (const [w, t] of [[T.gravelL[i], T.trapL[i]], [T.gravelR[i], T.trapR[i]]]) { if (w > 2) { if (t) gr++; else ro++; } }
    const tr = T.trapL[i] || T.trapR[i] ? 1 : 0; if (tr && !prev) traps++; prev = tr;
  }
  console.log(`${c.name.padEnd(22)} kerbs ${(kerb / (2 * T.n) * 100).toFixed(0)}% of edges, run-off ${(ro * 2)} m, gravel ${(gr * 2)} m in ${traps} traps`);
}
