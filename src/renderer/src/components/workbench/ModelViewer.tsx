import { FilePreviewBar } from './FilePreviewBar'
import { StepEntry } from '../../features/cad/product-design/StepEntry'
import { useCallback, useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { useTabStore } from '../../stores/tab-store'
import { base64ToArrayBuffer, createThreeStage, parseStl } from './three-stage'

type CameraListener = (position: THREE.Vector3, target: THREE.Vector3) => void

/** Keeps several viewers on the same viewpoint, e.g. when comparing two versions. */
export interface ModelCameraLink {
  subscribe: (self: symbol, listener: CameraListener) => () => void
  publish: (self: symbol, position: THREE.Vector3, target: THREE.Vector3) => void
}

export function createModelCameraLink(): ModelCameraLink {
  const listeners = new Map<symbol, CameraListener>()
  return {
    subscribe: (self, listener) => {
      listeners.set(self, listener)
      return () => listeners.delete(self)
    },
    publish: (self, position, target) => {
      for (const [id, listener] of listeners) if (id !== self) listener(position, target)
    },
  }
}

interface ModelViewerProps {
  filePath: string
  cameraLink?: ModelCameraLink
  /** Shown instead of the file name, e.g. 「底座·第2版」. */
  title?: string
  /** Base64 file bytes from elsewhere (CodexHost remote files); defaults to the local file service. */
  loadContent?: () => Promise<string>
  /** Format of `loadContent` when it differs from the path (remote STEP arrives as STL). */
  contentExtension?: string
}

interface ModelInfo {
  vertices: number
  triangles: number
  objects: number
  animations: number
  size?: {
    x: number
    y: number
    z: number
  }
}

function getExtension(filePath: string): string {
  const fileName = filePath.split('/').pop() ?? ''
  const dotIndex = fileName.lastIndexOf('.')
  return dotIndex >= 0 ? fileName.slice(dotIndex).toLowerCase() : ''
}

function getFileName(filePath: string): string {
  return filePath.split('/').pop() ?? filePath
}

function isStepExtension(extension: string): boolean {
  return extension === '.step' || extension === '.stp'
}

function createSTLModel(arrayBuffer: ArrayBuffer, fileName: string): THREE.Mesh {
  const geometry = parseStl(arrayBuffer)

  const alpha = geometry.alpha ?? 1
  const material = new THREE.MeshStandardMaterial({
    color: geometry.hasColors ? 0xffffff : 0x8dd5ff,
    vertexColors: geometry.hasColors === true,
    side: THREE.DoubleSide,
    roughness: 0.58,
    metalness: 0.08,
    transparent: alpha < 1,
    opacity: alpha,
  })

  const mesh = new THREE.Mesh(geometry, material)
  mesh.name = fileName
  // STL (and STEP converted to STL) is Z-up CAD data; three.js is Y-up.
  mesh.rotation.x = -Math.PI / 2
  return mesh
}

function walkObjects(root: THREE.Object3D, visitor: (object: THREE.Object3D) => void): void {
  const stack = [root]
  while (stack.length > 0) {
    const object = stack.pop()!
    visitor(object)
    for (let index = object.children.length - 1; index >= 0; index -= 1) {
      stack.push(object.children[index])
    }
  }
}

function updateWorldMatrices(root: THREE.Object3D): void {
  root.updateMatrix()
  root.matrixWorld.copy(root.matrix)

  const stack = [...root.children.map((child) => ({ object: child, parent: root }))]
  while (stack.length > 0) {
    const { object, parent } = stack.pop()!
    object.updateMatrix()
    object.matrixWorld.multiplyMatrices(parent.matrixWorld, object.matrix)
    for (let index = object.children.length - 1; index >= 0; index -= 1) {
      stack.push({ object: object.children[index], parent: object })
    }
  }
}

function computeModelBox(root: THREE.Object3D): THREE.Box3 {
  updateWorldMatrices(root)

  const box = new THREE.Box3()
  const meshBox = new THREE.Box3()
  let hasGeometry = false

  walkObjects(root, (object) => {
    const mesh = object as THREE.Mesh
    if (!mesh.isMesh || !mesh.geometry) return

    const geometry = mesh.geometry
    if (!geometry.boundingBox) {
      geometry.computeBoundingBox()
    }
    if (!geometry.boundingBox) return

    meshBox.copy(geometry.boundingBox).applyMatrix4(mesh.matrixWorld)
    box.union(meshBox)
    hasGeometry = true
  })

  if (!hasGeometry) {
    box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(1, 1, 1))
  }

  return box
}

