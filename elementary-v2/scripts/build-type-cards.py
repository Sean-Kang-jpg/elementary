"""Rebuild the two static artwork sizes from the approved JSON copy.

Run from elementary-v2 with:
    uv run --with pillow python scripts/build-type-cards.py --font /path/to/Korean-font.ttf
On macOS the default is Apple SD Gothic Neo.
"""
import argparse
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
PALETTES = [
    ("#eee6f8", "#5a3a84", "#dfcdf3"),
    ("#e5effa", "#315880", "#c0daf4"),
    ("#faeadf", "#813f25", "#f5cdb5"),
    ("#e4f1e8", "#2b6246", "#c0e4cb"),
    ("#f6e6ef", "#783953", "#ecc5dc"),
    ("#f6eedb", "#6d501b", "#eddbab"),
]


def card(kind, palette, size, font_file):
    background, accent, fill = palette
    width, height = size
    portrait = height > width
    margin = 78 if portrait else 66
    image = Image.new("RGB", size, background)
    draw = ImageDraw.Draw(image)

    def text(label, x, y, font_size, color, limit):
        font = ImageFont.truetype(font_file, font_size)
        while draw.textlength(label, font=font) > limit:
            font_size -= 1
            font = ImageFont.truetype(font_file, font_size)
        draw.text((x, y), label, font=font, fill=color)

    draw.rounded_rectangle((margin - 20, 46, width - margin + 20, height - 46), 50, "#fffdfb")
    text("어디초", margin + 18, 76, 38, accent, 220)
    draw.line((margin + 18, 139, width - margin - 18, 139), fill=fill, width=3)
    text("우리 집 오후 유형 테스트", margin + 18, 173, 33, accent, 900)
    text(kind["name"], margin + 18, 236, 78 if portrait else 65, "#262034", width - 2 * margin - 36)
    text(kind["summary"], margin + 18, 341 if portrait else 322, 38 if portrait else 32, "#514658", width - 2 * margin - 36)

    top = 456 if portrait else 397
    bottom = height - 104 if portrait else height - 95
    left = margin + 18
    right = width - margin - 18
    events = kind["exampleDay"].split(" → ")
    if portrait:
        row = (bottom - top) // len(events)
        for i, label in enumerate(events):
            y = top + i * row
            draw.rounded_rectangle((left, y, right, y + row - 15), 24, fill if i % 2 == 0 else background)
            text(label, left + 29, y + (row - 50) // 2, 36, accent, right - left - 58)
    else:
        for i, label in enumerate(events):
            col = i % 3
            row = i // 3
            step = (right - left + 12) // 3
            x, y = left + col * step, top + row * 72
            draw.rounded_rectangle((x, y, x + step - 12, y + 56), 16, fill if i % 2 == 0 else background)
            text(label, x + 15, y + 13, 25, accent, step - 42)
    if portrait:
        text("초등생활, 한 칸씩", left, height - 96, 26, accent, 400)
    return image


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--font", default="/System/Library/Fonts/AppleSDGothicNeo.ttc")
    args = parser.parse_args()
    content = json.loads((ROOT / "src/content/type-test.json").read_text(encoding="utf-8"))
    output = ROOT / "public/type"
    output.mkdir(exist_ok=True)
    for kind, palette in zip(content["types"], PALETTES, strict=True):
        for suffix, size in [("og", (1200, 630)), ("card", (1080, 1350))]:
            card(kind, palette, size, args.font).save(output / f"{kind['code']}-{suffix}.png", optimize=True)


if __name__ == "__main__":
    main()
