import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { probeMacApplication } from './mac-application'

it('非 macOS 不尝试启动或探测应用', async () => {
  expect(
    await probeMacApplication(
      'BambuStudio.app',
      'Bambu Studio',
      new AbortController().signal,
      'linux',
    ),
  ).toMatchObject({ state: 'unusable', detail: expect.stringContaining('macOS') })
})
it.runIf(process.platform === 'darwin')(
  '在用户应用目录复检，校验包声明和可执行文件，不要求版本',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'mac-probe-'))
    const name = 'StudioFixture.app'
    const path = join(home, 'Applications', name)
    const probe = () =>
      probeMacApplication(name, '测试应用', new AbortController().signal, 'darwin', home)
    try {
      expect((await probe()).state).toBe('missing')
      await mkdir(join(path, 'Contents/MacOS'), { recursive: true })
      const plist = join(path, 'Contents/Info.plist')
      const executable = join(path, 'Contents/MacOS/fixture')
      await writeFile(
        plist,
        '<plist version="1.0"><dict><key>CFBundleExecutable</key><string>fixture</string></dict></plist>',
      )
      expect((await probe()).state).toBe('unusable')
      await writeFile(executable, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
      expect(await probe()).toEqual({ state: 'ready', path })
      await writeFile(
        plist,
        '<plist version="1.0"><dict><key>CFBundleExecutable</key><string>../MacOS/fixture</string></dict></plist>',
      )
      expect((await probe()).state).toBe('unusable')
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  },
)
