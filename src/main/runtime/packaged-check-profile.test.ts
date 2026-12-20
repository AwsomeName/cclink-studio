import { mkdtempSync, realpathSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it, expect } from 'vitest'
import { preparePackagedCheck } from './packaged-check-profile'

describe('fixed packaged self-check isolation', () => {
  let root: string
  function fixture() {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'cclink-package-')))
    const home = join(root, 'profile', 'home')
    return {
      HOME: home,
      USERPROFILE: home,
      CFFIXED_USER_HOME: home,
      CODEX_HOME: join(home, 'codex'),
      CLAUDE_CONFIG_DIR: join(home, 'claude'),
      CCLINK_STUDIO_TEST_USER_DATA_PATH: join(root, 'profile'),
      CCLINK_STUDIO_PACKAGED_SMOKE: '1',
      CCLINK_STUDIO_PACKAGE_SELF_CHECK: '1',
    }
  }
  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
  })
  it('keeps normal launches and previous smoke profiles inert', () => {
    const env = fixture()
    expect(preparePackagedCheck(true, {}, root)).toBeUndefined()
    expect(
      preparePackagedCheck(true, { ...env, CCLINK_STUDIO_PACKAGE_SELF_CHECK: undefined }, root),
    ).toBeUndefined()
    expect(existsSync(env.CCLINK_STUDIO_TEST_USER_DATA_PATH)).toBe(false)
  })
  it('requires a packaged launch, two flags, a temporary directory and the bundled renderer', () => {
    const env = fixture()
    expect(() => preparePackagedCheck(false, env, root)).toThrow()
    expect(() =>
      preparePackagedCheck(true, { ...env, CCLINK_STUDIO_PACKAGED_SMOKE: undefined }, root),
    ).toThrow()
    expect(() =>
      preparePackagedCheck(true, { ...env, ELECTRON_RENDERER_URL: 'http://localhost' }, root),
    ).toThrow()
    expect(() =>
      preparePackagedCheck(true, { ...env, CCLINK_STUDIO_TEST_USER_DATA_PATH: root }, root),
    ).toThrow()
    expect(() => preparePackagedCheck(true, { ...env, HOME: root }, root)).toThrow()
    const nested = join(root, 'cclink-package-123456')
    mkdirSync(nested)
    expect(() =>
      preparePackagedCheck(
        true,
        { ...env, CCLINK_STUDIO_TEST_USER_DATA_PATH: join(nested, 'profile') },
        nested,
      ),
    ).toThrow()
    expect(existsSync(env.CCLINK_STUDIO_TEST_USER_DATA_PATH)).toBe(false)
  })
  it('never opens a pre-seeded profile or reuses a completed run', () => {
    const env = fixture()
    writeFileSync(join(root, 'application.log'), '')
    const result = preparePackagedCheck(true, env, root)!
    expect(result.workspace).toBe(join(root, 'profile', 'home', 'workspace'))
    expect(() => preparePackagedCheck(true, env, root)).toThrow()
  })
  it('rejects arbitrary files before creating the workspace', () => {
    const env = fixture()
    writeFileSync(join(root, 'commands.json'), '[]')
    expect(() => preparePackagedCheck(true, env, root)).toThrow()
    expect(existsSync(env.CCLINK_STUDIO_TEST_USER_DATA_PATH)).toBe(false)
  })
})
