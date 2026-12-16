import { createRequire } from 'node:module'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import vm from 'node:vm'
import type { CadScriptMeasurements, CadScriptWorkerResult } from '../../../shared/cad/cad-script'

import { inspectMotion } from './hinge-motion'
import { references, buildPocket, section, checkContact, locateSurface } from './speaker-geometry'
import type { DesignJob } from '../../../shared/cad/speaker-fit'

const require = createRequire(import.meta.url)

/* The modelling kernel is loosely typed on purpose: scripts are untrusted JS anyway. */
type Replicad = Record<string, any>
type OpenCascade = Record<string, any>

export interface CadScriptJob {
  lidPath?: string
  framePath?: string
  design?: DesignJob
  code: string
  jobDir: string
  /** Absolute path of a STEP copy inside jobDir; exposed to the script as `base`. */
  basePath?: string
  /** Wall clock for the synchronous part of the script. */
  timeoutMs: number
}

let kernel: Promise<{ r: Replicad; oc: OpenCascade; engine: string }> | null = null

export function replicadWasmPath(): string {
  // Neither package exports package.json; both entries sit in <package>/dist/.
  return join(dirname(require.resolve('replicad-opencascadejs')), 'replicad_single.wasm')
}

function loadKernel() {
  kernel ??= (async () => {
    const init = require('replicad-opencascadejs') as (options: object) => Promise<OpenCascade>
    const r = require('replicad') as Replicad
    const wasmBinary = await readFile(replicadWasmPath())
    // Emscripten prints STEP transfer statistics to stdout; keep worker output quiet.
    const oc = await init({ wasmBinary, print: () => undefined, printErr: () => undefined })
    r.setOC(oc)
    const manifest = join(dirname(require.resolve('replicad')), '..', 'package.json')
    const { version } = JSON.parse(await readFile(manifest, 'utf8')) as { version: string }
    return { r, oc, engine: `replicad ${version} / OpenCascade` }
  })()
  return kernel
}

function isShape(value: unknown): value is Replicad {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as Replicad).blobSTEP === 'function' &&
    'wrapped' in (value as object)
  )
}

function describeError(error: unknown, oc: OpenCascade): string {
  // WebAssembly.Exception is missing from this TS lib version; detect it structurally.
  const wasmException = (WebAssembly as unknown as { Exception?: new () => object }).Exception
  if (wasmException && error instanceof wasmException) {
    let kind = 'OpenCascade 异常'
    try {
      const [type, detail] = oc.getExceptionMessage(error) as [string, string]
      kind = detail ? `${type}: ${detail}` : type
    } catch {
      /* keep generic label */
    }
    return (
      `几何内核拒绝了这一步（${kind}）。常见原因：圆角/倒角半径超过相邻边、抽壳与圆角顺序冲突、` +
      '布尔运算的两个实体没有接触或只有面接触。可以先拆小步骤、调小参数或调整顺序再试。'
    )
  }
  if (error instanceof Error) {
    const line = /model\.js:(\d+)/.exec(error.stack ?? '')?.[1]
    return `${error.name}: ${error.message}${line ? `（脚本第 ${line} 行）` : ''}`
  }
  return String(error)
}

function countSolids(shape: Replicad, oc: OpenCascade): number {
  const explorer = new oc.TopExp_Explorer(
    shape.wrapped,
    oc.TopAbs_ShapeEnum.TopAbs_SOLID,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
  )
  let count = 0
  for (; explorer.More(); explorer.Next()) count++
  explorer.delete()
  return count
}

function measure(shape: Replicad, r: Replicad, oc: OpenCascade): CadScriptMeasurements {
  const [[minX, minY, minZ], [maxX, maxY, maxZ]] = shape.boundingBox.bounds as number[][]
  const analyzer = new oc.BRepCheck_Analyzer(shape.wrapped, true, false)
  const valid = Boolean(analyzer.IsValid())
  analyzer.delete()
  const round = (value: number) => Math.round(value * 1e4) / 1e4
  return {
    bounds: {
      min: { x: round(minX), y: round(minY), z: round(minZ) },
      max: { x: round(maxX), y: round(maxY), z: round(maxZ) },
      size: { x: round(maxX - minX), y: round(maxY - minY), z: round(maxZ - minZ) },
    },
    volumeMm3: round(r.measureVolume(shape)),
    surfaceAreaMm2: round(r.measureArea(shape)),
    solidCount: countSolids(shape, oc),
    faceCount: shape.faces.length,
    valid,
  }
}

/**
 * Runs one modelling script and writes model.step / model.stl into jobDir.
 * Never throws: every failure becomes a message the Agent can act on.
 */
