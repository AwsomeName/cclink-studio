import { realpath, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { projectSubdir } from '../../shared/owner/affair'

export async function resolveWritableSubdirs(project: string, entries: string[]) {
  const root = await realpath(project)
  return Promise.all(
    entries.map(async (entry) => {
      const path = join(root, projectSubdir.parse(entry))
      if ((await realpath(path)) !== path || !(await stat(path)).isDirectory())
        throw Error('可写子目录已移动或包含符号链接：' + entry)
      return path
    }),
  )
}

export async function selectedProjectSubdir(project: string, picked: string) {
  const entry = relative(await realpath(project), await realpath(picked))
    .split(sep)
    .join('/')
  await resolveWritableSubdirs(project, [entry])
  return entry
}
