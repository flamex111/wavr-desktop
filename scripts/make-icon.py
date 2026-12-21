"""Generate every wavr icon from Krishna's exact logo file.

Source: assets/wavr-logo.jpg.b64 — the gold cursive "wavr" on a black
rounded square, supplied by Krishna (4096px original, stored 1024px
JPEG base64 because snapshot push carries UTF-8 only). This is the
logo; never derive icons from desktop/src/main/resources/icons/
wavr-icon.png (the old red BitChord mark) or 1-wavrmark.png (gold "w"
only). CI runs this before packaging, so the shipped icon.ico is
always this exact artwork.
"""
import base64
import io
import os

from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SOURCE = os.path.join(ROOT, "assets/wavr-logo.jpg.b64")


def source_image():
    lines = [l.strip() for l in open(SOURCE) if l.strip() and not l.startswith("#")]
    return Image.open(io.BytesIO(base64.b64decode("".join(lines)))).convert("RGB")


def render(size, src):
    """Exact artwork resized, corners cut to the logo's rounded shape."""
    ss = 4
    big = size * ss
    im = src.resize((big, big), Image.LANCZOS).convert("RGBA")
    mask = Image.new("L", (big, big), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [0, 0, big - 1, big - 1], radius=big * 0.27, fill=255)
    im.putalpha(mask)
    return im.resize((size, size), Image.LANCZOS)


def main():
    src = source_image()
    build = os.path.join(ROOT, "desktop/build")
    os.makedirs(build, exist_ok=True)
    icon = render(512, src)
    icon.save(os.path.join(build, "icon.png"))
    icon.save(
        os.path.join(build, "icon.ico"),
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    for name, size in [("tray.png", 16), ("tray@2x.png", 32), ("tray@3x.png", 48)]:
        render(size, src).save(os.path.join(build, name))
    # Favicon + extension icons carry the same exact mark.
    render(512, src).save(os.path.join(ROOT, "app/public/favicon.png"))
    ext = os.path.join(ROOT, "extension/public/icon")
    os.makedirs(ext, exist_ok=True)
    for size in (16, 32, 48, 96, 128):
        render(size, src).save(os.path.join(ext, f"{size}.png"))
    print("wavr exact-logo icons generated", os.path.getsize(os.path.join(build, "icon.ico")))


if __name__ == "__main__":
    main()
