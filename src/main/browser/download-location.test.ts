import {
  mkdtempSync,
  mkdirSync,
  existsSync,
  rmSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../../shared/settings-constants'
import { BrowserDownloadStore } from './browser-download-store'
import {
  canFallback,
  checkDownloadDirectory,
  directoryIssue,
  directoryLabel,
} from './download-location'

const paths = vi.hoisted(() => ({ userData: '', downloads: '' }))
vi.mock('electron', () => ({
  app: { getPath: (key: keyof typeof paths) => paths[key] },
  shell: {},
}))
let root = '',
  custom = '',
  store: BrowserDownloadStore
let settings = { ...DEFAULT_SETTINGS }
beforeEach(() => {
  // macOS treats the real temp directory under /private as a forbidden custom destination.
  root = mkdtempSync(join(homedir(), '.cclink-location-test-'))
  custom = join(root, 'custom')
  paths.userData = join(root, 'profile')
  paths.downloads = join(root, 'system')
  mkdirSync(custom)
  mkdirSync(paths.userData)
  settings = { ...DEFAULT_SETTINGS, customDownloadDirectory: custom }
  store = new BrowserDownloadStore({ isDestroyed: () => true } as never, undefined, undefined, {
    getAll: () => settings,
    saveChosenDownloadDirectory: vi.fn(),
  })
})
afterEach(async () => {
  await store.flushPersistence()
  rmSync(root, { recursive: true, force: true })
})
const options = {
  id: 'one',
  trigger: 'user' as const,
  tabId: 'tab',
  workspaceKey: null,
  sourceUrl: 'https://example.test/file',
  suggestedFilename: 'file.txt',
}
it('resolves system, custom and transient fallback while retaining the selected folder', () => {
  expect(store.resolveUserTarget()).toMatchObject({ action: 'system', directory: paths.downloads })
  settings.downloadLocationMode = 'custom'
  expect(store.resolveUserTarget()).toMatchObject({ action: 'custom', directory: custom })
  expect(readdirSync(custom)).toEqual([])
  rmSync(custom, { recursive: true })
  expect(store.startDownloadNow(options)).toMatchObject({
    targetPath: join(paths.downloads, 'file.txt'),
    record: { fallbackReason: { code: 'missing' } },
  })
  expect(store.getDownloadLocationStatus().issue?.code).toBe('missing')
  expect(existsSync(custom)).toBe(false)
  mkdirSync(custom)
  expect(store.resolveUserTarget().directory).toBe(custom)
  expect(store.getDownloadLocationStatus().issue).toBeUndefined()
})
it('uses the last valid ask folder, and never prompts an Agent', () => {
  settings.downloadLocationMode = 'ask'
  settings.lastDownloadDirectory = custom
  expect(store.startDownloadNow(options)).toMatchObject({
    ask: true,
    targetPath: join(custom, 'file.txt'),
    record: { status: 'pending' },
  })
  expect(store.listDownloads()).toEqual([])
  store.dismissDownload('one')
  expect(store.getDownload('one')).toBeNull()
  rmSync(custom, { recursive: true })
  expect(store.resolveUserTarget()).toEqual({ directory: paths.downloads, action: 'ask' })
  expect(store.startDownloadNow({ ...options, trigger: 'agent', taskRunId: 'run' })).toMatchObject({
    ask: false,
    targetPath: join(paths.userData, 'agent-downloads', 'run', 'file.txt'),
  })
})
it('rejects userData aliases and root before writing, and recognizes an ordinary file', () => {
  const alias = join(root, 'alias')
  symlinkSync(paths.userData, alias, 'dir')
  for (const folder of [alias, '/'])
    expect(() => checkDownloadDirectory(folder, true)).toThrow('不能选择')
  expect(readdirSync(paths.userData)).toEqual([])
  const file = join(root, 'file')
  writeFileSync(file, 'x')
  expect(() => checkDownloadDirectory(file, true)).toThrow('不是文件夹')
})
it.each([
  ['ENOSPC', 'disk_full', false],
  ['EDQUOT', 'disk_full', false],
  ['EROFS', 'read_only', true],
  ['EPERM', 'permission_denied', true],
  ['EACCES', 'permission_denied', true],
  ['ENOENT', 'missing', true],
  ['ENOTDIR', 'not_directory', true],
  ['EIO', 'probe_failed', false],
] as const)('classifies %s and applies its fallback policy', (errno, code, allowed) => {
  const issue = directoryIssue({ code: errno }, custom)
  expect(issue.code).toBe(code)
  expect(canFallback(issue)).toBe(allowed)
  if (!allowed) {
    expect(() => store.fallbackTarget({ code: errno }, custom)).toThrow(issue.message)
    expect(existsSync(paths.downloads)).toBe(false)
  }
})

it('never recreates a removed custom folder even when it contains the system fallback', () => {
  settings.downloadLocationMode = 'custom'
  paths.downloads = join(custom, 'Downloads')
  rmSync(custom, { recursive: true })
  expect(() => store.resolveUserTarget()).toThrow('重建')
  expect(existsSync(custom)).toBe(false)
})

it('labels the configured system directory and common home directories without confusing nested folders', () => {
  expect(directoryLabel(paths.downloads, true)).toBe(
    process.platform === 'win32' ? 'Downloads' : '~/Downloads',
  )
  for (const name of ['Desktop', 'Documents']) {
    expect(directoryLabel(join(homedir(), name), true)).toBe(join('~', name))
    expect(directoryLabel(join(custom, name), true)).toBe(name)
  }
  expect(directoryLabel(join(homedir(), 'Downloads'), true)).toBe('Downloads')
  expect(directoryLabel(custom, true)).toBe('custom')
})
