"""Generate original WebIntentOS geometric extension icons (16, 32, 48, 128 px)."""

from pathlib import Path
from PIL import Image, ImageDraw

ASSETS_DIR = Path(__file__).resolve().parent.parent / "assets"
ASSETS_DIR.mkdir(parents=True, exist_ok=True)


def draw_icon(size: int) -> Image.Image:
    # Draw at 4x resolution then downsample cleanly for crisp edges
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    pad = max(2, int(s * 0.06))
    radius = max(4, int(s * 0.16))
    offset = max(2, int(s * 0.06))

    # Hard neo-brutalist off-white offset shadow
    d.rounded_rectangle(
        [pad + offset, pad + offset, s - pad, s - pad],
        radius=radius,
        fill=(245, 245, 240, 255),
    )
    # Matte charcoal base card with crisp border
    d.rounded_rectangle(
        [pad, pad, s - pad - offset, s - pad - offset],
        radius=radius,
        fill=(18, 18, 22, 255),
        outline=(59, 130, 246, 255),
        width=max(2, int(s * 0.05)),
    )

    # Original geometric navigation compass / pointer chevron in electric blue + off-white
    cx = (pad + (s - pad - offset)) / 2
    cy = (pad + (s - pad - offset)) / 2
    r = s * 0.24
    pointer = [
        (cx - r * 0.65, cy - r * 0.75),
        (cx + r * 0.9, cy),
        (cx - r * 0.25, cy + r * 0.22),
        (cx - r * 0.45, cy + r * 0.9),
    ]
    d.polygon(pointer, fill=(59, 130, 246, 255), outline=(245, 245, 240, 255))

    return img.resize((size, size), Image.Resampling.LANCZOS)


for sz in (16, 32, 48, 128):
    draw_icon(sz).save(ASSETS_DIR / f"icon{sz}.png", format="PNG")
print("Generated icons in", ASSETS_DIR)
