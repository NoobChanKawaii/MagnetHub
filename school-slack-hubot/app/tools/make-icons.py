#!/usr/bin/env python3
"""Generate Tauri bundle icons (PNG sizes + ICNS + ICO) from one drawing.
Fixes: Failed to create app icon: No matching IconType (was a 1x1 PNG)."""
from PIL import Image, ImageDraw
import os

OUT = os.path.join(os.path.dirname(__file__), "..", "src-tauri", "icons")
S = 1024
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
# dark forest rounded square
d.rounded_rectangle([32, 32, S - 32, S - 32], radius=220, fill=(10, 42, 38, 255))
d.rounded_rectangle([32, 32, S - 32, S - 32], radius=220, outline=(94, 234, 212, 160), width=10)
# magnet (horseshoe): thick arc + legs, mint with white tips
cx, cy, r, w = S // 2, 470, 230, 150
d.arc([cx - r, cy - r, cx + r, cy + r], start=180, end=360, fill=(45, 212, 191, 255), width=w)
for x in (cx - r, cx + r):
    d.rectangle([x - w // 2, cy, x + w // 2, cy + 210], fill=(45, 212, 191, 255))
    d.rectangle([x - w // 2, cy + 210, x + w // 2, cy + 330], fill=(240, 253, 250, 255))
os.makedirs(OUT, exist_ok=True)
img.save(os.path.join(OUT, "icon.png"))  # 1024
for name, size in [("32x32.png", 32), ("128x128.png", 128), ("128x128@2x.png", 256)]:
    img.resize((size, size), Image.LANCZOS).save(os.path.join(OUT, name))
img.save(os.path.join(OUT, "icon.icns"))
img.save(os.path.join(OUT, "icon.ico"), sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print("icons:", sorted(os.listdir(OUT)))
