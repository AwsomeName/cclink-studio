/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS electron-builder hook. */
const { execFileSync } = require('node:child_process')
const { join } = require('node:path')

// Verify the final nested code, including any changes made while signing the outer app.
module.exports = async function afterSign({ electronPlatformName, appOutDir, packager }) {
  if (electronPlatformName !== 'darwin') return
  const app = join(appOutDir, packager.appInfo.productFilename + '.app')
  const name = execFileSync(
    '/usr/bin/plutil',
    ['-extract', 'NSDockTilePlugIn', 'raw', join(app, 'Contents/Info.plist')],
    { encoding: 'utf8' },
  ).trim()
  if (name !== 'CCLinkStudioDockTile.plugin') throw new Error('Missing Dock tile declaration')
  const plugin = join(app, 'Contents/PlugIns', name)
  const identity = packager.platformSpecificBuildOptions.identity
  const requirement = []
  if (identity && identity !== '-') {
    // Release passes the Developer ID display name with the Team ID in parentheses.
    const team = identity.match(/\(([A-Z0-9]{10})\)$/)?.[1]
    if (!team) throw new Error('Missing Developer ID team for Dock tile verification')
    requirement.push(
      '-R',
      '=anchor apple generic and certificate leaf[subject.OU] = "' + team + '"',
    )
  }
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', ...requirement, plugin])
  execFileSync('/usr/bin/lipo', [
    join(plugin, 'Contents/MacOS/CCLinkStudioDockTile'),
    '-verify_arch',
    'arm64',
    'x86_64',
  ])
  const rights = execFileSync('/usr/bin/codesign', ['--display', '--entitlements', '-', plugin])
  if (rights.length) throw new Error('Unexpected Dock tile entitlements')
}
