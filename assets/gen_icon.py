#!/usr/bin/env python3
"""Generate the Pagey macOS app icon (Cozy Buddy Pagey die-cut sticker style).

Renders Cozy Buddy Pagey (Smiling Edition) at 1024x1024 using exact analytical
Euclidean signed distance fields (pure white interior + uniform bold #0C0D10 ink
strokes + uniform die-cut white sticker halo + soft macOS Dock drop shadow),
writes all PNGs into assets/Pagey.iconset, and invokes iconutil to build
assets/icon.icns.

    python3 assets/gen_icon.py
"""
import math
import os
import subprocess
import sys

import numpy as np
from PIL import Image, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
ICONSET = os.path.join(HERE, "Pagey.iconset")
ICNS = os.path.join(HERE, "icon.icns")

SZ = 1024
SCALE = SZ / 100.0
INK = np.array([12, 13, 16], dtype=np.float32)       # #0C0D10
WHITE = np.array([255, 255, 255], dtype=np.float32)  # #FFFFFF

SIZES = {
    "icon_16x16.png": 16,
    "icon_16x16@2x.png": 32,
    "icon_32x32.png": 32,
    "icon_32x32@2x.png": 64,
    "icon_128x128.png": 128,
    "icon_128x128@2x.png": 256,
    "icon_256x256.png": 256,
    "icon_256x256@2x.png": 512,
    "icon_512x512.png": 512,
    "icon_512x512@2x.png": 1024,
}


def smoothstep_edge(d: np.ndarray, aa: float = 0.85) -> np.ndarray:
    return np.clip(0.5 - d / (2.0 * aa), 0.0, 1.0)


def cubic_bezier(
    p0: tuple[float, float],
    p1: tuple[float, float],
    p2: tuple[float, float],
    p3: tuple[float, float],
    n: int,
) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    for i in range(n):
        t = i / n
        u = 1.0 - t
        x = (u**3) * p0[0] + 3 * (u**2) * t * p1[0] + 3 * u * (t**2) * p2[0] + (t**3) * p3[0]
        y = (u**3) * p0[1] + 3 * (u**2) * t * p1[1] + 3 * u * (t**2) * p2[1] + (t**3) * p3[1]
        pts.append((x, y))
    return pts


def cubic_bezier_inclusive(
    p0: tuple[float, float],
    p1: tuple[float, float],
    p2: tuple[float, float],
    p3: tuple[float, float],
    n: int,
) -> list[tuple[float, float]]:
    pts = cubic_bezier(p0, p1, p2, p3, n)
    pts.append(p3)
    return pts


def arc_pts(
    cx: float, cy: float, r: float, a0: float, a1: float, n: int = 18
) -> list[tuple[float, float]]:
    return [
        (cx + r * math.cos(a0 + (a1 - a0) * (i / n)), cy + r * math.sin(a0 + (a1 - a0) * (i / n)))
        for i in range(n + 1)
    ]


def closed_poly_sdf(gx: np.ndarray, gy: np.ndarray, poly: list[tuple[float, float]]) -> np.ndarray:
    """Exact Euclidean signed distance (negative inside, positive outside) to closed polygon."""
    pts = np.asarray(poly, dtype=np.float32)
    a = pts
    b = np.roll(pts, -1, axis=0)
    vx = b[:, 0] - a[:, 0]
    vy = b[:, 1] - a[:, 1]
    len2 = np.maximum(vx * vx + vy * vy, 1e-12)

    px = gx.ravel()
    py = gy.ravel()
    n_pts = px.shape[0]
    min_d2 = np.full(n_pts, 1e12, dtype=np.float32)
    inside = np.zeros(n_pts, dtype=bool)

    chunk = 16384
    ax = a[:, 0][None, :]
    ay = a[:, 1][None, :]
    bx = b[:, 0][None, :]
    by = b[:, 1][None, :]
    vx_b = vx[None, :]
    vy_b = vy[None, :]
    len2_b = len2[None, :]

    for s in range(0, n_pts, chunk):
        e = min(n_pts, s + chunk)
        cx = px[s:e, None]
        cy = py[s:e, None]
        wx = cx - ax
        wy = cy - ay
        t = np.clip((wx * vx_b + wy * vy_b) / len2_b, 0.0, 1.0)
        dx = wx - t * vx_b
        dy = wy - t * vy_b
        min_d2[s:e] = np.min(dx * dx + dy * dy, axis=1)

        cond = (ay > cy) != (by > cy)
        x_int = ax + (cy - ay) * vx_b / np.where(np.abs(vy_b) < 1e-12, 1e-12, vy_b)
        cross = cond & (cx < x_int)
        inside[s:e] = (np.sum(cross, axis=1) % 2) == 1

    dist = np.sqrt(min_d2).reshape(gx.shape)
    return np.where(inside.reshape(gx.shape), -dist, dist)


