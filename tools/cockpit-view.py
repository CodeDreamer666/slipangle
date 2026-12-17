"""Draws the driver's view from .cockpit-dump.json (npm run cockpitview) with a tiny software renderer: the car first,
then the cockpit (wheel, hands, arms) on top of it, as the game draws it. Usage:
python3 tools/cockpit-view.py .cockpit-dump.json out.png [close]"""
import json, sys
import numpy as np
from PIL import Image

shots = json.load(open(sys.argv[1]))
view = sys.argv[3] if len(sys.argv) > 3 else 'eye'
close = view != 'eye'
W, H = (640, 360)

def look_at(eye, target, up=(0, 1, 0)):
    eye = np.array(eye, float); f = np.array(target, float) - eye; f /= np.linalg.norm(f)
    r = np.cross(np.array(up, float), f); r /= np.linalg.norm(r); u = np.cross(f, r)
    return eye, r, u, f

def render(parts, eye, target, fov, near):
    e, r, u, f = look_at(eye, target)
    img = np.zeros((H, W, 3), float); img[:] = (0.55, 0.62, 0.70); img[H // 2:] = (0.32, 0.33, 0.35)
    light = np.array([0.3, 0.8, -0.5]); light /= np.linalg.norm(light)
    fy = 1 / np.tan(fov / 2); fx = fy * H / W
    for group in (0, 1):
        zb = np.full((H, W), np.inf)
        for p in parts:
            if p.get('group', 0) != group: continue
            P = np.array(p['pos']).reshape(-1, 3); I = np.array(p['idx']).reshape(-1, 3)
            col = np.array(p['col']) / 255.0
            d = P - e; cx = d @ r; cy = d @ u; cz = d @ f
            for a, b, c in I:
                za, zb_, zc = cz[a], cz[b], cz[c]
                if min(za, zb_, zc) < near: continue
                A, B, C = P[a], P[b], P[c]
                n = np.cross(B - A, C - A); ln = np.linalg.norm(n)
                if ln < 1e-14: continue
                n /= ln
                if np.dot(n, A - e) > 0: n = -n
                shade = 0.32 + 0.68 * max(0.0, float(n @ light))
                xs = np.array([cx[a] / za, cx[b] / zb_, cx[c] / zc]) * fx; ys = np.array([cy[a] / za, cy[b] / zb_, cy[c] / zc]) * fy
                sx = (xs * 0.5 + 0.5) * W; sy = (0.5 - ys * 0.5) * H
                x0, x1 = int(max(0, np.floor(sx.min()))), int(min(W - 1, np.ceil(sx.max())))
                y0, y1 = int(max(0, np.floor(sy.min()))), int(min(H - 1, np.ceil(sy.max())))
                if x0 > x1 or y0 > y1: continue
                gx, gy = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
                den = (sy[1] - sy[2]) * (sx[0] - sx[2]) + (sx[2] - sx[1]) * (sy[0] - sy[2])
                if abs(den) < 1e-9: continue
                w0 = ((sy[1] - sy[2]) * (gx - sx[2]) + (sx[2] - sx[1]) * (gy - sy[2])) / den
                w1 = ((sy[2] - sy[0]) * (gx - sx[2]) + (sx[0] - sx[2]) * (gy - sy[2])) / den
                w2 = 1 - w0 - w1
                m = (w0 >= 0) & (w1 >= 0) & (w2 >= 0)
                if not m.any(): continue
                z = 1 / (w0 / za + w1 / zb_ + w2 / zc)
                sub = zb[y0:y1 + 1, x0:x1 + 1]
                m &= z < sub
                sub[m] = z[m]
                img[y0:y1 + 1, x0:x1 + 1][m] = col * shade
    return img

tiles = []
for s in shots:
    parts = s['parts']
    if close:
        ck = [p for p in parts if p.get('group', 0) == 1]
        eye, at = {'close': ((0.0, 0.80, 0.12), (0.0, 0.66, 0.45)), 'side': ((0.36, 0.76, 0.66), (0.16, 0.66, 0.43)),
                   'front': ((0.0, 0.74, 0.80), (0.0, 0.66, 0.43))}[view]
        tiles.append(render(ck, eye, at, 1.0 if view != 'close' else 1.2, 0.02))
    else:
        tiles.append(render(parts, (0, 0.885, -0.04), (0, 0.535, 9.96), 1.05, 0.16))
while len(tiles) % 2: tiles.append(np.zeros_like(tiles[0]))
rows = [np.hstack(tiles[i:i + 2]) for i in range(0, len(tiles), 2)]
Image.fromarray((np.clip(np.vstack(rows), 0, 1) * 255).astype(np.uint8)).save(sys.argv[2])
print('saved', sys.argv[2])
