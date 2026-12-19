"""Import the placed CAD mesh, sculpt a bounded Bezier patch in its tangent frame."""
import json
import sys
from pathlib import Path
import bpy
from mathutils import Vector
from mathutils.geometry import interpolate_bezier

root = Path(sys.argv[-1])
job = json.loads((root / 'form.json').read_text())
spec, frame = job['form'], job['frame']
center, along, across, normal = [Vector(frame[k]) for k in ('center', 'along', 'across', 'normal')]
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = 'METRIC'
scene.unit_settings.scale_length = 0.001
bpy.ops.wm.stl_import(filepath=str(root / 'reference.stl'), use_scene_unit=False)
piece, = scene.objects
piece.name = 'STEP reference'
piece.hide_select = True
found, origin, direction, _ = piece.closest_point_on_mesh(center)
if not found or (origin-center).length > 0.1 or direction.dot(normal) < 0.95:
    raise ValueError('Blender 参照位置或方向不一致，请远离边缘重新点选')

# Work in local mm. The five Bezier sections are also the CAD loft stations.
length = spec['length']/2
width = spec['width']/2
rows, verts, faces = [], [], []
for j in range(5):
    t = j/2 - 1
    y = width*t
    rim = -0.12 if spec['rise'] > 0 else 0.12
    height = (spec['rise']-rim)*(1-t*t)**2 + rim
    skin = frame['skin'][j]
    data = bpy.data.curves.new('Outer section', 'CURVE')
    data.dimensions = '3D'
    obj = bpy.data.objects.new(data.name, data)
    scene.collection.objects.link(obj)
    spline = data.splines.new('BEZIER')
    spline.bezier_points.add(2)
    for i, p in enumerate(spline.bezier_points):
        x = (i-1)*length
        z = height if i == 1 else rim
        p.handle_left_type = p.handle_right_type = 'FREE'
        p.co = (x,y,z+skin[3*i])
        p.handle_left = (x-length/3,y,z+skin[max(0,3*i-1)])
        p.handle_right = (x+length/3,y,z+skin[min(6,3*i+1)])
    bpy.context.view_layer.update()
    result = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    a,b,c = result.data.splines[0].bezier_points
    row = [a.co,a.handle_right,b.handle_left,b.co,b.handle_right,c.handle_left,c.co]
    rows.append([list(pt) for pt in row])

# The crosswise falloff is quartic. Interpolate the five evaluated sections
# so that the preview is smooth between the CAD stations too.
for j in range(33):
    t = j / 8
    row = [Vector((0, 0, 0)) for _ in range(7)]
    for k, section in enumerate(rows):
        weight = 1
        for n in range(5):
            if n != k:
                weight *= (t-n)/(k-n)
        for i, control in enumerate(section):
            row[i] += weight * Vector(control)
    line = interpolate_bezier(*row[:4], 25)[:-1] + interpolate_bezier(*row[3:], 25)
    for i,(x,y,z) in enumerate(line):
        k = len(verts)
        verts.append(center + x*along + y*across + z*normal)
        if i and j:
            faces.append((k-50,k-49,k,k-1))
mesh = bpy.data.meshes.new('Outer preview')
mesh.from_pydata(verts, [], faces)
patch = bpy.data.objects.new(mesh.name, mesh)
scene.collection.objects.link(patch)
bpy.ops.object.select_all(action='DESELECT')
patch.select_set(True)
bpy.context.view_layer.objects.active = patch
bpy.ops.wm.stl_export(filepath=str(root / 'draft.stl'), export_selected_objects=True, use_scene_unit=False)
(root / 'curves.json').write_text(json.dumps({'backend':bpy.app.version_string,'rows':rows}, allow_nan=False))
