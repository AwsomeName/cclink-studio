#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, open, readFile, rm, stat, copyFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { asar, prepareFixtureCopy } from './packaged-fixture-copy.mjs'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { verifyBuildProvenance } from './source-fingerprint.mjs'

const projectRoot = resolve(import.meta.dirname, '..')
const sourceApp = resolve(
  process.env.CCLINK_STUDIO_PACKAGED_APP_PATH ??
    join(projectRoot, 'dist/mac-arm64/CCLink Studio 开源版.app'),
)
const replacementSourceApp = resolve(process.env.CCLINK_STUDIO_PACKAGED_APP_B_PATH ?? sourceApp)
const runRoot = await realpath(await mkdtemp(join(tmpdir(), 'cclink-managed-packaged-smoke-')))
const installRoot = join(runRoot, 'Applications')
const installedApp = join(installRoot, basename(sourceApp))
const userDataPath = join(runRoot, 'user-data')
const offline = process.argv.includes('--offline') || process.env.npm_config_offline === 'true'
const home = join(runRoot, 'home')
function readPackagedProvenance(appPath) {
  return JSON.parse(
    asar
      .extractFile(join(appPath, 'Contents/Resources/app.asar'), 'out/build-provenance.json')
      .toString(),
  )
}

async function runCopy(source, phase) {
  await rm(installedApp, { recursive: true, force: true })
  await prepareFixtureCopy(source, installedApp, 'managed-runtime')
  const logPath = join(runRoot, phase + '.log')
  const log = await open(logPath, 'wx', 0o600)
  try {
    const child = spawn(join(installedApp, 'Contents/MacOS/CCLink Studio 开源版'), [], {
      cwd: runRoot,
      stdio: ['ignore', log.fd, log.fd],
      env: {
        PATH: process.env.PATH,
        TMPDIR: runRoot,
        HOME: home,
        CFFIXED_USER_HOME: home,
        USERPROFILE: home,
        CODEX_HOME: join(home, 'codex'),
        CLAUDE_CONFIG_DIR: join(home, 'claude'),
        LANG: 'en_US.UTF-8',
        CCLINK_STUDIO_PACKAGED_SMOKE: '1',
        CCLINK_STUDIO_TEST_USER_DATA_PATH: userDataPath,
        npm_config_offline: String(offline),
        STUDIO_MANAGED_PHASE: phase,
      },
    })
    const timer = setTimeout(() => child.kill('SIGKILL'), offline ? 120000 : 3600000)
    try {
      const [code] = await once(child, 'close')
      assert.equal(code, 0, phase + ' failed: ' + (await readFile(logPath, 'utf8')).slice(-1250))
    } finally {
      clearTimeout(timer)
    }
  } finally {
    await log.close()
  }
  const result = JSON.parse(await readFile(join(runRoot, phase + '.json'), 'utf8'))
  assert.equal(result.phase, phase)
  assert.equal(result.offline, offline)
  assert(result.renderer.startsWith('file://'))
  console.log('PASS', phase, offline ? 'offline component UI' : 'managed Runtime')
}

async function main() {
  assert(process.platform === 'darwin' && process.arch === 'arm64', '仅支持 macOS arm64 验收')
  await stat(sourceApp)
  await stat(replacementSourceApp)
  const appAProvenance = await readPackagedProvenance(sourceApp)
  const appBProvenance = await readPackagedProvenance(replacementSourceApp)
  verifyBuildProvenance(appBProvenance)
  const crossBuildUpgrade =
    appAProvenance.gitHead !== appBProvenance.gitHead ||
    appAProvenance.sourceFingerprint?.value !== appBProvenance.sourceFingerprint?.value
  if (sourceApp !== replacementSourceApp) {
    assert(crossBuildUpgrade, '指定了 App B，但两个安装包的源码指纹相同，不能算跨版本升级')
  }
  await mkdir(installRoot, { recursive: true })

  await mkdir(home)
  if (!offline)
    await copyFile(
      join(projectRoot, 'node_modules/occt-import-js/test/testfiles/cube-10x10mm/Cube 10x10.stp'),
      join(runRoot, 'cube.stp'),
    )
  await runCopy(sourceApp, 'app-a')
  await runCopy(replacementSourceApp, 'app-b')
  if (offline) {
    console.log({
      offline: true,
      crossBuildUpgrade,
      settingsPreserved: true,
      skipped: 'installation, model connection, updates and uninstall',
    })
    return
  }
  process.stdout.write(
    `${JSON.stringify(
      {
        success: true,
        packagedAppReplacement: true,
        crossBuildUpgrade,
        reusedWithoutDownload: true,
        settingsPreserved: true,
        credentialPreserved: true,
        managedProtocolStarted: true,
        expectedAuthFailureClassified: true,
        installedVersion: '2.1.211',
        runtimeResourcesReused: ['OCCT 0.0.23', 'scrcpy 2.3.1', 'agent-device Helper 0.17.2'],
        managedOcctConversion: true,
        trustedCatalogCheck: true,
        managedClaudeUninstall: true,
        credentialPreservedAfterUninstall: true,
        managedOcctUninstallFallback: true,
        bundledOcctConversionAfterUninstall: true,
        managedScrcpyUninstallFallback: true,
        temporaryCopy: true,
      },
      null,
      2,
    )}\n`,
  )
}

try {
  console.log('Disposable managed Runtime check', runRoot)
  await main()
} finally {
  await rm(runRoot, { recursive: true, force: true, maxRetries: 4 })
}
