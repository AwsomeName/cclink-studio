import { assemblySource, convertAssembly } from './jlc-assembly'
import type { JlcCheck } from '../../shared/kicad-preview'
import { execFile } from 'node:child_process'
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, extname, join, relative } from 'node:path'
import { zipSync } from 'fflate'
import { installedKicadClis, resolveKicadCli } from '../cad/kicad-locator'
import { COPY_CHECK_TIMEOUT_MS, RunnableCopyCache } from '../cad/runnable-copy'
import type {
  KicadDrawingPreview,
  KicadExportFile,
  KicadExportResult,
  KicadLayer,
  KicadRenderOptions,
} from '../../shared/kicad-preview'
import type { ErcViolation } from '../../shared/ipc/eda'

/** Runs `kicad-cli` and resolves with its combined output; rejects on a non-zero exit. */
export type KicadRun = (cli: string, args: string[], timeoutMs?: number) => Promise<string>

export interface KicadCliOptions {
  /** Installed `kicad-cli` copies in lookup order; the first that runs is used. */
  assertSaved?: (path: string) => void
  findClis?: () => Promise<string[]>
  run?: KicadRun
  tempRoot?: string
  now?: () => Date
}

const RUN_TIMEOUT_MS = 180_000
const MAX_SVG_BYTES = 48 * 1024 * 1024
const MAX_SHEETS = 256
const STAGE_MAX_FILES = 400
const STAGE_MAX_BYTES = 512 * 1024 * 1024
const STAGE_MAX_DEPTH = 3
const STAGED_EXTENSIONS = new Set([
  '.kicad_pcb',
  '.kicad_sch',
  '.kicad_pro',
  '.kicad_dru',
  '.kicad_wks',
  // Project-local symbol and footprint libraries (sym-lib-table / fp-lib-table with
  // ${KIPRJMOD}); without them ERC reports every part's library as missing.
  '.kicad_sym',
  '.kicad_mod',
])
const STAGED_NAMES = new Set(['sym-lib-table', 'fp-lib-table'])
const VIEW_SILK_LAYERS = ['B.SilkS', 'F.SilkS']
const FAB_EXTRA_LAYERS = [
  'F.Mask',
  'B.Mask',
  'F.SilkS',
  'B.SilkS',
  'F.Paste',
  'B.Paste',
  'Edge.Cuts',
]

export class KicadMissingError extends Error {
  constructor() {
    super('KICAD_MISSING: 这台电脑上没有 KiCad（kicad-cli）')
  }
}

const environments = new Map<string, Promise<NodeJS.ProcessEnv | undefined>>()

/**
 * KiCad's GUI copies its default symbol and footprint library tables into the user's config on
 * first start. A KiCad installed by Studio may never have been opened, so `kicad-cli` would
 * report every library as missing. When the user has no table of their own, point `kicad-cli`
 * at a Studio-kept config folder holding KiCad's template tables; the user's own KiCad
 * configuration is never touched.
 */
function kicadEnvironment(cli: string): Promise<NodeJS.ProcessEnv | undefined> {
  let pending = environments.get(cli)
  if (!pending) {
    pending = (async () => {
      try {
        const version = await rawRun(cli, ['version'], COPY_CHECK_TIMEOUT_MS)
        const series = /(\d+)\.(\d+)/.exec(version)
        if (!series) return undefined
        const folder = `${series[1]}.${series[2]}`
        const userConfig =
          process.platform === 'darwin'
            ? join(homedir(), 'Library/Preferences/kicad', folder)
            : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'kicad', folder)
        if (await exists(join(userConfig, 'sym-lib-table'))) return undefined
        const app = cli.indexOf('.app/')
        const templates =
          app > 0
            ? join(cli.slice(0, app + 4), 'Contents/SharedSupport/template')
            : join(dirname(dirname(cli)), 'share/kicad/template')
        if (!(await exists(join(templates, 'sym-lib-table')))) return undefined
        const home = join(tmpdir(), 'cclink-kicad-config')
        await mkdir(join(home, folder), { recursive: true })
        for (const table of ['sym-lib-table', 'fp-lib-table']) {
          const target = join(home, folder, table)
          if (!(await exists(target)) && (await exists(join(templates, table)))) {
            await cp(join(templates, table), target)
          }
        }
        return { ...process.env, KICAD_CONFIG_HOME: home }
      } catch {
        return undefined
      }
    })()
    environments.set(cli, pending)
  }
  return pending
}

