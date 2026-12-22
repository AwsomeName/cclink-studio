import { execFileSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { macFinderAlias, type AliasLocation } from './finder-alias'

// 真实调用 macOS 生成替身；不 mock 系统行为。
describe.runIf(process.platform === 'darwin')('macFinderAlias', () => {
  let root: string
  let app: string
  let desktop: string
  let work: string
  const icon = join(process.cwd(), 'resources/icon.png')
  const listApp = (): string => execFileSync('/usr/bin/find', [app], { encoding: 'utf8' })
  const attributes = (path: string): string =>
    execFileSync('/usr/bin/xattr', [path], { encoding: 'utf8' })

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'cclink-alias-')))
    app = join(root, 'Studio.app')
    desktop = join(root, 'Desktop')
    work = join(root, 'work')
    mkdirSync(join(app, 'Contents'), { recursive: true })
    writeFileSync(join(app, 'Contents/Info.plist'), '<plist/>')
    mkdirSync(desktop)
    mkdirSync(work)
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('can find a renamed alias from the record saved before placement', async () => {
    const path = join(desktop, '刚创建')
    const renamed = join(desktop, '改名后')
    const pending: AliasLocation[] = []
    await macFinderAlias.create({
      app,
      iconPath: null,
      candidates: [path],
      workDirectory: work,
      beforePlace: async (location) => {
        pending.push(location)
      },
    })
    renameSync(path, renamed)
    writeFileSync(path, '原位置的新文件')
    expect(await macFinderAlias.find(pending[0])).toBe(renamed)
    expect(readFileSync(path, 'utf8')).toBe('原位置的新文件')
  }, 30_000)

  it('stops an update when a different file replaces the located alias', async () => {
    const path = join(desktop, '更新前')
    const created = await macFinderAlias.create({
      app,
      iconPath: null,
      candidates: [path],
      workDirectory: work,
      beforePlace: async () => undefined,
    })
    expect(await macFinderAlias.find(created)).toBe(path)
    const moved = join(desktop, '用户移走的替身')
    renameSync(path, moved)
    writeFileSync(path, '用户文件')
    const before = attributes(path)
    await expect(
      macFinderAlias.update({
        location: created,
        app,
        iconPath: icon,
        retarget: false,
        candidates: [join(desktop, '新名字')],
      }),
    ).rejects.toThrow()
    expect(readFileSync(path, 'utf8')).toBe('用户文件')
    expect(attributes(path)).toBe(before)
    expect(await macFinderAlias.find(created)).toBe(moved)
  }, 30_000)

  it('leaves the alias intact when an update expires during access checks', async () => {
    const path = join(desktop, '取消前')
    const location = await macFinderAlias.create({
      app,
      iconPath: null,
      candidates: [path],
      workDirectory: work,
      beforePlace: async () => undefined,
    })
    const before = readFileSync(path)
    const attrs = attributes(path)
    const renamed = join(desktop, '取消后')
    await expect(
      macFinderAlias.update({
        location,
        app: work,
        retarget: true,
        iconPath: icon,
        candidates: [renamed],
        assertCurrent: () => {
          throw new Error('reset')
        },
      }),
    ).rejects.toThrow('reset')
    expect(readFileSync(path)).toEqual(before)
    expect(attributes(path)).toBe(attrs)
    expect(existsSync(renamed)).toBe(false)
    expect(await macFinderAlias.target(path)).toBe(app)
  }, 30_000)

  it('does not leave a desktop file if the ownership record cannot be saved', async () => {
    const path = join(desktop, '未记录')
    await expect(
      macFinderAlias.create({
        app,
        iconPath: null,
        candidates: [path],
        workDirectory: work,
        beforePlace: async () => {
          throw new Error('record unavailable')
        },
      }),
    ).rejects.toThrow('record unavailable')
    expect(existsSync(path)).toBe(false)
    expect(readdirSync(work)).toEqual([])
  }, 30_000)

  it('preserves a file that appears just before placement and records the next name', async () => {
    const path = join(desktop, '同名')
    const pending: string[] = []
    const created = await macFinderAlias.create({
      app,
      iconPath: null,
      candidates: [path, path + ' 2'],
      workDirectory: work,
      beforePlace: async (location) => {
        pending.push(location.path)
        if (location.path === path) writeFileSync(path, '用户文件', { flag: 'wx' })
      },
    })
    expect(pending).toEqual([path, path + ' 2'])
    expect(created.path).toBe(path + ' 2')
    expect(readFileSync(path, 'utf8')).toBe('用户文件')
  }, 30_000)

  it('creates, updates, relocates and restores one alias without touching the app', async () => {
    const before = listApp()
    writeFileSync(join(desktop, '我的台'), '用户文件')
    const created = await macFinderAlias.create({
      app,
      iconPath: icon,
      candidates: [join(desktop, '我的台'), join(desktop, '我的台 2')],
      workDirectory: work,
      beforePlace: async ({ path }) => {
        expect(path).toBe(join(desktop, '我的台 2'))
        expect(existsSync(path)).toBe(false)
      },
    })
    expect(created.path).toBe(join(desktop, '我的台 2'))
    expect(readFileSync(join(desktop, '我的台'), 'utf8')).toBe('用户文件')
    expect(readdirSync(work)).toEqual([])
    expect(readFileSync(created.path).subarray(0, 4).toString()).toBe('book')
    expect(attributes(created.path)).toContain('com.apple.ResourceFork')
    expect(await macFinderAlias.target(created.path)).toBe(app)

    // 用户在 Finder 里改名后仍能找到。
    const renamed = join(desktop, '用户改名')
    renameSync(created.path, renamed)
    expect(await macFinderAlias.find(created)).toBe(renamed)

    // 更新安装：旧包移走、新包放到同一路径。
    cpSync(app, join(root, 'next.app'), { recursive: true })
    rmSync(app, { recursive: true })
    renameSync(join(root, 'next.app'), app)
    expect(await macFinderAlias.target(renamed)).toBe(app)

    // 应用搬家后重新指向，同时换名称并恢复默认图标。
    const movedApp = join(root, 'Applications', 'Studio.app')
    mkdirSync(join(root, 'Applications'))
    cpSync(app, movedApp, { recursive: true })
    const updated = await macFinderAlias.update({
      location: { ...created, path: renamed },
      app: movedApp,
      retarget: true,
      iconPath: null,
      candidates: [join(desktop, '新名')],
    })
    expect(updated.path).toBe(join(desktop, '新名'))
    expect(existsSync(renamed)).toBe(false)
    expect(await macFinderAlias.target(updated.path)).toBe(movedApp)
    expect(await macFinderAlias.find(updated)).toBe(updated.path)
    expect(listApp()).toBe(before)

    // 不重写书签、只清图标。
    const flags = (path: string): string =>
      execFileSync('/usr/bin/xattr', ['-px', 'com.apple.FinderInfo', path], { encoding: 'utf8' })
        .replace(/\s/g, '')
        .slice(16, 20)
    const plain = { location: updated, app: movedApp, retarget: false, candidates: [] }
    await macFinderAlias.update({ ...plain, iconPath: icon })
    expect(parseInt(flags(updated.path), 16) & 0x0400).toBe(0x0400)
    await macFinderAlias.update({ ...plain, iconPath: null })
    expect(parseInt(flags(updated.path), 16) & 0x0400).toBe(0)
    await macFinderAlias.update({ ...plain, iconPath: null })

    // 只改大小写不会变成“名称 2”。
    const lower = await macFinderAlias.update({
      location: updated,
      app: movedApp,
      retarget: false,
      iconPath: icon,
      candidates: [join(desktop, 'studio'), join(desktop, 'studio 2')],
    })
    const upper = await macFinderAlias.update({
      location: lower,
      app: movedApp,
      retarget: false,
      iconPath: icon,
      candidates: [join(desktop, 'Studio'), join(desktop, 'Studio 2')],
    })
    expect(readdirSync(desktop)).toContain('Studio')
    expect(upper.path).toBe(join(desktop, 'Studio'))

    rmSync(upper.path)
    expect(await macFinderAlias.find(upper)).toBeNull()
  }, 60_000)
})
