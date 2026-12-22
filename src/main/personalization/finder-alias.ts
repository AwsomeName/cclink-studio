import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { assertFolderReadable, assertFolderWritable } from '../runtime/protected-folder'

const run = promisify(execFile)

/** 写在替身文件自身上的归属标记；只有带本机记录 id 的文件才会被 Studio 修改。 */
const OWNER_ATTRIBUTE = 'com.cclink.studio.launcher#S'

/**
 * 在 osascript 进程内直接调用 Foundation/AppKit 生成 Finder 替身。
 * 不给 Finder 发 Apple Event（因此不需要“自动化”授权），也不给安装包增加可执行文件。
 * 不读取 NSError：JXA 取回错误引用会让 osascript 段错误，失败原因改由调用方判断。
 * setIcon 只作用于替身文件本身，不会写进它指向的 .app。
 */
const SCRIPT = `
ObjC.import('AppKit')
const fm = $.NSFileManager.defaultManager
const fileUrl = (path) => $.NSURL.fileURLWithPath(path)
const text = (value) => ObjC.unwrap(value)
function writeAlias(app, path) {
  const data = fileUrl(app).bookmarkDataWithOptionsIncludingResourceValuesForKeysRelativeToURLError(1 << 10, $(), $(), $())
  if (data.isNil()) throw new Error('bookmark failed')
  if (!$.NSURL.writeBookmarkDataToURLOptionsError(data, fileUrl(path), 1 << 10, $())) throw new Error('write failed')
}
function setIcon(path, icon) {
  const image = icon ? $.NSImage.alloc.initWithContentsOfFile(icon) : $()
  if (icon && image.isNil()) throw new Error('icon unreadable')
  const changed = $.NSWorkspace.sharedWorkspace.setIconForFileOptions(image, path, 0)
  // 本来就没有自定义图标时，清除也会返回 false；是否真的清掉由 hasCustomIcon 核对。
  if (icon && !changed) throw new Error('set icon failed')
}
function move(from, to) {
  // moveItem 在目标已存在时失败，不会覆盖用户文件。
  if (fm.moveItemAtPathToPathError(from, to, $())) return true
  if (!fm.attributesOfItemAtPathError(to, $()).isNil()) return false
  throw new Error('move failed')
}
function moveToFree(from, candidates) {
  for (const to of candidates) if (from === to || move(from, to)) return to
  return null
}
function reference(path) {
  const data = fileUrl(path).bookmarkDataWithOptionsIncludingResourceValuesForKeysRelativeToURLError(0, $(), $(), $())
  return data.isNil() ? null : text(data.base64EncodedStringWithOptions(0))
}
const commands = {
  build(input) {
    writeAlias(input.app, input.path)
    setIcon(input.path, input.icon)
  },
  update(input) {
    if (input.retarget) writeAlias(input.app, input.path)
    setIcon(input.path, input.icon)
  },
  place(input) {
    const path = moveToFree(input.path, input.candidates)
    if (!path) {
      if (input.allowCollision) return null
      throw new Error('no free name')
    }
    $.NSWorkspace.sharedWorkspace.noteFileSystemChanged(path)
    return { path, reference: reference(path) }
  },
  locate(input) {
    const data = $.NSData.alloc.initWithBase64EncodedStringOptions(input.reference, 0)
    if (data.isNil()) return { path: null }
    const url = $.NSURL.URLByResolvingBookmarkDataOptionsRelativeToURLBookmarkDataIsStaleError(data, (1 << 8) | (1 << 9), $(), null, $())
    return { path: url.isNil() ? null : text(url.path) }
  },
  target(input) {
    const url = $.NSURL.URLByResolvingAliasFileAtURLOptionsError(fileUrl(input.path), (1 << 8) | (1 << 9), $())
    return { path: url.isNil() ? null : text(url.path) }
  },
}
function run(argv) {
  return JSON.stringify(commands[argv[0]](JSON.parse(argv[1])) || null)
}
`

async function invoke<T>(command: string, input: unknown): Promise<T> {
  const { stdout } = await run(
    '/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', SCRIPT, command, JSON.stringify(input)],
    { timeout: 120_000 },
  ).catch((error: { stderr?: string; code?: unknown }) => {
    // execFile 的默认错误文本会带上整段脚本和路径，只保留系统给出的原因。
    throw new Error(`替身操作 ${command} 失败：${error.stderr?.trim() || String(error.code)}`)
  })
  return JSON.parse(stdout) as T
}

