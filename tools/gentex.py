"""Generates all original procedural textures for the game (no third-party assets).
Run: python tools/gentex.py public/tex"""
import sys, os, numpy as np
from PIL import Image, ImageDraw, ImageFilter
OUT = sys.argv[1]; os.makedirs(OUT, exist_ok=True)
rng = np.random.default_rng(7)

def fnoise(n, beta, seed):
    """Tileable fractal noise via FFT, power spectrum 1/f^beta. Returns 0..1."""
    r = np.random.default_rng(seed)
    fx = np.fft.fftfreq(n)[:, None]; fy = np.fft.fftfreq(n)[None, :]
    f = np.sqrt(fx*fx + fy*fy); f[0, 0] = 1
    spec = (r.normal(size=(n, n)) + 1j*r.normal(size=(n, n))) / f**beta
    spec[0, 0] = 0
    a = np.real(np.fft.ifft2(spec))
    a = (a - a.min()) / (a.max() - a.min())
    return a

def band(n, lo, hi, seed):
    r = np.random.default_rng(seed)
    fx = np.fft.fftfreq(n)[:, None]*n; fy = np.fft.fftfreq(n)[None, :]*n
    f = np.sqrt(fx*fx + fy*fy)
    spec = (r.normal(size=(n, n)) + 1j*r.normal(size=(n, n))) * ((f >= lo) & (f <= hi))
    a = np.real(np.fft.ifft2(spec)); a = (a - a.min())/(a.max()-a.min()); return a

def normal_from_height(h, strength):
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * strength
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * strength
    nz = np.ones_like(h)
    l = np.sqrt(dx*dx + dy*dy + nz*nz)
    n = np.stack([-dx/l, dy/l, nz/l], -1)  # OpenGL-style (+Y up)
    return ((n*0.5+0.5)*255).astype(np.uint8)