const defaultRun: KicadRun = async (cli, args, timeoutMs = RUN_TIMEOUT_MS) =>
  rawRun(cli, args, timeoutMs, args[0] === 'version' ? undefined : await kicadEnvironment(cli))

const rawRun = (
  cli: string,
  args: string[],
  timeoutMs: number,
  env?: NodeJS.ProcessEnv,
): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(
      cli,
      args,
      { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024, env },
      (error, stdout, stderr) => {
        const output = `${stdout}\n${stderr}`
        if (error) {
          const tail = output.trim().split('\n').slice(-6).join('\n')
          reject(
            new Error(`kicad-cli ${args.slice(0, 3).join(' ')} 失败：${tail || error.message}`),
          )
        } else resolve(output)
      },
    )
  })

/**
 * The board's layer table: `(0 "F.Cu" signal "top_layer")`. Only the first top-level `(layers`
 * block is read; footprints and pads carry their own `(layers ...)` lists later in the file.
 */
export function parseBoardLayers(text: string): KicadLayer[] {
  const start = text.indexOf('(layers')
  if (start < 0) return []
  let depth = 0
  let quoted = false
  let end = text.length
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (char === '"' && text[index - 1] !== '\\') quoted = !quoted
    if (quoted) continue
    if (char === '(') depth += 1
    else if (char === ')' && --depth === 0) {
      end = index
      break
    }
  }
  const block = text.slice(start + '(layers'.length, end)
  const layers: KicadLayer[] = []
  for (const match of block.matchAll(/\(\s*\d+\s+"([^"]+)"\s+\w+(?:\s+"([^"]*)")?\s*\)/g)) {
    layers.push({ name: match[1], label: match[2] || match[1] })
  }
  return layers
}

function copperLayers(layers: KicadLayer[]): string[] {
  const copper = layers.filter((layer) => layer.name.endsWith('.Cu')).map((layer) => layer.name)
  // Back first so the front ends up on top in the plotted picture.
  return [
    ...copper.filter((name) => name === 'B.Cu'),
    ...copper.filter((name) => name.startsWith('In')).reverse(),
    ...copper.filter((name) => name === 'F.Cu'),
  ]
}

function present(layers: KicadLayer[], wanted: string[]): string[] {
  const names = new Set(layers.map((layer) => layer.name))
  return wanted.filter((name) => names.has(name))
}

