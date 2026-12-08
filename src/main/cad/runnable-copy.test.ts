import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  executableCandidates,
  firstRunnableCopy,
  forgetRunnableCopies,
  RunnableCopyCache,
} from './runnable-copy'

let root = ''
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'runnable-copy-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function tool(name: string): Promise<string> {
  const path = join(root, name)
  await writeFile(path, '#!/bin/sh\n')
  await chmod(path, 0o755)
  return path
}

describe('executableCandidates', () => {
  it('keeps one path per real file', async () => {
    const real = await tool('FreeCADCmd')
    await symlink(real, join(root, 'linked'))
    expect(await executableCandidates([real, join(root, 'linked'), join(root, 'none')])).toEqual([
      real,
    ])
  })
})

describe('firstRunnableCopy', () => {
  it('stops at an abort instead of calling the remaining copies broken', async () => {
    const controller = new AbortController()
    const tried: string[] = []
    const result = firstRunnableCopy(
      ['/a', '/b'],
      async (path) => {
        tried.push(path)
        controller.abort()
        throw new Error('killed')
      },
      { signal: controller.signal },
    )
    await expect(result).rejects.toThrow()
    expect(tried).toEqual(['/a'])
  })

  it('remembers both outcomes for the TTL only', async () => {
    let now = 0
    const cache = new RunnableCopyCache(30_000, () => now)
    let runs = 0
    const version = async (path: string) => {
      runs += 1
      if (path === '/broken') throw new Error('dyld')
      return '1.0'
    }
    const check = () => firstRunnableCopy(['/broken', '/ok'], version, { cache })
    expect((await check())?.path).toBe('/ok')
    expect((await check())?.path).toBe('/ok')
    expect(runs).toBe(2)
    now = 31_000
    await check()
    expect(runs).toBe(4)
  })

  it('forgets everything after an install or uninstall changed a copy', async () => {
    const cache = new RunnableCopyCache()
    let broken = true
    const version = async () => {
      if (broken) throw new Error('dyld')
      return '1.0'
    }
    expect((await firstRunnableCopy(['/app'], version, { cache }))?.problem).toBe('dyld')
    broken = false
    expect((await firstRunnableCopy(['/app'], version, { cache }))?.problem).toBe('dyld')
    forgetRunnableCopies()
    expect((await firstRunnableCopy(['/app'], version, { cache }))?.version).toBe('1.0')
  })
})
