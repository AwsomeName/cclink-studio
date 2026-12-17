import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  configureFixedUserDataPath,
  getUserDataPathDiagnostics,
  resolveMainUserDataOverride,
} from './user-data-path'

describe('configureFixedUserDataPath', () => {
  let tempDir = ''

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'cclink-studio-user-data-'))
  })

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it.each([
    { isPackaged: true, directory: 'CCLink Studio', name: 'CCLink Studio 开源版' },
    { isPackaged: false, directory: 'CCLink Studio Dev', name: 'CCLink Studio Dev' },
  ])('pins $name to its own profile before startup', ({ isPackaged, directory, name }) => {
    const appData = join(tempDir, 'Application Support')
    const setName = vi.fn()
    const setPath = vi.fn()
    const app = {
      isPackaged,
      getPath: vi.fn((name: string) => {
        if (name === 'appData') return appData
        throw new Error(`unexpected path: ${name}`)
      }),
      setName,
      setPath,
    }

    const fixedPath = configureFixedUserDataPath(app as never)

    expect(fixedPath).toBe(join(appData, directory))
    expect(existsSync(fixedPath)).toBe(true)
    expect(setName).toHaveBeenCalledWith(name)
    expect(setPath).toHaveBeenCalledWith('userData', fixedPath)
    expect(getUserDataPathDiagnostics()).toEqual({ fixedUserDataPath: fixedPath })
  })

  it('keeps existing packaged data in place across development launches', async () => {
    const app = { getPath: () => tempDir, setName: vi.fn(), setPath: vi.fn() }
    const packaged = { ...app, isPackaged: true }
    const dev = { ...app, isPackaged: false }
    const original = configureFixedUserDataPath(packaged as never)
    await writeFile(join(original, 'settings.json'), 'original')

    const isolated = configureFixedUserDataPath(dev as never, 'relative-path')
    expect(isolated).toBe(join(tempDir, 'CCLink Studio Dev'))
    expect(existsSync(join(isolated, 'settings.json'))).toBe(false)
    await writeFile(join(isolated, 'settings.json'), 'development')

    expect(configureFixedUserDataPath(packaged as never)).toBe(original)
    expect(await readFile(join(original, 'settings.json'), 'utf8')).toBe('original')
    expect(configureFixedUserDataPath(dev as never)).toBe(isolated)
    expect(await readFile(join(isolated, 'settings.json'), 'utf8')).toBe('development')
  })

  it('uses an absolute test profile override for an unpackaged smoke runtime', () => {
    const testUserData = join(tempDir, 'smoke-profile')
    const setName = vi.fn()
    const setPath = vi.fn()
    const app = {
      isPackaged: false,
      getPath: vi.fn(() => join(tempDir, 'Application Support')),
      setName,
      setPath,
    }

    const fixedPath = configureFixedUserDataPath(app as never, testUserData)

    expect(fixedPath).toBe(testUserData)
    expect(existsSync(fixedPath)).toBe(true)
    expect(setPath).toHaveBeenCalledWith('userData', testUserData)
    expect(getUserDataPathDiagnostics()).toEqual({ fixedUserDataPath: testUserData })
  })

  it('requires an explicit guard before a packaged smoke can override userData', () => {
    const testUserData = join(tempDir, 'packaged-smoke-profile')

    expect(
      resolveMainUserDataOverride(true, { CCLINK_STUDIO_TEST_USER_DATA_PATH: testUserData }),
    ).toBeUndefined()
    expect(
      resolveMainUserDataOverride(true, {
        CCLINK_STUDIO_TEST_USER_DATA_PATH: testUserData,
        CCLINK_STUDIO_PACKAGED_SMOKE: '1',
      }),
    ).toBe(testUserData)
    expect(
      resolveMainUserDataOverride(false, { CCLINK_STUDIO_TEST_USER_DATA_PATH: testUserData }),
    ).toBe(testUserData)
  })
})
