"""Builds the 3D model of the MonsGeek M1 V5 TMR ISO used by the configurator.

    blender -b --factory-startup --python tools/model/build_keyboard.py -- [--no-ao] [--blend out.blend] [--render dir]

Writes ui/assets/m1v5.glb and ui/assets/m1v5-ao.webp. Everything is generated
from the numbers below, measured on the product photos (scale: 1u = 19.05 mm):
dimensions are close, not CAD-exact.

Frame: millimetres, X right, Y back, Z up; Z = 0 is the case bezel, which is
parallel to the keys (the viewer tilts the whole board by TILT_DEG). glTF turns
this into X right, Y up, Z front.

Keycap UVs are millimetres from the key centre, with V stored as 1 - v:
  UV0  unfolded cap: top in the middle, the four sides folded out flat (the
       shape of a dye-sub print template)
  UV1  same, but the sides are squeezed to the visible gap between two keys, so
       one picture spread over the whole board continues from key to key
"""
import math
import os
import sys

import bmesh
import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
ASSETS = os.path.join(ROOT, 'ui', 'assets')
ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []


def arg(name):
    return ARGS[ARGS.index(name) + 1] if name in ARGS else None


U = 19.05
TILT_DEG = 4.94
CX, CY = 8.25 * U, 59.5          # origin: centre of the case top

# ---------------------------------------------------------------- layout (u)
# code: (x, y, w) with y = top of the cell; rows pick the keycap profile.
LAYOUT = {}


def row(y, x, codes):
    for c in codes.split():
        name, _, w = c.partition(':')
        LAYOUT[name] = (x, y, float(w or 1))
        x += float(w or 1)


row(0, 0, 'Escape')
row(0, 1.25, 'F1 F2 F3 F4')
row(0, 5.5, 'F5 F6 F7 F8')
row(0, 9.75, 'F9 F10 F11 F12')
row(0, 14, 'Delete')
row(1.25, 0, 'Backquote Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace:2')
row(2.25, 0, 'Tab:1.5 KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Enter:1.5')
row(3.25, 0, 'CapsLock:1.75 KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote IntlRo')
row(4.25, 0, 'ShiftLeft:1.25 IntlBackslash KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight:1.75')
row(5.25, 0, 'ControlLeft:1.25 MetaLeft:1.25 AltLeft:1.25 Space:6.25 AltRight Fn ControlRight')
row(1.25, 15.5, 'Home')
row(2.25, 15.5, 'PageUp')
row(3.25, 15.5, 'PageDown')
row(4.25, 15.5, 'End')
row(4.5, 14.25, 'ArrowUp')
row(5.5, 13.25, 'ArrowLeft ArrowDown ArrowRight')

# Keycap profile per row: height above the bezel at the centre, slope of the
# top (dz/dy, positive = the front is lower), back inset, front inset.
PROFILE = {
    1: (11.6, 0.047, 1.35, 2.75),
    2: (11.4, 0.058, 0.90, 3.00),
    3: (9.5, -0.030, 0.55, 3.00),
    4: (8.8, -0.100, 0.45, 2.90),
    5: (9.1, -0.175, 0.85, 3.10),
    6: (9.5, -0.160, 0.70, 2.95),
}
SIDE_INSET = 2.15
CAP = U - 1.05        # keycap base, 1.05 mm gap
BASE_Z = -1.3         # keycap skirt, just below the bezel
DISH = 1.10           # depth of the finger scoop
FILLET = 0.50
SIDE_K = 0.39         # UV1: how much the sides are squeezed
ISO_NOTCH = 0.25 * U


def row_of(code):
    y = LAYOUT[code][1]
    return {0: 1, 1.25: 2, 2.25: 3, 3.25: 4, 4.25: 5, 4.5: 5}.get(y, 6)


