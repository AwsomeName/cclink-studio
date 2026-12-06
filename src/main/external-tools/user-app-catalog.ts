import type { ExternalToolId } from '../../shared/external-tools'
import { EXTERNAL_TOOLS } from '../../shared/external-tools'
import type { UserAppRelease } from './user-app-installer'

/**
 * Pinned official builds for one-click install, macOS arm64 only. Checksums are the ones the
 * project publishes next to the image; bump version, size and checksum together.
 */
const RELEASES: Partial<Record<ExternalToolId, UserAppRelease>> = {
  blender: {
    toolId: 'blender',
    version: '5.3.0',
    url: 'https://download.blender.org/release/Blender5.3/blender-5.3.0-macos-arm64.dmg',
    // https://download.blender.org/release/Blender5.3/blender-5.3.0.sha256
    sha256: '2d802b54766741e612cead50b03ebbc8eb64dadc71eda932573d256b8a784720',
    sizeBytes: 359_893_873,
    appName: 'Blender.app',
    // Blender Foundation's Apple Developer Team ID.
    teamId: '68UA947AUU',
  },
}

export function userAppRelease(toolId: ExternalToolId): UserAppRelease | null {
  const release = RELEASES[toolId]
  const shown = EXTERNAL_TOOLS[toolId].oneClickInstall
  // The renderer catalog and this one must describe the same build.
  if (!release || !shown || shown.version !== release.version) return null
  return release
}
