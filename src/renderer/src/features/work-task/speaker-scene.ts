import { wireProfile, bendIssue, type XY } from '@shared/cad/wire-route'
import * as THREE from 'three'
import { fitOrientation, type FitAxis, type SpeakerFit } from '@shared/cad/speaker-fit'

function orient(group: THREE.Object3D, fit: SpeakerFit) {
  const { degrees, direction } = fitOrientation(fit)
  group.rotateOnAxis(new THREE.Vector3(...direction), (degrees * Math.PI) / 180)
  group.rotateZ((fit.turn * Math.PI) / 180)
}

function curvedGeometry(fit: SpeakerFit, pad?: number) {
  const w = fit.wire!
  const { start, segments } = wireProfile(w, fit.width / 2, pad)
  const path = new THREE.Shape()
  path.moveTo(...start)
  let a: XY = start
  for (const { end, via } of segments) {
    if (!via) path.lineTo(...end)
    else {
      // Use the same circular arcs as the STEP profile. The three points define the circumcentre.
      const x = via[0] - a[0],
        y = via[1] - a[1],
        u = end[0] - a[0],
        v = end[1] - a[1]
      const d = 2 * (x * v - y * u),
        s = x * x + y * y,
        t = u * u + v * v
      const cx = a[0] + (s * v - t * y) / d,
        cy = a[1] + (x * t - u * s) / d
      const angle = (p: XY) => Math.atan2(p[1] - cy, p[0] - cx)
      path.absarc(cx, cy, Math.hypot(cx - a[0], cy - a[1]), angle(a), angle(end), d < 0)
    }
    a = end
  }
  path.closePath()
  return new THREE.ExtrudeGeometry(path, {
    depth: pad === undefined ? w.thickness : w.depth,
    bevelEnabled: false,
    curveSegments: 24,
  }).translate(0, 0, -w.depth)
}
export function makeSpeaker(fit: SpeakerFit) {
  const g = new THREE.Group()
  orient(g, fit)
  g.position.set(fit.x, fit.y, fit.z)
  if (fit.guard) {
    const { x, y, z, radius } = fit.guard
    const center = new THREE.Vector3(x, y, z)
      .sub(g.position)
      .applyQuaternion(g.quaternion.clone().invert())
    center.z = -fit.depth / 2
    const tool = new THREE.CylinderGeometry(radius, radius, Math.max(fit.depth, 0.1), 48).rotateX(
      Math.PI / 2,
    )
    const outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(tool, 6),
      new THREE.LineBasicMaterial({ color: 0xff5858, depthTest: false }),
    )
    tool.dispose()
    outline.position.copy(center)
    outline.renderOrder = 8
    g.add(outline)
  }
  const body = (height: number, pad: number) => {
    if (fit.shape === 'box')
      return new THREE.BoxGeometry(fit.width + pad * 2, fit.length + pad * 2, height)
    return new THREE.CylinderGeometry(fit.width / 2 + pad, fit.width / 2 + pad, height, 64).rotateX(
      Math.PI / 2,
    )
  }
  const mesh = new THREE.Mesh(
    body(fit.height, 0),
    new THREE.MeshStandardMaterial({
      color: 0x46deae,
      opacity: 0.65,
      transparent: true,
      depthWrite: false,
    }),
  )
  mesh.position.z = fit.height / 2 - fit.depth
  mesh.renderOrder = 5
  g.add(mesh)
  if (fit.depth > 0) {
    const tool = body(fit.depth, fit.clearance)
    const outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(tool, 4),
      new THREE.LineBasicMaterial({ color: 0xfcb959, depthTest: false }),
    )
    tool.dispose()
    outline.position.z = -fit.depth / 2
    outline.renderOrder = 6
    g.add(outline)
  }
  if (fit.wire) {
    const w = fit.wire
    if (bendIssue(w, fit.minWall)) return g
    const bundle = new THREE.Mesh(
      w.bend ? curvedGeometry(fit) : new THREE.BoxGeometry(w.length, w.width, w.thickness),
      new THREE.MeshStandardMaterial({
        color: 0xffbc38,
        depthTest: false,
        transparent: true,
        opacity: 0.88,
        depthWrite: false,
      }),
    )
    if (!w.bend) bundle.position.set((fit.width + w.length) / 2, 0, w.thickness / 2 - w.depth)
    bundle.renderOrder = 7
    g.add(bundle)
    const groove = w.bend
      ? curvedGeometry(fit, w.gap)
      : new THREE.BoxGeometry(fit.width / 2 + w.length + w.gap, w.width + 2 * w.gap, w.depth)
    const outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(groove),
      new THREE.LineBasicMaterial({ color: 0xffb552, depthTest: false }),
    )
    groove.dispose()
    if (!w.bend) outline.position.set((fit.width / 2 + w.length + w.gap) / 2, 0, -w.depth / 2)
    outline.renderOrder = 6
    g.add(outline)
    return g
  }
  const lead = new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(fit.width * 0.75, 0, 0),
    ]),
    new THREE.LineBasicMaterial({ color: 0xffcc00, depthTest: false }),
  )
  lead.position.z = fit.height - fit.depth
  lead.renderOrder = 7
  g.add(lead)
  return g
}

export function cutPlane(axis: FitAxis, point: { x: number; y: number; z: number }) {
  const normal = new THREE.Vector3()
  normal.setComponent('XYZ'.indexOf(axis[1]), axis.startsWith('+') ? 1 : -1)
  return new THREE.Plane()
    .setFromNormalAndCoplanarPoint(normal, new THREE.Vector3(point.x, point.y, point.z))
    .applyMatrix4(new THREE.Matrix4().makeRotationX(-Math.PI / 2))
}

// Local X is the lead, local Z the pocket normal. Keep the far half of this section.
export function wireSection(fit: SpeakerFit, camera: THREE.Camera) {
  const frame = new THREE.Object3D()
  orient(frame, fit)
  const n = new THREE.Vector3(0, 1, 0).applyQuaternion(frame.quaternion)
  const plane = new THREE.Plane()
    .setFromNormalAndCoplanarPoint(n, new THREE.Vector3(fit.x, fit.y, fit.z))
    .applyMatrix4(new THREE.Matrix4().makeRotationX(-Math.PI / 2))
  return plane.distanceToPoint(camera.position) > 0 ? plane.negate() : plane
}

export function wireTerminal(fit: SpeakerFit): [number, number, number] | undefined {
  const w = fit.wire
  if (!w) return
  const g = new THREE.Group()
  orient(g, fit)
  return new THREE.Vector3(fit.width / 2 + w.length, 0, w.thickness / 2 - w.depth)
    .applyQuaternion(g.quaternion)
    .add(new THREE.Vector3(fit.x, fit.y, fit.z))
    .toArray()
}
