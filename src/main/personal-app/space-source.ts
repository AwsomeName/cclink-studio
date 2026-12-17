import type {
  ElementStyle,
  ElementEdit,
  SpaceChild,
  SpaceComponents,
} from '../../shared/ipc/personal-app'
import { validLayoutValue } from './space-presentation'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SpaceLayout } from '../../shared/personal-space'
import pin from '../../../resources/cclink-space.json'
import { digest, ProjectProblem } from './personal-project'

// This manifest comes from the reviewed cclink-space commit, never from a workspace.
// No project code is imported into the workbench, regardless of the result.
const bundled = Object.entries(pin.files)
  .filter(([file]) => /\.(?:tsx?|css)$/.test(file))
  .map(([file, hash]) => [file.replace(/^app\//, ''), hash] as const)
export function matchesSpaceBuild(files: Record<string, string>): boolean {
  return (
    Object.keys(files).length === bundled.length &&
    bundled.every(([name, hash]) => Object.hasOwn(files, name) && digest(files[name]) === hash)
  )
}

const dependencies = new Map<string, string[]>(
  Object.entries(pin.pageSources).map(([name, ids]) => ['space-views/' + name, ids]),
)
const stock = new Map<string, string>(bundled)

export function editedComponents(files: Record<string, string>) {
  return [...dependencies.keys()].filter(
    (name) =>
      name.endsWith('.tsx') &&
      Object.hasOwn(files, name) &&
      digest(files[name]) !== stock.get(name),
  )
}

// Only consult fixed paths from the reviewed manifest, never an import or
// filename supplied by the project. Reuse the original cascade in previews.
export async function changedStylesheets(files: Record<string, string>, template: string) {
  const originals = new Map<string, { source: string; pages: string[] }>()
  for (const [name, pages] of dependencies) {
    if (
      !name.endsWith('.css') ||
      !Object.hasOwn(files, name) ||
      digest(files[name]) === stock.get(name)
    )
      continue
    const source = await readFile(join(template, name), 'utf8')
    if (digest(source) !== stock.get(name)) throw new ProjectProblem('内置样式与版本清单不一致')
    originals.set(name, { source, pages })
  }
  return originals
}

// A declaration only selects where to run the sandbox. It cannot grant access
// to a file, register a route, or change the code used by a bundled page.
export function isolatedPages(
  files: Record<string, string>,
  pages: string[],
  overrides?: string[] | null,
  presentation?: ReadonlySet<string>,
) {
  const changed = new Set(pages.filter((id) => id === '应用' || id.startsWith('custom:')))
  for (const path of new Set([...stock.keys(), ...Object.keys(files)])) {
    if (presentation?.has(path)) continue
    const source = files[path]
    if (source !== undefined && digest(source) === stock.get(path)) continue
    let targets = dependencies.get(path)
    if (path === 'App.tsx') targets = overrides ?? ['*']
    // Additional modules run through their importing entry. New stylesheets
    // are linked globally by the guest. A .ts can also shadow a .tsx import.
    if (!targets && path.endsWith('.ts')) targets = dependencies.get(path + 'x')
    if (!targets && !path.endsWith('.css')) continue
    const directive = source?.match(/^\s*\/\*\s*@space-pages\s+([^*]+)\*\//)
    if (directive && (path !== 'App.tsx' || targets?.includes('*'))) {
      const ids = directive[1].trim().split(/\s+/)
      if (ids.some((id) => !pages.includes(id)))
        throw new ProjectProblem(path + ' 的 @space-pages 包含未启用的页面')
      const allowed = targets
      if (allowed && !allowed.includes('*') && ids.some((id) => !allowed.includes(id)))
        throw new ProjectProblem(path + ' 的 @space-pages 超出了该文件的适用页面')
      targets = ids
    }
    for (const id of targets ?? ['*']) changed.add(id)
  }
  return pages.filter((id) => changed.has('*') || changed.has(id))
}

// Layout is data. Never infer routes or trust from a filename, a digest match,
// or the set of views in the Studio build. Only the file tree belongs to Studio.
export function projectRoutes(files: Record<string, string>, layout?: SpaceLayout) {
  if (!layout) return { pages: [], records: false, needsViews: false }
  const pages = layout.pages.map(({ id }) => id).filter((id) => id !== '文件')
  const records = pages.some((id) => id !== '应用' && !id.startsWith('custom:'))
  const needsViews = records && !files['space-views/PersonalDiaryHome.tsx']
  if (needsViews && Object.keys(files).some((key) => key.startsWith('space-views/')))
    throw new ProjectProblem('缺少 space-views/PersonalDiaryHome.tsx')
  return { pages: needsViews ? [] : pages, records: records && !needsViews, needsViews }
}

export type ComponentChanges = Record<string, { edits: ElementEdit[]; interactive: boolean }>

function safeStyle(style?: ElementStyle) {
  return Object.entries(style ?? {}).every(([name, value]) => {
    const property = name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())
    const unit =
      typeof value === 'number' &&
      value !== 0 &&
      !['flexGrow', 'flexShrink', 'lineHeight', 'order'].includes(name)
        ? 'px'
        : ''
    return validLayoutValue(property, String(value) + unit)
  })
}
function safeChild(child: SpaceChild, depth = 0): boolean {
  if (depth > 8) return false
  if (typeof child !== 'object' || 'slot' in child || 'field' in child) return true
  return (
    /^(?:div|span|section|aside|p|b|strong|small|em|h[1-6])$/.test(child.tag) &&
    safeStyle(child.style) &&
    child.children.every((c) => safeChild(c, depth + 1))
  )
}

function hasSlot(child: SpaceChild): boolean {
  return (
    typeof child === 'object' &&
    ('slot' in child || ('children' in child && child.children.some(hasSlot)))
  )
}

export function componentPages(
  files: Record<string, string>,
  pages: string[],
  changes: ComponentChanges,
  local: Set<string>,
) {
  const result: Record<string, SpaceComponents> = {}
  for (const [file, { edits, interactive }] of Object.entries(changes)) {
    const allowed = dependencies.get(file)
    if (!allowed || !file.endsWith('.tsx')) continue
    const directive = files[file].match(/^\s*\/\*\s*@space-pages\s+([^*]+)\*\//)
    const targets = directive
      ? directive[1].trim().split(/\s+/)
      : pages.filter((id) => allowed.includes('*') || allowed.includes(id))
    if (
      targets.some((id) => !pages.includes(id) || (!allowed.includes('*') && !allowed.includes(id)))
    )
      throw new ProjectProblem(file + ' 的 @space-pages 超出了该文件的适用页面')
    if (edits.some((e) => !safeStyle(e.style) || e.children?.some((c) => !safeChild(c)))) continue
    local.add(file)
    for (const id of targets) {
      if (id === '应用' || id.startsWith('custom:')) continue
      // The day file also exports a picker shared with Today. A change in
      // DiaryDayView itself must never start the interactive block on Today.
      const applicable = edits.filter((e) => !(id === '今天' && e.component === 'DiaryDayView'))
      if (!applicable.length) continue
      const page = (result[id] ??= { elements: {} })
      for (const edit of applicable)
        page.elements[file.slice('space-views/'.length) + ':' + edit.at] = edit
      if (interactive && applicable.some((edit) => edit.children?.some(hasSlot))) {
        if (page.part)
          throw new ProjectProblem(id + ' 有多个独立交互区，请把新增控件组合到同一组件')
        page.part = file
      }
    }
  }
  return result
}