export async function runCadScript(job: CadScriptJob): Promise<CadScriptWorkerResult> {
  const logs: string[] = []
  const log = (...items: unknown[]) => {
    if (logs.length < 50)
      logs.push(
        items
          .map((item) => String(item))
          .join(' ')
          .slice(0, 400),
      )
  }
  let loaded: Awaited<ReturnType<typeof loadKernel>>
  try {
    loaded = await loadKernel()
  } catch (error) {
    return { ok: false, message: `建模内核加载失败：${String(error)}`, logs }
  }
  const { r, oc, engine } = loaded
  try {
    const base = job.basePath ? await r.importSTEP(new Blob([await readFile(job.basePath)])) : null
    if (job.design) {
      if (!base) throw Error('缺少 STEP')
      const measurements = measure(base, r, oc)
      if (!measurements.valid || measurements.solidCount !== 1 || !(measurements.volumeMm3 > 0))
        throw Error('需要一个有效封闭单件，请从装配中导出单件 STEP')
      const common = { ok: true as const, measurements, engine, logs }
      if (job.design.kind === 'measure') {
        return { ...common, sections: section(r, base, job.design.point, job.design.axis) }
      }
      if (job.design.kind === 'surface')
        return { ...common, surface: locateSurface(r, base, job.design.point) }
      let lid: Replicad | undefined
      if ('fit' in job.design && job.design.fit?.lid) {
        if (!job.lidPath) throw Error('请选择已定位的盖板 STEP')
        lid = (await r.importSTEP(new Blob([await readFile(job.lidPath)]))) as Replicad
        const info = measure(lid, r, oc)
        if (!info.valid || info.solidCount !== 1 || !(info.volumeMm3 > 0))
          throw Error('盖板需要一个有效封闭实体')
        const mesh = await lid.blobSTL({ tolerance: 0.03, angularTolerance: 0.15 })
        await writeFile(join(job.jobDir, 'lid.stl'), Buffer.from(await mesh.arrayBuffer()))
      }
      const hinge =
        job.design.kind === 'motion'
          ? job.design.hinge
          : 'fit' in job.design
            ? job.design.fit?.hinge
            : undefined
      let frame: Replicad | undefined
      if (hinge) {
        if (!job.framePath) throw Error('缺少固定镜框 STEP')
        frame = (await r.importSTEP(new Blob([await readFile(job.framePath)]))) as Replicad
        const info = measure(frame, r, oc)
        if (!info.valid || info.solidCount !== 1 || !(info.volumeMm3 > 0))
          throw Error('固定件需要一个有效封闭实体')
        const mesh = await frame.blobSTL({ tolerance: 0.03, angularTolerance: 0.15 })
        await writeFile(join(job.jobDir, 'frame.stl'), Buffer.from(await mesh.arrayBuffer()))
      }
      const fit = 'fit' in job.design ? job.design.fit : null
      const checkMovement = (shell: Replicad) => {
        if (!fit || !hinge || !frame) return
        const refs = references(r, fit)
        return inspectMotion(r, hinge, frame, {
          镜腿: shell,
          喇叭: refs.speaker,
          线束: refs.wire,
          盖板: lid ?? null,
        })
      }
      if (job.design.kind === 'motion') {
        if (fit) {
          const mesh = await base.blobSTL({ tolerance: 0.03, angularTolerance: 0.15 })
          await writeFile(join(job.jobDir, 'trial.stl'), Buffer.from(await mesh.arrayBuffer()))
        }
        return {
          ...common,
          motion: fit
            ? checkMovement(base)
            : inspectMotion(r, job.design.hinge, frame!, { 镜腿: base }),
        }
      }
      if (job.design.kind === 'check')
        return {
          ...common,
          contact: { ...checkContact(r, base, job.design.fit, lid), motion: checkMovement(base) },
        }
      const pocket =
        job.design.kind === 'pocket'
          ? await buildPocket(r, base, job.design.fit, (shape) => measure(shape, r, oc), lid)
          : null
      if (pocket && hinge) pocket.report.motion = checkMovement(pocket.shape)
      const model = pocket?.shape ?? base
      const mesh = await model.blobSTL({ tolerance: 0.03, angularTolerance: 0.15 })
      await writeFile(join(job.jobDir, 'model.stl'), Buffer.from(await mesh.arrayBuffer()))
      if (pocket) await writeFile(join(job.jobDir, 'model.step'), pocket.bytes)
      return {
        ...common,
        fitReport: pocket?.report,
        measurements: pocket?.measurements ?? measurements,
      }
    }
    // Isolation here only prevents accidents (no require/process/fs in scope). The hard
    // limits are the worker's terminate timeout and memory cap; the tool still asks the
    // user before each run because a determined script can reach the host realm.
    const context = vm.createContext(
      { ...r, base, console: { log, warn: log, error: log } },
      { codeGeneration: { strings: false, wasm: false } },
    )
    let result = new vm.Script(`(function () {\n${job.code}\n})()`, {
      filename: 'model.js',
      lineOffset: -1,
    }).runInContext(context, { timeout: job.timeoutMs })
    if (result && typeof (result as Promise<unknown>).then === 'function') result = await result
    if (Array.isArray(result)) {
      if (!result.every(isShape)) throw new TypeError('返回的数组里必须全是实体')
      result = r.makeCompound(result)
    }
    if (!isShape(result))
      throw new TypeError('脚本必须 return 一个实体（例如 return makeBaseBox(60, 40, 20)）')
    const measurements = measure(result, r, oc)
    if (measurements.solidCount === 0)
      return {
        ok: false,
        message: '返回的形状里没有实体（只有面或线）。请返回封闭实体，例如对草图 extrude。',
        logs,
      }
    if (!measurements.valid)
      return {
        ok: false,
        message:
          '生成的实体没有通过 OpenCascade 有效性检查（存在自交、破面或非流形），没有保存。' +
          `当前包围盒 ${measurements.bounds.size.x}×${measurements.bounds.size.y}×${measurements.bounds.size.z} mm。`,
        logs,
      }
    const step = (await result.blobSTEP()) as Blob
    const stl = (await result.blobSTL({ tolerance: 0.1, angularTolerance: 0.2 })) as Blob
    await writeFile(join(job.jobDir, 'model.step'), Buffer.from(await step.arrayBuffer()))
    await writeFile(join(job.jobDir, 'model.stl'), Buffer.from(await stl.arrayBuffer()))
    return { ok: true, measurements, engine, logs }
  } catch (error) {
    return { ok: false, message: describeError(error, oc), logs }
  }
}
