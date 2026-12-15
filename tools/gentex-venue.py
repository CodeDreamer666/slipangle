"""Original procedural textures for the venue scenery (no third-party assets): a palm tree card and desert sand.
Run: python tools/gentex-venue.py public/tex"""
import sys, os, numpy as np
from PIL import Image, ImageDraw, ImageFilter
OUT = sys.argv[1]; os.makedirs(OUT, exist_ok=True)

def fnoise(n, beta, seed):
    r = np.random.default_rng(seed)
    fx = np.fft.fftfreq(n)[:, None]; fy = np.fft.fftfreq(n)[None, :]
    f = np.sqrt(fx*fx + fy*fy); f[0, 0] = 1
    spec = (r.normal(size=(n, n)) + 1j*r.normal(size=(n, n))) / f**beta
    spec[0, 0] = 0
    a = np.real(np.fft.ifft2(spec)); return (a - a.min()) / (a.max() - a.min())

# ---------------- palm tree card: a thin curved trunk and a crown of drooping fronds ----------------
def palm(seed, w=256, h=512):
    r = np.random.default_rng(seed)
    im = Image.new('RGBA', (w, h), (0, 0, 0, 0)); dr = ImageDraw.Draw(im)
    top = (w/2 + r.uniform(-14, 14), h*0.17)
    # trunk: a gentle curve from the base to the crown, ringed
    pts = []
    for k in range(41):
        t = k/40; x = w/2 + (top[0]-w/2)*t*t; y = h - (h - top[1])*t
        pts.append((x, y))
    for k in range(40):
        (x0, y0), (x1, y1) = pts[k], pts[k+1]
        wd = 9 - 3*k/40
        c = 96 + (18 if k % 3 == 0 else 0)
        dr.polygon([(x0-wd, y0), (x0+wd, y0), (x1+wd*0.95, y1), (x1-wd*0.95, y1)], fill=(c, int(c*0.8), int(c*0.6), 255))
    # fronds: arcs out from the crown that droop at the ends, drawn as rows of small leaflets
    n = 16
    for f in range(n):
        ang = -np.pi/2 + (f/(n-1) - 0.5)*np.pi*1.5 + r.uniform(-0.12, 0.12)
        L = r.uniform(95, 125)
        for s in range(70):
            t = s/69
            x = top[0] + np.cos(ang)*L*t
            y = top[1] + np.sin(ang)*L*t*0.55 + (L*0.75)*t*t
            leaf = 22*(1 - t*0.8)*np.sin(np.pi*min(1, t*1.4+0.12)) + 3
            g = 0.75 + 0.25*r.uniform()
            col = (int(52*g), int(96*g), int(36*g), 255)
            for side in (-1, 1):
                dx = -np.sin(ang)*leaf*side*0.6; dy = leaf*0.8
                dr.line([(x, y), (x+dx, y+dy)], fill=col, width=3)
    # coconuts / crown base
    for k in range(5):
        cx, cy = top[0] + r.uniform(-8, 8), top[1] + r.uniform(2, 10)
        dr.ellipse([cx-5, cy-5, cx+5, cy+5], fill=(88, 70, 34, 255))
    return im.filter(ImageFilter.GaussianBlur(0.4))
p = palm(31)
p.save(os.path.join(OUT, 'tree3.png'), optimize=True); print('tree3.png', os.path.getsize(os.path.join(OUT, 'tree3.png'))//1024, 'KB')

# ---------------- desert sand: pale, with soft wind ripples and fine grain ----------------
N = 512
base = fnoise(N, 1.4, 41)
yy, xx = np.mgrid[0:N, 0:N] / N
warp = fnoise(N, 2.2, 42)
ripples = 0.5 + 0.5*np.sin((yy*28 + warp*3.0)*2*np.pi)
grain = np.random.default_rng(43).uniform(0, 1, (N, N))
v = 0.78 + 0.12*(base - 0.5) + 0.05*(ripples - 0.5) + 0.06*(grain - 0.5)
rgb = np.dstack([v*0.93, v*0.80, v*0.60])
im = Image.fromarray((np.clip(rgb, 0, 1)*255).astype(np.uint8))
im.save(os.path.join(OUT, 'sand_albedo.jpg'), quality=86); print('sand_albedo.jpg', os.path.getsize(os.path.join(OUT, 'sand_albedo.jpg'))//1024, 'KB')