# ----------------------------------------------------------------- outlines
def round_poly(verts, rc, rn, nseg, div):
    """Rounded rectilinear polygon (CCW). rc/rn: convex/concave radius. div[i]:
    pieces of the edge i -> i+1. Returns points and, for each, its outward
    normal and corner-half side ('front' ...)."""
    n = len(verts)
    pts = []
    for i in range(n):
        p0, p1, p2 = verts[i - 1], verts[i], verts[(i + 1) % n]
        d1 = _unit(p1[0] - p0[0], p1[1] - p0[1])
        d2 = _unit(p2[0] - p1[0], p2[1] - p1[1])
        cross = d1[0] * d2[1] - d1[1] * d2[0]
        r = rc if cross > 0 else rn
        a = (p1[0] - d1[0] * r, p1[1] - d1[1] * r)
        sgn = 1 if cross > 0 else -1
        c = (a[0] - d1[1] * r * sgn, a[1] + d1[0] * r * sgn)
        a0 = math.atan2(a[1] - c[1], a[0] - c[0])
        for s in range(nseg + 1):
            ang = a0 + sgn * (math.pi / 2) * s / nseg
            nx, ny = math.cos(ang) * sgn, math.sin(ang) * sgn
            pts.append((c[0] + math.cos(ang) * r, c[1] + math.sin(ang) * r, nx, ny))
        # straight edge towards the next corner
        p3 = verts[(i + 2) % n]
        d3 = _unit(p3[0] - p2[0], p3[1] - p2[1])
        cross2 = d2[0] * d3[1] - d2[1] * d3[0]
        r2 = rc if cross2 > 0 else rn
        e = (p2[0] - d2[0] * r2, p2[1] - d2[1] * r2)
        s0 = pts[-1]
        for s in range(1, div[i]):
            f = s / div[i]
            pts.append((s0[0] + (e[0] - s0[0]) * f, s0[1] + (e[1] - s0[1]) * f, d2[1], -d2[0]))
    return pts


def _unit(x, y):
    m = math.hypot(x, y)
    return (x / m, y / m)


def inset_poly(verts, left, right, back, front):
    """Moves every edge of a rectilinear CCW polygon inwards."""
    n = len(verts)
    out = [list(v) for v in verts]
    for i in range(n):
        a, b = verts[i], verts[(i + 1) % n]
        dx, dy = _unit(b[0] - a[0], b[1] - a[1])
        nx, ny = dy, -dx
        if abs(nx) > 0.5:
            x = a[0] - (right if nx > 0 else -left)
            out[i][0] = x
            out[(i + 1) % n][0] = x
        else:
            y = a[1] - (back if ny > 0 else -front)
            out[i][1] = y
            out[(i + 1) % n][1] = y
    return [tuple(v) for v in out]


# ------------------------------------------------------------------ keycaps
def cap_shape(code):
    """Base polygon (CCW, mm from the key centre) and depth of the cell."""
    w = LAYOUT[code][2] * U - (U - CAP)
    a, b = w / 2, CAP / 2
    if code == 'Enter':      # ISO: 1.5u on top, 1.25u below, 2u deep
        b = (2 * U - (U - CAP)) / 2
        notch_y = b - CAP
        return [(-a + ISO_NOTCH, -b), (a, -b), (a, b), (-a, b), (-a, notch_y), (-a + ISO_NOTCH, notch_y)], b
    return [(-a, -b), (a, -b), (a, b), (-a, b)], b


def top_fn(code):
    """z of the top surface at x, y (mm from the key centre)."""
    H, slope, _, _ = PROFILE[row_of(code)]
    poly, b = cap_shape(code)
    tops = inset_poly(poly, SIDE_INSET, SIDE_INSET, *PROFILE[row_of(code)][2:])
    x0, x1 = min(p[0] for p in tops), max(p[0] for p in tops)
    y0, y1 = min(p[1] for p in tops), max(p[1] for p in tops)
    if code == 'Space':
        ym, yh = (y0 + y1) / 2, (y1 - y0) / 2
        return lambda x, y: H - 0.55 + slope * 0.4 * y + 0.95 * (1 - ((y - ym) / yh) ** 2)
    if code == 'Enter':
        H, slope = 9.0, -0.01    # spans two rows

    def f(x, y):
        e = min(x - x0, x1 - x, 6.85)
        k = 1 - max(e, 0) / 6.85
        return H + slope * y - DISH * (1 - k * k)
    return f


def side_of(nx, ny):
    if abs(ny) >= abs(nx):
        return 'back' if ny > 0 else 'front'
    return 'right' if nx > 0 else 'left'


