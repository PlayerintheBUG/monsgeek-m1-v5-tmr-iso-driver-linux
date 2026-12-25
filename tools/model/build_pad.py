"""Renders the controller picture used by the Controller tab.

    blender -b --factory-startup --python tools/model/build_pad.py -- [--out dir] [--samples 200]

Writes pad.webp (the pad without its stick caps) and pad-stick.webp (one cap,
moved by the page). Generic design: no brand marks.

Frame: millimetres, X right from the centre, Y down from the top edge, Z towards
the viewer. The picture covers VIEW at PX pixels per mm; ui/js/pad.js uses the
same millimetres for its hot spots.
"""
import math
import os
import sys

import bpy
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []


def arg(name, default):
    return ARGS[ARGS.index(name) + 1] if name in ARGS else default


OUT = arg('--out', os.path.join(ROOT, 'ui', 'assets'))
SAMPLES = int(arg('--samples', '200'))
PX = 8
VIEW = (-84, -10, 84, 114)       # x0, y0, x1, y1
STICKS = ((-40.5, 30), (21, 54.5))
DPAD = (-21, 56)
FACE = (41, 30)
FACE_R = 10.9

# proportions taken from a real pad seen from the front; right halves, top
# centre to bottom centre
BODY = [(0, 5.5), (14, 5.5), (27, 5.6), (40, 8), (52, 13), (60, 20.5), (65.5, 34), (69.5, 48), (73, 62), (76, 76),
        (77.5, 89), (76, 99), (70.5, 106.5), (63, 109.5), (56.5, 105.5), (47.7, 94.5), (40, 84), (34, 79.8),
        (25, 78.8), (12, 78.8), (0, 78.8)]
BUMPER = [(22.3, 9), (22.4, 4), (25, 1.6), (30, 0.2), (37, 0.9), (47, 5), (55, 11.2), (57.5, 15), (56, 18), (45, 15), (30, 11)]
BRIDGE = [(0, 3), (12, 3), (21.6, 3.1), (21.9, 9), (12, 10), (0, 10)]
TRIGGER = [(25, 6), (25.5, 0.5), (28.5, -2.2), (36, -2.6), (44, -0.2), (51, 5), (55, 11), (40, 12)]
PADDLES = ([(9, 73), (16, 73), (18.5, 83), (16.5, 90), (12, 91), (9.5, 85)],
           [(26, 74), (33, 76), (38.5, 88), (37.5, 96), (32.5, 96), (28, 88)])

# ----------------------------------------------------------------- outlines


def smooth(points, n=14):
    """Closed Catmull-Rom curve through the points."""
    p = np.array(points, float)
    t = np.linspace(0, 1, n, endpoint=False)[:, None]
    out = []
    for i in range(len(p)):
        a, b, c, d = p[i - 1], p[i], p[(i + 1) % len(p)], p[(i + 2) % len(p)]
        out.append(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t ** 2 + (3 * b - a - 3 * c + d) * t ** 3))
    return np.concatenate(out)


def mirror(points):
    return [(-x, y) for x, y in points]


def whole(half):
    return half + mirror(half[1:-1])[::-1]


def signed_distance(x, y, poly):
    """Distance to the outline (positive inside) and the nearest outline point."""
    a, b = poly, np.roll(poly, -1, axis=0)
    ab = b - a
    q = np.stack([x.ravel(), y.ravel()], 1)
    dist, near, inside = np.empty(len(q)), np.empty_like(q), np.empty(len(q), bool)
    for s in range(0, len(q), 20000):
        p = q[s:s + 20000, None]
        t = np.clip(((p - a) * ab).sum(2) / (ab ** 2).sum(1), 0, 1)
        c = a + t[..., None] * ab
        d = np.hypot(*(p - c).transpose(2, 0, 1))
        k = d.argmin(1)
        r = np.arange(len(k))
        dist[s:s + len(k)], near[s:s + len(k)] = d[r, k], c[r, k]
        px, py = p[..., 0], p[..., 1]
        with np.errstate(divide='ignore', invalid='ignore'):
            hit = ((a[:, 1] > py) != (b[:, 1] > py)) & (px < a[:, 0] + (py - a[:, 1]) * ab[:, 0] / ab[:, 1])
        inside[s:s + len(k)] = hit.sum(1) % 2 == 1
    return np.where(inside, dist, -dist).reshape(x.shape), near


# ---------------------------------------------------------------- materials