def seg_dist(
    gx: np.ndarray, gy: np.ndarray, x0: float, y0: float, x1: float, y1: float
) -> np.ndarray:
    vx = x1 - x0
    vy = y1 - y0
    len2 = max(vx * vx + vy * vy, 1e-12)
    t = np.clip(((gx - x0) * vx + (gy - y0) * vy) / len2, 0.0, 1.0)
    return np.hypot(gx - (x0 + t * vx), gy - (y0 + t * vy))


def polyline_dist(
    gx: np.ndarray, gy: np.ndarray, pts_list: list[tuple[float, float]]
) -> np.ndarray:
    d = np.full(gx.shape, 1e12, dtype=np.float32)
    for (x0, y0), (x1, y1) in zip(pts_list, pts_list[1:]):
        if x0 == x1 and y0 == y1:
            continue
        d = np.minimum(d, seg_dist(gx, gy, x0, y0, x1, y1))
    return d


def render_cozy_pagey_sticker() -> Image.Image:
    y, x = np.mgrid[0:SZ, 0:SZ].astype(np.float32)
    gx, gy = x / SCALE, y / SCALE

    # Silhouette (x0=20.0, x1=80.0, y_top=13.0, r_tl=12.0, fold=16.5)
    pts: list[tuple[float, float]] = []
    pts.extend(arc_pts(32.0, 25.0, 12.0, math.pi, 1.5 * math.pi, 18))
    pts.extend(cubic_bezier_inclusive((61.3, 13.0), (63.5, 13.0), (64.7, 13.6), (65.9, 14.8), 8))
    pts.extend(cubic_bezier_inclusive((78.2, 27.1), (79.4, 28.3), (80.0, 29.5), (80.0, 31.7), 8))
    pts.extend(cubic_bezier((80.0, 78.0), (80.0, 86.2), (71.5, 88.2), (65.0, 83.2), 18))
    pts.extend(cubic_bezier((65.0, 83.2), (56.5, 76.6), (43.5, 76.6), (35.0, 83.2), 22))
    pts.extend(cubic_bezier_inclusive((35.0, 83.2), (28.5, 88.2), (20.0, 86.2), (20.0, 78.0), 18))

    body_sdf = closed_poly_sdf(gx, gy, pts) * SCALE

    # Dog-ear crease
    crease_pts = (
        [(64.0, 13.5)]
        + cubic_bezier_inclusive((64.0, 24.6), (64.0, 29.0), (64.0, 29.0), (68.4, 29.0), 14)
        + [(68.4, 29.0), (79.5, 29.0)]
    )
    d_crease = polyline_dist(gx, gy, crease_pts) - 1.9

    # Smiling Face (optically centered at x = 48.5)
    d_eye_l = seg_dist(gx, gy, 39.2, 43.5, 39.2, 49.8) - 2.55
    d_eye_r = seg_dist(gx, gy, 57.8, 43.5, 57.8, 49.8) - 2.55
    smile_pts = cubic_bezier_inclusive((42.5, 57.2), (45.0, 62.0), (52.0, 62.0), (54.5, 57.2), 24)
    d_smile = polyline_dist(gx, gy, smile_pts) - 2.0

    marks_sdf = np.minimum(
        d_crease,
        np.minimum(np.minimum(d_eye_l, d_eye_r), d_smile),
    ) * SCALE

    stroke_half = 2.05 * SCALE
    halo_w = 3.85 * SCALE
    aa = 0.85

    sticker_alpha = smoothstep_edge(body_sdf - (stroke_half + halo_w), aa)
    outline_sdf = np.abs(body_sdf) - stroke_half
    marks_clipped = np.maximum(marks_sdf, body_sdf + stroke_half * 0.25)
    ink_cov = smoothstep_edge(np.minimum(outline_sdf, marks_clipped), aa)

    rgb = WHITE[None, None, :] * (1.0 - ink_cov[..., None]) + INK[None, None, :] * ink_cov[..., None]
    rgba = np.empty((SZ, SZ, 4), dtype=np.uint8)
    rgba[..., :3] = np.clip(np.round(rgb), 0, 255).astype(np.uint8)
    rgba[..., 3] = np.clip(np.round(sticker_alpha * 255.0), 0, 255).astype(np.uint8)
    sticker = Image.fromarray(rgba)

    # Subtle macOS Dock drop shadow
    canvas = Image.new("RGBA", (SZ, SZ), (0, 0, 0, 0))
    sh_alpha = sticker.split()[3].point(lambda a: int(a * 56 / 255))
    sh = Image.new("RGBA", (SZ, SZ), (10, 14, 24, 255))
    sh.putalpha(sh_alpha)
    canvas.paste(sh, (0, 10))
    canvas = canvas.filter(ImageFilter.GaussianBlur(16))
    canvas.alpha_composite(sticker)
    return canvas


def main() -> int:
    master = render_cozy_pagey_sticker()
    os.makedirs(ICONSET, exist_ok=True)
    for name, px in SIZES.items():
        master.resize((px, px), Image.Resampling.LANCZOS).save(os.path.join(ICONSET, name))
    subprocess.run(["iconutil", "-c", "icns", ICONSET, "-o", ICNS], check=True)
    print(f"wrote {ICONSET}/ + {ICNS}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
