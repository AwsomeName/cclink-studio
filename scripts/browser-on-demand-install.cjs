// Rebuild two independent offline Mac applications. No download, signing identity or publisher.
/* eslint-disable @typescript-eslint/no-require-imports -- Node-only fixture. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')

// Overlay only build inputs in the disposable tree. Never stage changes in the checkout.
function overlayCandidate(cwd, commit) {
  const inputs = [
    'src',
    'scripts',
    'resources',
    'package.json',
    'pnpm-lock.yaml',
    'electron-builder.yml',
    'electron.vite.config.ts',
    'tsconfig.json',
    'tsconfig.node.json',
    'tsconfig.web.json',
  ]
  const list = (...args) =>
    execFileSync('git', [...args, '-z', '--', ...inputs], { encoding: 'utf8' })
      .split('\0')
      .filter(Boolean)
  const files = new Set([
    ...list('diff', '--name-only', '--no-renames', commit),
    ...list('ls-files', '--others', '--exclude-standard'),
  ])
  const hash = createHash('sha256')
  for (const file of [...files].sort()) {
    const target = path.resolve(cwd, file)
    assert(target.startsWith(cwd + '/'))
    // A tracked symlink in an exported parent must not redirect writes outside the copy.
    let parent = cwd
    for (const part of file.split('/').slice(0, -1)) {
      parent = path.join(parent, part)
      if (!fs.existsSync(parent)) fs.mkdirSync(parent)
      assert(fs.lstatSync(parent).isDirectory())
    }
    hash.update(file + '\0')
    if (!fs.existsSync(file)) {
      fs.rmSync(target, { force: true })
      hash.update('deleted\0')
      continue
    }
    assert(fs.lstatSync(file).isFile() && fs.realpathSync(file).startsWith(process.cwd() + '/'))
    fs.rmSync(target, { force: true })
    fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL)
    hash.update(createHash('sha256').update(fs.readFileSync(target)).digest())
  }
  console.log('STAGE6 candidate overlay', files.size, hash.digest('hex'))
}

function install(root, legacy) {
  assert.equal(process.platform, 'darwin')
  assert.equal(process.arch, 'arm64')
  assert.match(root, /^\/private\/tmp\/studio-wb-\w+$/)
  const label = legacy ? 'prior' : 'candidate'
  const stage = path.join(root, label)
  const cwd = path.join(stage, 'source')
  fs.mkdirSync(cwd, { recursive: true })
  const env = {
    HOME: stage,
    TMPDIR: stage,
    CFFIXED_USER_HOME: stage,
    PATH: path.dirname(process.execPath) + ':/usr/bin:/bin:/usr/sbin:/sbin',
    LANG: 'en_US.UTF-8',
    npm_config_offline: 'true',
    COREPACK_ENABLE_NETWORK: '0',
    CSC_IDENTITY_AUTO_DISCOVERY: 'false',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    NO_PROXY: '127.0.0.1,localhost',
  }
  const run = (cmd, args, dir = cwd) => execFileSync(cmd, args, { cwd: dir, env, stdio: 'inherit' })
  const commit = execFileSync('git', ['rev-parse', legacy ? 'v0.3.21^{}' : 'HEAD'], {
    encoding: 'utf8',
  }).trim()
  const tar = path.join(stage, 'source.tar')
  run('git', ['archive', '-o', tar, commit], process.cwd())
  run('/usr/bin/tar', ['-xf', tar])
  if (!legacy && process.argv.includes('--worktree')) overlayCandidate(cwd, commit)
  console.log('STAGE6 standalone build', label, commit)
  // Clone the installed pnpm tree. The installed executable must not be able
  // to resolve packages through this directory or through the checkout.
  run('/bin/cp', ['-cR', path.resolve('node_modules'), cwd])
  run('node_modules/.bin/electron-vite', ['build', '--logLevel', 'error'])
  run(process.execPath, ['scripts/build-update-helper.mjs'])
  const entry = path.join(cwd, 'out/main/index.js')
  const code = fs.readFileSync(entry, 'utf8')
  const marker = 'await bootstrapRuntime(runtime, windowOptions);'
  assert.equal(code.split(marker).length, 2)
  fs.writeFileSync(entry, code.replace(marker, marker + ' globalThis.offlineWorkbench(runtime);'))
  fs.copyFileSync(path.join(root, 'app/index.cjs'), path.join(cwd, 'out/offline.cjs'))
  const manifest = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'))
  manifest.main = './out/offline.cjs'
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify(manifest))
  run(process.execPath, [
    '-e',
    `
    const {build,Platform,Arch}=require('electron-builder')
    const path=require('node:path')
    build({targets:Platform.MAC.createTarget('dir',Arch.arm64),publish:'never',
      config:{extends:'./electron-builder.yml',npmRebuild:false,mac:{identity:null},
        electronDist:path.resolve(path.dirname(require('electron')),'../../..')}})
       .catch(e=>{console.error(e);process.exitCode=1})
  `,
  ])
  const appName = manifest.productName + '.app'
  const buildDir = path.join(cwd, 'dist', 'mac-arm64')
  assert(fs.existsSync(path.join(buildDir, appName)))
  // Ad hoc only. No signing identity, timestamp server or notarization.
  run('/usr/bin/codesign', [
    '--force',
    '--deep',
    '--sign',
    '-',
    '--timestamp=none',
    path.join(buildDir, appName),
  ])
  const dest = path.join(stage, 'Applications')
  const mount = path.join(stage, 'volume')
  const dmg = path.join(stage, label + '.dmg')
  fs.mkdirSync(mount)
  fs.mkdirSync(dest)
  run('/usr/bin/hdiutil', [
    'create',
    '-quiet',
    '-fs',
    'APFS',
    '-format',
    'UDRO',
    '-volname',
    'Studio Offline',
    '-srcfolder',
    buildDir,
    dmg,
  ])
  run('/usr/bin/hdiutil', [
    'attach',
    '-quiet',
    '-readonly',
    '-nobrowse',
    '-noautoopen',
    '-mountpoint',
    mount,
    dmg,
  ])
  try {
    run('/usr/bin/ditto', [path.join(mount, appName), path.join(dest, appName)])
  } finally {
    run('/usr/bin/hdiutil', ['detach', '-quiet', mount])
  }
  const app = path.join(dest, appName)
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
  for (const file of fs.readdirSync(app, { recursive: true, withFileTypes: true })) {
    if (file.isSymbolicLink())
      assert(fs.realpathSync(path.join(file.parentPath, file.name)).startsWith(app + '/'))
  }
  const asar = path.join(app, 'Contents/Resources/app.asar')
  const sha = () => createHash('sha256').update(fs.readFileSync(asar)).digest('hex')
  const digest = sha()
  console.log('STAGE6 DMG installed', manifest.version, digest)
  const exe = path.join(app, 'Contents/MacOS', manifest.productName)
  assert(fs.existsSync(exe))
  fs.rmSync(cwd, { recursive: true, force: true })
  return { exe, verify: () => assert.equal(sha(), digest) }
}
module.exports = install