function calculateModelInfo(
  root: THREE.Object3D,
  animations: THREE.AnimationClip[],
  size?: THREE.Vector3,
): ModelInfo {
  let vertices = 0
  let triangles = 0
  let objects = 0

  walkObjects(root, (object) => {
    objects += 1
    const mesh = object as THREE.Mesh
    if (!mesh.isMesh || !mesh.geometry) return

    const geometry = mesh.geometry
    const position = geometry.getAttribute('position')
    vertices += position?.count ?? 0

    if (geometry.index) {
      triangles += geometry.index.count / 3
    } else if (position) {
      triangles += position.count / 3
    }
  })

  return {
    vertices: Math.round(vertices),
    triangles: Math.round(triangles),
    objects,
    animations: animations.length,
    size: size
      ? {
          x: size.x,
          y: size.y,
          z: size.z,
        }
      : undefined,
  }
}

function normalizeModel(root: THREE.Object3D): void {
  const box = computeModelBox(root)
  const size = box.getSize(new THREE.Vector3())
  const center = box.getCenter(new THREE.Vector3())
  const maxAxis = Math.max(size.x, size.y, size.z)

  if (maxAxis > 0) {
    const scale = 3 / maxAxis
    root.scale.multiplyScalar(scale)
    root.position.sub(center.multiplyScalar(scale))
  } else {
    root.position.sub(center)
  }
}

