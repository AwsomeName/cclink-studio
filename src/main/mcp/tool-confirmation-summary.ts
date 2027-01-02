import { editorMkdirSchema, editorMoveSchema } from '../../shared/ipc/editor-schema'
import { readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, relative, sep } from 'node:path'
import { z } from 'zod'
import {
  CAD_SCRIPT_FOLDER,
  cadScriptRevision,
  cadScriptVersionLabel,
} from '../../shared/cad/cad-script'
import type { ToolConfirmationSummaryRow } from '../../shared/agent-protocol'

const PATH_KEYS = new Set([
  'path',
  'filePath',
  'sourcePath',
  'targetPath',
  'destinationPath',
  'apkPath',
  'localPath',
  'remotePath',
])
const SAFE_IDENTIFIER_KEYS = new Set(['packageName', 'name', 'domain', 'cookieName'])
const SAFE_NUMBER_KEYS = new Set(['x', 'y', 'button', 'clickCount', 'timeout'])
const MAX_ROWS = 6

export function summarizeToolConfirmation(
  toolName: string,
  params: Record<string, unknown>,
  workspaceRoot?: string,
  facts?: { directories: number; missing: string[] },
  /** ADR 0060: paths anywhere on this Mac are in scope, so the reader must see which one. */
  machineAccess = false,
): ToolConfirmationSummaryRow[] {
  if (toolName === 'terminal_read_output')
    return [{ label: '终端', value: String(params.label ?? params.ref ?? '').slice(0, 128) }]
  const summarizePath = (value: string, root?: string): string =>
    machineAccess && isAbsolute(value) && projectPath(value, root).startsWith('…')
      ? value
      : projectPath(value, root)
  if (toolName === 'editor_move' || toolName === 'editor_mkdir') {
    const pathLabel = (path: string) =>
      summarizePath(workspaceRoot ? resolve(workspaceRoot, path) : path, workspaceRoot).slice(
        0,
        480,
      )
    const rows: ToolConfirmationSummaryRow[] = []
    const previews: string[] = []
    if (toolName === 'editor_move') {
      const input = editorMoveSchema.safeParse(params)
      if (!input.success) return [{ label: '清单', value: '移动参数无效' }]
      const { moves, summary } = input.data
      const parents = new Set(moves.map((move) => dirname(move.targetPath)))
      const kinds = facts
        ? `（含 ${facts.directories} 个目录、${moves.length - facts.directories} 个文件或链接）`
        : ''
      rows.push({
        label: '范围',
        value: `移动 ${moves.length} 项${kinds}，涉及 ${parents.size} 个目标目录，不删除、不覆盖`,
      })
      if (summary)
        rows.push({
          label: '说明',
          value: summary.replaceAll(workspaceRoot ? workspaceRoot + sep : '\0', './').slice(0, 120),
        })
      if (facts?.missing.length)
        rows.push({
          label: '自动建目录',
          value: `${pathLabel(facts.missing[0])} 等 ${facts.missing.length} 个目录`,
        })
      previews.push(
        ...moves.map((move) => pathLabel(move.sourcePath) + ' → ' + pathLabel(move.targetPath)),
      )
    } else {
      const input = editorMkdirSchema.safeParse(params)
      if (!input.success) return [{ label: '清单', value: '目录参数无效' }]
      previews.push(...new Set(input.data.paths.map(pathLabel)))
      rows.push({ label: '范围', value: `创建 ${previews.length} 个目录，已有目录跳过` })
    }
    previews
      .slice(0, 8)
      .forEach((value, index) =>
        rows.push({ label: String(index + 1) + '.', value, monospace: true }),
      )
    if (previews.length > 8)
      rows.push({ label: '其余', value: `另有 ${previews.length - 8} 项，同批执行，失败回滚` })
    return rows
  }
  if (toolName === 'cad_open_in_bambu_studio') {
    return [
      { label: '零件目录', value: String(params.partDir) },
      { label: '锁定版本', value: String(params.versionFile) },
      { label: '打开方式', value: 'Bambu Studio' },
    ]
  }
  if (toolName === 'cad_run_script') {
    const rows: ToolConfirmationSummaryRow[] = []
    if (typeof params.brief === 'string')
      rows.push({ label: '本次要求', value: params.brief.slice(0, 380) })
    if (typeof params.partName === 'string')
      rows.push({ label: '零件', value: params.partName.slice(0, 60) })
    rows.push({
      label: '基于',
      value:
        typeof params.sourceId === 'string'
          ? describeCadScriptSource(params.sourceId, workspaceRoot)
          : '新零件',
    })
    if (typeof params.baseStepPath === 'string')
      rows.push({
        label: '基体 STEP',
        value: summarizePath(params.baseStepPath, workspaceRoot),
        monospace: true,
      })
    if (typeof params.code === 'string')
      rows.push({
        label: '建模脚本',
        value: `${params.code.split('\n').length} 行 JavaScript，在隔离进程中运行`,
      })
    return rows
  }
  if (['cad_create_shape', 'cad_revise_shape', 'cad_shell_shape'].includes(toolName)) {
    const rows: ToolConfirmationSummaryRow[] = []
    const add = (label: string, value: unknown) =>
      rows.push({ label, value: String(value).slice(0, 380) })
    if (params.brief) add('本次要求', params.brief)
    if (params.sourceId) add('源版本', params.sourceId)
    if (toolName === 'cad_create_shape') {
      add('逆时针顶点 · mm', JSON.stringify(params.points))
      add('拉伸高度 · mm', params.heightMm)
    }
    if (toolName === 'cad_revise_shape') {
      add('锁定侧面 · 边号', params.lockedEdge)
      add('移动顶点', params.targetVertex)
      add('移至 XY · mm', JSON.stringify(params.newPointMm))
    }
    if (toolName === 'cad_shell_shape') {
      add('开口', '顶面（+Z）')
      add('壁厚 · mm', params.wallMm)
      add('底厚 · mm', params.floorMm)
    }
    return rows
  }
  if (toolName === 'cad_modify_step') {
    return summarizeCadModification(params, workspaceRoot)
  }
  const rows: ToolConfirmationSummaryRow[] = []
  for (const [key, value] of Object.entries(params)) {
    if (rows.length >= MAX_ROWS) break
    if (PATH_KEYS.has(key) && typeof value === 'string') {
      rows.push({
        label: labelForKey(key),
        value: summarizePath(value, workspaceRoot),
        monospace: true,
      })
      continue
    }
    if (
      SAFE_IDENTIFIER_KEYS.has(key) &&
      typeof value === 'string' &&
      /^[A-Za-z0-9._+:-]{1,160}$/.test(value)
    ) {
      rows.push({ label: labelForKey(key), value })
      continue
    }
    if (key === 'url' && typeof value === 'string') {
      rows.push({ label: '网址', value: summarizeUrl(value), monospace: true })
      continue
    }
    if (SAFE_NUMBER_KEYS.has(key) && (typeof value === 'number' || typeof value === 'boolean')) {
      rows.push({ label: labelForKey(key), value: String(value) })
    }
  }
  if (/bash|shell|evaluate/i.test(toolName)) {
    rows.unshift({ label: '内容', value: '脚本或命令内容已隐藏' })
  } else if (/click|press|type|fill/i.test(toolName) && rows.length === 0) {
    rows.push({ label: '目标', value: '页面交互参数已隐藏' })
  }
  if (rows.length === 0) {
    rows.push({
      label: '参数',
      value:
        Object.keys(params).length === 0
          ? '无'
          : `${Object.keys(params).length} 个字段（内容已隐藏）`,
    })
  }
  return rows.slice(0, MAX_ROWS)
}

