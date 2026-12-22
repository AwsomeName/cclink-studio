import { link, lstat, mkdir, open, realpath, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export function recordingName(time: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    [time.getFullYear(), pad(time.getMonth() + 1), pad(time.getDate())].join('-') +
    '_' +
    [time.getHours(), time.getMinutes(), time.getSeconds()].map(pad).join('-')
  )
}

async function identity(path: string, directory: boolean): Promise<string> {
  const info = await lstat(path, { bigint: true })
  if (!(directory ? info.isDirectory() : info.isFile()) || (await realpath(path)) !== path)
    throw new Error('录屏路径已改变')
  return info.dev + ':' + info.ino
}

/** Pin the actual project and directory, even when the active workspace changes. */
export async function openRecordingFile(root: string, id: string, date: Date) {
  const project = await identity(root, true)
  const dir = join(root, '录屏')
  try {
    await mkdir(dir, { mode: 0o700 })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
  }
  const folder = await identity(dir, true)
  const temp = join(dir, '.studio-recording-' + id + '.part')
  const handle = await open(temp, 'wx+', 0o600)
  const check = async (file: string) => {
    const stat = await handle.stat({ bigint: true })
    if (
      (await identity(root, true)) !== project ||
      (await identity(dir, true)) !== folder ||
      (await identity(file, false)) !== stat.dev + ':' + stat.ino ||
      stat.nlink !== 1n
    )
      throw new Error('项目或录屏目录已改变')
    return stat
  }
  try {
    await check(temp)
  } catch (e) {
    await handle.close()
    throw e
  }
  const base = recordingName(date)
  return {
    handle,
    temp,
    validate: () => check(temp),
    async publish() {
      await handle.sync()
      const stat = await check(temp)
      if (!stat.size) throw new Error('录屏内容为空')
      // Link instead of rename: never overwrite a file created during recording.
      for (let i = 0; i < 1000; i++) {
        const name = base + (i ? '-' + i : '') + '.mp4'
        const path = join(dir, name)
        try {
          await link(temp, path)
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue
          throw e
        }
        await unlink(temp)
        await check(path)
        return {
          name,
          async writeMarkers(
            rows: readonly { at: number; kind: 'click' | 'confirm' | 'switch' | 'start' }[],
          ) {
            await check(path)
            await writeFile(
              path.slice(0, -4) + '.studio-rec.jsonl',
              rows.map(({ at, kind }) => JSON.stringify({ at, kind })).join('\n') + '\n',
              { flag: 'wx', mode: 0o600 },
            )
          },
          async revealPath() {
            if (
              (await identity(root, true)) !== project ||
              (await identity(dir, true)) !== folder ||
              (await identity(path, false)) !== stat.dev + ':' + stat.ino
            )
              throw new Error('录屏文件已移动')
            return path
          },
        }
      }
      throw new Error('同名文件过多')
    },
    async close() {
      try {
        if ((await handle.stat()).size === 0) {
          await check(temp)
          await unlink(temp)
        }
      } finally {
        await handle.close()
      }
    },
  }
}
