/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS electron-builder hook. */
// electron-builder skips Contents/PlugIns when signing Electron. Sign the nested bundle
// first, using the same build identity and none of Electron's inherited entitlements.
const { execFileSync } = require('node:child_process')
const { mkdirSync, copyFileSync } = require('node:fs')
const { join } = require('node:path')
const verifyTts = require('./verify-packaged-tts.cjs')

const rendererBuildOnlyDependencies = [
  '@aiden0z/pptx-renderer',
  '@codemirror/commands',
  '@codemirror/lang-markdown',
  '@codemirror/language',
  '@codemirror/search',
  '@codemirror/state',
  '@codemirror/view',
  '@novnc/novnc',
  '@yume-chan/scrcpy-decoder-webcodecs',
  'katex',
  'marked',
  '@tiptap/core',
  '@tiptap/extension-code-block-lowlight',
  '@tiptap/extension-image',
  '@tiptap/extension-link',
  '@tiptap/extension-placeholder',
  '@tiptap/extension-table',
  '@tiptap/extension-table-cell',
  '@tiptap/extension-table-header',
  '@tiptap/extension-table-row',
  '@tiptap/extension-task-item',
  '@tiptap/extension-task-list',
  '@tiptap/markdown',
  '@tiptap/pm',
  '@tiptap/react',
  '@tiptap/starter-kit',
  '@xterm/addon-fit',
  '@xterm/xterm',
  'lowlight',
  'mermaid',
  'three',
  'zustand',
]
// PPTX embeds these transitive libraries in its offline frame.
const bundledModules = new Set([...rendererBuildOnlyDependencies, 'echarts', 'zrender'])

// Proprietary SDK must never be redistributed inside app.asar (ADR 0093).
const forbiddenPackagePrefixes = ['@anthropic-ai/claude-agent-sdk']

// Check the archive index, including entries that electron-builder unpacks.
function verifyArchive(entries) {
  const paths = entries.map((name) => name.replaceAll('\\', '/').replace(/^\//, ''))
  if (!paths.includes('out/renderer/pptx-preview.html')) throw Error('Missing offline PPTX frame')
  const forbidden = paths.find((path) => {
    const module = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/g
    for (const [, name] of path.matchAll(module)) {
      if (forbiddenPackagePrefixes.some((prefix) => name === prefix || name.startsWith(prefix + '-'))) {
        return true
      }
    }
    return false
  })
  if (forbidden) throw Error('Forbidden proprietary SDK file in app.asar: ' + forbidden)
  const extra = paths.find((path) => {
    if (/\.(?:map|tsbuildinfo|d\.[cm]?ts)$/i.test(path)) return true
    const module = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/g
    for (const [, name] of path.matchAll(module)) {
      if (bundledModules.has(name)) return true
    }
    return false
  })
  if (extra) throw Error('Unexpected build-only file in app.asar: ' + extra)
}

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
  const resources =
    context.electronPlatformName === 'darwin'
      ? join(
          context.appOutDir,
          context.packager.appInfo.productFilename + '.app/Contents/Resources',
        )
      : join(context.appOutDir, 'resources')
  const asar = require('@electron/asar')
  const archive = join(resources, 'app.asar')
  try {
    verifyArchive(asar.listPackage(archive))
  } finally {
    asar.uncache(archive)
  }
  if (context.electronPlatformName === 'darwin') {
    const { appOutDir, packager } = context
    await packageDockTile(
      join(appOutDir, packager.appInfo.productFilename + '.app/Contents'),
      packager,
    )
  }
}
module.exports.packageDockTile = packageDockTile
module.exports.verifyArchive = verifyArchive
module.exports.rendererBuildOnlyDependencies = rendererBuildOnlyDependencies