function summarizeCadModification(
  params: Record<string, unknown>,
  workspaceRoot?: string,
): ToolConfirmationSummaryRow[] {
  const safeEnum = (key: string, allowed: readonly string[]): string => {
    const value = params[key]
    return typeof value === 'string' && allowed.includes(value) ? value : '参数无效'
  }
  const safeNumber = (key: string, suffix = ''): string => {
    const value = params[key]
    return typeof value === 'number' && Number.isFinite(value) ? `${value}${suffix}` : '参数无效'
  }
  const safePath = (key: string): string =>
    typeof params[key] === 'string' ? projectPath(params[key], workspaceRoot) : '参数无效'
  const sourceHash = params.sourceHash
  const hashSummary =
    typeof sourceHash === 'string' && /^[a-f0-9]{64}$/u.test(sourceHash)
      ? `${sourceHash.slice(0, 12)}…`
      : '参数无效'
  const expected = ['expectedSizeX', 'expectedSizeY', 'expectedSizeZ'].map((key) => safeNumber(key))
  return [
    { label: '源文件', value: safePath('inputPath'), monospace: true },
    { label: '源 SHA-256', value: hashSummary, monospace: true },
    {
      label: '修改方式',
      value:
        safeEnum('operation', ['section-insert']) === 'section-insert'
          ? '截面插入（section-insert）'
          : '参数无效',
    },
    { label: '方向轴', value: safeEnum('axis', ['x', 'y', 'z']).toUpperCase() },
    { label: '移动方向', value: safeEnum('direction', ['positive', 'negative']) },
    { label: '增加距离', value: safeNumber('distanceMm', ' mm') },
    { label: '截面位置', value: safeNumber('splitPlane', ' mm') },
    { label: '固定端', value: safeEnum('fixedSide', ['min', 'max']) },
    { label: '输出文件', value: safePath('outputPath'), monospace: true },
    { label: '预期尺寸', value: `${expected.join(' × ')} mm` },
    {
      label: '核验边界',
      value: '基础核验不等于可制造；源基线 BOP 警告需专业 CAD 复核',
    },
  ]
}