def build_cap(code, name):
    poly, _ = cap_shape(code)
    prof = PROFILE[row_of(code)]
    top_poly = inset_poly(poly, SIDE_INSET, SIDE_INSET, prof[2], prof[3])
    fz = top_fn(code)
    n = len(poly)
    div = []
    for i in range(n):
        a, b = poly[i], poly[(i + 1) % n]
        horizontal = abs(b[0] - a[0]) > abs(b[1] - a[1])
        length = math.dist(a, b)
        if code == 'Space':
            div.append(2 if horizontal else 10)
        else:
            div.append(max(6, min(28, round(length / 1.7))) if horizontal else 2)
    base = round_poly(poly, 1.0, 0.6, 6, div)
    top = round_poly(top_poly, 1.9, 0.9, 6, div)
    N = len(base)
    bm = bmesh.new()
    uv0 = bm.loops.layers.uv.new('UVMap')
    uv1 = bm.loops.layers.uv.new('Board')
    # Exact normals: averaging them over the long strips of the scoop leaves
    # visible streaks on dark caps.
    normals = {}
    from mathutils import Vector

    def top_normal(x, y, e=0.05):
        return Vector((fz(x - e, y) - fz(x + e, y), fz(x, y - e) - fz(x, y + e), 2 * e)).normalized()

    def side_normal(i):
        b, p = base[i], top[i]
        h = fz(p[0], p[1]) - FILLET - BASE_Z
        lean = (b[0] - p[0]) * b[2] + (b[1] - p[1]) * b[3]
        return Vector((b[2] * h, b[3] * h, lean)).normalized()

    def ring(points):
        return [bm.verts.new(p) for p in points]

    rings = []
    # the fillet starts FILLET below the top edge, along the side
    drop = FILLET / 12.0
    for t in (0.0, 0.5, 1.0):
        pts = []
        for b, p in zip(base, top):
            zt = fz(p[0], p[1]) - FILLET
            tt = t * (1 - drop) if t < 1 else 1 - drop
            pts.append((b[0] + (p[0] - b[0]) * tt, b[1] + (p[1] - b[1]) * tt, BASE_Z + (zt - BASE_Z) * t))
        r = ring(pts)
        normals.update((v, side_normal(i)) for i, v in enumerate(r))
        rings.append(r)
    side_faces = []
    for j in range(len(rings) - 1):
        for i in range(N):
            k = (i + 1) % N
            f = bm.faces.new((rings[j][i], rings[j][k], rings[j + 1][k], rings[j + 1][i]))
            nx, ny = base[i][2] + base[k][2], base[i][3] + base[k][3]
            side_faces.append((f, side_of(nx, ny), j, i, k))
    # rounded edge between sides and top
    prev = rings[-1]
    top_faces = []
    for s in range(1, 5):
        ang = math.pi / 2 * s / 4
        off = FILLET * (1 - math.cos(ang))
        pts = []
        for p in top:
            x, y = p[0] - p[2] * off, p[1] - p[3] * off
            pts.append((x, y, fz(x, y) - FILLET * (1 - math.sin(ang))))
        r = ring(pts)
        normals.update((v, (side_normal(i) * math.cos(ang) + top_normal(v.co.x, v.co.y) * math.sin(ang)).normalized()) for i, v in enumerate(r))
        for i in range(N):
            k = (i + 1) % N
            top_faces.append(bm.faces.new((prev[i], prev[k], r[k], r[i])))
        prev = r
    lid = bm.faces.new(prev)
    # cut the lid into strips so that it can follow the scoop
    xs = [v.co.x for v in prev]
    ys = [v.co.y for v in prev]
    axis = 1 if code == 'Space' else 0
    lo, hi = (min(ys), max(ys)) if axis else (min(xs), max(xs))
    cuts = 10 if axis else max(10, min(30, round((hi - lo) / 1.4)))
    lids = [lid]
    for c in range(1, cuts):
        pos = lo + (hi - lo) * c / cuts
        co = (0, pos, 0) if axis else (pos, 0, 0)
        no = (0, 1, 0) if axis else (1, 0, 0)
        geom = lids + list({e for f in lids for e in f.edges}) + list({v for f in lids for v in f.verts})
        res = bmesh.ops.bisect_plane(bm, geom=geom, dist=1e-4, plane_co=co, plane_no=no)
        lids = [f for f in res['geom'] if isinstance(f, bmesh.types.BMFace)]
    for f in lids:
        for v in f.verts:
            v.co.z = fz(v.co.x, v.co.y)
    top_faces = [f for f in bm.faces if f not in {s[0] for s in side_faces}]

    bar = []
    # homing bars on F and J
    if code in ('KeyF', 'KeyJ'):
        y = min(p[1] for p in top_poly) + 2.6
        z = fz(0, y)
        made = bmesh.ops.create_cube(bm, size=1.0)
        for v in made['verts']:
            v.co = (v.co.x * 4.2, y + v.co.y * 0.6, z + 0.05 + v.co.z * 0.75)
        bar = list({f for v in made['verts'] for f in v.link_faces})
        top_faces += bar

    # UVs
    def set_uv(loop, a, b):
        loop[uv0].uv = (a[0], a[1])
        loop[uv1].uv = (b[0], b[1])
    for f in top_faces:
        for l in f.loops:
            c = l.vert.co
            set_uv(l, (c.x, c.y), (c.x, c.y))
    for f, side, j, i, k in side_faces:
        idx = {rings[j][i]: (i, j), rings[j][k]: (k, j), rings[j + 1][k]: (k, j + 1), rings[j + 1][i]: (i, j + 1)}
        for l in f.loops:
            o, lev = idx[l.vert]
            edge = rings[-1][o].co
            d = (l.vert.co - edge).length
            c = l.vert.co
            out = []
            for m in (1.0, SIDE_K):
                if side == 'front':
                    out.append((c.x, edge.y - d * m))
                elif side == 'back':
                    out.append((c.x, edge.y + d * m))
                elif side == 'left':
                    out.append((edge.x - d * m, c.y))
                else:
                    out.append((edge.x + d * m, c.y))
            set_uv(l, *out)
    bm.normal_update()
    split = []
    for f in bm.faces:
        f.smooth = True
        flat = f in bar
        for l in f.loops:
            v = l.vert
            split.append(f.normal.copy() if flat else normals.get(v) or top_normal(v.co.x, v.co.y))
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.normals_split_custom_set(split)
    return me


