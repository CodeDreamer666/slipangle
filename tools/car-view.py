"""Draws the car from .car-dump.json (npm run car) from a few angles with a tiny software renderer, so its shape can
be checked without a GPU. Usage: python3 tools/car-view.py .car-dump.json out.png"""
import json, sys
import numpy as np
from PIL import Image

parts = json.load(open(sys.argv[1]))
W, H = 640, 360

def look_at(eye, target, up=(0, 1, 0)):
    eye = np.array(eye, float); f = np.array(target, float) - eye; f /= np.linalg.norm(f)
    r = np.cross(np.array(up, float), f); r /= np.linalg.norm(r); u = np.cross(f, r)
    return eye, r, u, f

def render(eye, target, fov=0.9, extra=None):
    e, r, u, f = look_at(eye, target)
    img = np.zeros((H, W, 3), float); img[:] = (0.55, 0.62, 0.70)
    img[H // 2:] = (0.32, 0.33, 0.35)
    zb = np.full((H, W), np.inf)
    light = np.array([0.4, 0.8, -0.3]); light /= np.linalg.norm(light)
    fy = 1 / np.tan(fov / 2); fx = fy * H / W
    for p in parts + (extra or []):
        P = np.array(p['pos']).reshape(-1, 3); I = np.array(p['idx']).reshape(-1, 3)
        col = np.array(p['col']) / 255.0
        d = P - e; cx = d @ r; cy = d @ u; cz = d @ f
        for a, b, c in I:
            za, zb_, zc = cz[a], cz[b], cz[c]
            if min(za, zb_, zc) < 0.05: continue
            A, B, C = P[a], P[b], P[c]
            n = np.cross(B - A, C - A); ln = np.linalg.norm(n)
            if ln < 1e-12: continue
            n /= ln
            if np.dot(n, A - e) > 0: n = -n
            shade = 0.35 + 0.65 * max(0.0, float(n @ light))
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

views = [
    ((0, 1.45, -6.6), (0, 0.75, 4)),        # chase view, like the game
    ((-3.2, 1.3, 4.4), (0, 0.4, 0)),         # front three quarter
    ((5.2, 0.5, 0.2), (0, 0.45, 0.2)),       # side
    ((0, 1.12, 0.08), (0, 0.6, 10.08)),      # cockpit eye
]
if len(sys.argv) > 3 and sys.argv[3] == 'cockpit-old':
    views[3] = ((0, 0.885, -0.04), (0, 0.53, 9.96))
tiles = [render(e, t, 1.05 if i == 3 else 0.7) for i, (e, t) in enumerate(views)]
out = np.vstack([np.hstack(tiles[:2]), np.hstack(tiles[2:])])
Image.fromarray((np.clip(out, 0, 1) * 255).astype(np.uint8)).save(sys.argv[2])
print('saved', sys.argv[2])
