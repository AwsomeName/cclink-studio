/**
 * KiCad symbol libraries for placing parts (ADR 0054, MVP-2): the project's own libraries
 * (sym-lib-table with ${KIPRJMOD}) and the libraries shipped with the installed KiCad.
 * Studio only reads these files; nothing is bundled (KiCad's libraries are CC-BY-SA 4.0).
 *
 * KiCad's library folder is 200+ MB, so search uses a light text scan of each file's top-level
 * symbols (name, description, keywords) kept in memory; a full parse happens only for the
 * library a symbol is taken from.
 */
import { stat, readdir, readFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { installedKicadClis } from '../cad/kicad-locator'
import { list, lists, parseSexpr, str, type SList } from '../../shared/eda/sexpr'

import type { SymbolLibraryEntry } from '../../shared/ipc/eda'

export type { SymbolLibraryEntry }

export interface LibrarySymbolDefinition {
  entry: SymbolLibraryEntry
  /**
   * The symbol flattened for a schematic's `lib_symbols`: named `Library:Name`, derived symbols
   * (`extends`) resolved, indented as a top-level node (children one tab in).
   */
  text: string
}

interface LibraryFile {
  nickname: string
  path: string
  source: 'project' | 'kicad'
}

const MAX_LIBRARY_BYTES = 32 * 1024 * 1024
const SYMBOL_HEAD = /^\t\(symbol "((?:[^"\\]|\\.)*)"/gm

export class KicadSymbolLibraries {
  private readonly scanned = new Map<
    string,
    {
      mtimeMs: number
      nickname: string
      source: LibraryFile['source']
      entries: SymbolLibraryEntry[]
    }
  >()
  private readonly parsed = new Map<string, { mtimeMs: number; root: SList; text: string }>()

  constructor(
    private readonly findKicadSymbolDirs: () => Promise<string[]> = defaultKicadSymbolDirs,
  ) {}

