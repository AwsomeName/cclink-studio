import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'

/**
 * The one three.js stage behind every 3D view in Studio (ModelViewer for files, the 零件修改
 * 改前/改后 view): renderer, camera, orbit controls, resize, render loop and teardown. Each view
 * only adds its own content and lights.
 */
export interface ThreeStage {
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  renderer: THREE.WebGLRenderer
  controls: OrbitControls
  /** Stops the loop, frees everything in the scene and removes the canvas. */
  dispose: () => void
}

export function createThreeStage(
  container: HTMLElement,
  options: { fov?: number; near?: number; far?: number; onFrame?: (delta: number) => void } = {},
): ThreeStage {
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x1e1e1e)
  const camera = new THREE.PerspectiveCamera(
    options.fov ?? 45,
    1,
    options.near ?? 0.01,
    options.far ?? 1000,
  )
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.outputColorSpace = THREE.SRGBColorSpace
  container.appendChild(renderer.domElement)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true
  controls.dampingFactor = 0.08

  const resize = (): void => {
    const { clientWidth: width, clientHeight: height } = container
    if (width <= 0 || height <= 0) return
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    renderer.setSize(width, height, false)
  }
  const observer = new ResizeObserver(resize)
  observer.observe(container)
  resize()

  const clock = new THREE.Clock()
  let frame = 0
  const tick = (): void => {
    frame = requestAnimationFrame(tick)
    options.onFrame?.(clock.getDelta())
    controls.update()
    renderer.render(scene, camera)
  }
  // First frame on the next animation frame, so the caller can finish setting up its content.
  frame = requestAnimationFrame(tick)

  return {
    scene,
    camera,
    renderer,
    controls,
    dispose: () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      controls.dispose()
      disposeObject(scene)
      renderer.dispose()
      renderer.domElement.remove()
    },
  }
}

/** Frees the geometry and materials of every mesh and line under `root`. */
export function disposeObject(root: THREE.Object3D): void {
  root.traverse((object) => {
    const drawable = object as THREE.Mesh | THREE.LineSegments
    if (!(drawable as THREE.Mesh).isMesh && !(drawable as THREE.LineSegments).isLineSegments) return
    drawable.geometry?.dispose()
    for (const material of [drawable.material].flat()) material?.dispose()
  })
}

export function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes.buffer
}

export type StlGeometry = THREE.BufferGeometry & { hasColors?: boolean; alpha?: number }

/** STL geometry with normals; coordinates stay the file's own (Z up). */
export function parseStl(buffer: ArrayBuffer): StlGeometry {
  const geometry = new STLLoader().parse(buffer) as StlGeometry
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals()
  return geometry
}