function projectPath(value: string, workspaceRoot?: string): string {
  if (workspaceRoot && isAbsolute(value)) {
    const relativePath = relative(workspaceRoot, value)
    if (
      relativePath === '' ||
      (relativePath !== '..' && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath))
    ) {
      return relativePath === '' ? '.' : `.${sep}${relativePath}`
    }
  }
  return `…${sep}${basename(value) || '路径已隐藏'}`
}

function summarizeUrl(value: string): string {
  try {
    const url = new URL(value)
    return `${url.protocol}//${url.host}${url.pathname}`.slice(0, 512)
  } catch {
    return '网址已隐藏'
  }
}

function labelForKey(key: string): string {
  const labels: Record<string, string> = {
    path: '路径',
    filePath: '文件',
    sourcePath: '来源',
    targetPath: '目标',
    destinationPath: '目标',
    apkPath: 'APK',
    localPath: '本机路径',
    remotePath: '设备路径',
    packageName: '应用包名',
    name: '名称',
    domain: '域名',
    cookieName: 'Cookie 名称',
    x: 'X',
    y: 'Y',
  }
  return labels[key] ?? key
}

/** Names the parent version the way the user sees it, e.g. 「底座·第1版」. */
function describeCadScriptSource(sourceId: string, workspaceRoot?: string): string {
  const fallback = `已有版本 ${sourceId.slice(0, 8)}`
  if (!workspaceRoot || !z.uuid().safeParse(sourceId).success) return fallback
  try {
    const raw = readFileSync(
      join(workspaceRoot, CAD_SCRIPT_FOLDER, sourceId, 'revision.json'),
      'utf8',
    )
    const parsed = cadScriptRevision.safeParse(JSON.parse(raw))
    return parsed.success && parsed.data.id === sourceId
      ? cadScriptVersionLabel(parsed.data)
      : fallback
  } catch {
    return fallback
  }
}
