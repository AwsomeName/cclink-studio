#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { checkPackage } from './packaged-check.mjs'

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('此 smoke 必须在 Windows x64 上运行')
}
const execFileAsync = promisify(execFile)
const output = resolve(import.meta.dirname, '../dist/windows')
const evidence = join(output, 'smoke')
const temporary = await realpath(await mkdtemp(join(tmpdir(), 'cclink-windows-smoke-')))
// 静默安装会写 Windows 卸载注册项，因此仅允许在隔离 CI runner 上执行。
const testInstallation = process.env.CI === 'true'
const appDir = testInstallation ? join(temporary, 'installed') : join(output, 'win-unpacked')
const executable = join(appDir, 'cclink-studio.exe')
const report = { platform: process.platform, arch: process.arch, checks: [] }
await mkdir(evidence, { recursive: true })
async function waitFor(check, label, timeout = 30_000) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeout) {
    if (await check()) return
    await new Promise((resolveWait) => setTimeout(resolveWait, 250))
  }
  throw new Error(`等待超时：${label}`)
}
function pass(name) {
  report.checks.push({ name, status: 'pass' })
  console.log(`PASS ${name}`)
}

try {
  if (testInstallation) {
    const installers = (await readdir(output)).filter((name) => name.endsWith('-test-setup.exe'))
    assert.equal(installers.length, 1)
    await execFileAsync(join(output, installers[0]), ['/S', `/D=${appDir}`], { timeout: 180_000 })
    await waitFor(
      () =>
        readFile(executable).then(
          () => true,
          () => false,
        ),
      'NSIS 安装',
      60_000,
    )
    pass('NSIS silent installation on isolated Windows runner')
  }
  const result = await checkPackage(executable, evidence)
  for (const name of result.checks) pass(name)
  report.status = 'pass'
} catch (error) {
  report.status = 'fail'
  report.error = error.stack || String(error)
  throw error
} finally {
  if (testInstallation) {
    const uninstaller = (await readdir(appDir).catch(() => [])).find((name) =>
      /^Uninstall.*\.exe$/i.test(name),
    )
    if (uninstaller) {
      await execFileAsync(join(appDir, uninstaller), ['/S'], { timeout: 60_000 }).catch(
        () => undefined,
      )
    }
  }
  await writeFile(join(evidence, 'results.json'), `${JSON.stringify(report, null, 2)}\n`)
  await rm(temporary, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined)
}
