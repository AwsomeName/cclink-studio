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
  if (testInstallation) {
    // Real official CLIs in a temporary npm prefix. No login and no model call.
    const prefix = join(temporary, 'npm')
    await mkdir(prefix)
    const vitest = resolve(import.meta.dirname, '../node_modules/vitest/vitest.mjs')
    const runTests = async (file, env) => {
      const { stdout } = await execFileAsync(process.execPath, [vitest, 'run', file], {
        cwd: resolve(import.meta.dirname, '..'),
        timeout: 180_000,
        env: { ...process.env, ...env },
      }).catch((error) => {
        throw new Error(`${file} failed:\n` + error.stdout + error.stderr)
      })
      console.log(stdout)
      assert.doesNotMatch(stdout, /skipped/)
    }
    // The installed OpenCode, a local fixture for the DeepSeek answers, no key and no model call.
    await runTests('src/main/runtime-components/windows-opencode', {
      CCLINK_WINDOWS_RESOURCES: join(appDir, 'resources'),
    })
    pass('bundled OpenCode answers and runs a command after one DeepSeek key is saved')
    await execFileAsync(
      'cmd.exe',
      [
        '/d',
        '/c',
        'npm',
        'install',
        '-g',
        '--prefix',
        prefix,
        '@openai/codex',
        '@anthropic-ai/claude-code',
      ],
      { timeout: 240_000 },
    )
    await runTests('src/main/agent-core/runtime/windows-agent-cli', {
      PATH: prefix + ';' + process.env.PATH,
      CCLINK_WINDOWS_CLI_PREFIX: prefix,
      CODEX_HOME: await mkdtemp(join(temporary, 'codex-home-')),
    })
    pass('real Codex and Claude Code are found, start and stop with a personal space')
  }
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
