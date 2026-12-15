# Makes the home-screen icons: a navy card with a white circuit drawn as one thick line, like the Grand Prix poster.
import math, sys
from PIL import Image, ImageDraw
out = sys.argv[1] if len(sys.argv) > 1 else 'public'
def icon(n):
    s = 4  # draw big, then shrink for smooth edges
    W = n * s
    im = Image.new('RGB', (W, W), (20, 33, 61))
    d = ImageDraw.Draw(im)
    pts = []
    for i in range(1441):
        t = i / 1440 * 2 * math.pi
        r = 0.30 + 0.05 * math.sin(3 * t) + 0.03 * math.cos(5 * t)
        x = 0.5 + r * math.cos(t) * 1.05 + 0.04 * math.sin(2 * t)
        y = 0.52 + r * math.sin(t) * 0.78
        pts.append((x * W, y * W))
    rr = W * 0.0375
    for x, y in pts:
        d.ellipse([x - rr, y - rr, x + rr, y + rr], fill=(251, 252, 253))
    sx, sy = pts[0]
    d.rectangle([sx - W * 0.06, sy - W * 0.012, sx + W * 0.06, sy + W * 0.012], fill=(215, 38, 30))
    return im.resize((n, n), Image.LANCZOS)
for n in (192, 512):
    icon(n).save(f'{out}/icon-{n}.png', optimize=True)