  async search(
    projectDir: string | null,
    query: string,
    limit = 80,
  ): Promise<SymbolLibraryEntry[]> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const results: Array<{ entry: SymbolLibraryEntry; score: number }> = []
    let failedLibrary: string | undefined
    for (const library of await this.libraries(projectDir)) {
      let entries: SymbolLibraryEntry[]
      try {
        entries = await this.scan(library)
      } catch (error) {
        // A stale sym-lib-table entry must not hide matches in other libraries.
        if (
          !['ENOENT', 'ENOTDIR', 'EISDIR', 'EACCES', 'EPERM'].includes(
            (error as NodeJS.ErrnoException).code ?? '',
          )
        )
          throw error
        failedLibrary ??= library.nickname
        continue
      }
      for (const entry of entries) {
        const score = scoreEntry(entry, words)
        if (score > 0) results.push({ entry, score })
      }
    }
    if (!results.length && failedLibrary)
      throw new Error(`无法读取符号库 ${failedLibrary}，请检查库路径与权限`)
    results.sort((a, b) => b.score - a.score || a.entry.libId.localeCompare(b.entry.libId))
    return results.slice(0, limit).map((result) => result.entry)
  }

  async getSymbol(projectDir: string | null, libId: string): Promise<LibrarySymbolDefinition> {
    const separator = libId.indexOf(':')
    if (separator <= 0) throw new Error(`符号名应为“库:符号”：${libId}`)
    const nickname = libId.slice(0, separator)
    const name = libId.slice(separator + 1)
    const library = (await this.libraries(projectDir)).find(
      (candidate) => candidate.nickname === nickname,
    )
    if (!library) throw new Error(`找不到符号库 ${nickname}`)
    const { root, text } = await this.parse(library.path)
    const symbols = lists(root, 'symbol')
    const node = symbols.find((candidate) => str(candidate, 1) === name)
    if (!node) throw new Error(`符号库 ${nickname} 里没有 ${name}`)
    const entry = (await this.scan(library)).find((candidate) => candidate.name === name) ?? {
      ...describe(node, library, name),
    }
    return { entry, text: flatten(text, node, symbols, libId) }
  }

  private async libraries(projectDir: string | null): Promise<LibraryFile[]> {
    const project = projectDir ? await projectLibraries(projectDir) : []
    const taken = new Set(project.map((library) => library.nickname))
    const kicad: LibraryFile[] = []
    for (const dir of await this.findKicadSymbolDirs()) {
      let names: string[]
      try {
        names = await readdir(dir)
      } catch {
        continue
      }
      for (const file of names.sort()) {
        if (extname(file) !== '.kicad_sym') continue
        const nickname = basename(file, '.kicad_sym')
        if (taken.has(nickname)) continue
        taken.add(nickname)
        kicad.push({ nickname, path: join(dir, file), source: 'kicad' })
      }
      break
    }
    return [...project, ...kicad]
  }

  private async scan(library: LibraryFile): Promise<SymbolLibraryEntry[]> {
    const info = await stat(library.path)
    const cached = this.scanned.get(library.path)
    // Library names come from sym-lib-table and can change independently of the file.
    if (
      cached &&
      cached.mtimeMs === info.mtimeMs &&
      cached.nickname === library.nickname &&
      cached.source === library.source
    )
      return cached.entries
    if (info.size > MAX_LIBRARY_BYTES) return []
    const text = await readFile(library.path, 'utf8')
    let entries: SymbolLibraryEntry[]
    if (library.source === 'project' || !text.includes('\n\t(symbol "')) {
      // Small or differently formatted: parse properly.
      try {
        entries = lists(parseSexpr(text), 'symbol').map((node) =>
          describe(node, library, str(node, 1)),
        )
      } catch {
        entries = []
      }
    } else {
      entries = scanText(text, library)
    }
    this.scanned.set(library.path, {
      mtimeMs: info.mtimeMs,
      nickname: library.nickname,
      source: library.source,
      entries,
    })
    // Yield so a first search over 200+ files never blocks the main process for long.
    await new Promise((done) => setImmediate(done))
    return entries
  }

  private async parse(path: string): Promise<{ root: SList; text: string }> {
    const info = await stat(path)
    const cached = this.parsed.get(path)
    if (cached && cached.mtimeMs === info.mtimeMs) return cached
    if (info.size > MAX_LIBRARY_BYTES) throw new Error('符号库文件过大')
    const text = await readFile(path, 'utf8')
    const parsed = { mtimeMs: info.mtimeMs, root: parseSexpr(text), text }
    if (this.parsed.size >= 6) this.parsed.delete(this.parsed.keys().next().value as string)
    this.parsed.set(path, parsed)
    return parsed
  }
}

/** KiCad's bundled symbol folders, next to each installed `kicad-cli`. */
export async function defaultKicadSymbolDirs(): Promise<string[]> {
  const dirs: string[] = []
  for (const cli of await installedKicadClis()) {
    const app = cli.indexOf('.app/')
    const candidates =
      app > 0
        ? [join(cli.slice(0, app + 4), 'Contents/SharedSupport/symbols')]
        : [join(dirname(dirname(cli)), 'share/kicad/symbols')]
    for (const candidate of candidates) {
      try {
        if ((await stat(candidate)).isDirectory()) dirs.push(candidate)
      } catch {
        // Not this layout.
      }
    }
  }
  return dirs
}

/** Project libraries from `sym-lib-table`; only files inside the project folder are used. */
async function projectLibraries(projectDir: string): Promise<LibraryFile[]> {
  let text: string
  try {
    text = await readFile(join(projectDir, 'sym-lib-table'), 'utf8')
  } catch {
    return []
  }
  let root: SList
  try {
    root = parseSexpr(text)
  } catch {
    return []
  }
  const libraries: LibraryFile[] = []
  for (const lib of lists(root, 'lib')) {
    const nickname = str(list(lib, 'name'), 1)
    const type = str(list(lib, 'type'), 1, 'KiCad')
    const uri = str(list(lib, 'uri'), 1)
    if (!nickname || type !== 'KiCad' || !uri.includes('${KIPRJMOD}')) continue
    const path = resolve(projectDir, uri.replace('${KIPRJMOD}', '.'))
    const inside = relative(projectDir, path)
    if (inside.startsWith('..') || isAbsolute(inside)) continue
    libraries.push({ nickname, path, source: 'project' })
  }
  return libraries
}