/** Stamp for an export folder name, local time, minute precision. */
function stamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`
}

/**
 * Wraps the official `kicad-cli`. Every command runs on a temporary copy of the project's KiCad
 * files, because `kicad-cli` writes a `.kicad_prl` beside whatever it opens; the user's folder
 * only ever receives the finished export folder.
 */
export interface ReadOnlySheetOverlay {
  sheet: string
  files: Array<{ file: string; text: string }>
}

export class KicadCli {
  private readonly findClis: () => Promise<string[]>
  private readonly assertSaved?: KicadCliOptions['assertSaved']
  private readonly run: KicadRun
  private readonly tempRoot: string
  private readonly now: () => Date
  /** Which copies ran in the last 30 s, so a damaged one isn't relaunched on every layer switch. */
  private readonly copies = new RunnableCopyCache()

  constructor(options: KicadCliOptions = {}) {
    this.findClis = options.findClis ?? (() => installedKicadClis())
    this.assertSaved = options.assertSaved
    this.run = options.run ?? defaultRun
    this.tempRoot = options.tempRoot ?? tmpdir()
    this.now = options.now ?? (() => new Date())
  }

  async render(
    sourcePath: string,
    options: KicadRenderOptions = {},
  ): Promise<Omit<KicadDrawingPreview, 'kind' | 'fileName' | 'path'>> {
    const documentKind = extname(sourcePath).toLowerCase() === '.kicad_pcb' ? 'pcb' : 'schematic'
    const resolved = await this.resolve()
    const layers =
      documentKind === 'pcb' ? parseBoardLayers(await readFile(sourcePath, 'utf8')) : []
    const empty: Omit<KicadDrawingPreview, 'kind' | 'fileName' | 'path'> = {
      documentKind,
      content: '',
      missingKicad: true,
      kicadProblem: null,
      kicadVersion: null,
      layers,
      selectedLayer: null,
      sheets: [],
      selectedSheet: 0,
    }
    if (!resolved) return empty
    if (resolved.problem !== null) {
      // Only damaged copies: offer the same install card as a missing one.
      return {
        ...empty,
        kicadProblem: `找到了 ${resolved.path}，但它无法运行：${resolved.problem.slice(0, 300)}`,
      }
    }
    const { path: cli, version: kicadVersion } = resolved
    return this.withStage(sourcePath, async (staged, work) => {
      if (documentKind === 'pcb') {
        const selected = options.kicadLayer
        if (selected && !layers.some((layer) => layer.name === selected)) {
          throw new Error(`这块板子没有 ${selected} 层`)
        }
        const plotted = selected
          ? [selected]
          : [
              ...present(layers, ['Edge.Cuts']),
              ...copperLayers(layers),
              ...present(layers, VIEW_SILK_LAYERS),
            ]
        if (plotted.length === 0) throw new Error('板子文件里没有可显示的图层')
        const output = join(work, 'board.svg')
        await this.run(cli, [
          'pcb',
          'export',
          'svg',
          '--mode-single',
          '--page-size-mode',
          '2',
          '--exclude-drawing-sheet',
          '-l',
          plotted.join(','),
          '-o',
          output,
          staged,
        ])
        return {
          ...empty,
          missingKicad: false,
          kicadVersion,
          content: await this.readSvg(output),
          selectedLayer: selected ?? null,
        }
      }
      const outDir = join(work, 'sheets')
      const log = await this.run(cli, ['sch', 'export', 'svg', '-o', outDir, staged])
      const plotted = [...log.matchAll(/Plotted to '([^']+\.svg)'/g)].map((match) => match[1])
      const files = plotted.length
        ? plotted
        : (await readdir(outDir))
            .filter((name) => name.endsWith('.svg'))
            .sort()
            .map((name) => join(outDir, name))
      if (files.length === 0) throw new Error('KiCad 没有输出任何原理图页')
      const root = basename(staged, extname(staged))
      const sheets = files.slice(0, MAX_SHEETS).map((file) => {
        const name = basename(file, '.svg')
        return name === root
          ? '主图'
          : name.startsWith(`${root}-`)
            ? name.slice(root.length + 1)
            : name
      })
      const selectedSheet = Math.min(Math.max(0, options.kicadSheet ?? 0), sheets.length - 1)
      return {
        ...empty,
        missingKicad: false,
        kicadVersion,
        content: await this.readSvg(files[selectedSheet]),
        sheets,
        selectedSheet,
      }
    })
  }

  /**
   * Gerber + drill (zipped for the board house), BOM, pick-and-place and a DRC report, written to
   * a new `<board>-生产文件-<time>` folder beside the board. Returns that folder's contents.
   */
  async exportManufacturing(pcbPath: string, jlcVersion?: string): Promise<KicadExportResult> {
    const result = await this.manufacture(pcbPath, jlcVersion)
    if (!('folder' in result)) throw Error('未完成生产文件导出')
    return result
  }
  async inspectAssembly(pcbPath: string): Promise<JlcCheck> {
    const result = await this.manufacture(pcbPath, 'inspect')
    if ('folder' in result) throw Error('检查结果无效')
    return result
  }
  private async manufacture(
    pcbPath: string,
    jlcVersion?: string,
  ): Promise<KicadExportResult | JlcCheck> {
    const resolved = await this.resolve()
    if (!resolved) throw new KicadMissingError()
    if (resolved.problem !== null) {
      throw new Error(
        `KiCad 无法运行，请在 KiCad 卡片里重新安装：${resolved.problem.slice(0, 300)}`,
      )
    }
    const { path: cli, version: kicadVersion } = resolved
    const name = basename(pcbPath, extname(pcbPath))
    const target = join(dirname(pcbPath), `${name}-生产文件-${stamp(this.now())}`)
    const inspect = jlcVersion === 'inspect'
    if (!inspect && (await exists(target)))
      throw new Error(`导出目录已存在，请一分钟后再试：${target}`)
    return this.withStage(pcbPath, async (staged, work) => {
      const layers = parseBoardLayers(await readFile(staged, 'utf8'))
      const fab = [...copperLayers(layers), ...present(layers, FAB_EXTRA_LAYERS)]
      if (!fab.some((layer) => layer.endsWith('.Cu')))
        throw new Error('板子文件里没有铜层，无法导出 Gerber')
      if (!fab.includes('Edge.Cuts'))
        throw new Error('板子没有板框层（Edge.Cuts），板厂无法确定外形')
      const out = join(work, 'export')
      const source = jlcVersion ? await assemblySource(staged) : undefined
      const checkDocuments = () => {
        if (!source || !this.assertSaved) return
        this.assertSaved(pcbPath)
        for (const file of source.project.files.keys())
          this.assertSaved(join(dirname(pcbPath), relative(dirname(staged), file)))
      }
      checkDocuments()
      const changed = '工程有变化，请重新检查后生成'
      if (source && !inspect && source.version !== jlcVersion) throw Error(changed)
      const zipName = name + '-gerber.zip'
      await mkdir(out)
      if (!inspect) {
        const gerberDir = join(out, 'gerber')
        await mkdir(gerberDir, { recursive: true })
        await this.run(cli, [
          'pcb',
          'export',
          'gerbers',
          '--check-zones',
          '-l',
          fab.join(','),
          '-o',
          `${gerberDir}/`,
          staged,
        ])
        await this.run(cli, [
          'pcb',
          'export',
          'drill',
          '--excellon-separate-th',
          '-o',
          `${gerberDir}/`,
          staged,
        ])

        const entries: Record<string, Uint8Array> = {}
        for (const file of (await readdir(gerberDir)).sort()) {
          entries[file] = await readFile(join(gerberDir, file))
        }
        if (Object.keys(entries).length === 0) throw new Error('KiCad 没有输出 Gerber 文件')
        await writeFile(join(out, zipName), zipSync(entries, { level: 6 }))
      }
      const positions = `${name}-坐标.csv`
      await this.run(cli, [
        'pcb',
        'export',
        'pos',
        '--format',
        'csv',
        '--units',
        'mm',
        '--side',
        'both',
        '--exclude-dnp',
        '-o',
        join(out, positions),
        staged,
      ])

      const schematic = join(dirname(staged), `${name}.kicad_sch`)
      let bom: string | null = null
      if (await exists(schematic)) {
        bom = `${name}-BOM.csv`
        if (!source) await this.run(cli, ['sch', 'export', 'bom', '-o', join(out, bom), schematic])
      }

      const drcName = `${name}-DRC.json`
      await this.run(cli, [
        'pcb',
        'drc',
        '--format',
        'json',
        '--units',
        'mm',
        '-o',
        join(out, drcName),
        staged,
      ])
      const drc = summarizeDrc(await readFile(join(out, drcName), 'utf8'))

      let jlc: JlcCheck | undefined
      if (source) {
        if (!bom) throw Error('请找回同名原理图')
        jlc = await convertAssembly(
          source,
          this.run,
          cli,
          join(out, bom),
          join(out, positions),
          drc,
        )
        checkDocuments()
        if (inspect) return jlc
        if (jlc.errors.length) throw Error(jlc.errors.join('\n'))
        if (
          (await this.withStage(pcbPath, async (copy) => (await assemblySource(copy)).version)) !==
          source.version
        )
          throw Error(changed)
      }
      const files = await listFiles(out)
      checkDocuments()
      await moveDirectory(out, target)
      return {
        ...(jlc ? { jlc } : {}),
        folder: target,
        zipPath: join(target, zipName),
        files,
        bomPath: bom ? join(target, bom) : null,
        positionsPath: join(target, positions),
        drc: { ...drc, reportPath: join(target, drcName) },
        kicadVersion,
      }
    })
  }

  /**
   * Loads `text` as the schematic at `sourcePath` (beside its real project files, in a temporary
   * copy) and has KiCad export its netlist: the file is valid exactly when KiCad can read it.
   */
  async checkSchematic(sourcePath: string, text: string): Promise<KicadCheckResult> {
    const resolved = await this.resolve()
    if (!resolved) return { status: 'missing' }
    if (resolved.problem !== null)
      return { status: 'missing', problem: resolved.problem.slice(0, 300) }
    const { path: cli, version } = resolved
    return this.withStage(sourcePath, async (staged, work) => {
      await writeFile(staged, text, 'utf8')
      try {
        await this.run(cli, ['sch', 'export', 'netlist', '-o', join(work, 'check.net'), staged])
        return { status: 'ok', version }
      } catch (error) {
        return { status: 'failed', version, message: kicadMessage(error) }
      }
    })
  }

  /** KiCad's electrical rules check on `text` (unsaved edits included), this sheet only. */
  /** Loads `text` as the board at `sourcePath` (temporary copy) and exports positions: valid when KiCad reads it. */
  async checkBoard(sourcePath: string, text: string): Promise<KicadCheckResult> {
    const resolved = await this.resolve()
    if (!resolved) return { status: 'missing' }
    if (resolved.problem !== null)
      return { status: 'missing', problem: resolved.problem.slice(0, 300) }
    const { path: cli, version } = resolved
    return this.withStage(sourcePath, async (staged, work) => {
      await writeFile(staged, text, 'utf8')
      try {
        await this.run(cli, [
          'pcb',
          'export',
          'pos',
          '--format',
          'csv',
          '-o',
          join(work, 'check.csv'),
          staged,
        ])
        return { status: 'ok', version }
      } catch (error) {
        return { status: 'failed', version, message: kicadMessage(error) }
      }
    })
  }

  /**
   * KiCad's DRC on `text` (unsaved edits included), with the schematic beside the board checked
   * for parity. Positions in mm; descriptions name the user's folder, not the temporary copy.
   */
  async drcBoard(sourcePath: string, text: string): Promise<KicadDrcResult> {
    const resolved = await this.resolve()
    if (!resolved) return { status: 'missing' }
    if (resolved.problem !== null)
      return { status: 'missing', problem: resolved.problem.slice(0, 300) }
    const { path: cli, version } = resolved
    return this.withStage(sourcePath, async (staged, work) => {
      await writeFile(staged, text, 'utf8')
      const report = join(work, 'drc.json')
      const parity = await exists(staged.replace(/\.kicad_pcb$/i, '.kicad_sch'))
      try {
        await this.run(cli, [
          'pcb',
          'drc',
          '--format',
          'json',
          '--units',
          'mm',
          '--severity-error',
          '--severity-warning',
          ...(parity ? ['--schematic-parity'] : []),
          '-o',
          report,
          staged,
        ])
      } catch (error) {
        return { status: 'failed', version, message: kicadMessage(error) }
      }
      const stagedDir = dirname(staged)
      const realDir = dirname(sourcePath)
      const json = JSON.parse(await readFile(report, 'utf8')) as Record<string, unknown>
      const read = (key: string): ErcViolation[] =>
        parseErcReport(
          JSON.stringify({ sheets: [{ path: '/', violations: json[key] ?? [] }] }),
        ).map((violation) => ({
          ...violation,
          description: violation.description.split(stagedDir).join(realDir),
        }))
      return {
        status: 'ok',
        version,
        violations: read('violations'),
        unconnected: read('unconnected_items'),
        parity: parity ? read('schematic_parity') : null,
      }
    })
  }

  /**
   * Has KiCad refill every copper zone of `text` (temporary copy, `--refill-zones
   * --save-board`) and returns the board KiCad wrote; callers take only the zones from it.
   */
  async refillZones(
    sourcePath: string,
    text: string,
  ): Promise<
    { status: 'ok'; text: string } | { status: 'missing' } | { status: 'failed'; message: string }
  > {
    const resolved = await this.resolve()
    if (!resolved || resolved.problem !== null) return { status: 'missing' }
    const { path: cli } = resolved
    return this.withStage(sourcePath, async (staged, work) => {
      await writeFile(staged, text, 'utf8')
      try {
        await this.run(cli, [
          'pcb',
          'drc',
          '--refill-zones',
          '--save-board',
          '--format',
          'json',
          '-o',
          join(work, 'refill.json'),
          staged,
        ])
        return { status: 'ok', text: await readFile(staged, 'utf8') }
      } catch (error) {
        return { status: 'failed', message: kicadMessage(error) }
      }
    })
  }

  /**
   * The board rewritten in the current KiCad format (`pcb upgrade --force` on a temporary
   * copy); the user's file is untouched.
   */
  async upgradeBoard(
    sourcePath: string,
    text: string,
  ): Promise<
    { status: 'ok'; text: string } | { status: 'missing' } | { status: 'failed'; message: string }
  > {
    const resolved = await this.resolve()
    if (!resolved || resolved.problem !== null) return { status: 'missing' }
    const { path: cli } = resolved
    return this.withStage(sourcePath, async (staged) => {
      await writeFile(staged, text, 'utf8')
      try {
        await this.run(cli, ['pcb', 'upgrade', '--force', staged])
        return { status: 'ok', text: await readFile(staged, 'utf8') }
      } catch (error) {
        return { status: 'failed', message: kicadMessage(error) }
      }
    })
  }

  /** KiCad's netlist of the saved schematic at `schematicPath` (whole hierarchy). */
  async exportNetlist(
    schematicPath: string,
  ): Promise<
    { status: 'ok'; text: string } | { status: 'missing' } | { status: 'failed'; message: string }
  > {
    const resolved = await this.resolve()
    if (!resolved || resolved.problem !== null) return { status: 'missing' }
    const { path: cli } = resolved
    return this.withStage(schematicPath, async (staged, work) => {
      try {
        const out = join(work, 'netlist.net')
        await this.run(cli, ['sch', 'export', 'netlist', '-o', out, staged])
        return { status: 'ok', text: await readFile(out, 'utf8') }
      } catch (error) {
        return { status: 'failed', message: kicadMessage(error) }
      }
    })
  }

  async ercSchematic(
    sourcePath: string,
    text: string,
    overlay?: ReadOnlySheetOverlay,
  ): Promise<KicadErcResult> {
    const resolved = await this.resolve()
    if (!resolved) return { status: 'missing' }
    if (resolved.problem !== null)
      return { status: 'missing', problem: resolved.problem.slice(0, 300) }
    const { path: cli, version } = resolved
    return this.withStage(sourcePath, async (staged, work) => {
      await writeFile(staged, text, 'utf8')
      for (const entry of overlay?.files ?? []) {
        if (
          !entry.file.endsWith('.kicad_sch') ||
          entry.file.startsWith('/') ||
          entry.file.split(/[\\/]/).includes('..')
        )
          throw new Error('子图副本路径无效')
        const target = join(dirname(staged), entry.file)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, entry.text, 'utf8')
      }
      const report = join(work, 'erc.json')
      try {
        await this.run(cli, [
          'sch',
          'erc',
          '--format',
          'json',
          '--units',
          'mm',
          '--severity-error',
          '--severity-warning',
          '-o',
          report,
          staged,
        ])
      } catch (error) {
        return { status: 'failed', version, message: kicadMessage(error) }
      }
      // Messages name files in the temporary copy; show the user's project folder instead.
      const stagedDir = dirname(staged)
      const realDir = dirname(sourcePath)
      const violations = parseErcReport(await readFile(report, 'utf8'), overlay?.sheet).map(
        (violation) => ({
          ...violation,
          description: violation.description.split(stagedDir).join(realDir),
        }),
      )
      return { status: 'ok', version, violations }
    })
  }

  private async resolve() {
    return resolveKicadCli((cli) => this.version(cli), {
      installed: await this.findClis(),
      cache: this.copies,
    })
  }

  private async version(cli: string): Promise<string> {
    const output = await this.run(cli, ['version'], COPY_CHECK_TIMEOUT_MS)
    return output.trim().split('\n')[0]?.trim() || '未知版本'
  }

  private async readSvg(file: string): Promise<string> {
    const size = (await stat(file)).size
    if (size > MAX_SVG_BYTES)
      throw new Error(`图纸太大（${Math.round(size / 1048576)} MB），超出预览上限`)
    return (await readFile(file)).toString('base64')
  }

  /** Copies the project's KiCad files into a fresh temporary folder, runs `task`, then removes it. */
  private async withStage<T>(
    sourcePath: string,
    task: (staged: string, work: string) => Promise<T>,
  ): Promise<T> {
    const work = await mkdtemp(join(this.tempRoot, 'cclink-kicad-'))
    try {
      const projectDir = join(work, 'project')
      await stageProject(dirname(sourcePath), projectDir, basename(sourcePath))
      return await task(join(projectDir, basename(sourcePath)), work)
    } finally {
      await rm(work, { recursive: true, force: true })
    }
  }
}

/**
 * Copies KiCad design files (not libraries, caches, VCS or earlier exports) from `sourceDir`,
 * keeping sub-folders for hierarchical sheets. Links are skipped so nothing outside is pulled in.
 */
export async function stageProject(
  sourceDir: string,
  targetDir: string,
  mainFile: string,
): Promise<void> {
  let files = 0
  let bytes = 0
  const walk = async (dir: string, depth: number): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const source = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < STAGE_MAX_DEPTH && !entry.name.includes('-生产文件-'))
          await walk(source, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      const wanted =
        STAGED_EXTENSIONS.has(extname(entry.name).toLowerCase()) || STAGED_NAMES.has(entry.name)
      if (!wanted) continue
      const size = (await stat(source)).size
      files += 1
      bytes += size
      if (files > STAGE_MAX_FILES || bytes > STAGE_MAX_BYTES) {
        throw new Error('工程目录里的 KiCad 文件太多，请把板子放在单独的文件夹里再打开')
      }
      const target = join(targetDir, relative(sourceDir, source))
      await mkdir(dirname(target), { recursive: true })
      await cp(source, target)
    }
  }
  await mkdir(targetDir, { recursive: true })
  await walk(sourceDir, 0)
  if (!(await exists(join(targetDir, mainFile)))) throw new Error(`没有找到 ${mainFile}`)
}

export type KicadCheckResult =
  | { status: 'ok'; version: string }
  | { status: 'missing'; problem?: string }
  | { status: 'failed'; version: string; message: string }

export type KicadDrcResult =
  | {
      status: 'ok'
      version: string
      violations: ErcViolation[]
      unconnected: ErcViolation[]
      /** Null when no schematic sits beside the board. */
      parity: ErcViolation[] | null
    }
  | { status: 'missing'; problem?: string }
  | { status: 'failed'; version: string; message: string }

export type KicadErcResult =
  | { status: 'ok'; version: string; violations: ErcViolation[] }
  | { status: 'missing'; problem?: string }
  | { status: 'failed'; version: string; message: string }

function kicadMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  // Drop fontconfig noise KiCad prints on macOS before the real message.
  return text
    .split('\n')
    .filter((line) => !line.startsWith('Fontconfig'))
    .join('\n')
    .slice(0, 600)
}

/** ERC violations on the root sheet (the file that was checked), positions in mm. */
export function parseErcReport(json: string, sheetPath?: string): ErcViolation[] {
  const report = JSON.parse(json) as {
    sheets?: Array<{
      path?: string
      violations?: Array<{
        type?: string
        severity?: string
        description?: string
        items?: Array<{ description?: string; pos?: { x?: number; y?: number }; uuid?: string }>
      }>
    }>
  }
  const root = sheetPath
    ? report.sheets?.find((sheet) => (sheet.path?.replace(/\/$/, '') || '/') === sheetPath)
    : (report.sheets?.find((sheet) => sheet.path === '/') ?? report.sheets?.[0])
  if (sheetPath && !root) throw new Error('KiCad ERC 报告缺少子图 ' + sheetPath)
  return (root?.violations ?? []).slice(0, 2000).map((violation) => ({
    type: String(violation.type ?? ''),
    severity: violation.severity === 'error' ? 'error' : 'warning',
    description: String(violation.description ?? ''),
    items: (violation.items ?? []).slice(0, 20).map((item) => ({
      description: String(item.description ?? ''),
      x: Number(item.pos?.x ?? 0),
      y: Number(item.pos?.y ?? 0),
      uuid: String(item.uuid ?? ''),
    })),
  }))
}

export function summarizeDrc(json: string): {
  errors: number
  warnings: number
  unconnected: number
} {
  const report = JSON.parse(json) as {
    violations?: Array<{ severity?: string }>
    unconnected_items?: unknown[]
    schematic_parity?: Array<{ severity?: string }>
  }
  const all = [...(report.violations ?? []), ...(report.schematic_parity ?? [])]
  return {
    errors: all.filter((item) => item.severity === 'error').length,
    warnings: all.filter((item) => item.severity === 'warning').length,
    unconnected: report.unconnected_items?.length ?? 0,
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function listFiles(root: string, dir = root): Promise<KicadExportFile[]> {
  const files: KicadExportFile[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...(await listFiles(root, path)))
    else files.push({ name: relative(root, path), bytes: (await stat(path)).size })
  }
  return files.sort((a, b) => a.name.localeCompare(b.name))
}

/** Rename when the temp folder shares a volume with the board, otherwise copy then delete. */
async function moveDirectory(from: string, to: string): Promise<void> {
  try {
    await rename(from, to)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    await cp(from, to, { recursive: true, errorOnExist: true, force: false })
  }
}
