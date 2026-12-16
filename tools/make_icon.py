#!/usr/bin/env python3
"""LogForge icon (A.R.J, FORGE brand): flat 2D, glossy black frame inset ~75%
of a transparent canvas, gold log lines, red alert dot, gold magnifier.
No white or off-white anywhere."""
from PIL import Image, ImageDraw

S = 1024
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
# Frame inset to ~75% (128px margin each side)
m = 128
box = [m, m, S - m, S - m]
# glossy black body with subtle vertical sheen (still flat shapes)
d.rounded_rectangle(box, radius=150, fill=(10, 10, 12, 255))
d.rounded_rectangle([m, m, S - m, m + 300], radius=150, fill=(28, 28, 34, 255))
d.rectangle([m, m + 200, S - m, m + 300], fill=(28, 28, 34, 255))
d.rounded_rectangle(box, radius=150, outline=(232, 179, 60, 255), width=22)

# Log lines (gold, varying lengths) with priority dots
lines = [
    (300, 560, (224, 35, 46, 255)),    # red dot row
    (400, 640, (232, 179, 60, 255)),
    (500, 500, (232, 179, 60, 255)),
    (600, 600, (184, 173, 151, 255)),
]
for y, end, dot in lines:
    d.ellipse([250, y - 26, 302, y + 26], fill=dot)
    d.rounded_rectangle([340, y - 24, end, y + 24], radius=24, fill=(246, 210, 122, 255))

# Magnifier: gold ring, glossy black centre, red handle
cx, cy, r = 640, 620, 150
d.line([cx + 100, cy + 100, cx + 205, cy + 205], fill=(224, 35, 46, 255), width=64)
d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(10, 10, 12, 255),
          outline=(232, 179, 60, 255), width=42)
# small gold lines inside lens
d.rounded_rectangle([cx - 78, cy - 52, cx + 78, cy - 16], radius=18, fill=(246, 210, 122, 255))
d.rounded_rectangle([cx - 78, cy + 16, cx + 40, cy + 52], radius=18, fill=(224, 35, 46, 255))

img.save("icon-1024.png")
for size, name in [(512, "icon-512.png"), (192, "icon-192.png")]:
    img.resize((size, size), Image.LANCZOS).save(name)
img.resize((180, 180), Image.LANCZOS).save("apple-touch-icon.png")

# Mask + size contact sheet on dark checker (no white)
sheet = Image.new("RGBA", (1024, 640), (20, 20, 24, 255))
sd = ImageDraw.Draw(sheet)
x = 24
for label, mask_kind in [("circle", "circle"), ("squircle", "squircle"), ("rounded", "rounded")]:
    tile = img.resize((256, 256), Image.LANCZOS)
    mask = Image.new("L", (256, 256), 0)
    md = ImageDraw.Draw(mask)
    if mask_kind == "circle":
        md.ellipse([0, 0, 256, 256], fill=255)
    elif mask_kind == "squircle":
        md.rounded_rectangle([0, 0, 256, 256], radius=110, fill=255)
    else:
        md.rounded_rectangle([0, 0, 256, 256], radius=56, fill=255)
    bg = Image.new("RGBA", (256, 256), (36, 36, 44, 255))
    bg.paste(tile, (0, 0), tile)
    bg.putalpha(mask)
    sheet.paste(bg, (x, 24), bg)
    sd.text((x + 8, 292), label, fill=(246, 210, 122, 255))
    x += 288
x = 24
for size in (96, 64, 48, 32):
    tile = img.resize((size, size), Image.LANCZOS)
    bg = Image.new("RGBA", (size, size), (36, 36, 44, 255))
    bg.paste(tile, (0, 0), tile)
    sheet.paste(bg, (x, 360), bg)
    sd.text((x, 360 + size + 10), f"{size}px", fill=(246, 210, 122, 255))
    x += size + 56
sheet.save("icon-contact-sheet.png")

# Verify: no near-white pixels, transparent corners
px = img.load()
white = sum(1 for yy in range(0, S, 4) for xx in range(0, S, 4)
            if px[xx, yy][3] > 0 and min(px[xx, yy][:3]) > 235)
print("near-white sampled pixels:", white)
print("corner alpha:", px[0, 0][3], px[S - 1, S - 1][3])
assert white == 0 and px[0, 0][3] == 0
print("icon OK")
