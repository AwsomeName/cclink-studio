/**
 * KiCad footprint libraries (ADR 0054, MVP-3): the project's own (fp-lib-table with
 * ${KIPRJMOD}, folders inside the project only) and the libraries shipped with the installed
 * KiCad. Read-only; nothing is bundled.
 */
import { readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { installedKicadClis } from '../cad/kicad-locator'
import { list, lists, parseSexpr, str } from '../../shared/eda/sexpr'

const MAX_FOOTPRINT_BYTES = 4 * 1024 * 1024
const SAFE_NAME = /^[^/\\:]+$/

export async function defaultKicadFootprintDirs(): Promise<string[]> {
  const dirs: string[] = []
  for (const cli of await installedKicadClis()) {
    const app = cli.indexOf('.app/')
    const candidate =
      app > 0
        ? join(cli.slice(0, app + 4), 'Contents/SharedSupport/footprints')
        : join(dirname(dirname(cli)), 'share/kicad/footprints')
    try {
      if ((await stat(candidate)).isDirectory()) dirs.push(candidate)
    } catch {
      // Not this layout.
    }
  }
  return dirs
}

export class KicadFootprintLibraries {
  constructor(
    private readonly findKicadFootprintDirs: () => Promise<string[]> = defaultKicadFootprintDirs,
  ) {}

  /** Text of `Library:Name` as stored in its `.kicad_mod` file. */
  async getFootprint(projectDir: string, libId: string): Promise<string> {
    const separator = libId.indexOf(':')
    const nickname = libId.slice(0, separator)
    const name = libId.slice(separator + 1)
    if (separator <= 0 || !SAFE_NAME.test(nickname) || !SAFE_NAME.test(name)) {
      throw new Error(`封装名应为“库:封装”：${libId}`)
    }
    const folders = [
      ...(await projectFootprintFolders(projectDir)).filter((entry) => entry.nickname === nickname),
      ...(await this.findKicadFootprintDirs()).map((dir) => ({
        nickname,
        path: join(dir, `${nickname}.pretty`),
      })),
    ]
    for (const folder of folders) {
      const file = join(folder.path, `${name}.kicad_mod`)
      try {
        const info = await stat(file)
        if (!info.isFile() || info.size > MAX_FOOTPRINT_BYTES) continue
        return await readFile(file, 'utf8')
      } catch {
        // Try the next library folder.
      }
    }
    throw new Error(`找不到封装 ${libId}（本工程封装库和本机 KiCad 封装库里都没有）`)
  }
}

async function projectFootprintFolders(
  projectDir: string,
): Promise<Array<{ nickname: string; path: string }>> {
  let text: string
  try {
    text = await readFile(join(projectDir, 'fp-lib-table'), 'utf8')
  } catch {
    return []
  }
  try {
    return lists(parseSexpr(text), 'lib').flatMap((lib) => {
      const nickname = str(list(lib, 'name'), 1)
      const uri = str(list(lib, 'uri'), 1)
      if (!nickname || !uri.includes('${KIPRJMOD}')) return []
      const path = resolve(projectDir, uri.replace('${KIPRJMOD}', '.'))
      const inside = relative(projectDir, path)
      return inside.startsWith('..') || isAbsolute(inside) ? [] : [{ nickname, path }]
    })
  } catch {
    return []
  }
}