def build_front_label(code, name):
    """Quad on the front side of the cap, where the stock legends are printed."""
    poly, b = cap_shape(code)
    prof = PROFILE[row_of(code)]
    tp = inset_poly(poly, SIDE_INSET, SIDE_INSET, prof[2], prof[3])
    fz = top_fn(code)
    fy_b, fy_t = min(p[1] for p in poly), min(p[1] for p in tp)
    front_b = [p[0] for p in poly if abs(p[1] - fy_b) < 1e-6]
    front_t = [p[0] for p in tp if abs(p[1] - fy_t) < 1e-6]
    xc = (min(front_t) + max(front_t)) / 2
    hw = (max(front_t) - min(front_t)) / 2 - 0.4
    zt = fz(xc, fy_t) - FILLET
    drop = FILLET / 12.0

    def at(t):
        tt = t * (1 - drop)
        return fy_b + (fy_t - fy_b) * tt, BASE_Z + (zt - BASE_Z) * t
    (y0, z0), (y1, z1) = at(0.12), at(0.94)
    ln = math.hypot(y1 - y0, z1 - z0)
    oy, oz = -(z1 - z0) / ln * 0.05, (y1 - y0) / ln * 0.05
    return quad(name, [(xc - hw, y0 + oy, z0 + oz), (xc + hw, y0 + oy, z0 + oz), (xc + hw, y1 + oy, z1 + oz), (xc - hw, y1 + oy, z1 + oz)])


def build_top_label(code, name):
    """Grid just above the top surface: values, colour views, top legends."""
    poly, _ = cap_shape(code)
    prof = PROFILE[row_of(code)]
    tp = inset_poly(poly, SIDE_INSET + 0.5, SIDE_INSET + 0.5, prof[2] + 0.5, prof[3] + 0.5)
    fz = top_fn(code)
    x0, x1 = min(p[0] for p in tp), max(p[0] for p in tp)
    y0, y1 = min(p[1] for p in tp), max(p[1] for p in tp)
    if code == 'Enter':
        y0 = y1 - (CAP - prof[2] - prof[3] - 1)
    nx, ny = (4, 8) if code == 'Space' else (max(10, min(30, round((x1 - x0) / 1.4))), 3)
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new('UVMap')
    g = [[bm.verts.new((x0 + (x1 - x0) * i / nx, y0 + (y1 - y0) * j / ny, 0)) for i in range(nx + 1)] for j in range(ny + 1)]
    for r in g:
        for v in r:
            v.co.z = fz(v.co.x, v.co.y) + 0.09
    for j in range(ny):
        for i in range(nx):
            f = bm.faces.new((g[j][i], g[j][i + 1], g[j + 1][i + 1], g[j + 1][i]))
            f.smooth = True
            for l, (a, b) in zip(f.loops, ((i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1))):
                l[uv].uv = (a / nx, b / ny)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def quad(name, co):
    me = bpy.data.meshes.new(name)
    me.from_pydata(co, [], [(0, 1, 2, 3)])
    uv = me.uv_layers.new(name='UVMap')
    for l, c in zip(uv.data, ((0, 0), (1, 0), (1, 1), (0, 1))):
        l.uv = c
    return me


