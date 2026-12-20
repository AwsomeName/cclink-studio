import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { mkdir, rename, copyFile, writeFile, cp } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { resolve, join, dirname } from 'node:path'
import { build } from 'vite'
import assert from 'node:assert/strict'
const projectRoot = resolve(import.meta.dirname, '..')
const execFileAsync = promisify(execFile)
const require = createRequire(import.meta.url)
const builder = createRequire(
  require.resolve('app-builder-lib', { paths: [require.resolve('electron-builder')] }),
)
export const asar = builder('@electron/asar')

// Only two fixed, locally bundled checks. Never edit the original app.
export async function prepareFixtureCopy(source, installedApp, kind) {
  assert(['managed-runtime', 'personalization'].includes(kind))
  assert.notEqual(resolve(source), resolve(installedApp))
  await execFileAsync('/bin/cp', ['-cR', source, installedApp], { timeout: 300000 })
  const resources = join(installedApp, 'Contents/Resources')
  const app = join(resources, 'app')
  const original = join(resources, 'app.asar')
  const subject = join(resources, 'subject.asar')
  const manifest = JSON.parse(asar.extractFile(original, 'package.json').toString())
  await rename(original, subject)
  await rename(original + '.unpacked', subject + '.unpacked').catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  await mkdir(app)
  await build({
    configFile: false,
    logLevel: 'error',
    build: {
      emptyOutDir: false,
      outDir: app,
      target: 'node22',
      minify: false,
      lib: {
        entry: join(projectRoot, 'scripts/' + kind + '-fixture.mjs'),
        formats: ['cjs'],
        fileName: () => 'index.cjs',
      },
      rollupOptions: { external: [/^node:/, 'electron'] },
    },
  })
  await cp(
    join(projectRoot, 'node_modules/playwright-core'),
    join(app, 'node_modules/playwright-core'),
    { recursive: true, dereference: true },
  )
  await copyFile(join(projectRoot, 'scripts/smoke-view-offline.cjs'), join(app, 'offline.cjs'))
  await writeFile(
    join(app, 'package.json'),
    JSON.stringify({ name: manifest.name, version: manifest.version, main: 'index.cjs' }),
  )
  if (kind === 'personalization') {
    const plist = join(installedApp, 'Contents/Info.plist')
    const home = join(dirname(installedApp), 'home')
    await execFileAsync('/usr/bin/plutil', [
      '-replace',
      'CFBundleIdentifier',
      '-string',
      'local.cclink.fixture.' + randomUUID(),
      plist,
    ])
    await execFileAsync('/usr/bin/plutil', [
      '-replace',
      'LSEnvironment',
      '-json',
      JSON.stringify({ HOME: home, CFFIXED_USER_HOME: home, TMPDIR: dirname(installedApp) }),
      plist,
    ])
  }
  await execFileAsync('/usr/bin/codesign', [
    '--force',
    '--deep',
    '--sign',
    '-',
    '--timestamp=none',
    installedApp,
  ])
}