function scanText(text: string, library: LibraryFile): SymbolLibraryEntry[] {
  const heads = [...text.matchAll(SYMBOL_HEAD)]
  return heads.map((match, index) => {
    const block = text.slice(match.index, heads[index + 1]?.index ?? text.length)
    const property = (name: string): string =>
      unquote(new RegExp(`\\(property "${name}" "((?:[^"\\\\]|\\\\.)*)"`).exec(block)?.[1] ?? '')
    const name = unquote(match[1])
    return {
      libId: `${library.nickname}:${name}`,
      library: library.nickname,
      name,
      description: property('Description'),
      keywords: property('ki_keywords'),
      reference: property('Reference'),
      power: /\n\t\t\(power[\s)]/.test(block.slice(0, 400)),
      source: library.source,
    }
  })
}

function describe(node: SList, library: LibraryFile, name: string): SymbolLibraryEntry {
  const property = (key: string): string =>
    str(
      lists(node, 'property').find((candidate) => str(candidate, 1) === key),
      2,
    )
  return {
    libId: `${library.nickname}:${name}`,
    library: library.nickname,
    name,
    description: property('Description'),
    keywords: property('ki_keywords'),
    reference: property('Reference'),
    power: list(node, 'power') !== undefined,
    source: library.source,
  }
}

function unquote(value: string): string {
  return value.replace(/\\(.)/g, '$1')
}

function scoreEntry(entry: SymbolLibraryEntry, words: string[]): number {
  if (words.length === 0) return 0
  const name = entry.name.toLowerCase()
  const libId = entry.libId.toLowerCase()
  const haystack = `${libId} ${entry.description.toLowerCase()} ${entry.keywords.toLowerCase()}`
  let score = 0
  for (const word of words) {
    if (!haystack.includes(word)) return 0
    if (name === word || libId === word) score += 100
    else if (name.startsWith(word)) score += 40
    else if (name.includes(word)) score += 20
    else score += 5
  }
  if (entry.source === 'project') score += 10
  // Shorter names first among equals (R before R_Small_US).
  return score - entry.name.length * 0.1
}

/**
 * Text of a library symbol ready for `lib_symbols`, one indentation level shallower than in the
 * library file. Derived symbols take their parent's flags and drawings (renamed to the child).
 */
export function flatten(text: string, node: SList, siblings: SList[], libId: string): string {
  const name = str(node, 1)
  const slice = (item: SList): string => dedent(text.slice(item.start, item.end))
  const parentName = str(list(node, 'extends'), 1)
  const head = `(symbol ${JSON.stringify(libId)}`
  if (!parentName) {
    return `${head}${dedent(text.slice(node.items[1].end, node.end))}`
  }
  const parent = siblings.find((candidate) => str(candidate, 1) === parentName)
  if (!parent) throw new Error(`符号 ${name} 继承的 ${parentName} 不存在`)
  const own = lists(node).filter((item) => item.head !== 'extends')
  const ownHeads = new Set(own.map((item) => item.head))
  const inherited = lists(parent).filter(
    (item) =>
      item.head !== 'property' &&
      item.head !== 'symbol' &&
      item.head !== 'extends' &&
      !ownHeads.has(item.head),
  )
  const drawings = lists(parent, 'symbol').map((unit) =>
    slice(unit).replace(
      /^\(symbol "[^"]*?(_\d+_\d+)"/,
      (_match, suffix: string) => `(symbol ${JSON.stringify(name + suffix)}`,
    ),
  )
  const parts = [...inherited.map(slice), ...own.map(slice), ...drawings]
  return `${head}\n${parts.map((part) => `\t${part}`).join('\n')}\n)`
}

/** Removes one leading tab from every line after the first. */
function dedent(value: string): string {
  return value.replace(/\n\t/g, '\n')
}
