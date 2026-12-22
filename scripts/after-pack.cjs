/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS electron-builder hook. */
// electron-builder skips Contents/PlugIns when signing Electron. Sign the nested bundle
// first, using the same build identity and none of Electron's inherited entitlements.
const { execFileSync } = require('node:child_process')
const { mkdirSync, copyFileSync } = require('node:fs')
const { join } = require('node:path')
const verifyTts = require('./verify-packaged-tts.cjs')

async function packageDockTile(contents, packager) {
  const native = join(__dirname, '../src/main/personalization/native')
  const plugin = join(contents, 'PlugIns/CCLinkStudioDockTile.plugin')
  const executable = join(plugin, 'Contents/MacOS/CCLinkStudioDockTile')
  mkdirSync(join(plugin, 'Contents/MacOS'), { recursive: true })
  copyFileSync(join(native, 'Info.plist'), join(plugin, 'Contents/Info.plist'))
  execFileSync('/usr/bin/clang', [
    '-arch',
    'arm64',
    '-arch',
    'x86_64',
    '-mmacosx-version-min=13.0',
    '-bundle',
    '-fobjc-arc',
    '-Wall',
    '-Wextra',
    '-Werror',
    '-Os',
    '-framework',
    'AppKit',
    '-framework',
    'ImageIO',
    '-framework',
    'CoreGraphics',
    join(native, 'dock-tile.m'),
    '-o',
    executable,
  ])
  const identity = packager.platformSpecificBuildOptions.identity
  let signing = ['--sign', '-', '--timestamp=none']
  if (identity && identity !== '-') {
    const { keychainFile } = await packager.codeSigningInfo.value
    signing = ['--sign', 'Developer ID Application: ' + identity, '--timestamp']
    if (keychainFile) signing.push('--keychain', keychainFile)
  }
  execFileSync('/usr/bin/codesign', ['--force', '--options', 'runtime', ...signing, plugin])
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', plugin])
}

module.exports = async function afterPack(context) {
  await verifyTts(context)
  if (context.electronPlatformName === 'darwin') {
    const { appOutDir, packager } = context
    await packageDockTile(
      join(appOutDir, packager.appInfo.productFilename + '.app/Contents'),
      packager,
    )
  }
}
module.exports.packageDockTile = packageDockTile