/** 没有授权时要报权限问题，不能当成替身已被删除；文件夹不存在则照常按“找不到”处理。 */
async function assertReadable(directory: string): Promise<void> {
  try {
    await assertFolderReadable(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

async function ownerOf(path: string): Promise<string | null> {
  try {
    const { stdout } = await run('/usr/bin/xattr', ['-p', OWNER_ATTRIBUTE, path])
    return stdout.trim()
  } catch {
    return null
  }
}

/** FinderInfo 第 9–10 字节是 Finder 标志位，0x0400 表示带自定义图标。 */
async function hasCustomIcon(path: string): Promise<boolean> {
  try {
    const { stdout } = await run('/usr/bin/xattr', ['-px', 'com.apple.FinderInfo', path])
    return (parseInt(stdout.replace(/\s/g, '').slice(16, 20), 16) & 0x0400) !== 0
  } catch {
    return false
  }
}

async function claim(path: string, id: string): Promise<void> {
  await run('/usr/bin/xattr', ['-w', OWNER_ATTRIBUTE, id, path])
}

export interface AliasLocation {
  id: string
  path: string
  /** 指向替身文件本身的系统书签，用户改名或挪动后仍能找到 */
  reference: string | null
}

export interface FinderAliasAdapter {
  create(input: {
    app: string
    iconPath: string | null
    /** 按顺序尝试的最终路径，已被占用就用下一个 */
    candidates: string[]
    workDirectory: string
    /** 先记录将要使用的归属标记和确切路径，再把替身移出临时目录。 */
    beforePlace(location: AliasLocation): Promise<void>
  }): Promise<AliasLocation>
  /** 返回仍由 Studio 拥有的替身当前路径；已删除、在废纸篓或被换成别的文件时返回 null。 */
  find(location: AliasLocation): Promise<string | null>
  target(path: string): Promise<string | null>
  update(input: {
    location: AliasLocation
    app: string
    retarget: boolean
    iconPath: string | null
    /** 需要改名时的候选路径；空数组表示保留当前文件名 */
    candidates: string[]
  }): Promise<AliasLocation>
}

export const macFinderAlias: FinderAliasAdapter = {
  async create({ app, iconPath, candidates, workDirectory, beforePlace }) {
    const id = randomUUID()
    // 先确认桌面授权，权限问题才能给出准确提示。
    await assertFolderWritable(dirname(candidates[0]))
    // 先在数据目录里做完整，再一次移到桌面：失败时桌面上不会留下半成品。
    const draft = join(workDirectory, `alias-${id}`)
    try {
      await invoke('build', { app, path: draft, icon: iconPath })
      await claim(draft, id)
      for (const path of candidates) {
        try {
          await lstat(path)
          continue
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
        await beforePlace({ id, path, reference: null })
        // 检查后仍可能重名。只有系统明确返回目标被占用时才尝试下一个名字。
        const placed = await invoke<Omit<AliasLocation, 'id'> | null>('place', {
          path: draft,
          candidates: [path],
          allowCollision: true,
        })
        if (placed) return { id, ...placed }
      }
      throw new Error('no free name')
    } finally {
      await rm(draft, { force: true })
    }
  },

  async find(location) {
    await assertReadable(dirname(location.path))
    if ((await ownerOf(location.path)) === location.id) return location.path
    if (!location.reference) return null
    const { path } = await invoke<{ path: string | null }>('locate', {
      reference: location.reference,
    })
    if (!path || path.includes('/.Trash/') || path.includes('/.Trashes/')) return null
    return (await ownerOf(path)) === location.id ? path : null
  },

  async target(path) {
    return (await invoke<{ path: string | null }>('target', { path })).path
  },

  async update({ location, app, retarget, iconPath, candidates }) {
    await assertFolderWritable(dirname(location.path))
    try {
      await invoke('update', { app, path: location.path, icon: iconPath, retarget })
    } catch (error) {
      // 中途失败也要补回归属标记，否则下次会找不到它而重复创建。
      await claim(location.path, location.id).catch(() => undefined)
      throw error
    }
    // 重写书签可能替换文件并丢掉扩展属性，重新标记归属。
    await claim(location.path, location.id)
    if (!iconPath && (await hasCustomIcon(location.path))) throw new Error('替身图标没有恢复默认')
    const placed = await invoke<{ path: string; reference: string | null }>('place', {
      path: location.path,
      candidates: candidates.length ? candidates : [location.path],
    })
    return { id: location.id, ...placed }
  },
}