export function ModelViewer({
  filePath,
  title,
  cameraLink,
  loadContent,
  contentExtension,
}: ModelViewerProps): React.ReactElement {
  const openTab = useTabStore((state) => state.openTab)
  const containerRef = useRef<HTMLDivElement>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const controlsRef = useRef<OrbitControls | null>(null)
  const modelRef = useRef<THREE.Object3D | null>(null)
  const initialCameraRef = useRef<{ position: THREE.Vector3; target: THREE.Vector3 } | null>(null)
  const showGridRef = useRef(true)
  const cameraLinkRef = useRef(cameraLink)
  cameraLinkRef.current = cameraLink

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [conversionNotice, setConversionNotice] = useState('')
  const [modelInfo, setModelInfo] = useState<ModelInfo | null>(null)
  const [wireframe, setWireframe] = useState(false)
  const [showGrid, setShowGrid] = useState(true)

  useEffect(() => {
    showGridRef.current = showGrid
  }, [showGrid])

  const openCadSettings = useCallback(() => {
    openTab({ type: 'settings', title: '硬件与 CAD', icon: '⚙️', settingsSection: 'cad' })
  }, [openTab])

  const resetCamera = useCallback(() => {
    const camera = cameraRef.current
    const controls = controlsRef.current
    const initial = initialCameraRef.current
    if (!camera || !controls || !initial) return

    camera.position.copy(initial.position)
    controls.target.copy(initial.target)
    controls.update()
  }, [])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    let mixer: THREE.AnimationMixer | null = null
    const stage = createThreeStage(container, {
      onFrame: (delta) => {
        mixer?.update(delta)
        grid.visible = showGridRef.current
      },
    })
    const { scene, camera, controls } = stage
    camera.position.set(4, 3, 6)
    cameraRef.current = camera
    rendererRef.current = stage.renderer
    controlsRef.current = controls
    const viewerId = Symbol('model-viewer')
    let applyingLinkedCamera = false
    controls.addEventListener('change', () => {
      if (!applyingLinkedCamera)
        cameraLinkRef.current?.publish(viewerId, camera.position, controls.target)
    })
    const unlinkCamera = cameraLinkRef.current?.subscribe(viewerId, (position, target) => {
      applyingLinkedCamera = true
      camera.position.copy(position)
      controls.target.copy(target)
      controls.update()
      applyingLinkedCamera = false
    })

    const ambientLight = new THREE.AmbientLight(0xffffff, 1.8)
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.2)
    keyLight.position.set(4, 6, 5)
    const fillLight = new THREE.DirectionalLight(0x9cc7ff, 1.1)
    fillLight.position.set(-5, 3, -4)
    const grid = new THREE.GridHelper(8, 16, 0x3c3c3c, 0x2b2b2b)
    grid.name = 'model-viewer-grid'

    scene.add(ambientLight, keyLight, fillLight, grid)

    const setModelWireframe = (root: THREE.Object3D, enabled: boolean): void => {
      walkObjects(root, (object) => {
        const mesh = object as THREE.Mesh
        if (!mesh.isMesh) return
        const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
        for (const material of materials) {
          if ('wireframe' in material) {
            ;(material as THREE.MeshStandardMaterial).wireframe = enabled
            material.needsUpdate = true
          }
        }
      })
    }

    const loadModel = async (): Promise<void> => {
      try {
        setLoading(true)
        setError('')
        setConversionNotice('')
        setModelInfo(null)

        let modelContent: string | null = null
        let extension = getExtension(filePath)
        if (isStepExtension(extension) && !loadContent) {
          const cadApi = window.cclinkStudio.cad
          if (!cadApi?.convertModel || !cadApi.getModelSupport || !cadApi.readPreview) {
            throw new Error(
              'CAD 转换能力尚未加载。请重启 CCLink Studio 让主进程和 preload 生效，然后在设置中启用本机 FreeCAD。',
            )
          }

          const support = await cadApi.getModelSupport(filePath)
          if (!support.canPreview) {
            const detail = support.backend?.error?.detail ? `\n${support.backend.error.detail}` : ''
            throw new Error(
              `${support.message}\n请在设置 > 硬件与 CAD 选择“本机 FreeCAD”并完成检测。${detail}`,
            )
          }

          setConversionNotice('正在用 CAD 转换后端生成 STEP 预览...')
          const converted = await cadApi.convertModel({
            inputPath: filePath,
            targetFormat: 'stl',
          })
          if (!converted.success || !converted.previewRef || !converted.format) {
            const detail = converted.error?.detail ? `\n${converted.error.detail}` : ''
            throw new Error(`${converted.error?.message ?? 'STEP/STP 转换失败。'}${detail}`)
          }
          try {
            const preview = await cadApi.readPreview(converted.previewRef)
            modelContent = preview.content
            extension = `.${preview.format}`
          } catch (previewError) {
            throw new Error(
              `STEP 预览读取失败：${previewError instanceof Error ? previewError.message : String(previewError)}`,
            )
          }
          setConversionNotice(converted.cached ? '已使用缓存的 STEP 预览。' : 'STEP 预览转换完成。')
        }

        if (!modelContent && loadContent) {
          modelContent = await loadContent()
          if (contentExtension) extension = contentExtension
        }
        if (loadContent && !modelContent) throw new Error('远程模型为空，无法预览')
        if (!modelContent) {
          const result = await window.cclinkStudio.fs.readFile(filePath)
          modelContent = typeof result === 'string' ? result : result.content
        }
        const content = modelContent
        const arrayBuffer = base64ToArrayBuffer(content)

        const manager = new THREE.LoadingManager()
        if (loadContent)
          manager.setURLModifier((url) => {
            if (!/^(data:|blob:)/i.test(url))
              throw Error('模型依赖外部文件，请使用包含全部资源的模型')
            return url
          })
        let model: THREE.Object3D
        let animations: THREE.AnimationClip[] = []

        if (extension === '.obj') {
          model = new OBJLoader(manager).parse(new TextDecoder().decode(arrayBuffer))
          setConversionNotice('OBJ 几何预览，未加载外部材质和贴图。')
        } else if (extension === '.mtl') {
          // A standalone material library contains no geometry. Preview diffuse colours without
          // asking the renderer to fetch user-controlled texture paths.
          const library = new MTLLoader(manager).parse(new TextDecoder().decode(arrayBuffer), '')
          const materials = Object.entries(library.materialsInfo)
          if (!materials.length) throw Error('没有可预览的材质')
          model = new THREE.Group()
          const geometry = new THREE.SphereGeometry(0.45, 24, 16)
          const columns = Math.ceil(Math.sqrt(Math.min(materials.length, 100)))
          materials.slice(0, 100).forEach(([name, material], i) => {
            const color = new THREE.Color()
              .fromArray(material.kd ?? [0.7, 0.7, 0.7])
              .convertSRGBToLinear()
            const swatch = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color }))
            swatch.name = name
            swatch.position.set(i % columns, -Math.floor(i / columns), 0)
            model.add(swatch)
          })
          setConversionNotice(
            `材质色样（${model.children.length}/${materials.length}），未加载外部贴图。`,
          )
        } else if (extension === '.fbx') {
          model = new FBXLoader(manager).parse(arrayBuffer, '')
          animations = model.animations
        } else if (extension === '.glb' || extension === '.gltf') {
          const gltf = await new Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }>(
            (resolve, reject) => {
              new GLTFLoader(manager).parse(arrayBuffer, '', resolve, reject)
            },
          )
          model = gltf.scene
          animations = gltf.animations
        } else if (extension === '.stl') {
          model = createSTLModel(arrayBuffer, getFileName(filePath))
        } else if (extension === '.3mf') {
          model = new ThreeMFLoader(manager).parse(arrayBuffer)
        } else {
          throw new Error(`暂不支持的 3D 模型格式: ${extension || 'unknown'}`)
        }

        const originalSize = computeModelBox(model).getSize(new THREE.Vector3())
        // Report STL sizes in its own Z-up axes, not the rotated display frame.
        if (extension === '.stl') originalSize.set(originalSize.x, originalSize.z, originalSize.y)
        // glTF geometry uses metres; the viewer reports dimensions in millimetres.
        if (extension === '.glb' || extension === '.gltf') originalSize.multiplyScalar(1000)
        normalizeModel(model)
        // Parts stand on the grid instead of being sliced through by it.
        let lift = 0
        if (extension === '.stl') {
          lift = -computeModelBox(model).min.y
          model.position.y += lift
        }
        modelRef.current = model
        scene.add(model)
        setModelWireframe(model, wireframe)

        if (animations.length > 0) {
          mixer = new THREE.AnimationMixer(model)
          mixer.clipAction(animations[0]).play()
        }

        setModelInfo(calculateModelInfo(model, animations, originalSize))
        initialCameraRef.current = {
          position: new THREE.Vector3(4, 3 + lift, 6),
          target: new THREE.Vector3(0, lift, 0),
        }
        resetCamera()
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setLoading(false)
      }
    }

    void loadModel()

    return () => {
      unlinkCamera?.()
      stage.dispose()
      rendererRef.current = null
      cameraRef.current = null
      controlsRef.current = null
      modelRef.current = null
    }
  }, [filePath])

  useEffect(() => {
    if (!modelRef.current) return
    walkObjects(modelRef.current, (object) => {
      const mesh = object as THREE.Mesh
      if (!mesh.isMesh) return
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      for (const material of materials) {
        if ('wireframe' in material) {
          ;(material as THREE.MeshStandardMaterial).wireframe = wireframe
          material.needsUpdate = true
        }
      }
    })
  }, [wireframe])

  const details =
    modelInfo &&
    [
      `${modelInfo.objects} 个对象`,
      `${modelInfo.vertices.toLocaleString()} 个顶点`,
      `${modelInfo.triangles.toLocaleString()} 个三角面`,
      modelInfo.animations > 0 && `${modelInfo.animations} 个动画`,
      modelInfo.size &&
        `${isStepExtension(getExtension(filePath)) ? '预览网格包围盒 ≈ ' : ''}${modelInfo.size.x.toFixed(2)} × ${modelInfo.size.y.toFixed(2)} × ${modelInfo.size.z.toFixed(2)} mm`,
    ]
      .filter(Boolean)
      .join(' · ')
  return (
    <div className="model-viewer">
      <FilePreviewBar
        title={filePath}
        fileName={<span className="model-viewer-file">{title ?? getFileName(filePath)}</span>}
        right={
          <div className="model-viewer-actions">
            {!loadContent && isStepExtension(getExtension(filePath)) && (
              <StepEntry path={filePath} />
            )}
            <button onClick={resetCamera} title="重置视角">
              重置视角
            </button>
            <button
              className={showGrid ? 'active' : ''}
              onClick={() => setShowGrid((value) => !value)}
              title="显示或隐藏网格"
            >
              网格
            </button>
            <button
              className={wireframe ? 'active' : ''}
              onClick={() => setWireframe((value) => !value)}
              title="切换线框模式"
            >
              线框
            </button>
          </div>
        }
        details={
          <>
            {details && (
              <span className="model-viewer-meta" title={details}>
                {details}
              </span>
            )}
            {conversionNotice && (
              <span className="model-viewer-meta" title={conversionNotice}>
                {conversionNotice}
              </span>
            )}
          </>
        }
      />
      <div className="model-viewer-canvas" ref={containerRef}>
        {loading && (
          <div className="model-viewer-overlay">
            <div className="wechat-preview-spinner" />
            <span>{conversionNotice || '正在加载 3D 模型...'}</span>
          </div>
        )}
        {error && (
          <div className="model-viewer-overlay model-viewer-error">
            <span className="model-viewer-error-icon">⚠️</span>
            <span>模型加载失败</span>
            <span className="model-viewer-error-msg">{error}</span>
            {isStepExtension(getExtension(filePath)) && (
              <button className="model-viewer-error-action" onClick={openCadSettings}>
                打开 CAD 设置
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
