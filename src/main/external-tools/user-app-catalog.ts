import { hostRelease } from './codexhost-bundle'
import type { ExternalToolId } from '../../shared/external-tools'
import { EXTERNAL_TOOLS } from '../../shared/external-tools'
import { join } from 'node:path'
import type { UserAppRelease } from './user-app-installer'

const GITHUB_RELEASE_HOSTS = [
  'github.com',
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
]

/**
 * Pinned official builds for one-click install, macOS arm64 only. Bump version, size and checksum
 * together, and keep the shared catalog's `oneClickInstall.version` in step.
 */
const RELEASES: Partial<Record<ExternalToolId, UserAppRelease>> = {
  codexhost: hostRelease,
  blender: {
    toolId: 'blender',
    version: '5.3.0',
    url: 'https://download.blender.org/release/Blender5.3/blender-5.3.0-macos-arm64.dmg',
    hosts: ['download.blender.org'],
    // https://download.blender.org/release/Blender5.3/blender-5.3.0.sha256
    sha256: '2d802b54766741e612cead50b03ebbc8eb64dadc71eda932573d256b8a784720',
    sizeBytes: 359_893_873,
    installedBytes: 1_000_000_000,
    layout: { kind: 'dmg-app', source: 'Blender.app' },
    // Stichting Blender Foundation; checked on the installed app 2026-12-06.
    teamId: '68UA947AUU',
    runCheck: { paths: ['Contents/MacOS/Blender'], args: ['--version'] },
  },
  freecad: {
    toolId: 'freecad',
    version: '26.3',
    url: 'https://github.com/FreeCAD/FreeCAD/releases/download/26.3/FreeCAD_26.3-macOS15-arm64.dmg',
    hosts: GITHUB_RELEASE_HOSTS,
    // GitHub's asset digest for this file.
    sha256: 'ae6e50eac61e826b7beb48502f612f7ab7b28c0306a79f4e6c9625f047dfbb42',
    sizeBytes: 605_994_537,
    installedBytes: 2_600_000_000,
    layout: { kind: 'dmg-app', source: 'FreeCAD.app' },
    // The FreeCAD project association; notarized, checked 2026-12-06.
    teamId: '289DJRF23X',
    // The macOS 11 build is a separate download; Studio offers the macOS 15 one only.
    minimumMacos: 15,
    runCheck: {
      // Same order as the FreeCAD detector: headless binaries first, the GUI one last.
      paths: [
        'Contents/Resources/bin/freecadcmd',
        'Contents/Resources/bin/FreeCADCmd',
        'Contents/MacOS/FreeCADCmd',
        'Contents/MacOS/FreeCAD',
      ],
      args: ['--version'],
    },
  },
  kicad: {
    toolId: 'kicad',
    version: '10.0.8',
    url: 'https://downloads.kicad.org/kicad/macos/explore/stable/download/kicad-unified-universal-10.0.8.dmg',
    hosts: ['downloads.kicad.org', 's3.cern.ch'],
    // Same file as the KiCad GitHub release; matches Homebrew's cask checksum.
    sha256: '501d3e2933a385f1833497469f55326662df7e5d40401239826c40d6fa583f16',
    sizeBytes: 1_405_602_755,
    installedBytes: 5_200_000_000,
    layout: {
      kind: 'dmg-folder',
      source: 'KiCad',
      // The six editors beside it are links into KiCad.app/Contents/Applications, which the
      // deep signature check of KiCad.app already covers.
      apps: ['KiCad.app'],
    },
    // KiCad Services Corporation.
    teamId: '9FQDHNY6U2',
    runCheck: { paths: ['KiCad.app/Contents/MacOS/kicad-cli'], args: ['version'] },
  },
  ffmpeg: {
    toolId: 'ffmpeg',
    version: '9.1',
    // Martin Riedl's static build: libx264 and libass (subtitles), Developer ID signed.
    url: 'https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1/ffmpeg.zip',
    hosts: ['ffmpeg.martin-riedl.de'],
    // https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1/ffmpeg.zip.sha256
    sha256: '1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1',
    sizeBytes: 28_623_086,
    installedBytes: 90_000_000,
    layout: { kind: 'zip', source: '.', target: 'external-tools/ffmpeg', binaries: ['ffmpeg'] },
    // Martin Riedl.
    teamId: 'KU3N25YGLU',
    runCheck: { paths: ['ffmpeg'], args: ['-version'] },
  },
  adb: {
    toolId: 'adb',
    version: '37.0.3',
    url: 'https://dl.google.com/android/repository/platform-tools_r37.0.3-darwin.zip',
    hosts: ['dl.google.com'],
    // Google's repository2-3.xml lists SHA-1 d48920e2…; this is the SHA-256 of that same file.
    sha256: 'df21339b9371fef9b19264404338dc686f59a88a1dce634b963da344909001d6',
    sizeBytes: 16_597_626,
    installedBytes: 50_000_000,
    // Where AdbBridge looks first (ADR 0044).
    layout: {
      kind: 'zip',
      source: 'platform-tools',
      target: 'android-sdk/platform-tools',
      binaries: ['adb'],
    },
    // Google LLC.
    teamId: 'EQHXZ8M8AV',
    runCheck: { paths: ['adb'], args: ['version'] },
  },
}

export function userAppRelease(toolId: ExternalToolId): UserAppRelease | null {
  const release = RELEASES[toolId]
  const shown = EXTERNAL_TOOLS[toolId].oneClickInstall
  // The renderer catalog and this one must describe the same build.
  if (!release || !shown || shown.version !== release.version) return null
  return release
}

/** Executable a `zip` layout installs under Studio's user data, for the feature that uses it. */
export function studioInstalledExecutable(
  studioDir: string,
  toolId: ExternalToolId,
): string | null {
  const layout = RELEASES[toolId]?.layout
  return layout?.kind === 'zip' ? join(studioDir, layout.target, layout.binaries[0]) : null
}

export function studioFfmpegPath(studioDir: string): string {
  return studioInstalledExecutable(studioDir, 'ffmpeg')!
}
