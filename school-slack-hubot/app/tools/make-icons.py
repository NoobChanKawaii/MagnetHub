#!/usr/bin/env python3
"""Generate Tauri bundle icons (PNG sizes + ICNS + ICO) from one drawing.

Motif (v36): minimal geometric "M" + attracted dot on deep green.
Flat, two colors, lots of negative space; legible at 32px.
Same mark as site/static/favicon.svg and the in-app brand.
CI regenerates icons with this script, so keep it self-contained (Pillow only).
"""
from PIL import Image, ImageDraw
import os

OUT = os.path.join(os.path.dirname(__file__), "..", "src-tauri", "icons")
S = 1024
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
# deep green rounded square (macOS-style margin)
d.rounded_rectangle([32, 32, S - 32, S - 32], radius=225, fill=(10, 42, 38, 255))
# M: one continuous stroke, round caps/joins (viewBox 24 -> scale)
k = S / 24
pts = [(5.5 * k, 18.5 * k), (5.5 * k, 7.5 * k), (12 * k, 13.5 * k), (18.5 * k, 7.5 * k), (18.5 * k, 18.5 * k)]
w = int(2.4 * k)
d.line(pts, fill=(232, 246, 240, 255), width=w, joint="curve")
for x, y in (pts[0], pts[-1]):  # round caps
    d.ellipse([x - w / 2, y - w / 2, x + w / 2, y + w / 2], fill=(232, 246, 240, 255))
# attracted dot (mint)
cx, cy, r = 12 * k, 5.2 * k, 1.5 * k
d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(45, 212, 191, 255))
os.makedirs(OUT, exist_ok=True)
img.save(os.path.join(OUT, "icon.png"))  # 1024
for name, size in [("32x32.png", 32), ("128x128.png", 128), ("128x128@2x.png", 256)]:
    img.resize((size, size), Image.LANCZOS).save(os.path.join(OUT, name))
img.save(os.path.join(OUT, "icon.icns"))
img.save(os.path.join(OUT, "icon.ico"), sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print("icons:", sorted(os.listdir(OUT)))
