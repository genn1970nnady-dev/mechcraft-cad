"""Иконка MechCraft CAD: изометрический каркасный куб на тёмном фоне.

Генерирует build/icon.png (512×512, для Linux/AppImage) и build/icon.ico
(мультисайзовый, для NSIS/Windows). Запуск: python3 scripts/make_icon.py
"""
from PIL import Image, ImageDraw

SIZE = 512
# Тёмный фон со скруглением (радиус ~10% стороны).
BG = (16, 20, 26, 255)
EDGE = (125, 211, 252, 255)   # светло-голубые рёбра
FACE = (30, 41, 59, 255)      # заливка видимых граней
ACCENT = (244, 63, 94, 255)   # красная секущая плоскость

def rounded_bg(draw: ImageDraw.ImageDraw, size: int) -> None:
    draw.rounded_rectangle([0, 0, size - 1, size - 1], radius=size // 10, fill=BG)

def cube(cx: float, cy: float, r: float) -> dict:
    """Координаты изометрического куба: 6 внешних вершин + центр."""
    import math
    # Изометрия: углы 30° от горизонтали.
    dx = r * math.cos(math.radians(30))
    dy = r * math.sin(math.radians(30))
    top = (cx, cy - r)
    left = (cx - dx, cy - r + dy)
    right = (cx + dx, cy - r + dy)
    mid_l = (cx - dx, cy + dy)
    mid_r = (cx + dx, cy + dy)
    mid_c = (cx, cy - r + 2 * dy)
    bottom = (cx, cy + r)
    return {
        "top": top, "left": left, "right": right,
        "mid_l": mid_l, "mid_r": mid_r, "mid_c": mid_c, "bottom": bottom,
    }

def main() -> None:
    img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    rounded_bg(d, SIZE)

    c = cube(SIZE / 2, SIZE / 2, SIZE * 0.30)
    # Видимые грани: верхняя и две боковые.
    d.polygon([c["top"], c["right"], c["mid_c"]], fill=FACE)
    d.polygon([c["top"], c["left"], c["mid_c"]], fill=FACE)
    d.polygon([c["left"], c["mid_l"], c["bottom"], c["mid_c"]], fill=FACE)
    d.polygon([c["right"], c["mid_r"], c["bottom"], c["mid_c"]], fill=FACE)
    # Рёбра каркаса.
    edges = [
        (c["top"], c["left"]), (c["top"], c["right"]),
        (c["left"], c["mid_l"]), (c["right"], c["mid_r"]),
        (c["mid_c"], c["top"]), (c["mid_c"], c["left"]), (c["mid_c"], c["right"]),
        (c["mid_l"], c["bottom"]), (c["mid_r"], c["bottom"]), (c["mid_c"], c["bottom"]),
    ]
    w = max(6, SIZE // 64)
    for a, b in edges:
        d.line([a, b], fill=EDGE, width=w)

    # Секущая плоскость: диагональный штрих через верхний правый.
    sw = max(8, SIZE // 48)
    d.line([(c["top"][0] + SIZE * 0.10, c["top"][1] - SIZE * 0.02),
            (c["right"][0] + SIZE * 0.06, c["right"][1] - SIZE * 0.16)],
           fill=ACCENT, width=sw)

    img.save("build/icon.png")
    sizes = [(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)]
    img.save("build/icon.ico", sizes=sizes)
    print("build/icon.png", img.size, "и build/icon.ico", sizes, "— готово")

if __name__ == "__main__":
    main()