def save(a, name, q=88):
    if a.dtype != np.uint8: a = (np.clip(a, 0, 1)*255).astype(np.uint8)
    im = Image.fromarray(a)
    path = os.path.join(OUT, name)
    if name.endswith('.png'): im.save(path, optimize=True)
    elif name.endswith('.webp'): im.save(path, quality=q, method=6)
    else: im.save(path, quality=q)
    print(name, os.path.getsize(path)//1024, 'KB')

def stones(n, count, rmin, rmax, seed):
    """Height + id map of random rounded stones (tileable)."""
    r = np.random.default_rng(seed)
    h = np.zeros((n, n), np.float32); col = np.zeros((n, n), np.float32)
    yy, xx = np.mgrid[0:n, 0:n]
    for _ in range(count):
        cx, cy = r.uniform(0, n, 2); rad = r.uniform(rmin, rmax)
        x0, x1 = int(cx-rad-1), int(cx+rad+2); y0, y1 = int(cy-rad-1), int(cy+rad+2)
        sx = np.arange(x0, x1); sy = np.arange(y0, y1)
        X, Y = np.meshgrid(sx, sy)
        ang = r.uniform(0, np.pi); e = r.uniform(0.6, 1.0)
        dx, dy = X-cx, Y-cy
        u = (dx*np.cos(ang)+dy*np.sin(ang)); v = (-dx*np.sin(ang)+dy*np.cos(ang))/e
        d = np.sqrt(u*u+v*v)/rad
        m = d < 1
        hv = np.sqrt(np.clip(1-d*d, 0, 1))*rad
        Xi, Yi = X % n, Y % n
        cur = h[Yi, Xi]
        upd = m & (hv > cur)
        h[Yi[upd], Xi[upd]] = hv[upd]
        col[Yi[upd], Xi[upd]] = r.uniform(0, 1)
    return h, col

N = 1024
# ---------------- Asphalt ----------------
h1, c1 = stones(N, 9000, 1.2, 3.6, 1)
macro = fnoise(N, 1.4, 2); fine = fnoise(N, 0.6, 3)
height = h1/ h1.max()*0.8 + fine*0.25 + macro*0.2
base = 0.20 + 0.05*macro + 0.05*(fine-0.5)
stonecol = 0.16 + 0.22*c1
alb = np.where(h1 > 0.3, stonecol*(0.75+0.25*h1/h1.max()), base*0.85)
alb = alb*(0.92+0.16*fnoise(N, 1.8, 4))
rgb = np.stack([alb*1.0, alb*1.0, alb*1.04], -1)
save(rgb, 'asphalt_albedo.jpg')
save(normal_from_height(height, 3.0), 'asphalt_normal.jpg', 90)
rough = 0.72 + 0.18*fine - 0.25*(h1 > 0.3)*(c1 > 0.75)
orm = np.stack([np.clip(0.75+0.25*height, 0, 1), np.clip(rough, 0, 1), np.zeros_like(rough)], -1)
save(orm, 'asphalt_orm.jpg')
# rubbered racing line overlay (grayscale, tiles along track u)
# ---------------- Grass ----------------
blades = band(N, 120, 400, 5); mid = fnoise(N, 1.0, 6); macro = fnoise(N, 1.6, 7)
g = 0.55*blades + 0.45*mid
r_ = 0.16 + 0.10*g + 0.06*macro
gg = 0.30 + 0.18*g + 0.08*macro
b_ = 0.07 + 0.06*g
dry = np.clip((fnoise(N, 1.5, 8)-0.6)*3, 0, 1)
r_ = r_ + dry*0.12; gg = gg + dry*0.03; b_ = b_ + dry*0.02
save(np.stack([r_, gg, b_], -1)*0.85, 'grass_albedo.jpg')
save(normal_from_height(blades*0.7+mid*0.3, 2.5), 'grass_normal.jpg')
# ---------------- Gravel ----------------
h2, c2 = stones(N, 14000, 2.0, 6.0, 9)
gh = h2/h2.max()
tone = 0.45 + 0.35*c2
grv = np.where(h2 > 0, tone*(0.55+0.45*gh), 0.25)
rgb = np.stack([grv*0.93, grv*0.86, grv*0.74], -1)*(0.9+0.2*fnoise(N, 1.5, 10))[..., None]
save(rgb, 'gravel_albedo.jpg')
save(normal_from_height(gh, 4.0), 'gravel_normal.jpg')
# ---------------- Carbon fibre (2x2 twill) ----------------
M = 512; cells = 32; s = M//cells
yy, xx = np.mgrid[0:M, 0:M]
cx = (xx//s); cy = (yy//s)
fx = (xx % s)/s; fy = (yy % s)/s
over = ((cx + cy)//2) % 2  # twill
along = np.where(over == 0, fx, fy)
across = np.where(over == 0, fy, fx)
tow = np.sin(across*np.pi)**0.6
fibre = band(M, 60, 250, 11)
val = 0.05 + 0.09*tow*(0.7+0.3*fibre)
h = tow*0.6 + 0.4*fibre*tow
save(np.stack([val, val, val*1.08], -1), 'carbon_albedo.jpg', 92)
save(normal_from_height(h, 2.5), 'carbon_normal.jpg', 92)
# ---------------- Concrete ----------------
cn = fnoise(N, 1.1, 12); pits = (band(N, 200, 500, 13) > 0.78)*0.15
cval = 0.55 + 0.15*cn - pits
save(np.stack([cval, cval*0.98, cval*0.94], -1), 'concrete_albedo.jpg')
save(normal_from_height(cn*0.5 + pits, 2.0), 'concrete_normal.jpg')
# ---------------- Particles ----------------
P = 128; yy, xx = np.mgrid[0:P, 0:P]/(P-1)*2-1
d = np.sqrt(xx*xx+yy*yy)
puff = np.clip(1-d, 0, 1)**1.6 * (0.6+0.4*band(P, 3, 12, 14))
a = np.clip(puff*1.4, 0, 1)
save(np.dstack([np.full_like(a, 0.92), np.full_like(a, 0.92), np.full_like(a, 0.92), a]), 'smoke.png')
S = 64; yy, xx = np.mgrid[0:S, 0:S]/(S-1)*2-1
g = np.exp(-(xx*xx*18 + yy*yy*1.2))
save(np.dstack([np.ones_like(g), 0.75+0.25*g, 0.35+0.4*g, g]), 'spark.png')
# ---------------- Tree card (original, procedurally drawn) ----------------
def tree_card(seed, w=256, hgt=512, conifer=False):
    r = np.random.default_rng(seed)
    im = Image.new('RGBA', (w, hgt), (0, 0, 0, 0)); dr = ImageDraw.Draw(im)
    # trunk and a few branches
    dr.polygon([(w//2-7, hgt), (w//2+7, hgt), (w//2+3, int(hgt*0.3)), (w//2-3, int(hgt*0.3))], fill=(62, 48, 36, 255))
    if not conifer:
        for k in range(7):
            y = hgt*r.uniform(0.35, 0.7); side = r.choice([-1, 1])
            dr.line([(w//2, y), (w//2+side*r.uniform(30, 90), y-r.uniform(30, 90))], fill=(62, 48, 36, 255), width=3)
    # clusters of small leaves
    if conifer:
        centres = [(w/2 + r.uniform(-1, 1)*w*0.42*t, hgt*(0.06+0.78*t), 10+18*t) for t in np.sort(r.uniform(0.04, 1, 70))]
        base = np.array([34, 62, 38])
    else:
        centres = []
        for k in range(34):
            ang = r.uniform(0, 2*np.pi); rr = np.sqrt(r.uniform(0, 1))
            centres.append((w/2 + np.cos(ang)*rr*w*0.38, hgt*0.33 + np.sin(ang)*rr*hgt*0.25, r.uniform(18, 34)))
        base = np.array([58, 86, 36])
    for (cx, cy, cr) in centres:
        for i in range(int(cr*5)):
            a = r.uniform(0, 2*np.pi); d = np.sqrt(r.uniform(0, 1))*cr
            x = cx + np.cos(a)*d; y = cy + np.sin(a)*d*0.8
            lit = 0.55 + 0.45*(-(np.sin(a)*d/cr)*0.6 - (np.cos(a)*d/cr)*0.3) - (y/hgt)*0.35
            lit += r.uniform(-0.15, 0.15)
            c = np.clip(base*(0.55+lit*0.8), 8, 255).astype(int)
            rad = r.uniform(1.5, 3.5)
            dr.ellipse([x-rad, y-rad, x+rad*1.3, y+rad], fill=(int(c[0]), int(c[1]), int(c[2]), 255))
    return im.filter(ImageFilter.GaussianBlur(0.35))
for i, (seed, con) in enumerate([(21, False), (22, True), (23, False)]):
    tc = tree_card(seed, conifer=con)
    tc.save(os.path.join(OUT, f'tree{i}.png'), optimize=True); print(f'tree{i}.png', os.path.getsize(os.path.join(OUT, f'tree{i}.png'))//1024, 'KB')
# ---------------- Crowd (spectator texture for grandstands) ----------------
C = 512; im = Image.new('RGB', (C, C), (40, 40, 44)); dr = ImageDraw.Draw(im); r = np.random.default_rng(30)
rows = 16
for ry in range(rows):
    y0 = ry*C/rows
    dr.rectangle([0, y0+C/rows*0.7, C, y0+C/rows], fill=(70, 72, 78))
    x = 0
    while x < C:
        if r.uniform() < 0.88:
            shirt = tuple(int(v) for v in r.choice([[200, 40, 40], [240, 240, 240], [30, 60, 160], [240, 190, 30], [20, 20, 20], [60, 140, 70], [230, 110, 30], [120, 120, 130]]) * r.uniform(0.7, 1.0))
            skin = tuple(int(v) for v in r.choice([[230, 190, 160], [190, 140, 100], [120, 80, 55], [240, 205, 180]]))
            dr.rectangle([x+2, y0+C/rows*0.35, x+12, y0+C/rows*0.75], fill=shirt)
            dr.ellipse([x+4, y0+C/rows*0.08, x+10, y0+C/rows*0.4], fill=skin)
        x += r.uniform(12, 16)
save(np.asarray(im), 'crowd.jpg', 85)
