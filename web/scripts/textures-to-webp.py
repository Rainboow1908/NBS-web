"""Convert GameMaker texture pages to lossless WebP.

Usage: python textures-to-webp.py <game-dir>

Only the generated texture pages are converted; other assets keep their
original format. Lossless WebP is visually identical to PNG and typically
cuts texture page size by ~40%.
"""
import glob
import os
import sys

try:
    from PIL import Image
except Exception as exc:  # Pillow is optional; postbuild falls back to PNG.
    print(f"[textures] Pillow unavailable, keeping PNG: {exc}")
    sys.exit(0)

if len(sys.argv) < 2:
    print("[textures] usage: textures-to-webp.py <game-dir>")
    sys.exit(2)

game_dir = sys.argv[1]
files = sorted(glob.glob(os.path.join(game_dir, "*_texture_*.png")))
if not files:
    print("[textures] no texture pages found")
    sys.exit(0)

before = 0
after = 0
converted = 0
for src in files:
    dst = os.path.splitext(src)[0] + ".webp"
    before += os.path.getsize(src)
    if os.path.exists(dst) and os.path.getmtime(dst) >= os.path.getmtime(src):
        after += os.path.getsize(dst)
        converted += 1
        continue
    try:
        with Image.open(src) as im:
            im.convert("RGBA").save(dst, "WEBP", lossless=True, quality=100, method=4)
        after += os.path.getsize(dst)
        converted += 1
    except Exception as exc:
        print(f"[textures] failed {os.path.basename(src)}: {exc}")
        if os.path.exists(dst):
            os.remove(dst)

print(
    f"[textures] {converted}/{len(files)} pages -> WebP, "
    f"{before / 1048576:.2f} MB -> {after / 1048576:.2f} MB"
)
