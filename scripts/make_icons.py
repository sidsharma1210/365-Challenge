"""
Generates the app icons (PNG) for the 365 Challenge PWA.

Run from the project folder:   python3 scripts/make_icons.py

Uses only the Python standard library, so nothing needs to be installed.
The design: an emerald rounded square with a white progress ring and a check mark.
Maskable icons keep the artwork inside the central "safe zone" so Android can crop
them into circles or squircles without cutting off the design.
"""
import math
import os
import struct
import zlib

OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "icons")
SUPERSAMPLE = 3  # sub-pixel samples per axis, for smooth edges

EMERALD_TOP = (16, 185, 129)
EMERALD_BOTTOM = (4, 120, 87)
WHITE = (255, 255, 255)


def write_png(path, width, height, pixels):
    """Writes RGBA pixels (a flat list of (r, g, b, a) tuples) as a PNG file."""
    raw = bytearray()
    for y in range(height):
        raw.append(0)  # filter type "none" for this row
        for x in range(width):
            raw.extend(pixels[y * width + x])

    def chunk(tag, data):
        body = tag + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(bytes(raw), 9))
    png += chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)


def dist_to_segment(px, py, ax, ay, bx, by):
    vx, vy = bx - ax, by - ay
    t = max(0.0, min(1.0, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)))
    cx, cy = ax + t * vx, ay + t * vy
    return math.hypot(px - cx, py - cy)


def render(size, maskable=False):
    """Returns RGBA pixels for one icon. Coordinates are in the 0..1 space of the icon."""
    # Maskable icons: artwork scaled into the central 80% safe zone.
    scale = 0.64 if maskable else 1.0
    cx = cy = 0.5
    ring_r = 0.34 * scale
    ring_w = 0.085 * scale
    progress = 0.72  # fraction of the ring filled
    start_angle = -math.pi / 2
    # Check mark points, relative to the centre.
    check = [(-0.16 * scale, 0.01 * scale), (-0.04 * scale, 0.13 * scale), (0.18 * scale, -0.12 * scale)]
    check_w = 0.075 * scale
    corner = 0.0 if maskable else 0.23  # maskable icons are drawn full-bleed by the OS

    pixels = []
    n = SUPERSAMPLE
    for y in range(size):
        for x in range(size):
            acc = [0.0, 0.0, 0.0, 0.0]
            for sy in range(n):
                for sx in range(n):
                    fx = (x + (sx + 0.5) / n) / size
                    fy = (y + (sy + 0.5) / n) / size
                    # Rounded-square coverage (inside test).
                    qx = max(abs(fx - 0.5) - (0.5 - corner), 0.0)
                    qy = max(abs(fy - 0.5) - (0.5 - corner), 0.0)
                    inside = (qx * qx + qy * qy) <= (corner * corner) or (abs(fx - 0.5) <= 0.5 - corner and abs(fy - 0.5) <= 0.5)
                    if corner == 0.0:
                        inside = True
                    if not inside:
                        acc[3] += 0
                        continue
                    t = fy  # vertical gradient
                    r = EMERALD_TOP[0] + (EMERALD_BOTTOM[0] - EMERALD_TOP[0]) * t
                    g = EMERALD_TOP[1] + (EMERALD_BOTTOM[1] - EMERALD_TOP[1]) * t
                    b = EMERALD_TOP[2] + (EMERALD_BOTTOM[2] - EMERALD_TOP[2]) * t
                    color = [r, g, b]

                    dx, dy = fx - cx, fy - cy
                    d = math.hypot(dx, dy)
                    # White track ring (translucent) and progress arc (solid).
                    if abs(d - ring_r) <= ring_w / 2:
                        ang = math.atan2(dy, dx)
                        frac = ((ang - start_angle) % (2 * math.pi)) / (2 * math.pi)
                        if frac <= progress:
                            color = [WHITE[0], WHITE[1], WHITE[2]]
                        else:
                            color = [c * 0.7 + 255 * 0.3 for c in color]
                    # Check mark.
                    cdist = min(
                        dist_to_segment(dx, dy, check[0][0], check[0][1], check[1][0], check[1][1]),
                        dist_to_segment(dx, dy, check[1][0], check[1][1], check[2][0], check[2][1]),
                    )
                    if cdist <= check_w / 2:
                        color = [WHITE[0], WHITE[1], WHITE[2]]

                    acc[0] += color[0]
                    acc[1] += color[1]
                    acc[2] += color[2]
                    acc[3] += 255
            total = n * n
            a = acc[3] / total
            if a == 0:
                pixels.append((0, 0, 0, 0))
            else:
                pixels.append((
                    int(round(acc[0] / (acc[3] / 255))) if acc[3] else 0,
                    int(round(acc[1] / (acc[3] / 255))) if acc[3] else 0,
                    int(round(acc[2] / (acc[3] / 255))) if acc[3] else 0,
                    int(round(a)),
                ))
    return pixels


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    targets = [
        ("favicon-32.png", 32, False),
        ("apple-touch-icon.png", 180, False),
        ("icon-192.png", 192, False),
        ("icon-512.png", 512, False),
        ("icon-maskable-512.png", 512, True),
    ]
    for name, size, maskable in targets:
        path = os.path.join(OUT_DIR, name)
        write_png(path, size, size, render(size, maskable))
        print(f"wrote {os.path.relpath(path)} ({size}x{size}{', maskable' if maskable else ''})")


if __name__ == "__main__":
    main()
