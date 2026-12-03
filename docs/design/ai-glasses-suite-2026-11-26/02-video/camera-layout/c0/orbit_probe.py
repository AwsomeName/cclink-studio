"""C0 probe: orbit push-in camera layout, clay render. Not product code.

Usage: blender --background --factory-startup --python orbit_probe.py -- <out_dir> '<json params>'
"""
import json
import math
import sys
import time

import bpy

argv = sys.argv[sys.argv.index("--") + 1 :]
OUT = argv[0]
P = {"a0": 10, "a1": 85, "d0": 6.0, "d1": 1.0, "dur": 5, "ease": "inout", "walk": True,
     "w": 1280, "h": 720, "fps": 24, "lens": 35}
if len(argv) > 1:
    P.update(json.loads(argv[1]))

t0 = time.time()
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
FPS = P["fps"]
N = int(P["dur"] * FPS)
scene.frame_start, scene.frame_end = 1, N
scene.render.fps = FPS


def ease(u):
    if P["ease"] == "linear":
        return u
    if P["ease"] == "fastslow":
        return 1 - (1 - u) ** 3
    return u * u * (3 - 2 * u)


def mat(name, rgb):
    m = bpy.data.materials.new(name)
    m.diffuse_color = (*rgb, 1)
    return m


CLAY = mat("clay", (0.78, 0.78, 0.76))
GLASS = mat("glasses", (0.12, 0.12, 0.14))
FLOOR = mat("floor", (0.55, 0.56, 0.58))


def add(obj, m, parent=None):
    obj.data.materials.append(m)
    if parent:
        obj.parent = parent
    return obj


# Ground and a few street blocks so the model reads scale and motion.
bpy.ops.mesh.primitive_plane_add(size=60, location=(0, 10, 0))
add(bpy.context.object, FLOOR)
for i, (x, y, h) in enumerate([(-8, 6, 6), (-8.5, 14, 9), (7.5, 4, 7), (8, 15, 5), (-8, 24, 8)]):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(x, y, h / 2))
    o = bpy.context.object
    o.scale = (2.5, 3.5, h)
    add(o, CLAY)

# Capsule mannequin facing +Y; root moves forward when walking.
root = bpy.data.objects.new("person", None)
scene.collection.objects.link(root)


def part(kind, loc, scale, parent, m=CLAY, rot=(0, 0, 0)):
    if kind == "sphere":
        bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12, location=loc, rotation=rot)
    else:
        bpy.ops.mesh.primitive_cylinder_add(vertices=20, location=loc, rotation=rot)
    o = bpy.context.object
    o.scale = scale
    bpy.ops.object.shade_smooth()
    return add(o, m, parent)


part("cyl", (0, 0, 1.22), (0.17, 0.11, 0.3), root)          # torso
part("sphere", (0, 0, 1.52), (0.2, 0.12, 0.08), root)        # shoulders
part("cyl", (0, 0, 1.56), (0.05, 0.05, 0.05), root)          # neck
head = part("sphere", (0, 0, 1.68), (0.1, 0.115, 0.13), root)

# Glasses proxy on the face: two rims, bridge and temples.
for x in (-0.045, 0.045):
    bpy.ops.mesh.primitive_torus_add(major_radius=0.026, minor_radius=0.004,
                                     location=(x, 0.112, 1.69), rotation=(math.pi / 2, 0, 0))
    add(bpy.context.object, GLASS, root)
part("cyl", (0, 0.114, 1.695), (0.004, 0.004, 0.02), root, GLASS, (0, math.pi / 2, 0))
for x in (-0.075, 0.075):
    part("cyl", (x, 0.04, 1.695), (0.003, 0.003, 0.07), root, GLASS, (math.pi / 2, 0, 0))


def limb(name, pivot, length, radius):
    p = bpy.data.objects.new(name, None)
    p.location = pivot
    p.parent = root
    scene.collection.objects.link(p)
    part("cyl", (0, 0, -length / 2), (radius, radius, length / 2), p)
    return p


