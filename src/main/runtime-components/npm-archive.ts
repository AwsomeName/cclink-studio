import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { extract } from 'tar-stream'

const MAX_FILES = 20_000
const MAX_EXPANDED_BYTES = 300 * 1024 * 1024

export async function extractNpmArchive(
  archivePath: string,
  target: string,
  budget: { files: number; bytes: number } = { files: 0, bytes: 0 },
  include?: (path: string) => boolean,
): Promise<void> {
  const archive = extract()
  archive.on('entry', (header, stream, next) => {
    void (async () => {
      if (header.type !== 'directory') {
        // npm strips the first path segment whatever its name is.
        const path = header.name.split('/').slice(1).join('/')
        if (include && !include(path)) {
          stream.resume()
          next()
          return
        }
        const destination = join(target, path)
        const inside = relative(target, destination)
        budget.files += 1
        budget.bytes += header.size ?? 0
        if (
          header.type !== 'file' ||
          !inside ||
          inside === '..' ||
          inside.startsWith(`..${sep}`) ||
          header.name.includes('\0') ||
          budget.files > MAX_FILES ||
          budget.bytes > MAX_EXPANDED_BYTES
        )
          throw new Error('安装包包含不允许的内容')
        await mkdir(dirname(destination), { recursive: true })
        const mode = (header.mode ?? 0) & 0o111 ? 0o755 : 0o644
        await pipeline(stream, createWriteStream(destination, { flags: 'wx', mode }))
      } else {
        stream.resume()
      }
      next()
    })().catch((error) =>
      archive.destroy(error instanceof Error ? error : new Error(String(error))),
    )
  })
  await pipeline(createReadStream(archivePath), createGunzip(), archive)
}
