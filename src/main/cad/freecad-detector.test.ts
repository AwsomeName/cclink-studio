import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { detectFreeCad } from './freecad-detector'

let tempDir = ''

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'cclink-studio-freecad-detector-'))
})

afterEach(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true })
})

describe('detectFreeCad', () => {
  it('accepts a configured executable path', async () => {
    const freeCadPath = join(tempDir, 'FreeCADCmd')
    await writeFile(freeCadPath, '#!/bin/sh\necho "FreeCAD 1.0"\n', 'utf-8')
    await chmod(freeCadPath, 0o755)

    const status = await detectFreeCad(freeCadPath)

    expect(status).toMatchObject({
      kind: 'local-freecad',
      available: true,
      path: freeCadPath,
      source: 'configured',
      version: 'FreeCAD 1.0',
    })
  })

  it('keeps only the bounded FreeCAD version line when the executable prints environment noise', async () => {
    const freeCadPath = join(tempDir, 'FreeCADCmd-noisy')
    await writeFile(
      freeCadPath,
      '#!/bin/sh\necho "SECRET_TOKEN=must-not-leak"\necho "FreeCAD 1.2 Revision: test"\n',
      'utf-8',
    )
    await chmod(freeCadPath, 0o755)

    const status = await detectFreeCad(freeCadPath)

    expect(status.version).toBe('FreeCAD 1.2 Revision: test')
    expect(JSON.stringify(status)).not.toContain('must-not-leak')
  })

  it('reports a configured FreeCAD that will not run as unavailable, with the reason', async () => {
    const freeCadPath = join(tempDir, 'FreeCADCmd-broken')
    await writeFile(
      freeCadPath,
      '#!/bin/sh\necho "dyld: Library not loaded" >&2\nexit 134\n',
      'utf-8',
    )
    await chmod(freeCadPath, 0o755)

    const status = await detectFreeCad(freeCadPath, { fresh: true })

    expect(status).toMatchObject({ available: false, path: freeCadPath, source: 'configured' })
    expect(status.error?.message).toContain('无法运行')
  })

  it('rejects a configured path that is missing', async () => {
    const freeCadPath = join(tempDir, 'missing-FreeCADCmd')

    const status = await detectFreeCad(freeCadPath)

    expect(status.available).toBe(false)
    expect(status.path).toBe(freeCadPath)
    expect(status.source).toBe('configured')
    expect(status.error?.code).toBe('backend-not-found')
  })

  describe.skipIf(existsSync('/Applications/FreeCAD.app') || process.platform !== 'darwin')(
    'with a damaged copy in ~/Applications',
    () => {
      let home = ''
      let path = ''
      beforeEach(() => {
        home = process.env.HOME ?? ''
        path = process.env.PATH ?? ''
      })
      afterEach(() => {
        process.env.HOME = home
        process.env.PATH = path
      })

      async function setUp(shellCopy: 'works' | 'broken' | 'none') {
        const fakeHome = join(tempDir, 'home')
        const app = join(fakeHome, 'Applications', 'FreeCAD.app')
        await mkdir(join(app, 'Contents', 'Resources', 'bin'), { recursive: true })
        await mkdir(join(app, 'Contents', 'MacOS'), { recursive: true })
        for (const binary of ['Contents/Resources/bin/freecadcmd', 'Contents/MacOS/FreeCAD']) {
          await writeFile(join(app, binary), '#!/bin/sh\necho "dyld: missing" >&2\nexit 134\n')
          await chmod(join(app, binary), 0o755)
        }
        const bin = join(tempDir, 'conda', 'bin')
        await mkdir(bin, { recursive: true })
        if (shellCopy !== 'none') {
          await writeFile(
            join(bin, 'FreeCADCmd'),
            shellCopy === 'works'
              ? '#!/bin/sh\necho "FreeCAD 26.3.0 Revision: test"\n'
              : '#!/bin/sh\necho "dyld: missing" >&2\nexit 134\n',
          )
          await chmod(join(bin, 'FreeCADCmd'), 0o755)
        }
        process.env.HOME = fakeHome
        process.env.PATH = `${bin}:/usr/bin:/bin`
        return { app, bin }
      }

      it("falls back to a working FreeCADCmd on the user's PATH", async () => {
        const { bin } = await setUp('works')
        const status = await detectFreeCad(undefined, { fresh: true })
        expect(status).toMatchObject({
          available: true,
          source: 'shell-path',
          path: join(bin, 'FreeCADCmd'),
          version: 'FreeCAD 26.3.0 Revision: test',
        })
      })

      it('skips a damaged FreeCADCmd early on PATH for a working one later', async () => {
        const { bin } = await setUp('broken')
        const later = join(tempDir, 'nix', 'bin')
        await mkdir(later, { recursive: true })
        await writeFile(
          join(later, 'FreeCADCmd'),
          '#!/bin/sh\necho "FreeCAD 26.3.0 Revision: nix"\n',
        )
        await chmod(join(later, 'FreeCADCmd'), 0o755)
        process.env.PATH = `${bin}:${later}:/usr/bin:/bin`
        const status = await detectFreeCad(undefined, { fresh: true })
        expect(status).toMatchObject({
          available: true,
          source: 'shell-path',
          path: join(later, 'FreeCADCmd'),
          version: 'FreeCAD 26.3.0 Revision: nix',
        })
      })

      it('reports a damaged FreeCADCmd that only the PATH has as unusable', async () => {
        const { app, bin } = await setUp('broken')
        await rm(app, { recursive: true })
        const status = await detectFreeCad(undefined, { fresh: true })
        expect(status).toMatchObject({
          available: false,
          source: 'shell-path',
          path: join(bin, 'FreeCADCmd'),
        })
        expect(status.error?.message).toContain('无法运行')
      })

      it('reports the damaged app, not "not found", when nothing runs', async () => {
        const { app } = await setUp('none')
        const status = await detectFreeCad(undefined, { fresh: true })
        expect(status).toMatchObject({
          available: false,
          source: 'known-path',
          path: join(app, 'Contents/Resources/bin/freecadcmd'),
        })
        expect(status.error?.message).toContain('无法运行')
      })
    },
  )
})