def material(name, color, rough, metal=0.0, grain=0.0, scale=2.0, emit=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    n, link = m.node_tree.nodes, m.node_tree.links
    b = n['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    if emit:
        b.inputs['Emission Color'].default_value = (*color, 1)
        b.inputs['Emission Strength'].default_value = emit
    if grain:
        tex, bump, pos = n.new('ShaderNodeTexVoronoi'), n.new('ShaderNodeBump'), n.new('ShaderNodeNewGeometry')
        tex.inputs['Scale'].default_value = scale
        bump.inputs['Strength'].default_value = grain
        bump.inputs['Distance'].default_value = 0.25
        link.new(pos.outputs['Position'], tex.inputs['Vector'])
        link.new(tex.outputs['Distance'], bump.inputs['Height'])
        link.new(bump.outputs['Normal'], b.inputs['Normal'])
    return m


# ------------------------------------------------------------------- shapes


def mesh(name, verts, faces, mats, index=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    for m in mats:
        me.materials.append(m)
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    if index is not None:
        me.polygons.foreach_set('material_index', index)
    me.update()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    return o


def pillow(name, outline, mats, height, edge, z=0.0, step=0.5, relief=None, zone=None):
    """Rounded slab: rises from the outline over `edge` mm up to `height`."""
    poly = smooth(outline)
    x0, y0 = poly.min(0) - step
    x1, y1 = poly.max(0) + step
    x, y = np.meshgrid(np.arange(x0, x1 + step, step), np.arange(y0, y1 + step, step))
    d, near = signed_distance(x, y, poly)
    h = height * (1 - (1 - np.clip(d / edge, 0, 1)) ** 2.3) ** (1 / 2.3)
    if relief:
        h = relief(x, y, d, h)
    out = d < 0
    near = near.reshape(*x.shape, 2)
    vx, vy = np.where(out, near[..., 0], x), np.where(out, near[..., 1], y)
    h = np.where(out, 0, h)
    rows, cols = x.shape
    i = np.arange(rows * cols).reshape(rows, cols)
    f = np.stack([i[:-1, :-1], i[1:, :-1], i[1:, 1:], i[:-1, 1:]], -1).reshape(-1, 4)
    keep = (~out).ravel()[f].any(1)
    f = f[keep]
    index = zone(x, y).ravel()[f[:, 0]].astype(int).tolist() if zone else None
    v = np.stack([vx.ravel(), -vy.ravel(), z + h.ravel()], 1)
    return mesh(name, v.tolist(), f.tolist(), mats, index)


def lathe(name, x, y, z, profile, mat, seg=96):
    """Turned part from (radius, height) pairs, outside first."""
    v, f = [], []
    for r, h in profile:
        for k in range(seg):
            a = 2 * math.pi * k / seg
            v.append((x + r * math.cos(a), -y + r * math.sin(a), z + h))
    for j in range(len(profile) - 1):
        for k in range(seg):
            n = (k + 1) % seg
            f.append((j * seg + k, j * seg + n, (j + 1) * seg + n, (j + 1) * seg + k))
    f.append(tuple((len(profile) - 1) * seg + k for k in range(seg)))
    return mesh(name, v, f, [mat])


def dome(r, h, top=0.6, edge=0.9):
    """Button profile: straight wall, rounded edge, slightly domed top."""
    pts = [(r, -3), (r, h - edge)]
    pts += [(r - edge + edge * math.cos(a), h - edge + edge * math.sin(a)) for a in np.linspace(0, math.pi / 2, 8)[1:]]
    return pts + [((r - edge) * k, h + top * (1 - k * k)) for k in (0.8, 0.6, 0.4, 0.2, 0.05)]


def label(text, x, y, z, size, mat):
    c = bpy.data.curves.new(text, 'FONT')
    c.body, c.size, c.extrude, c.offset = text, size, 0.03, 0.05
    c.align_x = 'CENTER'
    c.align_y = 'CENTER'
    c.materials.append(mat)
    o = bpy.data.objects.new(text, c)
    o.location = (x, -y, z)
    bpy.context.collection.objects.link(o)


def bar(x, y, w, h, z, mat, angle=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(x, -y, z), rotation=(0, 0, angle))
    o = bpy.context.object
    o.scale = (w, h, 0.2)
    o.data.materials.append(mat)


# -------------------------------------------------------------------- scene
bpy.ops.wm.read_factory_settings(use_empty=True)
shell = material('shell', (0.010, 0.010, 0.011), 0.45, grain=0.05, scale=5)
grip = material('grip', (0.007, 0.007, 0.008), 0.62, grain=0.35, scale=1.7)
gloss = material('gloss', (0.006, 0.006, 0.007), 0.16)
satin = material('satin', (0.014, 0.014, 0.016), 0.3)
steel = material('steel', (0.30, 0.31, 0.33), 0.32, metal=1.0)
rubber = material('rubber', (0.009, 0.009, 0.010), 0.55, grain=0.1, scale=4)
white = material('white', (0.75, 0.77, 0.8), 0.5, emit=0.25)
TOP = 13.0


def plate(x, y):
    """Above zero on the glossy plate around the home button."""
    return np.minimum(28 - 0.95 * (y - 6) - np.abs(x), (22.5 - y) * 0.8)


def grip_line(x, y):
    """Below zero on the rubber side of the seam."""
    return 58 + 0.0052 * (y - 52) ** 2 * np.where(y > 52, -1.0, 0.35) - np.abs(x)


def body_relief(x, y, d, h):
    for cx, cy in STICKS:
        r = np.hypot(x - cx, y - cy)
        h = np.where(r < 11.8, TOP - 1.2 - 7 * np.sqrt(np.clip(1 - (r / 11.8) ** 6, 0, 1)), h)
    r = np.hypot(x - DPAD[0], y - DPAD[1])
    h = np.where(r < 13, h - 1.6 * np.clip((13 - r) / 2.5, 0, 1), h)
    h -= 0.3 * np.exp(-(grip_line(x, y) / 0.25) ** 2) * (d > 0.4)
    return h - 0.35 * np.clip(plate(x, y) / 1.5 + 0.5, 0, 1)


def body_zone(x, y):
    return np.where(plate(x, y) > 0, 2, grip_line(x, y) < 0)


pillow('body', whole(BODY), [shell, grip, gloss], TOP, 15, step=0.15, relief=body_relief, zone=body_zone)
pillow('bridge', whole(BRIDGE), [gloss], 5, 3, step=0.25)
for side in (list, mirror):
    pillow('bumper', side(BUMPER), [gloss], 6.5, 5, step=0.25)
    pillow('trigger', side(TRIGGER), [satin], 4, 5, z=-6, step=0.3)
    for p in PADDLES:
        pillow('paddle', side(p), [steel], 2.4, 2.6, z=-3, step=0.25)

for cx, cy in STICKS:
    lathe('ring', cx, cy, TOP - 0.4, [(12.4, -0.6), (12.3, 0.4), (11.8, 0.6), (11.3, 0.3), (11.1, -3)], gloss)
    # black ball the stick turns on
    lathe('ball', cx, cy, TOP - 7, [(10.6 * math.cos(a), 5.5 * math.sin(a)) for a in np.linspace(0, 1.5, 16)], satin)

# d-pad: rounded glossy cross, slightly dished in the middle
dx, dy = DPAD
A, B = 3.9, 11.6
cross = [(-A, -B), (A, -B), (A, -A), (B, -A), (B, A), (A, A), (A, B), (-A, B), (-A, A), (-B, A), (-B, -A), (-A, -A)]
bpy.ops.object.select_all(action='DESELECT')
o = mesh('cross', [(dx + a, -dy + b, TOP - 2) for a, b in cross], [tuple(range(12))], [gloss])
bpy.context.view_layer.objects.active = o
s = o.modifiers.new('solid', 'SOLIDIFY')
s.thickness, s.offset = 3.4, 1
b = o.modifiers.new('bevel', 'BEVEL')
b.width, b.segments, b.limit_method = 1.3, 6, 'ANGLE'
bpy.ops.object.select_all(action='DESELECT')

COLORS = {'A': (0.12, 0.62, 0.16), 'B': (0.80, 0.07, 0.06), 'X': (0.05, 0.25, 0.85), 'Y': (0.85, 0.50, 0.03)}
for name, ox, oy in (('Y', 0, -1), ('X', -1, 0), ('B', 1, 0), ('A', 0, 1)):
    x, y = FACE[0] + ox * FACE_R, FACE[1] + oy * FACE_R
    lathe('well', x, y, TOP, [(6.0, -0.3), (5.9, 0.1), (5.7, 0.1), (5.6, -1)], satin)
    lathe(name, x, y, TOP, dome(5.5, 2.6), gloss)
    label(name, x, y, TOP + 3.25, 6.6, material('letter' + name, COLORS[name], 0.4, emit=0.45))

# centre: home (blank on purpose), view, menu
lathe('well', 0, 14.5, TOP - 1, [(6.9, -1), (6.8, 0.5), (6.4, 0.5), (6.3, -1)], satin)
lathe('home', 0, 14.5, TOP - 1, dome(6.1, 1.3, 0.5), steel)
for cx in (-11.6, 11.6):
    lathe('small', cx, 30, TOP, dome(3.4, 1.0, 0.2, 0.5), satin)
for k in (-1, 0, 1):
    bar(11.6, 30 + k * 1.15, 3.0, 0.42, TOP + 1.2, white)
for ox, oy in ((-0.5, -0.45), (0.6, 0.5)):
    bar(-11.6 + ox, 30 + oy, 2.3, 1.9, TOP + 1.15 + oy * 0.1, white)
    bar(-11.6 + ox, 30 + oy, 1.7, 1.3, TOP + 1.2 + oy * 0.1, gloss)

# ------------------------------------------------------------------- lights


def light(x, y, z, sx, sy, power, color=(1, 1, 1)):
    d = bpy.data.lights.new('area', 'AREA')
    d.shape, d.size, d.size_y, d.energy, d.color = 'RECTANGLE', sx, sy, power, color
    o = bpy.data.objects.new('area', d)
    o.location = (x, y, z)
    bpy.context.collection.objects.link(o)
    c = o.constraints.new('TRACK_TO')
    c.target, c.track_axis, c.up_axis = target, 'TRACK_NEGATIVE_Z', 'UP_Y'


target = bpy.data.objects.new('target', None)
target.location = (0, -45, 5)
bpy.context.collection.objects.link(target)
light(-60, 90, 170, 160, 60, 0.45e6)
light(0, 160, 40, 260, 30, 0.9e6, (0.86, 0.92, 1))          # rim, top
light(-190, -50, 25, 30, 180, 0.2e6, (0.8, 0.88, 1))        # rim, sides
light(190, -50, 25, 30, 180, 0.2e6, (0.8, 0.88, 1))
light(0, -220, 50, 220, 30, 0.18e6, (0.85, 0.9, 1))
world = bpy.data.worlds.new('world')
world.use_nodes = True
world.node_tree.nodes['Background'].inputs[0].default_value = (0.05, 0.055, 0.065, 1)
scene = bpy.context.scene
scene.world = world

cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
cam.data.type = 'ORTHO'
cam.data.clip_end = 1000
bpy.context.collection.objects.link(cam)
scene.camera = cam
scene.render.engine = 'CYCLES'
scene.cycles.samples = SAMPLES
scene.cycles.use_denoising = True
scene.render.film_transparent = True
scene.view_settings.view_transform = 'AgX'
scene.view_settings.exposure = float(arg('--exposure', '0'))
scene.render.image_settings.file_format = 'WEBP'
scene.render.image_settings.color_mode = 'RGBA'
scene.render.image_settings.quality = 88
prefs = bpy.context.preferences.addons['cycles'].preferences
for kind in ('OPTIX', 'CUDA', 'HIP', 'ONEAPI'):
    try:
        prefs.compute_device_type = kind
        prefs.get_devices()
    except TypeError:
        continue
    if any(d.type == kind for d in prefs.devices):
        for d in prefs.devices:
            d.use = d.type == kind
        scene.cycles.device = 'GPU'
        break


def shoot(name, x0, y0, x1, y1):
    cam.location = ((x0 + x1) / 2, -(y0 + y1) / 2, 300)
    cam.data.ortho_scale = max(x1 - x0, y1 - y0)
    scene.render.resolution_x, scene.render.resolution_y = round((x1 - x0) * PX), round((y1 - y0) * PX)
    scene.render.filepath = os.path.join(OUT, name)
    bpy.ops.render.render(write_still=True)


shoot('pad.webp', *VIEW)
for o in scene.objects:
    o.hide_render = o.type not in ('LIGHT', 'CAMERA', 'EMPTY')
cx, cy = STICKS[0]
cap = [(8.2, 3), (8.6, 4), (8.6, 5.6), (8.3, 6.3), (7.7, 6.6), (7.0, 6.5), (6.4, 6.0)]
lathe('cap', cx, cy, TOP - 1, cap, rubber)
lathe('disc', cx, cy, TOP - 1, [(6.45, 6.1), (6.2, 5.9), (5, 5.4), (3.5, 5.1), (2, 4.95), (0.8, 4.9), (0.1, 4.9)], satin)
for k in range(72):                  # knurled edge
    a = 2 * math.pi * k / 72
    bar(cx + 7.75 * math.cos(a), cy - 7.75 * math.sin(a), 1.2, 0.3, TOP + 5.6, rubber, a)
shoot('pad-stick.webp', cx - 10, cy - 10, cx + 10, cy + 10)