# --------------------------------------------------------------------- case
CASE_W, CASE_Y0, CASE_Y1 = 333.0, -70.5, 70.5
CASE_R = 5.0
OPEN = 0.9        # opening beyond the key cells


def cell(x0, y0, x1, y1):
    """Key-cell rectangle (u) grown by OPEN, CCW, in mm."""
    a, b = x0 * U - CX - OPEN, x1 * U - CX + OPEN
    c, d = CY - y1 * U - OPEN, CY - y0 * U + OPEN
    return [(a, c), (b, c), (b, d), (a, d)]


def openings():
    out = [cell(0, 0, 1, 1), cell(1.25, 0, 5.25, 1), cell(5.5, 0, 9.5, 1), cell(9.75, 0, 13.75, 1), cell(14, 0, 15, 1), cell(15.5, 1.25, 16.5, 5.25)]
    X = lambda u, s: u * U - CX + s * OPEN
    Y = lambda u, s: CY - u * U + s * OPEN
    out.append([(X(0, -1), Y(6.25, -1)), (X(13, 1), Y(6.25, -1)), (X(13, 1), Y(5.25, -1)), (X(14, 1), Y(5.25, -1)),
                (X(14, 1), Y(4.25, -1)), (X(15, 1), Y(4.25, -1)), (X(15, 1), Y(1.25, 1)), (X(0, -1), Y(1.25, 1))])
    out.append([(X(13.25, -1), Y(6.5, -1)), (X(16.25, 1), Y(6.5, -1)), (X(16.25, 1), Y(5.5, 1)), (X(15.25, 1), Y(5.5, 1)),
                (X(15.25, 1), Y(4.5, 1)), (X(14.25, -1), Y(4.5, 1)), (X(14.25, -1), Y(5.5, 1)), (X(13.25, -1), Y(5.5, 1))])
    return out


def floor_z(y):
    return -(25.65 + 0.0858 * y)


PLATE_Z = -8.6


def build_case():
    bm = bmesh.new()
    a = CASE_W / 2
    rect = [(-a, CASE_Y0), (a, CASE_Y0), (a, CASE_Y1), (-a, CASE_Y1)]
    out = round_poly(rect, CASE_R, 1, 10, [1, 1, 1, 1])
    N = len(out)

    def add(points):
        return [bm.verts.new(p) for p in points]

    def bridge(r0, r1, flip=False):
        for i in range(len(r0)):
            k = (i + 1) % len(r0)
            f = (r0[i], r0[k], r1[k], r1[i])
            bm.faces.new(f[::-1] if flip else f)

    def lower(p, off, dz):
        # the walls lean out a little towards the floor, more at the back
        k = (p[1] - CASE_Y0) / (CASE_Y1 - CASE_Y0)
        dy = 1.66 * max(0, k * 2 - 1) - 0.97 * max(0, 1 - k * 2)
        x, y = p[0] - p[2] * off, p[1] - p[3] * off + dy
        return (x, y, floor_z(y) + dz)

    r = 0.9
    rings = [add([lower(p, r, 0) for p in out]), add([lower(p, r * 0.3, r * 0.3) for p in out]), add([lower(p, 0, r) for p in out])]
    bottom = bm.faces.new(rings[0][::-1])
    for s in range(0, 5):
        ang = math.pi / 2 * s / 4
        off = r * (1 - math.cos(ang))
        rings.append(add([(p[0] - p[2] * off, p[1] - p[3] * off, -r * (1 - math.sin(ang))) for p in out]))
    for r0, r1 in zip(rings, rings[1:]):
        bridge(r0, r1)

    # openings: chamfer, walls, floor
    edges = [e for e in {e for v in rings[-1] for e in v.link_edges} if all(v in rings[-1] for v in e.verts)]
    c = 0.35
    for poly in openings():
        o = round_poly(poly, 1.6, 1.0, 6, [1] * len(poly))
        top = add([(p[0] + p[2] * c, p[1] + p[3] * c, 0) for p in o])
        mid = add([(p[0], p[1], -c) for p in o])
        low = add([(p[0], p[1], PLATE_Z) for p in o])
        bridge(top, mid, True)
        bridge(mid, low, True)
        bm.faces.new(low)
        for i in range(len(top)):
            edges.append(bm.edges.get((top[i], top[(i + 1) % len(top)])))
    res = bmesh.ops.triangle_fill(bm, edges=edges, use_beauty=True, normal=(0, 0, 1))
    bm.normal_update()
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new('Case')
    bm.to_mesh(me)
    bm.free()
    return me