legs = [limb("legL", (-0.09, 0, 0.92), 0.9, 0.065), limb("legR", (0.09, 0, 0.92), 0.9, 0.065)]
arms = [limb("armL", (-0.22, 0, 1.5), 0.62, 0.045), limb("armR", (0.22, 0, 1.5), 0.62, 0.045)]

SPEED = 1.3 if P["walk"] else 0.0
STRIDE_HZ = 0.95
for f in range(1, N + 1):
    t = (f - 1) / FPS
    root.location = (0, SPEED * t, 0)
    root.keyframe_insert("location", frame=f)
    s = math.sin(2 * math.pi * STRIDE_HZ * t) if P["walk"] else 0
    for sign, leg, arm in ((1, legs[0], arms[1]), (-1, legs[1], arms[0])):
        leg.rotation_euler = (0.42 * s * sign, 0, 0)
        arm.rotation_euler = (0.32 * s * sign, 0, 0)
        leg.keyframe_insert("rotation_euler", frame=f)
        arm.keyframe_insert("rotation_euler", frame=f)

# Camera: orbit around the head from a0 to a1 (0 = front, 90 = left profile), distance d0 to d1.
cam_data = bpy.data.cameras.new("cam")
cam_data.lens = P["lens"]
cam = bpy.data.objects.new("cam", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam
target = bpy.data.objects.new("target", None)
scene.collection.objects.link(target)
track = cam.constraints.new("TRACK_TO")
track.target = target
track.track_axis = "TRACK_NEGATIVE_Z"
track.up_axis = "UP_Y"

frames = []
for f in range(1, N + 1):
    u = ease((f - 1) / max(N - 1, 1))
    a = math.radians(P["a0"] + (P["a1"] - P["a0"]) * u)
    d = P["d0"] + (P["d1"] - P["d0"]) * u
    hy = SPEED * (f - 1) / FPS
    head_z = 1.68
    target.location = (0, hy + 0.05, head_z - 0.05 * (1 - u))
    target.keyframe_insert("location", frame=f)
    cam.location = (-math.sin(a) * d, hy + math.cos(a) * d, head_z - 0.15 + 0.35 * (1 - u))
    cam.keyframe_insert("location", frame=f)
    frames.append({"frame": f, "angleDeg": round(math.degrees(a), 3), "distanceM": round(d, 4),
                   "camera": [round(v, 4) for v in cam.location],
                   "target": [round(v, 4) for v in target.location], "lensMm": P["lens"]})

# Clay look: Workbench, single colour, studio light, shadows and cavity.
scene.render.engine = "BLENDER_WORKBENCH"
sh = scene.display.shading
sh.light = "STUDIO"
sh.color_type = "MATERIAL"
sh.show_shadows = True
sh.show_cavity = True
scene.render.resolution_x, scene.render.resolution_y = P["w"], P["h"]
scene.render.resolution_percentage = 100
world = bpy.data.worlds.new("w")
world.color = (0.86, 0.87, 0.89)
scene.world = world

# First frame PNG.
img = scene.render.image_settings
if hasattr(img, "media_type"):
    img.media_type = "IMAGE"
img.file_format = "PNG"
scene.frame_set(1)
scene.render.filepath = f"{OUT}/first-frame.png"
bpy.ops.render.render(write_still=True)
t_still = time.time()

# Preview MP4 (H.264).
if hasattr(img, "media_type"):
    img.media_type = "VIDEO"
img.file_format = "FFMPEG"
scene.render.ffmpeg.format = "MPEG4"
scene.render.ffmpeg.codec = "H264"
scene.render.ffmpeg.constant_rate_factor = "MEDIUM"
scene.render.filepath = f"{OUT}/preview.mp4"
scene.render.use_file_extension = False
t_anim0 = time.time()
bpy.ops.render.render(animation=True)
t_end = time.time()

with open(f"{OUT}/camera.json", "w") as fh:
    json.dump({"template": "orbit-push-in", "templateVersion": 0, "params": P,
               "blender": bpy.app.version_string, "frames": frames}, fh, indent=1)
print(json.dumps({"probe": "ok", "blender": bpy.app.version_string, "frames": N,
                  "setupS": round(t_still - t0, 2), "animS": round(t_end - t_anim0, 2),
                  "totalS": round(t_end - t0, 2)}))