def lathe(name, profile, seg=96):
    bm = bmesh.new()
    prev = None
    for r, z in profile:
        if r == 0:
            v = bm.verts.new((0, 0, z))
            for i in range(seg):
                bm.faces.new((prev[i], prev[(i + 1) % seg], v))
            break
        cur = [bm.verts.new((r * math.cos(2 * math.pi * i / seg), r * math.sin(2 * math.pi * i / seg), z)) for i in range(seg)]
        if prev:
            for i in range(seg):
                k = (i + 1) % seg
                bm.faces.new((prev[i], prev[k], cur[k], cur[i]))
        prev = cur
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def rounded_slab(name, w, h, d, r):
    """Stadium of w x h, extruded along +Y by d (for the USB-C parts)."""
    bm = bmesh.new()
    o = round_poly([(-w / 2, -h / 2), (w / 2, -h / 2), (w / 2, h / 2), (-w / 2, h / 2)], r, 1, 8, [1] * 4)
    a = [bm.verts.new((p[0], 0, p[1])) for p in o]
    b = [bm.verts.new((p[0], d, p[1])) for p in o]
    bm.faces.new(a)
    bm.faces.new(b[::-1])
    for i in range(len(o)):
        k = (i + 1) % len(o)
        bm.faces.new((a[i], b[i], b[k], a[k]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


# ---------------------------------------------------------------- assembly
def material(name, rgb, rough, metal=0.0, emit=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes['Principled BSDF']
    p.inputs['Base Color'].default_value = (*[srgb(c) for c in rgb], 1)
    p.inputs['Roughness'].default_value = rough
    p.inputs['Metallic'].default_value = metal
    if emit:
        p.inputs['Emission Color'].default_value = (*emit, 1)
        p.inputs['Emission Strength'].default_value = 3
    return m


def srgb(v):
    v /= 255
    return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4


def obj(name, me, mat, loc=(0, 0, 0), parent=None):
    o = bpy.data.objects.new(name, me)
    if mat and not me.materials:
        me.materials.append(mat)
    o.location = loc
    o.parent = parent
    bpy.context.scene.collection.objects.link(o)
    return o


def smooth(o, angle):
    with bpy.context.temp_override(object=o, active_object=o, selected_objects=[o], selected_editable_objects=[o]):
        bpy.ops.object.shade_smooth_by_angle(angle=math.radians(angle))
    m = o.modifiers.new('wn', 'WEIGHTED_NORMAL')
    m.keep_sharp = True
    m.weight = 100


ROW_RGB = {1: (214, 213, 215), 2: (168, 167, 169), 3: (128, 127, 129), 4: (102, 101, 103), 5: (72, 71, 73), 6: (36, 36, 37)}


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    case_mat = material('Case', (84, 82, 86), 0.42, 0.55)
    dark = material('Dark', (14, 14, 16), 0.8)
    knob_mat = material('Knob', (52, 51, 53), 0.55, 0.3)
    metal = material('Metal', (150, 150, 155), 0.3, 1.0)
    cap_mats = {r: material(f'Cap{r}', c, 0.55) for r, c in ROW_RGB.items()}
    label_mat = material('Label', (255, 255, 255), 0.6)

    board = bpy.data.objects.new('Board', None)
    bpy.context.scene.collection.objects.link(board)
    case = obj('Case', build_case(), case_mat, parent=board)

    # USB-C recess at the back
    y_back = CASE_Y1 + 1.0
    z_usb = -17.5
    cutter = obj('cut', rounded_slab('cut', 14.5, 8.5, 8, 2.2), None, (0, y_back - 3.2, z_usb))
    mod = case.modifiers.new('usb', 'BOOLEAN')
    mod.operation = 'DIFFERENCE'
    mod.object = cutter
    dg = bpy.context.evaluated_depsgraph_get()
    cut = bpy.data.meshes.new_from_object(case.evaluated_get(dg))
    case.modifiers.clear()
    case.data = cut
    bpy.data.objects.remove(cutter)
    obj('UsbShell', rounded_slab('UsbShell', 9.4, 3.6, 2.2, 1.75), metal, (0, y_back - 3.3, z_usb), board)
    obj('UsbHole', rounded_slab('UsbHole', 8.6, 2.8, 0.1, 1.35), dark, (0, y_back - 1.1, z_usb), board)
    smooth(case, 35)

    knob_xy = (16.0 * U - CX, CY - 0.45 * U)
    R, z0, z1, f = 11.25, 1.4, 10.4, 0.8
    prof = [(R - 3, z0), (R - 0.4, z0), (R, z0 + 0.4)] + [(R - f * (1 - math.cos(a)), z1 - f * (1 - math.sin(a))) for a in [math.pi / 2 * s / 5 for s in range(6)]] + [(0, z1)]
    k = obj('Knob', lathe('Knob', prof), knob_mat, (*knob_xy, 0), board)
    smooth(k, 50)
    obj('KnobStem', lathe('KnobStem', [(R - 2.5, -0.2), (R - 2.5, z0 + 0.1)], 48), dark, (*knob_xy, 0), board)

    foot = []
    for s in range(0, 9):
        a = math.pi / 2 * s / 8
        foot.append((2.4 * math.cos(a), -2.1 * math.sin(a)))
    for i, (x, y) in enumerate([(-1, 1), (1, 1), (-1, -1), (1, -1)]):
        bm = bmesh.new()
        L = 45 / 2 - 2.4
        rings = []
        for rr, zz in foot[:-1]:
            o = round_poly([(-L - rr, -rr), (L + rr, -rr), (L + rr, rr), (-L - rr, rr)], rr * 0.999, 1, 8, [1] * 4)
            rings.append([bm.verts.new((p[0], p[1], zz)) for p in o])
        for r0, r1 in zip(rings, rings[1:]):
            for q in range(len(r0)):
                w = (q + 1) % len(r0)
                bm.faces.new((r0[w], r0[q], r1[q], r1[w]))
        bm.faces.new(rings[-1][::-1])
        me = bpy.data.meshes.new(f'Foot{i}')
        bm.to_mesh(me)
        bm.free()
        yy = CASE_Y1 - 6.8 if y > 0 else CASE_Y0 + 9.0
        ft = obj(f'Foot{i}', me, dark, (x * (CASE_W / 2 - 22.7), yy, floor_z(yy) + 0.05), board)
        ft.rotation_euler = (math.atan(-0.0858), 0, 0)
        smooth(ft, 60)

    shared = {}
    for code, (x, y, w) in LAYOUT.items():
        key = (row_of(code), w, code if code in ('Enter', 'Space', 'KeyF', 'KeyJ') else '')
        if key not in shared:
            tag = f'r{key[0]}_{w:g}u' + (f'_{key[2]}' if key[2] else '')
            shared[key] = [build_cap(code, f'cap_{tag}'), build_front_label(code, f'front_{tag}'), build_top_label(code, f'top_{tag}')]
        cap, front, top = shared[key]
        h = 2 if code == 'Enter' else 1
        loc = ((x + w / 2) * U - CX, CY - (y + h / 2) * U, 0)
        o = obj(f'key_{code}', cap, cap_mats[row_of(code)], loc, board)
        obj(f'front_{code}', front, label_mat, (0, 0, 0), o)
        obj(f'top_{code}', top, label_mat, (0, 0, 0), o)

    # weighted normals are baked into the shared meshes, so instances stay shared
    dg = bpy.context.evaluated_depsgraph_get()
    baked = {}
    for o in list(bpy.context.scene.objects):
        if o.type != 'MESH' or not o.modifiers:
            continue
        if o.data.name not in baked:
            baked[o.data.name] = bpy.data.meshes.new_from_object(o.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
    for o in bpy.context.scene.objects:
        if o.type == 'MESH' and o.modifiers:
            o.data = baked[o.data.name]
            o.modifiers.clear()

    os.makedirs(ASSETS, exist_ok=True)
    if '--no-ao' not in ARGS:
        bake_ao(case)
    else:
        unwrap(case)
    export()
    if arg('--render'):
        render(board, arg('--render'))
    if arg('--blend'):
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(arg('--blend')))
    tris = sum(len(p.vertices) - 2 for o in bpy.context.scene.objects if o.type == 'MESH' for p in o.data.polygons)
    print(f'MODEL keys={len(LAYOUT)} shared={len(shared)} triangles={tris}')


def select_only(o):
    bpy.ops.object.select_all(action='DESELECT')
    o.select_set(True)
    bpy.context.view_layer.objects.active = o


def unwrap(case):
    """Top view for the bezel, the rest tucked in the free space on the sides."""
    select_only(case)
    me = case.data
    while me.uv_layers:
        me.uv_layers.remove(me.uv_layers[0])
    uv = me.uv_layers.new(name='UVMap')
    # planar from above: walls collapse to the border, where occlusion is the
    # same along the height; that is all the bezel needs.
    for l in me.loops:
        c = me.vertices[l.vertex_index].co
        uv.data[l.index].uv = (0.5 + c.x / 345, 0.5 + c.y / 345)


def bake_ao(case):
    unwrap(case)
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.samples = 256
    img = bpy.data.images.new('ao', 1024, 1024)
    img.colorspace_settings.name = 'Non-Color'
    mat = case.data.materials[0]
    node = mat.node_tree.nodes.new('ShaderNodeTexImage')
    node.image = img
    mat.node_tree.nodes.active = node
    # only the flat bezel is baked: hide the walls behind it
    world = bpy.data.worlds.new('w')
    sc.world = world
    world.light_settings.distance = 25
    flat = bpy.data.objects.new('flat', case.data.copy())
    sc.collection.objects.link(flat)
    bm = bmesh.new()
    bm.from_mesh(flat.data)
    bmesh.ops.delete(bm, geom=[f for f in bm.faces if not (f.normal.z > 0.95 and f.calc_center_median().z > -0.2)], context='FACES')
    bm.to_mesh(flat.data)
    bm.free()
    flat.location.z = 0.01
    for o in sc.objects:
        if o.name.startswith(('front_', 'top_')):
            o.hide_render = True
    select_only(flat)
    bpy.ops.object.bake(type='AO', margin=16, use_clear=True)
    bpy.data.objects.remove(flat)
    for o in sc.objects:
        o.hide_render = False
    mat.node_tree.nodes.remove(node)
    s = sc.render.image_settings
    s.file_format = 'WEBP'
    s.color_mode = 'RGB'
    s.quality = 88
    sc.view_settings.view_transform = 'Raw'
    img.save_render(os.path.join(ASSETS, 'm1v5-ao.webp'), scene=sc)


def export():
    bpy.ops.export_scene.gltf(
        filepath=os.path.join(ASSETS, 'm1v5.glb'), export_format='GLB', export_yup=True, export_apply=False,
        export_animations=False, export_cameras=False, export_lights=False, export_extras=False,
        export_materials='EXPORT', export_normals=True, export_texcoords=True, export_attributes=False,
    )


def render(board, out):
    """Same points of view as the product photos, to compare the shapes."""
    sc = bpy.context.scene
    os.makedirs(out, exist_ok=True)
    for o in sc.objects:
        if o.name.startswith(('front_', 'top_')):
            o.hide_render = True
    board.rotation_euler = (math.radians(TILT_DEG), 0, 0)
    sc.render.engine = 'CYCLES'
    sc.cycles.samples = 48
    sc.cycles.use_denoising = True
    sc.render.resolution_x = 1000
    sc.render.resolution_y = 1000
    sc.render.image_settings.file_format = 'PNG'
    sc.render.image_settings.color_mode = 'RGB'
    sc.view_settings.view_transform = 'Standard'
    w = bpy.data.worlds.new('studio')
    w.use_nodes = True
    w.node_tree.nodes['Background'].inputs[0].default_value = (1, 1, 1, 1)
    w.node_tree.nodes['Background'].inputs[1].default_value = 0.55
    sc.world = w
    sun = bpy.data.lights.new('sun', 'AREA')
    sun.energy = 2.2e6
    sun.size = 350
    so = bpy.data.objects.new('sun', sun)
    so.location = (-250, 200, 500)
    so.rotation_euler = (math.radians(-20), math.radians(-25), 0)
    sc.collection.objects.link(so)
    cam = bpy.data.cameras.new('cam')
    co = bpy.data.objects.new('cam', cam)
    sc.collection.objects.link(co)
    cam.clip_end = 10000
    sc.camera = co
    from mathutils import Vector
    views = {
        'top': ((0, -1, 1800), (0, 0, 0), 165, None),
        'side': ((-1800, 0, -8), (0, 0, -8), None, 164.7),
        'persp': ((0, -900, 1150), (0, 0, 0), 70, None),
        'back': ((0, 1800, -5), (0, 0, -5), None, 372),
        'corner': ((-420, -330, 330), (-88, -8, 0), 110, None),
        'knob': ((330, -200, 190), (128, 25, 0), 90, None),
    }
    only = arg('--views')
    for name, (loc, target, lens, ortho) in views.items():
        if only and name not in only.split(','):
            continue
        co.location = loc
        d = Vector(target) - Vector(loc)
        co.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
        cam.type = 'ORTHO' if ortho else 'PERSP'
        if ortho:
            cam.ortho_scale = ortho
        else:
            cam.lens = lens
        sc.render.filepath = os.path.join(out, f'{name}.png')
        bpy.ops.render.render(write_still=True)


main()
